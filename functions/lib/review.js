'use strict'

// The doctor's review of an AI meal or exercise suggestion (DECISIONS.md D67). Kept on the server, not in the app,
// because a rejection gives the patient back the day's use (Usage_Counters, which only this server may write, D20), and
// because one transaction keeps "check it is still waiting, then decide" a single step, so two doctors of the same patient
// can never both decide the same suggestion.
//
//   approve: the suggestions move from AI_Suggestion_Drafts into AI_Suggestions.response, where the patient can read them.
//   reject:  a reason is required (shown to the patient); the suggestions stay hidden in the draft for the admins' records,
//            and the patient's count for that day goes down by one, so a rejected suggestion does not use up a free one.
// Either way the patient gets an in-app notification in their language.

const { FieldValue } = require('firebase-admin/firestore')
const { HttpsError } = require('firebase-functions/v2/https')

const NOTE_LIMIT = 500 // the same limit as a decline or cancel reason (D24, D66)

// The same words in both languages: the Filipino screens also say "meal suggestions" (D33 keeps the English words people use).
const KIND_WORDS = { meal: 'meal suggestions', exercise: 'exercise suggestions' }

/** "Dr. Ana Reyes" from "Ana Reyes" or "Dr. Ana Reyes" (never "Dr. Dr."). */
function doctorName(fullName) {
  const name = String(fullName ?? '').trim().replace(/^dr\.?\s+/i, '')
  return name ? `Dr. ${name}` : 'Your doctor'
}

/** The patient's notification text. Filipino for a patient who chose it, English otherwise. */
function reviewMessage({ language, decision, kind, doctor, note }) {
  const words = KIND_WORDS[kind]
  if (language === 'Filipino') {
    return decision === 'approve'
      ? `Sinuri at inaprubahan ni ${doctor} ang iyong bagong ${words}.${note ? ` Paalala ng doktor: "${note}"` : ''}`
      : `Hindi inaprubahan ni ${doctor} ang iyong ${words}: "${note}". Hindi ito ibinilang sa iyong limit ngayong araw.`
  }
  return decision === 'approve'
    ? `${doctor} checked and approved your new ${words}.${note ? ` Doctor's note: "${note}"` : ''}`
    : `${doctor} did not approve your ${words}: "${note}". It did not count toward your daily limit.`
}

/**
 * Approve or reject one waiting suggestion. Only a verified, active doctor whom the patient shared their profile with
 * by booking (Care_Links) may decide it. Returns { status: 'approved' | 'rejected' }.
 */
async function reviewSuggestion({ db, uid, suggestionId, decision, note }) {
  if (typeof suggestionId !== 'string' || !suggestionId || suggestionId.includes('/')) {
    throw new HttpsError('invalid-argument', 'Which suggestion? suggestionId is missing.')
  }
  if (decision !== 'approve' && decision !== 'reject') throw new HttpsError('invalid-argument', 'decision must be "approve" or "reject".')
  const text = typeof note === 'string' ? note.trim() : ''
  if (text.length > NOTE_LIMIT) throw new HttpsError('invalid-argument', `Keep the note under ${NOTE_LIMIT} characters.`)
  if (decision === 'reject' && !text) throw new HttpsError('invalid-argument', 'Write the reason, so the patient knows why.')

  const provider = await db.doc(`Providers/${uid}`).get()
  if (!provider.exists || provider.get('is_verified') !== true || provider.get('is_active') === false) {
    throw new HttpsError('permission-denied', 'Only a verified doctor can review AI suggestions.')
  }
  const doctor = doctorName(provider.get('full_name'))

  return db.runTransaction(async (tx) => {
    // Every read first (a Firestore transaction cannot read after it writes).
    const suggestionRef = db.doc(`AI_Suggestions/${suggestionId}`)
    const draftRef = db.doc(`AI_Suggestion_Drafts/${suggestionId}`)
    const [suggestion, draft] = await tx.getAll(suggestionRef, draftRef)
    if (!suggestion.exists) throw new HttpsError('not-found', 'That suggestion no longer exists.')
    const data = suggestion.data()
    const patientId = String(data.user_id ?? '')
    const kind = data.suggestion_type
    if (kind !== 'meal' && kind !== 'exercise') throw new HttpsError('failed-precondition', 'Only meal and exercise suggestions are reviewed.')
    // The same rule as reading the patient's data: the patient shared it with this doctor by booking (D22).
    const [link, patient] = await tx.getAll(db.doc(`Care_Links/${uid}_${patientId}`), db.doc(`Users/${patientId}`))
    if (!link.exists) throw new HttpsError('permission-denied', 'This patient has not shared their profile with you.')
    if (data.review_status !== 'pending') {
      throw new HttpsError('failed-precondition', 'This suggestion was already reviewed.', { reason: 'already_reviewed' })
    }
    if (!draft.exists) throw new HttpsError('failed-precondition', 'The suggestions to review are missing. Ask the patient to request new ones.')
    const counterRef = data.usage_day ? db.doc(`Usage_Counters/${data.usage_day}_${patientId}`) : null
    const counter = counterRef && decision === 'reject' ? await tx.get(counterRef) : null

    const review = {
      reviewed_by: uid,
      reviewer_name: doctor,
      reviewed_at: FieldValue.serverTimestamp(),
      doctor_note: text,
    }
    if (decision === 'approve') {
      tx.update(suggestionRef, { ...review, review_status: 'approved', response: draft.get('response') })
      // The suggestions now live in AI_Suggestions.response; a copy is not needed.
      tx.delete(draftRef)
    } else {
      tx.update(suggestionRef, { ...review, review_status: 'rejected' })
      // Give back the person's count for the day it was made. Only theirs: Gemini was really called, so the project-wide
      // count (Usage_Counters/{day}.gemini) stays. Never below zero.
      if (counter && counter.exists && Number(counter.get('ai') ?? 0) > 0) tx.update(counterRef, { ai: FieldValue.increment(-1) })
    }

    const language = patient.exists && patient.get('language_preference') === 'Filipino' ? 'Filipino' : 'English'
    tx.set(db.collection('Notifications').doc(), {
      user_id: patientId,
      notification_type: 'ai_review',
      message: reviewMessage({ language, decision, kind, doctor, note: text }),
      severity: decision === 'approve' ? 'info' : 'warning',
      is_read: false,
      // Which screen the notification opens: 'meal' or 'exercise'.
      related_id: kind,
      scheduled_time: FieldValue.serverTimestamp(),
      sent_at: FieldValue.serverTimestamp(),
    })
    return { status: decision === 'approve' ? 'approved' : 'rejected' }
  })
}

module.exports = { reviewSuggestion, reviewMessage, doctorName, NOTE_LIMIT }
