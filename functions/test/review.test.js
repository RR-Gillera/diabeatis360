'use strict'
// The doctor's review of AI meal and exercise suggestions (DECISIONS.md D67), against the FIRESTORE EMULATOR with a fake
// Gemini. Run from the repo root:
//   firebase emulators:exec --only firestore --project demo-diabeatis360 "node --test functions/test/review.test.js"
// Without the emulator these tests are skipped.
const assert = require('node:assert/strict')
const { test } = require('node:test')

const emulator = process.env.FIRESTORE_EMULATOR_HOST
const skip = emulator ? false : 'set FIRESTORE_EMULATOR_HOST (run inside firebase emulators:exec)'

const { initializeApp, getApps } = require('firebase-admin/app')
const { getFirestore, Timestamp } = require('firebase-admin/firestore')
const { generateRecommendations, NO_DOCTOR_MESSAGE } = require('../lib/handlers')
const { FREE_LIMITS, manilaDayKey } = require('../lib/limits')
const { reviewSuggestion, reviewMessage, doctorName } = require('../lib/review')

let db
const exercisesAnswer = { items: [{ name: 'Brisk walk', tagline: 'Easy', description: 'Walk at an easy pace.', duration_minutes: 20, intensity: 'light', benefits: ['Better mood'], caution: 'Stop if dizzy' }] }
function fakeAi(answer) {
  const ai = async () => { ai.calls += 1; return answer }
  ai.calls = 0
  return ai
}
const failure = async (promise) => { try { await promise; return null } catch (error) { return error } }

test.before(() => {
  if (skip) return
  if (!getApps().length) initializeApp({ projectId: 'demo-diabeatis360' })
  db = getFirestore()
})

async function reset() {
  for (const name of ['Users', 'Glucose_Logs', 'Subscriptions', 'AI_Suggestions', 'AI_Suggestions_Foods', 'AI_Suggestion_Drafts', 'Food_Database',
    'Usage_Counters', 'Providers', 'Care_Links', 'Notifications']) {
    const snapshot = await db.collection(name).get()
    await Promise.all(snapshot.docs.map((doc) => doc.ref.delete()))
  }
  await db.doc('Providers/doc1').set({ full_name: 'Dr. Ana Reyes', is_verified: true, is_active: true })
  await db.doc('Providers/doc2').set({ full_name: 'Ben Cruz', is_verified: true, is_active: true }) // has no link to the patient
  await db.doc('Providers/unverified').set({ full_name: 'New Doctor', is_verified: false, is_active: true })
}
const addPatient = (uid, extra = {}) => db.doc(`Users/${uid}`).set({ full_name: uid, diabetes_type: 'Type 2', allergies: 'None', language_preference: 'English', ...extra })
const link = (providerId, patientId) => db.doc(`Care_Links/${providerId}_${patientId}`).set({ provider_id: providerId, patient_id: patientId, booking_id: 'b1', updated_at: Timestamp.now() })
const usedToday = async (uid) => (await db.doc(`Usage_Counters/${manilaDayKey()}_${uid}`).get()).get('ai') ?? 0
const notificationsOf = async (uid) => (await db.collection('Notifications').where('user_id', '==', uid).get()).docs.map((doc) => doc.data())

test('with no doctor to review them, no suggestions are made: no Gemini call, nothing counted', { skip }, async () => {
  await reset()
  await addPatient('p1')
  await link('unverified', 'p1') // a doctor an admin has not verified does not count
  const ai = fakeAi(exercisesAnswer)
  const refused = await failure(generateRecommendations({ db, uid: 'p1', kind: 'exercise', callAi: ai }))
  assert.equal(refused.code, 'failed-precondition')
  assert.equal(refused.details.reason, 'no_doctor')
  assert.equal(refused.message, NO_DOCTOR_MESSAGE)
  assert.equal(ai.calls, 0)
  assert.equal(await usedToday('p1'), 0)
  assert.equal((await db.collection('AI_Suggestions').get()).size, 0)
})

test('one request of each kind waits at a time; another kind may be asked; after a day the old one stops blocking', { skip }, async () => {
  await reset()
  await addPatient('p2')
  await link('doc1', 'p2')
  const ai = fakeAi(exercisesAnswer)
  const first = await generateRecommendations({ db, uid: 'p2', kind: 'exercise', callAi: ai })
  assert.equal(first.pending, true)
  const second = await failure(generateRecommendations({ db, uid: 'p2', kind: 'exercise', callAi: ai }))
  assert.equal(second.code, 'failed-precondition')
  assert.equal(second.details.reason, 'review_pending')
  assert.equal(ai.calls, 1, 'no Gemini call while one is waiting')
  assert.equal(await usedToday('p2'), 1, 'the refusal is not counted')
  // A day later the waiting one no longer blocks.
  await db.doc(`AI_Suggestions/${first.suggestion_id}`).update({ generated_at: Timestamp.fromMillis(Date.now() - 25 * 60 * 60 * 1000) })
  assert.equal(await failure(generateRecommendations({ db, uid: 'p2', kind: 'exercise', callAi: ai })), null)
})

test('approve: the suggestions move to where the patient can read them, the patient is told, it cannot be decided twice', { skip }, async () => {
  await reset()
  await addPatient('p3', { language_preference: 'Filipino' })
  await link('doc1', 'p3')
  const { suggestion_id: id } = await generateRecommendations({ db, uid: 'p3', kind: 'exercise', callAi: fakeAi(exercisesAnswer) })

  const result = await reviewSuggestion({ db, uid: 'doc1', suggestionId: id, decision: 'approve', note: '  Walk after lunch.  ' })
  assert.deepEqual(result, { status: 'approved' })
  const saved = (await db.doc(`AI_Suggestions/${id}`).get()).data()
  assert.equal(saved.review_status, 'approved')
  assert.equal(saved.reviewed_by, 'doc1')
  assert.equal(saved.reviewer_name, 'Dr. Ana Reyes', 'never "Dr. Dr."')
  assert.equal(saved.doctor_note, 'Walk after lunch.')
  assert.ok(saved.reviewed_at)
  assert.deepEqual(JSON.parse(saved.response).map((item) => item.name), ['Brisk walk'])
  assert.equal((await db.doc(`AI_Suggestion_Drafts/${id}`).get()).exists, false, 'the copy is not kept')
  assert.equal(await usedToday('p3'), 1, 'an approved suggestion stays counted')

  const [notice] = await notificationsOf('p3')
  assert.equal(notice.notification_type, 'ai_review')
  assert.equal(notice.related_id, 'exercise')
  assert.equal(notice.severity, 'info')
  assert.match(notice.message, /^Sinuri at inaprubahan ni Dr\. Ana Reyes/, 'in the patient\'s language')

  const again = await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: id, decision: 'reject', note: 'x' }))
  assert.equal(again.code, 'failed-precondition')
  assert.equal(again.details.reason, 'already_reviewed')
})

test('reject: needs a reason, keeps the suggestions hidden, and gives the patient their daily use back', { skip }, async () => {
  await reset()
  await addPatient('p4')
  await link('doc1', 'p4')
  const ai = fakeAi(exercisesAnswer)
  const { suggestion_id: id } = await generateRecommendations({ db, uid: 'p4', kind: 'exercise', callAi: ai })
  assert.equal(await usedToday('p4'), 1)

  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: id, decision: 'reject', note: '   ' }))).code, 'invalid-argument', 'a reason is required')

  assert.deepEqual(await reviewSuggestion({ db, uid: 'doc1', suggestionId: id, decision: 'reject', note: 'Too long for your knee; ask me first.' }), { status: 'rejected' })
  const saved = (await db.doc(`AI_Suggestions/${id}`).get()).data()
  assert.equal(saved.review_status, 'rejected')
  assert.equal(saved.doctor_note, 'Too long for your knee; ask me first.')
  assert.ok(!('response' in saved), 'a rejected suggestion never reaches the patient')
  assert.equal((await db.doc(`AI_Suggestion_Drafts/${id}`).get()).exists, true, 'kept for the admins\' records')
  assert.equal(await usedToday('p4'), 0, 'the day\'s use is given back')
  assert.equal((await db.doc(`Usage_Counters/${manilaDayKey()}`).get()).get('gemini'), 1, 'the project-wide Gemini count stays: Gemini was really used')

  const [notice] = await notificationsOf('p4')
  assert.equal(notice.severity, 'warning')
  assert.match(notice.message, /did not approve your exercise suggestions: "Too long for your knee; ask me first\."/)

  // So a Free patient can still use the whole allowance after a rejection.
  for (let i = 0; i < FREE_LIMITS.ai; i += 1) {
    const { suggestion_id: next } = await generateRecommendations({ db, uid: 'p4', kind: 'exercise', callAi: ai })
    await reviewSuggestion({ db, uid: 'doc1', suggestionId: next, decision: 'approve' })
  }
  assert.equal((await failure(generateRecommendations({ db, uid: 'p4', kind: 'exercise', callAi: ai }))).code, 'resource-exhausted')
})

test('only a verified doctor the patient booked may decide; bad input is refused', { skip }, async () => {
  await reset()
  await addPatient('p5')
  await link('doc1', 'p5')
  await link('unverified', 'p5')
  const { suggestion_id: id } = await generateRecommendations({ db, uid: 'p5', kind: 'exercise', callAi: fakeAi(exercisesAnswer) })

  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc2', suggestionId: id, decision: 'approve' }))).code, 'permission-denied', 'not this patient\'s doctor')
  assert.equal((await failure(reviewSuggestion({ db, uid: 'unverified', suggestionId: id, decision: 'approve' }))).code, 'permission-denied', 'not verified')
  assert.equal((await failure(reviewSuggestion({ db, uid: 'p5', suggestionId: id, decision: 'approve' }))).code, 'permission-denied', 'the patient cannot approve their own')
  await db.doc('Providers/doc1').update({ is_active: false })
  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: id, decision: 'approve' }))).code, 'permission-denied', 'a deactivated doctor')
  await db.doc('Providers/doc1').update({ is_active: true })

  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: id, decision: 'maybe' }))).code, 'invalid-argument')
  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: '', decision: 'approve' }))).code, 'invalid-argument')
  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: 'a/b', decision: 'approve' }))).code, 'invalid-argument')
  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: id, decision: 'approve', note: 'x'.repeat(501) }))).code, 'invalid-argument')
  assert.equal((await failure(reviewSuggestion({ db, uid: 'doc1', suggestionId: 'missing', decision: 'approve' }))).code, 'not-found')
  assert.equal((await db.doc(`AI_Suggestions/${id}`).get()).get('review_status'), 'pending', 'none of that changed anything')
})

test('the notification words and the doctor\'s name', () => {
  assert.equal(doctorName('dr. Ana Reyes'), 'Dr. Ana Reyes')
  assert.equal(doctorName(''), 'Your doctor')
  assert.equal(reviewMessage({ language: 'English', decision: 'approve', kind: 'meal', doctor: 'Dr. A', note: '' }), 'Dr. A checked and approved your new meal suggestions.')
  assert.match(reviewMessage({ language: 'Filipino', decision: 'reject', kind: 'meal', doctor: 'Dr. A', note: 'Masyadong maalat' }), /^Hindi inaprubahan ni Dr\. A/)
})
