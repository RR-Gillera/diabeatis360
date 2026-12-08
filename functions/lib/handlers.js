'use strict'

// The logic of the two AI features, kept separate from the Cloud Functions wrapper so it can be tested against the
// Firestore emulator with a fake Gemini (test/handlers.test.js). Every rule the client cannot be trusted with lives here:
// who may call, the critical-reading safety block, and the daily limits (Free, Premium fair use, whole project: usage.js).

const { FieldValue } = require('firebase-admin/firestore')
const { HttpsError } = require('firebase-functions/v2/https')

const { interpretGlucose } = require('./glucose')
const { hasPremium, startOfManilaDay } = require('./limits')
const { assessRisk } = require('./risk')
const { reserveSlot } = require('./usage')
const {
  buildLabelPrompt, buildRecommendationPrompt, buildRiskPrompt, cleanExercises, cleanLabel, cleanMeals, cleanRiskAdvice,
  diabetesTypeOf, dislikedIngredients, exerciseSchema, labelSchema, LABEL_NUTRIENTS, mealSchema, parseAllergens, containsAllergen, riskSchema,
} = require('./prompts')

const CRITICAL_MESSAGE =
  'Your latest blood sugar reading is in a dangerous range. Please contact your doctor or go to the nearest hospital now. ' +
  'Suggestions are paused until your reading is back in range.'

// DECISIONS.md D25: suggestions and label scans both avoid the person's allergens, so they need an
// answer to the allergy question first ("None" is an answer). Without one: no Gemini call and nothing counted.
const ALLERGIES_MESSAGE = 'Add your allergies first (or tap "I don\'t have food allergies") in Profile > Health Profile, so suggestions and scans can avoid them.'
const allergiesDeclared = (value) => (Array.isArray(value) ? value.some((item) => String(item).trim()) : String(value ?? '').trim().length > 0)
function requireAllergies(profile) {
  if (!allergiesDeclared(profile.allergies)) throw new HttpsError('failed-precondition', ALLERGIES_MESSAGE)
}

async function loadContext(db, uid) {
  const [userSnap, logs, subs] = await Promise.all([
    db.doc(`Users/${uid}`).get(),
    db.collection('Glucose_Logs').where('patient_id', '==', uid).get(),
    db.collection('Subscriptions').where('user_id', '==', uid).get(),
  ])
  const millis = (log) => (log.logged_at && log.logged_at.toMillis ? log.logged_at.toMillis() : 0)
  const latest = logs.docs.map((doc) => doc.data()).sort((a, b) => millis(b) - millis(a))[0] ?? null
  const profile = userSnap.data() ?? {}
  // Classified for this person's diabetes type (D40): a prediabetes reading of 115 before a meal is high, not normal.
  const reading = latest
    ? { ...latest, interpretation: interpretGlucose(Number(latest.reading_mgdl), latest.context === 'after_meal' ? 'after_meal' : 'before_meal', diabetesTypeOf(profile.diabetes_type)) }
    : null
  return {
    profile,
    reading,
    premium: hasPremium(subs.docs.map((doc) => doc.data())),
  }
}

// What the app is told is left today. Premium is "unlimited" in the app (a fair-use ceiling stays on the server), so null.
const remainingFor = (premium, limit, used) => (premium ? null : Math.max(0, limit - used))

/** Meal or exercise suggestions for the signed-in user. */
async function generateRecommendations({ db, uid, kind, callAi, now = new Date() }) {
  if (kind !== 'meal' && kind !== 'exercise') throw new HttpsError('invalid-argument', 'kind must be "meal" or "exercise".')

  const { profile, reading, premium } = await loadContext(db, uid)

  // Safety first: no suggestions (and no Gemini call, and nothing counted) for a critical reading.
  if (reading && reading.interpretation === 'critical') {
    return { blocked: true, reason: 'critical', message: CRITICAL_MESSAGE, items: [], remaining: null }
  }
  requireAllergies(profile)

  // Take a slot before anything else is done (refused with 429 at the limit); it is given back unless a suggestion is saved.
  const slot = await reserveSlot({ db, uid, feature: 'ai', premium, now })
  let keepSlot = false
  try {
    let foods = []
    if (kind === 'meal') {
      const snapshot = await db.collection('Food_Database').where('status', '==', 'active').limit(40).get()
      foods = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    }

    // A meal is dropped if it has an allergen or an ingredient the person does not eat (D40).
    const avoid = [...parseAllergens(profile.allergies), ...dislikedIngredients(profile)]
    const prompt = buildRecommendationPrompt({ kind, profile, reading, foods })
    let raw
    try {
      raw = await callAi({ system: prompt.system, user: prompt.user, schema: kind === 'meal' ? mealSchema : exerciseSchema })
    } catch {
      throw new HttpsError('unavailable', 'The suggestion service is busy right now. Please try again in a moment.')
    }

    const items = kind === 'meal' ? cleanMeals(raw?.items, avoid) : cleanExercises(raw?.items)
    if (!items.length) throw new HttpsError('unavailable', 'We could not prepare safe suggestions right now. Please try again.')

    // A doctor approves the suggestions before the patient can see them (D67, panel revision). They are saved in two
    // places, in one batch:
    //   AI_Suggestions/{id}         the patient's copy: NO suggestions yet (response '[]'), only "waiting for review";
    //   AI_Suggestion_Reviews/{id}  the suggestions plus what a doctor needs to judge them, readable only by verified
    //                               doctors and admins. It holds no name or user id, so a reviewer cannot tell who it is.
    // The suggestions are not sent back to the phone either, so even a modified app cannot show them before approval.
    const saved = db.collection('AI_Suggestions').doc()
    const batch = db.batch()
    batch.set(saved, {
      user_id: uid,
      suggestion_type: kind,
      prompt: prompt.user.slice(0, 1500),
      response: '[]',
      review_status: 'pending',
      generated_at: FieldValue.serverTimestamp(),
    })
    batch.set(db.doc(`AI_Suggestion_Reviews/${saved.id}`), {
      suggestion_type: kind,
      items: JSON.stringify(items),
      patient: reviewContext(profile, reading),
      status: 'pending',
      created_at: FieldValue.serverTimestamp(),
    })
    await batch.commit()
    keepSlot = true

    // Link the Filipino foods from the database that the suggestions actually name (AI_Suggestions_Foods).
    if (kind === 'meal') {
      await Promise.all(foods
        .filter((food) => items.some((meal) => `${meal.name} ${meal.ingredients.join(' ')}`.toLowerCase().includes(String(food.food_name ?? '').toLowerCase()) && food.food_name))
        .map((food) => db.collection('AI_Suggestions_Foods').add({ suggestion_id: saved.id, food_id: food.id })))
    }

    return { blocked: false, pending: true, suggestion_id: saved.id, items: [], remaining: remainingFor(premium, slot.limit, slot.used) }
  } finally {
    if (!keepSlot) await slot.release()
  }
}

/** What a reviewing doctor sees about the patient (D67): only what is needed to judge the suggestions, no identity. */
function reviewContext(profile, reading) {
  return {
    diabetes_type: diabetesTypeOf(profile.diabetes_type) || '',
    allergies: parseAllergens(profile.allergies),
    disliked: dislikedIngredients(profile),
    diet: String(profile.dietary_preference ?? ''),
    activity_level: String(profile.activity_level ?? ''),
    latest_reading: reading
      ? { mgdl: Number(reading.reading_mgdl), context: reading.context === 'after_meal' ? 'after_meal' : 'before_meal', interpretation: reading.interpretation }
      : null,
  }
}

const withTitle = (name) => (/^dr\.?\s/i.test(name) ? name : `Dr. ${name}`)
const REVIEW_NOTE_MAX = 300

/** The patient's notification about the review, in their language (the doctor's note is shown as written). */
function reviewMessage({ approved, kind, doctor, note, language }) {
  if (language === 'Filipino') {
    const what = kind === 'meal' ? 'mga mungkahing pagkain' : 'mga mungkahing ehersisyo'
    return approved
      ? `Sinuri ni ${doctor} ang iyong ${what}. Maaari mo na itong tingnan.`
      : `Hindi inaprubahan ni ${doctor} ang iyong ${what}: "${note}". Maaari kang humingi ng bago.`
  }
  const what = kind === 'meal' ? 'meal suggestions' : 'exercise suggestions'
  return approved
    ? `${doctor} reviewed your ${what}. They are ready to view.`
    : `${doctor} did not approve your ${what}: "${note}". You can ask for new ones.`
}

/**
 * A verified doctor approves or rejects AI meal or exercise suggestions (D67). Only a verified, active doctor may
 * review, the first decision wins (a transaction, so two doctors cannot both decide), and a rejection needs a reason
 * the patient will read. Approving copies the suggestions into the patient's AI_Suggestions document, which is when
 * the patient can see them for the first time. The patient is notified either way.
 */
async function reviewSuggestion({ db, uid, suggestionId, decision, note }) {
  if (typeof suggestionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(suggestionId)) throw new HttpsError('invalid-argument', 'That suggestion is not valid.')
  if (decision !== 'approve' && decision !== 'reject') throw new HttpsError('invalid-argument', 'decision must be "approve" or "reject".')
  const reason = String(note ?? '').trim()
  if (decision === 'reject' && reason.length < 3) throw new HttpsError('invalid-argument', 'Please write a short reason for the patient.')
  if (reason.length > REVIEW_NOTE_MAX) throw new HttpsError('invalid-argument', `Keep the reason under ${REVIEW_NOTE_MAX} characters.`)

  const doctorSnap = await db.doc(`Providers/${uid}`).get()
  const doctor = doctorSnap.exists ? doctorSnap.data() : null
  if (!doctor || doctor.is_verified !== true || doctor.is_active === false) {
    throw new HttpsError('permission-denied', 'Only a verified doctor can review AI suggestions.')
  }
  const doctorName = withTitle(String(doctor.full_name || 'your doctor').trim())

  const reviewRef = db.doc(`AI_Suggestion_Reviews/${suggestionId}`)
  const suggestionRef = db.doc(`AI_Suggestions/${suggestionId}`)
  const approved = decision === 'approve'
  const outcome = await db.runTransaction(async (tx) => {
    const [reviewSnap, suggestionSnap] = await Promise.all([tx.get(reviewRef), tx.get(suggestionRef)])
    if (!reviewSnap.exists || !suggestionSnap.exists) throw new HttpsError('not-found', 'That suggestion no longer exists.')
    const review = reviewSnap.data()
    if (review.status !== 'pending') throw new HttpsError('failed-precondition', 'Another doctor has already reviewed this.')
    const decided = { status: approved ? 'approved' : 'rejected', reviewed_by: uid, reviewer_name: doctorName, note: reason, reviewed_at: FieldValue.serverTimestamp() }
    tx.update(reviewRef, decided)
    tx.update(suggestionRef, {
      review_status: decided.status,
      reviewer_name: doctorName,
      review_note: reason,
      reviewed_at: FieldValue.serverTimestamp(),
      ...(approved ? { response: review.items } : {}),
    })
    return { patientId: suggestionSnap.data().user_id, kind: review.suggestion_type }
  })

  try {
    const patient = (await db.doc(`Users/${outcome.patientId}`).get()).data() ?? {}
    await db.collection('Notifications').add({
      user_id: outcome.patientId,
      notification_type: 'ai_review',
      message: reviewMessage({ approved, kind: outcome.kind, doctor: doctorName, note: reason, language: patient.language_preference }),
      severity: 'info',
      is_read: false,
      related_id: outcome.kind,
      scheduled_time: FieldValue.serverTimestamp(),
      sent_at: FieldValue.serverTimestamp(),
    })
  } catch (error) {
    // The decision is saved; a failed notification must not undo it. The patient still sees it on the screen.
    console.error('Review notification could not be sent:', error.message)
  }
  return { status: approved ? 'approved' : 'rejected' }
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_BASE64_LENGTH = 7 * 1024 * 1024 // about 5 MB of image

/** Reads a nutrition label photo for the signed-in user. The image is sent to Gemini and never stored (D2). */
async function analyzeLabel({ db, uid, image, callAi, now = new Date() }) {
  if (!image || typeof image.base64 !== 'string' || !IMAGE_TYPES.includes(image.mimeType)) {
    throw new HttpsError('invalid-argument', 'Send a JPEG, PNG or WebP photo of the label.')
  }
  if (image.base64.length > MAX_BASE64_LENGTH) throw new HttpsError('invalid-argument', 'That photo is too large. Try a smaller one.')

  const { profile, premium } = await loadContext(db, uid)
  requireAllergies(profile)
  // Take a slot before the Gemini call (refused with 429 at the limit); it is given back unless a scan is saved.
  const slot = await reserveSlot({ db, uid, feature: 'scan', premium, now })
  let keepSlot = false
  try {
    const allergens = parseAllergens(profile.allergies)
    const prompt = buildLabelPrompt({ profile })
    let raw
    try {
      raw = await callAi({ system: prompt.system, user: prompt.user, schema: labelSchema, image })
    } catch {
      throw new HttpsError('unavailable', 'The scanner is busy right now. Please try again in a moment.')
    }

    const result = cleanLabel(raw, allergens, dislikedIngredients(profile))
    if (!result.readable) {
      // Not saved, so a blurry photo does not use up one of the day's scans (the slot is given back below).
      return {
        readable: false,
        message: 'We could not read that label. Try again in better light, holding the camera steady.',
        remaining: remainingFor(premium, slot.limit, slot.used - 1),
      }
    }

    // A nutrient the label did not show (or Gemini could not read) is null (D65). Logged by name only, so the team can
    // see in the server logs how often it happens; no product, photo or person is logged.
    const missing = LABEL_NUTRIENTS.filter((key) => result[key] === null)
    if (missing.length) console.warn(`analyzeLabel: not read from the label: ${missing.join(', ')}`)

    const saved = await db.collection('Nutrition_Scans').add({
      user_id: uid,
      image_url: null,
      product_name: result.product_name,
      health_rating: result.health_rating,
      scanned_at: FieldValue.serverTimestamp(),
      source: 'gemini_label',
      analysis: {
        ingredients_text: result.ingredients_text,
        brand: result.brand, serving_size: result.serving_size, calories: result.calories, carbs_g: result.carbs_g,
        sugar_g: result.sugar_g, fiber_g: result.fiber_g, protein_g: result.protein_g, sodium_mg: result.sodium_mg,
        insight: result.insight, allergen_warnings: result.allergen_warnings, alternatives: result.alternatives,
      },
    })
    keepSlot = true

    return { ...result, scan_id: saved.id, remaining: remainingFor(premium, slot.limit, slot.used) }
  } finally {
    if (!keepSlot) await slot.release()
  }
}

/**
 * AI Diabetes Risk Prediction (DECISIONS.md D51). The level comes from the fixed rule in risk.js; Gemini only explains
 * it and gives advice. Order of the checks, each of which ends the request:
 *   1. the latest reading is critical  -> the emergency message, the rule's level, no Gemini call (like the other AI);
 *   2. an assessment was already made today (Manila day) -> that one again, no Gemini call;
 *   3. fewer than 5 readings in 14 days -> "not enough readings", no Gemini call, nothing saved;
 *   4. no allergy answer -> refused like the other AI features (the advice may name foods);
 * then one daily 'risk' slot is taken (it also counts toward the project-wide Gemini cap), Gemini is asked, the advice is
 * cleaned, and the result is saved in AI_Suggestions with suggestion_type 'risk'. It never uses up the Free plan's
 * meal/exercise generations.
 */
async function predictRisk({ db, uid, callAi, now = new Date() }) {
  const [userSnap, logsSnap, subsSnap, savedSnap] = await Promise.all([
    db.doc(`Users/${uid}`).get(),
    db.collection('Glucose_Logs').where('patient_id', '==', uid).get(),
    db.collection('Subscriptions').where('user_id', '==', uid).get(),
    db.collection('AI_Suggestions').where('user_id', '==', uid).get(),
  ])
  const profile = userSnap.data() ?? {}
  const logs = logsSnap.docs.map((doc) => doc.data())
  const millis = (log) => (log.logged_at && log.logged_at.toMillis ? log.logged_at.toMillis() : 0)
  const latest = [...logs].sort((a, b) => millis(b) - millis(a))[0]

  if (latest) {
    const latestClass = interpretGlucose(Number(latest.reading_mgdl), latest.context === 'after_meal' ? 'after_meal' : 'before_meal', diabetesTypeOf(profile.diabetes_type))
    if (latestClass === 'critical') {
      const assessment = assessRisk({ logs, profile, now })
      return { status: 'critical', message: CRITICAL_MESSAGE, assessment: assessment.enough ? assessment : null }
    }
  }

  const todayStart = startOfManilaDay(now).getTime()
  const savedToday = savedSnap.docs
    .map((doc) => doc.data())
    .filter((data) => data.suggestion_type === 'risk' && data.generated_at && data.generated_at.toMillis() >= todayStart)
    .sort((a, b) => b.generated_at.toMillis() - a.generated_at.toMillis())[0]
  if (savedToday) {
    try {
      const { assessment, advice } = JSON.parse(savedToday.response)
      return { status: 'ok', cached: true, assessed_at: savedToday.generated_at.toDate().toISOString(), assessment, advice }
    } catch {
      // An unreadable saved result is ignored and a new one is made below.
    }
  }

  const assessment = assessRisk({ logs, profile, now })
  if (!assessment.enough) return { status: 'not_enough', readings_recent: assessment.readings_recent, needed: assessment.needed }
  requireAllergies(profile)

  const premium = hasPremium(subsSnap.docs.map((doc) => doc.data()), now)
  const slot = await reserveSlot({ db, uid, feature: 'risk', premium, now })
  let keepSlot = false
  try {
    const prompt = buildRiskPrompt({ profile, assessment })
    let raw
    try {
      raw = await callAi({ system: prompt.system, user: prompt.user, schema: riskSchema })
    } catch {
      throw new HttpsError('unavailable', 'The risk assessment service is busy right now. Please try again in a moment.')
    }
    const advice = cleanRiskAdvice(raw, [...parseAllergens(profile.allergies), ...dislikedIngredients(profile)])
    if (!advice.summary && !advice.prevention.length && !advice.maintenance.length) {
      throw new HttpsError('unavailable', 'We could not prepare safe advice right now. Please try again.')
    }

    await db.collection('AI_Suggestions').add({
      user_id: uid,
      suggestion_type: 'risk',
      prompt: prompt.user.slice(0, 1500),
      response: JSON.stringify({ assessment, advice }),
      generated_at: FieldValue.serverTimestamp(),
    })
    keepSlot = true
    return { status: 'ok', cached: false, assessed_at: now.toISOString(), assessment, advice }
  } finally {
    if (!keepSlot) await slot.release()
  }
}

module.exports = { generateRecommendations, reviewSuggestion, analyzeLabel, predictRisk, CRITICAL_MESSAGE, ALLERGIES_MESSAGE, containsAllergen }
