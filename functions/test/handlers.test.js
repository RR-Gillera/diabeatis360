'use strict'
// Integration tests for the AI handlers against the FIRESTORE EMULATOR with a fake Gemini.
// Run:  firebase emulators:exec --only firestore --project demo-diabeatis360 "node --test functions/test/handlers.test.js"
// Without the emulator running these tests are skipped (so `npm test` never touches a real database).
const assert = require('node:assert/strict')
const { test } = require('node:test')

const emulator = process.env.FIRESTORE_EMULATOR_HOST
const skip = emulator ? false : 'set FIRESTORE_EMULATOR_HOST (run inside firebase emulators:exec)'

const { initializeApp } = require('firebase-admin/app')
const { getFirestore, Timestamp } = require('firebase-admin/firestore')
const handlers = require('../lib/handlers')
const { analyzeLabel, CRITICAL_MESSAGE } = handlers
const { FREE_LIMITS, PREMIUM_LIMITS, manilaDayKey } = require('../lib/limits')

let db
// The food list every test starts with (D68: meals are built only from Food_Database, by id). "Peanut butter" is never
// offered to a person allergic to peanuts.
const FOODS = {
  chicken: { food_name: 'Grilled chicken breast, skinless (100 g)', glycemic_index: 0, category: 'Protein', calories: 165, carbs_g: 0, protein_g: 31, fiber_g: 0, sugar_g: 0, status: 'active' },
  papaya: { food_name: 'Papaya (1 cup cubes, 145 g)', glycemic_index: 56, category: 'Fruits', calories: 62, carbs_g: 15.7, protein_g: 0.7, fiber_g: 2.5, sugar_g: 11.3, status: 'active' },
  bangus: { food_name: 'Bangus / milkfish, grilled (100 g)', glycemic_index: 0, category: 'Protein', calories: 190, carbs_g: 0, protein_g: 26.3, fiber_g: 0, sugar_g: 0, status: 'active' },
  'peanut-butter': { food_name: 'Peanut butter (2 tbsp, 32 g)', glycemic_index: 14, category: 'Protein', calories: 188, carbs_g: 6.9, protein_g: 8, fiber_g: 1.9, sugar_g: 3.4, status: 'active' },
}
const mealsAnswer = {
  items: [
    { name: 'Chicken Tinola', tagline: 'Light soup', insight: 'Low sugar', foods: [{ food_id: 'chicken', servings: 1 }, { food_id: 'papaya', servings: 1 }], seasonings: ['ginger'], photo: 'tinola' },
    { name: 'Kare-kare', tagline: 'Stew', insight: 'rich', foods: [{ food_id: 'chicken', servings: 1 }], seasonings: ['peanut sauce'], photo: 'rice_plate' },
    { name: 'Grilled Bangus', tagline: 'Fish', insight: 'Lean protein', foods: [{ food_id: 'bangus', servings: 1 }], seasonings: ['tomato'], photo: 'fish' },
    { name: 'Peanut toast', tagline: 'Snack', insight: 'x', foods: [{ food_id: 'peanut-butter', servings: 1 }], seasonings: [], photo: 'bread' },
  ],
}
const exercisesAnswer = { items: [{ name: 'Brisk walk', description: 'Easy pace', duration_minutes: 20, intensity: 'light', caution: 'Stop if dizzy' }] }
const labelAnswer = {
  readable: true, product_name: 'Berry Energy Bar', brand: 'Acme', serving_size: '45 g', ingredients_text: 'oats, sugar, peanuts, berries',
  calories: 250, carbs_g: 45, sugar_g: 22, fiber_g: 2, protein_g: 5, sodium_mg: 150, health_rating: 'caution', insight: 'High in sugar',
  alternatives: [{ instead_of: 'Energy bar', try: 'Fresh guava' }],
}
const png = { mimeType: 'image/png', base64: 'aGVsbG8=' }

// A fake Gemini that records how often it was called.
function fakeAi(answer) {
  const ai = async () => { ai.calls += 1; return typeof answer === 'function' ? answer() : answer }
  ai.calls = 0
  return ai
}
const code = async (promise) => { try { await promise; return 'ok' } catch (error) { return error.code } }

test.before(() => {
  if (skip) return
  initializeApp({ projectId: 'demo-diabeatis360' })
  db = getFirestore()
})

async function reset() {
  for (const name of ['Users', 'Glucose_Logs', 'Subscriptions', 'AI_Suggestions', 'AI_Suggestions_Foods', 'AI_Suggestion_Drafts', 'Nutrition_Scans', 'Food_Database',
    'Usage_Counters', 'Providers', 'Care_Links', 'Notifications']) {
    const snapshot = await db.collection(name).get()
    await Promise.all(snapshot.docs.map((doc) => doc.ref.delete()))
  }
  await Promise.all(Object.entries(FOODS).map(([id, food]) => db.doc(`Food_Database/${id}`).set(food)))
  // The doctor every test patient has booked (D67 needs one to review the suggestions).
  await db.doc('Providers/doc1').set({ full_name: 'Ana Reyes', is_verified: true, is_active: true })
}
// A patient who booked doc1, so doc1 can review their suggestions (Care_Links, D22).
async function addUser(uid, extra = {}) {
  await db.doc(`Users/${uid}`).set({ full_name: uid, diabetes_type: 'Type 2', allergies: 'peanuts', language_preference: 'English', ...extra })
  await db.doc(`Care_Links/doc1_${uid}`).set({ provider_id: 'doc1', patient_id: uid, booking_id: `b-${uid}`, updated_at: Timestamp.now() })
}

// D67: a suggestion waits for the patient's doctor, and only one of each kind may wait at a time. The tests about the
// limits make many in a row, so this stands in for the doctor and approves each one as soon as it is saved. The review
// itself is tested with the real handler in review.test.js.
async function generateRecommendations(args) {
  const result = await handlers.generateRecommendations(args)
  const waiting = await db.collection('AI_Suggestions').where('user_id', '==', args.uid).where('review_status', '==', 'pending').get()
  await Promise.all(waiting.docs.map((doc) => doc.ref.update({ review_status: 'approved' })))
  return result
}
const addReading = (uid, value, context = 'before_meal') => db.collection('Glucose_Logs').add({ patient_id: uid, reading_mgdl: value, context, logged_at: Timestamp.now() })

test('meal suggestions: built from the food list, allergens removed, kept for the doctor, foods linked, quota counted', { skip }, async () => {
  await reset()
  await addUser('u1')
  await addReading('u1', 110)
  await db.doc('Food_Database/hidden').set({ food_name: 'Hidden food (1 cup)', glycemic_index: 50, category: 'Grains', calories: 100, status: 'hidden' })
  const ai = fakeAi(mealsAnswer)

  const result = await handlers.generateRecommendations({ db, uid: 'u1', kind: 'meal', callAi: ai })
  assert.equal(result.blocked, false)
  assert.equal(result.pending, true)
  assert.deepEqual(result.items, [], 'D67: nothing reaches the app before a doctor approves it')
  assert.equal(result.remaining, 1)
  assert.equal(ai.calls, 1)

  const saved = await db.collection('AI_Suggestions').get()
  assert.equal(saved.size, 1)
  const data = saved.docs[0].data()
  assert.equal(data.user_id, 'u1')
  assert.equal(data.suggestion_type, 'meal')
  assert.equal(data.review_status, 'pending')
  assert.equal(data.usage_day, manilaDayKey())
  assert.ok(!('response' in data), 'the patient-readable document holds no suggestions yet')
  assert.match(data.prompt, /Type 2/)
  assert.match(data.prompt, /peanuts/)
  assert.match(data.prompt, /- bangus: Bangus/)
  assert.doesNotMatch(data.prompt, /Hidden/, 'hidden foods are not offered to the model')
  assert.doesNotMatch(data.prompt, /Peanut butter/, 'D68: a food the person is allergic to is not offered either')

  // The suggestions wait in the draft, with every number added up from the food list (D68).
  const draft = (await db.doc(`AI_Suggestion_Drafts/${saved.docs[0].id}`).get()).data()
  assert.equal(draft.user_id, 'u1')
  const items = JSON.parse(draft.response)
  assert.deepEqual(items.map((meal) => meal.name), ['Chicken Tinola', 'Grilled Bangus'], 'the peanut dishes must be removed')
  assert.equal(items[0].calories, 165 + 62)
  assert.equal(items[0].carbs_g, 15.7)
  assert.equal(items[1].protein_g, 26.3)

  // D68: the links name exactly the foods the meals use.
  const links = await db.collection('AI_Suggestions_Foods').get()
  assert.deepEqual(links.docs.map((doc) => doc.data().food_id).sort(), ['bangus', 'chicken', 'papaya'])
  assert.ok(links.docs.every((doc) => doc.data().suggestion_id === saved.docs[0].id))
})

test('free plan: the third AI generation of the day is refused', { skip }, async () => {
  await reset()
  await addUser('u2', { allergies: 'None' })
  const ai = fakeAi(exercisesAnswer)
  const first = await generateRecommendations({ db, uid: 'u2', kind: 'exercise', callAi: ai })
  const second = await generateRecommendations({ db, uid: 'u2', kind: 'meal', callAi: fakeAi(mealsAnswer) })
  assert.equal(first.remaining, 1)
  assert.equal(second.remaining, 0)
  assert.equal(await code(generateRecommendations({ db, uid: 'u2', kind: 'exercise', callAi: ai })), 'resource-exhausted')
  assert.equal(ai.calls, 1, 'no Gemini call once the limit is reached')
  assert.equal((await db.collection('AI_Suggestions').get()).size, 2)
})

test('premium: no daily limit', { skip }, async () => {
  await reset()
  await addUser('u3', { allergies: 'None' })
  await db.collection('Subscriptions').add({ user_id: 'u3', status: 'active', expires_at: Timestamp.fromMillis(Date.now() + 10 * 86400000) })
  for (let i = 0; i < 4; i += 1) {
    const result = await generateRecommendations({ db, uid: 'u3', kind: 'exercise', callAi: fakeAi(exercisesAnswer) })
    assert.equal(result.remaining, null)
  }
  assert.equal((await db.collection('AI_Suggestions').get()).size, 4)
})

test('an expired premium subscription no longer lifts the limit', { skip }, async () => {
  await reset()
  await addUser('u4', { allergies: 'None' })
  await db.collection('Subscriptions').add({ user_id: 'u4', status: 'active', expires_at: Timestamp.fromMillis(Date.now() - 86400000) })
  await generateRecommendations({ db, uid: 'u4', kind: 'exercise', callAi: fakeAi(exercisesAnswer) })
  await generateRecommendations({ db, uid: 'u4', kind: 'exercise', callAi: fakeAi(exercisesAnswer) })
  assert.equal(await code(generateRecommendations({ db, uid: 'u4', kind: 'exercise', callAi: fakeAi(exercisesAnswer) })), 'resource-exhausted')
})

test('a critical reading blocks suggestions: no Gemini call, nothing saved or counted', { skip }, async () => {
  await reset()
  await addUser('u5')
  await addReading('u5', 320)
  const ai = fakeAi(mealsAnswer)
  const result = await generateRecommendations({ db, uid: 'u5', kind: 'meal', callAi: ai })
  assert.equal(result.blocked, true)
  assert.equal(result.reason, 'critical')
  assert.equal(result.message, CRITICAL_MESSAGE)
  assert.match(result.message, /doctor|hospital/)
  assert.deepEqual(result.items, [])
  assert.equal(ai.calls, 0)
  assert.equal((await db.collection('AI_Suggestions').get()).size, 0)
})

test('the block follows the most recent reading, not an older one', { skip }, async () => {
  await reset()
  await addUser('u6', { allergies: 'None' })
  await db.collection('Glucose_Logs').add({ patient_id: 'u6', reading_mgdl: 320, context: 'before_meal', logged_at: Timestamp.fromMillis(Date.now() - 3 * 86400000) })
  await addReading('u6', 105)
  const result = await generateRecommendations({ db, uid: 'u6', kind: 'exercise', callAi: fakeAi(exercisesAnswer) })
  assert.equal(result.blocked, false)
})

test('bad input and Gemini failures are handled without saving or counting', { skip }, async () => {
  await reset()
  await addUser('u7')
  assert.equal(await code(generateRecommendations({ db, uid: 'u7', kind: 'dessert', callAi: fakeAi(mealsAnswer) })), 'invalid-argument')
  const failing = async () => { throw new Error('boom') }
  assert.equal(await code(generateRecommendations({ db, uid: 'u7', kind: 'meal', callAi: failing })), 'unavailable')
  assert.equal(await code(generateRecommendations({ db, uid: 'u7', kind: 'meal', callAi: fakeAi({ items: [{ name: 'Peanut soup', ingredients: ['peanuts'] }] }) })), 'unavailable', 'nothing safe left after allergen filtering')
  assert.equal((await db.collection('AI_Suggestions').get()).size, 0)
})

test('label scan: analysed, saved without the image, rating forced by allergen', { skip }, async () => {
  await reset()
  await addUser('u8')
  const ai = fakeAi(labelAnswer)
  const result = await analyzeLabel({ db, uid: 'u8', image: png, callAi: ai })
  assert.equal(result.readable, true)
  assert.equal(result.product_name, 'Berry Energy Bar')
  assert.equal(result.health_rating, 'unsuitable', 'peanuts are in the ingredients and the user is allergic')
  assert.deepEqual(result.allergen_warnings, ['Contains peanuts'])
  assert.equal(result.remaining, 2)
  const scans = await db.collection('Nutrition_Scans').get()
  assert.equal(scans.size, 1)
  const stored = scans.docs[0].data()
  assert.equal(stored.user_id, 'u8')
  assert.equal(stored.image_url, null, 'D2: the image is never stored')
  assert.equal(stored.health_rating, 'unsuitable')
  assert.equal(stored.analysis.sugar_g, 22)
  assert.ok(!JSON.stringify(stored).includes(png.base64), 'the photo itself must not be saved')
  assert.equal(ai.calls, 1)
})

test('label scan: an unreadable photo is not saved and does not use up the daily allowance', { skip }, async () => {
  await reset()
  await addUser('u9')
  const result = await analyzeLabel({ db, uid: 'u9', image: png, callAi: fakeAi({ readable: false }) })
  assert.equal(result.readable, false)
  assert.equal(result.reason, 'unreadable')
  assert.match(result.message, /better light/)
  assert.equal((await db.collection('Nutrition_Scans').get()).size, 0)
  assert.equal(result.remaining, 3)
})

test('D69: a reading whose numbers cannot be right is refused like an unreadable photo: not saved, not counted', { skip }, async () => {
  await reset()
  await addUser('u9b', { allergies: 'None' })
  // The Piattos scans (2026-12-07): "0 kcal" although carbohydrate was read, then calories not read at all.
  const zero = await analyzeLabel({ db, uid: 'u9b', image: png, callAi: fakeAi({ ...labelAnswer, calories: 0 }) })
  assert.equal(zero.readable, false)
  assert.equal(zero.reason, 'inconsistent')
  assert.match(zero.message, /did not add up/)
  const blank = await analyzeLabel({ db, uid: 'u9b', image: png, callAi: fakeAi({ ...labelAnswer, calories: null }) })
  assert.equal(blank.reason, 'missing')
  assert.equal(blank.remaining, 3, 'neither try used up a free scan')
  assert.equal((await db.collection('Nutrition_Scans').get()).size, 0)

  // The retake reads correctly: shown, saved and counted.
  const good = await analyzeLabel({ db, uid: 'u9b', image: png, callAi: fakeAi(labelAnswer) })
  assert.equal(good.readable, true)
  assert.equal(good.remaining, 2)
  assert.equal((await db.collection('Nutrition_Scans').get()).size, 1)
})

test('free plan: the fourth scan of the day is refused; premium is unlimited', { skip }, async () => {
  await reset()
  await addUser('u10', { allergies: 'None' })
  const ai = fakeAi(labelAnswer)
  for (let i = 0; i < 3; i += 1) await analyzeLabel({ db, uid: 'u10', image: png, callAi: ai })
  assert.equal(await code(analyzeLabel({ db, uid: 'u10', image: png, callAi: ai })), 'resource-exhausted')
  assert.equal(ai.calls, 3)

  await addUser('u11', { allergies: 'None' })
  await db.collection('Subscriptions').add({ user_id: 'u11', status: 'active', expires_at: Timestamp.fromMillis(Date.now() + 86400000) })
  for (let i = 0; i < 5; i += 1) await analyzeLabel({ db, uid: 'u11', image: png, callAi: fakeAi(labelAnswer) })
  assert.equal((await db.collection('Nutrition_Scans').where('user_id', '==', 'u11').get()).size, 5)
})

test('label scan rejects unsupported or missing images', { skip }, async () => {
  await reset()
  await addUser('u12')
  const ai = fakeAi(labelAnswer)
  assert.equal(await code(analyzeLabel({ db, uid: 'u12', image: { mimeType: 'application/pdf', base64: 'aa' }, callAi: ai })), 'invalid-argument')
  assert.equal(await code(analyzeLabel({ db, uid: 'u12', image: null, callAi: ai })), 'invalid-argument')
  assert.equal(await code(analyzeLabel({ db, uid: 'u12', image: { mimeType: 'image/png', base64: 'a'.repeat(8 * 1024 * 1024) }, callAi: ai })), 'invalid-argument')
  assert.equal(ai.calls, 0)
})

// ---- daily limits, fair use and the project-wide cap (D20) ---------------------------------------------------
const failure = async (promise) => { try { await promise; return null } catch (error) { return error } }
const counter = async (id) => (await db.doc(`Usage_Counters/${id}`).get()).data() ?? {}
const addPremium = (uid) => db.collection('Subscriptions').add({ user_id: uid, status: 'active', expires_at: Timestamp.fromMillis(Date.now() + 86400000) })

test('requests sent at the same moment cannot go past the Free limit (the slot is taken atomically)', { skip }, async () => {
  await reset()
  await addUser('r1', { allergies: 'None' })
  const ai = fakeAi(exercisesAnswer)
  const outcomes = await Promise.all(Array.from({ length: 6 }, () => failure(generateRecommendations({ db, uid: 'r1', kind: 'exercise', callAi: ai }))))
  const refused = outcomes.filter(Boolean)
  assert.equal(outcomes.length - refused.length, FREE_LIMITS.ai, 'exactly the Free limit got through')
  assert.ok(refused.every((error) => error.code === 'resource-exhausted'), `unexpected failures: ${refused.map((error) => error.code)}`)
  assert.equal(ai.calls, FREE_LIMITS.ai, 'Gemini was asked only as often as allowed')
  assert.equal((await db.collection('AI_Suggestions').get()).size, FREE_LIMITS.ai)
  assert.equal((await counter(`${manilaDayKey()}_r1`)).ai, FREE_LIMITS.ai)

  await addUser('r2', { allergies: 'None' })
  const scanAi = fakeAi(labelAnswer)
  const scans = await Promise.all(Array.from({ length: 6 }, () => failure(analyzeLabel({ db, uid: 'r2', image: png, callAi: scanAi }))))
  assert.equal(scans.filter((error) => !error).length, FREE_LIMITS.scan)
  assert.ok(scans.filter(Boolean).every((error) => error.code === 'resource-exhausted'))
  assert.equal(scanAi.calls, FREE_LIMITS.scan)
})

test('premium is "unlimited" in the app, but a fair-use ceiling stops a runaway account', { skip }, async () => {
  await reset()
  await addUser('pr1', { allergies: 'None' })
  await addPremium('pr1')
  const ai = fakeAi(exercisesAnswer)
  for (let i = 0; i < PREMIUM_LIMITS.ai; i += 1) await generateRecommendations({ db, uid: 'pr1', kind: 'exercise', callAi: ai })
  const refused = await failure(generateRecommendations({ db, uid: 'pr1', kind: 'exercise', callAi: ai }))
  assert.equal(refused.code, 'resource-exhausted')
  assert.equal(refused.details.scope, 'fair_use')
  assert.doesNotMatch(refused.message, /upgrade/i, 'a Premium person is not told to upgrade')
  assert.equal(ai.calls, PREMIUM_LIMITS.ai)

  // Scans have their own ceiling, so reaching one does not block the other.
  const scanAi = fakeAi(labelAnswer)
  for (let i = 0; i < PREMIUM_LIMITS.scan; i += 1) await analyzeLabel({ db, uid: 'pr1', image: png, callAi: scanAi })
  assert.equal((await failure(analyzeLabel({ db, uid: 'pr1', image: png, callAi: scanAi }))).details.scope, 'fair_use')
  assert.equal(scanAi.calls, PREMIUM_LIMITS.scan)
})

test('the Free refusal says why and offers Premium; its details tell the app which kind of limit it was', { skip }, async () => {
  await reset()
  await addUser('fr1', { allergies: 'None' })
  const ai = fakeAi(exercisesAnswer)
  for (let i = 0; i < FREE_LIMITS.ai; i += 1) await generateRecommendations({ db, uid: 'fr1', kind: 'exercise', callAi: ai })
  const refused = await failure(generateRecommendations({ db, uid: 'fr1', kind: 'exercise', callAi: ai }))
  assert.deepEqual(refused.details, { limit: FREE_LIMITS.ai, feature: 'ai', scope: 'free' })
  assert.match(refused.message, /Upgrade to Premium/)
})

test('the whole project has a daily cap, shared by suggestions and label scans', { skip }, async () => {
  await reset()
  const before = process.env.GEMINI_DAILY_CAP
  process.env.GEMINI_DAILY_CAP = '3'
  try {
    const ai = fakeAi(exercisesAnswer)
    for (const uid of ['c1', 'c2', 'c3']) {
      await addUser(uid, { allergies: 'None' })
      await generateRecommendations({ db, uid, kind: 'exercise', callAi: ai })
    }
    await addUser('c4', { allergies: 'None' })
    const refused = await failure(generateRecommendations({ db, uid: 'c4', kind: 'exercise', callAi: ai }))
    assert.equal(refused.code, 'resource-exhausted')
    assert.equal(refused.details.scope, 'project')
    assert.doesNotMatch(refused.message, /upgrade/i, 'upgrading cannot help when everyone is at the cap')
    assert.equal(ai.calls, 3)
    assert.equal((await counter(manilaDayKey())).gemini, 3)
    assert.equal((await counter(`${manilaDayKey()}_c4`)).ai ?? 0, 0, 'a refused request is not counted against the person')

    // Label scans share the same project cap.
    assert.equal((await failure(analyzeLabel({ db, uid: 'c4', image: png, callAi: fakeAi(labelAnswer) }))).details.scope, 'project')
  } finally {
    if (before === undefined) delete process.env.GEMINI_DAILY_CAP
    else process.env.GEMINI_DAILY_CAP = before
  }
})

test('a failed Gemini call, an unreadable photo or an unsafe answer gives the slot back', { skip }, async () => {
  await reset()
  const day = manilaDayKey()
  const failing = async () => { throw new Error('boom') }
  const unsafe = { items: [{ name: 'Peanut soup', ingredients: ['peanuts'] }] }

  await addUser('f1', { allergies: 'peanuts' })
  for (let i = 0; i < 3; i += 1) assert.equal(await code(generateRecommendations({ db, uid: 'f1', kind: 'meal', callAi: failing })), 'unavailable')
  assert.equal(await code(generateRecommendations({ db, uid: 'f1', kind: 'meal', callAi: fakeAi(unsafe) })), 'unavailable', 'nothing safe was left after the allergen filter')
  // Four failed attempts used nothing: both counters are back to zero ...
  assert.equal((await counter(`${day}_f1`)).ai, 0)
  assert.equal((await counter(day)).gemini, 0)
  // ... so the whole Free allowance is still there.
  const ai = fakeAi(exercisesAnswer)
  for (let i = 0; i < FREE_LIMITS.ai; i += 1) await generateRecommendations({ db, uid: 'f1', kind: 'exercise', callAi: ai })
  assert.equal(await code(generateRecommendations({ db, uid: 'f1', kind: 'exercise', callAi: ai })), 'resource-exhausted')

  // A Gemini failure and a blurry photo do not use up a scan either.
  await addUser('f3', { allergies: 'None' })
  assert.equal(await code(analyzeLabel({ db, uid: 'f3', image: png, callAi: failing })), 'unavailable')
  assert.equal((await analyzeLabel({ db, uid: 'f3', image: png, callAi: fakeAi({ readable: false }) })).readable, false)
  assert.equal((await counter(`${day}_f3`)).scan, 0)
})

test('the allowance starts again on the next Manila day, not at midnight UTC', { skip }, async () => {
  await reset()
  await addUser('d1', { allergies: 'None' })
  const ai = fakeAi(exercisesAnswer)
  const noonManila = new Date('2026-10-12T04:00:00Z')
  for (let i = 0; i < FREE_LIMITS.ai; i += 1) await generateRecommendations({ db, uid: 'd1', kind: 'exercise', callAi: ai, now: noonManila })
  assert.equal(await code(generateRecommendations({ db, uid: 'd1', kind: 'exercise', callAi: ai, now: noonManila })), 'resource-exhausted')
  // 23:59 in Manila (15:59 UTC) is still the same day; 00:00 Manila (16:00 UTC) is a new one.
  assert.equal(await code(generateRecommendations({ db, uid: 'd1', kind: 'exercise', callAi: ai, now: new Date('2026-10-12T15:59:00Z') })), 'resource-exhausted')
  assert.equal(await code(generateRecommendations({ db, uid: 'd1', kind: 'exercise', callAi: ai, now: new Date('2026-10-12T16:00:00Z') })), 'ok')
})

// DECISIONS.md D25: no suggestions or label scans until the allergy question is answered.
test('without an allergy answer every AI feature is refused: no Gemini call, nothing saved or counted', { skip }, async () => {
  await reset()
  const { ALLERGIES_MESSAGE } = require('../lib/handlers')
  await addUser('uNoAllergies', { allergies: '' })
  const ai = fakeAi(mealsAnswer)
  // Each call is started only when it is checked (a function, not a promise), so a refusal is never left waiting
  // unobserved while an earlier one is checked; Node counts that as an unhandled rejection and fails the test.
  for (const call of [
    () => generateRecommendations({ db, uid: 'uNoAllergies', kind: 'meal', callAi: ai }),
    () => analyzeLabel({ db, uid: 'uNoAllergies', image: png, callAi: fakeAi(labelAnswer) }),
  ]) {
    await assert.rejects(call, (error) => error.code === 'failed-precondition' && error.message === ALLERGIES_MESSAGE)
  }
  assert.equal(ai.calls, 0)
  assert.equal((await db.collection('AI_Suggestions').get()).size, 0)
  assert.equal((await db.collection('Nutrition_Scans').get()).size, 0)
  assert.equal((await db.collection('Usage_Counters').get()).size, 0)
  // "None" is an answer: the same person may now generate.
  await db.doc('Users/uNoAllergies').update({ allergies: 'None' })
  const result = await generateRecommendations({ db, uid: 'uNoAllergies', kind: 'meal', callAi: ai })
  assert.equal(result.pending, true)
})

// ---- AI Diabetes Risk Prediction (DECISIONS.md D51) -------------------------------------------------------------
const { predictRisk } = require('../lib/handlers')
const riskAnswer = {
  summary: 'Most of your readings are in range, so your risk is low.',
  prevention: ['Walk for 30 minutes after dinner', 'Ask about your insulin dose', 'Have a peanut butter snack'],
  correction: [],
  maintenance: ['Keep logging before breakfast', 'Choose brown rice'],
}
const RISK_NOW = new Date('2026-11-20T04:00:00Z') // noon in Manila
const addReadingAt = (uid, value, daysAgo, context = 'before_meal') => db.collection('Glucose_Logs').add({
  patient_id: uid, reading_mgdl: value, context, logged_at: Timestamp.fromDate(new Date(RISK_NOW.getTime() - daysAgo * 86400000)),
})
const steadyWeek = async (uid, value = 110) => { for (let day = 1; day <= 6; day += 1) await addReadingAt(uid, value, day) }

test('risk: fewer than 5 readings in 14 days gives "not enough", with no Gemini call, nothing saved or counted', { skip }, async () => {
  await reset()
  await addUser('rk1')
  for (let day = 1; day <= 4; day += 1) await addReadingAt('rk1', 110, day)
  const ai = fakeAi(riskAnswer)
  const result = await predictRisk({ db, uid: 'rk1', callAi: ai, now: RISK_NOW })
  assert.deepEqual(result, { status: 'not_enough', readings_recent: 4, needed: 5 })
  assert.equal(ai.calls, 0)
  assert.equal((await db.collection('AI_Suggestions').get()).size, 0)
  assert.equal((await db.collection('Usage_Counters').get()).size, 0)
})

test('risk: the rule sets the level, Gemini only explains it; unsafe tips are dropped; saved as type "risk"', { skip }, async () => {
  await reset()
  await addUser('rk2', { activity_level: 'Light' })
  await steadyWeek('rk2')
  const ai = fakeAi(riskAnswer)
  const result = await predictRisk({ db, uid: 'rk2', callAi: ai, now: RISK_NOW })
  assert.equal(result.status, 'ok')
  assert.equal(result.cached, false)
  assert.equal(result.assessment.level, 'low')
  assert.equal(result.assessment.score, 0)
  assert.deepEqual(result.advice.prevention, ['Walk for 30 minutes after dinner'], 'the insulin and peanut tips must be removed')
  assert.equal(ai.calls, 1)

  const saved = await db.collection('AI_Suggestions').get()
  assert.equal(saved.size, 1)
  assert.equal(saved.docs[0].data().suggestion_type, 'risk')
  assert.match(saved.docs[0].data().prompt, /Risk level: LOW/)
  assert.match(saved.docs[0].data().prompt, /peanuts/, 'the allergies are in the prompt')
  assert.match(saved.docs[0].data().prompt, /Type 2/)
  const day = manilaDayKey(RISK_NOW)
  assert.equal((await counter(`${day}_rk2`)).risk, 1)
  assert.equal((await counter(`${day}_rk2`)).ai ?? 0, 0, 'a risk assessment does not use up a meal/exercise generation')
  assert.equal((await counter(day)).gemini, 1, 'but it counts toward the project-wide Gemini cap')
})

test('risk: the same Manila day shows the saved result again (no Gemini call); the next day makes a new one', { skip }, async () => {
  await reset()
  await addUser('rk3')
  await steadyWeek('rk3')
  const ai = fakeAi(riskAnswer)
  const first = await predictRisk({ db, uid: 'rk3', callAi: ai, now: RISK_NOW })
  const again = await predictRisk({ db, uid: 'rk3', callAi: ai, now: new Date('2026-11-20T15:59:00Z') }) // 23:59 Manila
  assert.equal(again.cached, true)
  assert.deepEqual(again.assessment, first.assessment)
  assert.equal(ai.calls, 1)
  const nextDay = await predictRisk({ db, uid: 'rk3', callAi: ai, now: new Date('2026-11-20T16:00:00Z') }) // 00:00 Manila
  assert.equal(nextDay.cached, false)
  assert.equal(ai.calls, 2)
})

test('risk: a critical latest reading shows the emergency message and the rule\'s level, with no Gemini call', { skip }, async () => {
  await reset()
  await addUser('rk4')
  await steadyWeek('rk4')
  await db.collection('Glucose_Logs').add({ patient_id: 'rk4', reading_mgdl: 280, context: 'after_meal', logged_at: Timestamp.fromDate(new Date(RISK_NOW.getTime() - 3600000)) })
  const ai = fakeAi(riskAnswer)
  const result = await predictRisk({ db, uid: 'rk4', callAi: ai, now: RISK_NOW })
  assert.equal(result.status, 'critical')
  assert.equal(result.message, CRITICAL_MESSAGE)
  assert.equal(result.assessment.factors.find((factor) => factor.key === 'dangerous').status, 'critical')
  assert.equal(ai.calls, 0)
  assert.equal((await db.collection('AI_Suggestions').get()).size, 0)
})

test('risk: no allergy answer is refused; a Gemini failure or an empty answer gives the slot back', { skip }, async () => {
  await reset()
  await addUser('rk5', { allergies: '' })
  await steadyWeek('rk5')
  assert.equal(await code(predictRisk({ db, uid: 'rk5', callAi: fakeAi(riskAnswer), now: RISK_NOW })), 'failed-precondition')
  await db.doc('Users/rk5').update({ allergies: 'None' })
  const failing = async () => { throw new Error('Gemini down') }
  assert.equal(await code(predictRisk({ db, uid: 'rk5', callAi: failing, now: RISK_NOW })), 'unavailable')
  assert.equal(await code(predictRisk({ db, uid: 'rk5', callAi: fakeAi({ summary: 'Take your metformin.', prevention: ['More insulin'], correction: [], maintenance: [] }), now: RISK_NOW })), 'unavailable')
  assert.equal((await counter(`${manilaDayKey(RISK_NOW)}_rk5`)).risk, 0)
  assert.equal((await db.collection('AI_Suggestions').get()).size, 0)
  assert.equal((await predictRisk({ db, uid: 'rk5', callAi: fakeAi(riskAnswer), now: RISK_NOW })).status, 'ok')
})

test('risk: a Free patient who already used both meal/exercise generations still gets the risk assessment', { skip }, async () => {
  await reset()
  await addUser('rk6', { allergies: 'None' })
  await steadyWeek('rk6')
  const ai = fakeAi(exercisesAnswer)
  for (let i = 0; i < FREE_LIMITS.ai; i += 1) await generateRecommendations({ db, uid: 'rk6', kind: 'exercise', callAi: ai, now: RISK_NOW })
  assert.equal((await predictRisk({ db, uid: 'rk6', callAi: fakeAi(riskAnswer), now: RISK_NOW })).status, 'ok')
})
