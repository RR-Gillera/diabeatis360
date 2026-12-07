// Demo reset for the final defense (2026-12-06). Keeps every account and login, renames the people, wipes what they
// did in the app, and writes fresh demo activity for the 14 days up to the moment it runs.
//
//   RENAMED:  patients -> "Test Patient 1, 2, ..." and doctors -> "Test Doctor 1, 2, ..." (the app shows "Dr. Test
//             Doctor 1"), numbered by sign-up date. Also the sign-in display name, a child account's guardian
//             ("Test Guardian N"), a doctor's payout account name, and family contacts ("Family Contact 1/2").
//             Emails, passwords, phone numbers, photos, health profile (diabetes type, allergies...) and
//             subscriptions are NOT changed.
//   WIPED:    the activity collections in WIPE below (readings, bookings, chats, notes, wallets, reports...), and every
//             notification except admin announcements and verification results.
//   WRITTEN:  for each patient who finished setup: 2-3 blood sugar readings a day for 14 days (none in the future), with
//             the alert notifications the app would have sent. For each patient who may book (adult, or a child with an
//             approved guardian), with a verified doctor: one completed consultation (paid, chat, doctor's notes, settled
//             into the doctor's wallet by the server's own wallet code), one confirmed upcoming, one pending request.
//   UNTOUCHED: Admins, Food_Database, Subscription_Plans, Badges, Announcements and every collection in KEEP.
//             Gamification and badges are not written: the app works them out from the readings when the patient opens it.
//
// The numbers, labels and notification texts come from the app's own files (glucose thresholds, commission, alert
// messages), so the demo data is exactly what real use would have produced. Re-running it the day before the defense
// makes the 14 days end on that day again (it wipes and rewrites; anything logged in between is lost).
//
// Safe by default, like live-cleanup.js:
//   - without --apply it only prints what it would do;
//   - with --apply it first writes a full backup to D:\diabeatis360-backups\ and stops if that fails;
//   - it refuses to run unless it is pointed at the emulators, or --live is given.
//
//   Emulators: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
//              node --import ./diabeatis360-mobile/scripts/register-ts-alias.mjs functions/scripts/demo-reset.mjs [--apply]
//   Live:      GOOGLE_APPLICATION_CREDENTIALS=<key file> node --import ./diabeatis360-mobile/scripts/register-ts-alias.mjs \
//              functions/scripts/demo-reset.mjs --live [--apply]
// (Run from the repo root. The --import line lets Node read the app's TypeScript files.)

import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { initializeApp, applicationDefault } from 'firebase-admin/app'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'

import { glucoseDirection, interpretGlucose } from '../../diabeatis360-mobile/src/constants/glucose.ts'
import { platformCommission } from '../../diabeatis360-mobile/src/constants/commission.ts'
import { doctorCriticalAlert } from '../../diabeatis360-mobile/src/features/glucose/doctor-alert.ts'
import { manilaDayKey, manilaInstant, manilaParts, manilaWallClock } from '../../diabeatis360-mobile/src/features/booking/manila-time.ts'
import { clockTime, monthNames, translate } from '../../diabeatis360-mobile/src/i18n/translate.ts'

const require = createRequire(import.meta.url)
const { writeBackup } = require('./live-cleanup.js')
const { settleBookings } = require('../lib/wallet.js')

// What people DID in the app. Emptied completely.
const WIPE = [
  'Glucose_Logs', 'Bookings', 'Booked_Slots', 'Care_Links', 'Consultation_Notes', 'Messages', 'Calls',
  'AI_Suggestions', 'AI_Suggestions_Foods', 'Nutrition_Scans', 'Gamification', 'User_Badges',
  'Wallets', 'Wallet_Transactions', 'Reports', 'Report_Replies', 'Admin_Access_Log', 'Usage_Counters', 'Family_Alerts',
]
// Accounts, settings and admin content. Kept (some fields renamed, see above).
const KEEP = [
  'Users', 'Providers', 'Admins', 'Food_Database', 'Subscription_Plans', 'Badges', 'Announcements', 'Subscriptions',
  'Profile_Photos', 'App_Pins', 'Emergency_Contacts', 'Payout_Accounts', 'Guardian_Verifications', 'Guardian_Id_Photos',
]
// Notifications is partly kept: an admin's announcement and an account's verification result are not "activity".
const KEEP_NOTIFICATION_TYPES = ['announcement', 'guardian_verification', 'doctor_verification']

const DAYS = 14
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// ---------------------------------------------------------------- who is who

const millis = (value) => (value && typeof value.toMillis === 'function' ? value.toMillis() : 0)
const bySignUp = (a, b) => millis(a.data().created_at) - millis(b.data().created_at) || a.id.localeCompare(b.id)

/** Patients and doctors, numbered by sign-up date. Admins are never included. */
async function loadPeople(db) {
  const [users, providers, admins, guardians] = await Promise.all([
    db.collection('Users').get(), db.collection('Providers').get(), db.collection('Admins').get(), db.collection('Guardian_Verifications').get(),
  ])
  const adminIds = new Set(admins.docs.map((doc) => doc.id))
  const providerById = new Map(providers.docs.map((doc) => [doc.id, doc]))
  const guardianById = new Map(guardians.docs.map((doc) => [doc.id, doc.data()]))
  const userById = new Map(users.docs.map((doc) => [doc.id, doc]))

  const doctorIds = new Set([...providerById.keys(), ...users.docs.filter((doc) => doc.data().role === 'doctor').map((doc) => doc.id)])
  const doctors = [...doctorIds].filter((id) => !adminIds.has(id))
    .map((id) => providerById.get(id) ?? userById.get(id)).sort(bySignUp)
    .map((doc, index) => {
      const provider = providerById.get(doc.id)?.data() ?? {}
      return {
        id: doc.id,
        name: `Test Doctor ${index + 1}`,
        fee: Number(provider.consultation_fee ?? 0),
        // Only doctors a patient could actually book (Find a Doctor shows verified, active doctors).
        bookable: provider.is_verified === true && provider.is_active !== false && Number(provider.consultation_fee) > 0,
      }
    })

  const patients = users.docs.filter((doc) => !doctorIds.has(doc.id) && !adminIds.has(doc.id)).sort(bySignUp)
    .map((doc, index) => {
      const data = doc.data()
      const minor = data.account_type === 'minor'
      return {
        id: doc.id,
        name: `Test Patient ${index + 1}`,
        guardianName: minor ? `Test Guardian ${index + 1}` : null,
        diabetesType: String(data.diabetes_type ?? ''),
        language: data.language_preference === 'Filipino' ? 'Filipino' : 'English',
        onboarded: data.onboarding_completed === true,
        // The same rule as createBookingRequest: a child's account books only after the guardian is approved (D16).
        canBook: !minor || guardianById.get(doc.id)?.verification_status === 'approved',
      }
    })
  return { patients, doctors }
}

// ---------------------------------------------------------------- the demo activity

/** A small seeded random generator, so every run makes the same pattern (only the dates move with the run day). */
function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const between = (random, low, high) => Math.round(low + random() * (high - low))

const NOTES = ['', '', '', 'Before breakfast', 'After a short walk', 'Had rice and adobo', 'Skipped my snack', 'Felt a bit dizzy', 'After lunch', 'Ate pancit']

/** A believable reading: mostly in range, sometimes high, rarely low. Prediabetes runs a little lower. */
function readingFor(random, context, diabetesType) {
  const pre = diabetesType === 'Prediabetes'
  const roll = random()
  if (roll < 0.05) return between(random, 60, 68) // low
  if (roll < 0.2) return context === 'after_meal' ? between(random, 185, 235) : between(random, 135, 175) // high
  if (context === 'after_meal') return pre ? between(random, 115, 145) : between(random, 130, 175)
  return pre ? between(random, 88, 105) : between(random, 95, 128)
}

/** Readings for the last 14 days in Philippine time; none later than `now`. */
function makeReadings(patient, index, now) {
  const random = seededRandom(1000 + index)
  const today = manilaParts(now)
  const readings = []
  // Patient 1 never misses a day (a 14-day streak and the streak badges); the others skip a day now and then.
  const skipChance = index === 0 ? 0 : 0.1
  for (let back = DAYS - 1; back >= 0; back -= 1) {
    if (back > 0 && random() < skipChance) continue
    const slots = [
      { context: 'before_meal', hour: 6, minute: between(random, 15, 55) },
      { context: 'after_meal', hour: 13, minute: between(random, 0, 50) },
    ]
    if (random() < 0.5) slots.push({ context: 'before_meal', hour: 18, minute: between(random, 20, 55) })
    for (const slot of slots) {
      const loggedAt = manilaInstant(today.year, today.month, today.day - back, slot.hour, slot.minute)
      if (loggedAt.getTime() > now.getTime()) continue
      let value = readingFor(random, slot.context, patient.diabetesType)
      // One critical high for Patient 1, three days ago after lunch: shows the critical alert to patient and doctor.
      if (index === 0 && back === 3 && slot.context === 'after_meal') value = 268
      readings.push({ value, context: slot.context, loggedAt, notes: NOTES[Math.floor(random() * NOTES.length)] })
    }
  }
  return readings
}

const CONCERNS = [
  'My readings after lunch have been high this week.',
  'I would like to review my diet plan.',
  'Follow-up on my last consultation.',
  'I sometimes feel dizzy in the morning.',
]
const SUMMARIES = [
  'Blood sugar mostly within target before meals. After-meal readings are higher on days with large rice servings.',
  'Readings are stable. Patient reports good adherence to the meal plan and daily walks.',
  'Occasional high readings after lunch. No signs of low blood sugar episodes reported.',
]
const ADVICE = [
  'Reduce rice to one cup per meal, add vegetables, and keep logging before breakfast and after lunch.',
  'Continue the current routine. Walk 20-30 minutes after dinner. Bring your log to the next visit.',
  'Choose brown rice or smaller servings, avoid sugary drinks, and re-check two hours after meals.',
]
const CHAT = [
  ['patient', 'Good morning, Doc. Here are my readings for this week.'],
  ['doctor', 'Good morning! I can see them. Your fasting readings look good.'],
  ['patient', 'My readings after lunch are sometimes over 180.'],
  ['doctor', 'That is usually the rice serving. Let us adjust your meals; I will write it in my notes.'],
  ['patient', 'Thank you, Doc!'],
]

/** "Dec 9, 2:00 PM" the way the app words a booking notification (Philippine time, English like all stored notices). */
function bookingWhen(instant) {
  const wall = manilaWallClock(instant)
  return `${monthNames('English')[wall.getMonth()]} ${wall.getDate()}, ${clockTime(wall)}`
}

/** A free half-hour slot for this doctor on that Philippine day, starting at `hour`. */
function freeSlot(taken, doctorId, dayOffset, hour, now) {
  const today = manilaParts(now)
  for (let step = 0; step < 16; step += 1) {
    const instant = manilaInstant(today.year, today.month, today.day + dayOffset, hour, 0 + step * 30)
    const key = `${doctorId}_${instant.getTime()}`
    if (!taken.has(key)) { taken.add(key); return instant }
  }
  throw new Error(`No free slot for doctor ${doctorId}`)
}

const bookingIdFor = (providerId, slot) => `${providerId}_${slot.toISOString().slice(0, 16).replace(/[-:T]/g, '')}`
const ts = (date) => Timestamp.fromDate(date)
const earlier = (date, now) => new Date(Math.min(date.getTime(), now.getTime()))

/** Everything to write, as [collection, id or null, data] rows, plus the completed bookings to settle afterwards. */
function buildDemo(patients, doctors, now) {
  const rows = []
  const toSettle = []
  const taken = new Set()
  const bookingById = new Map() // filled at the end; the "confirmed" notices read their queue number from it
  const queueOf = (id) => bookingById.get(id).queue_number
  const bookable = doctors.filter((doctor) => doctor.bookable)
  const notify = (userId, type, message, severity, relatedId, at, readAfterMs = 2 * DAY) => rows.push(['Notifications', null, {
    user_id: userId, notification_type: type, message, severity, is_read: now.getTime() - at.getTime() > readAfterMs,
    related_id: relatedId, scheduled_time: ts(at), sent_at: ts(at),
  }])

  patients.forEach((patient, index) => {
    if (!patient.onboarded) return
    const doctor = patient.canBook && bookable.length ? bookable[index % bookable.length] : null
    const linkedSince = [] // when this patient shared their readings with the doctor (the first booking request)

    if (doctor) {
      const fee = doctor.fee
      const base = { patient_id: patient.id, provider_id: doctor.id, fee, platform_commission: platformCommission(fee) }

      // 1) Completed 5-8 days ago, paid online, with chat and the doctor's notes.
      const doneAt = freeSlot(taken, doctor.id, -(5 + (index % 4)), 10, now)
      const doneId = bookingIdFor(doctor.id, doneAt)
      const requestedAt = new Date(doneAt.getTime() - 2 * DAY)
      const endedAt = new Date(doneAt.getTime() + 25 * MINUTE)
      // 2) Confirmed in 1-3 days; 3) pending request in 4-8 days.
      const nextAt = freeSlot(taken, doctor.id, 1 + (index % 3), 14, now)
      const nextId = bookingIdFor(doctor.id, nextAt)
      const laterAt = freeSlot(taken, doctor.id, 4 + (index % 5), 9, now)
      const laterId = bookingIdFor(doctor.id, laterAt)
      linkedSince.push(requestedAt)

      rows.push(['Bookings', doneId, {
        ...base, status: 'completed', scheduled_at: ts(doneAt), payment_status: 'paid', payment_method: 'GCash', queue_number: null,
        concern: CONCERNS[index % CONCERNS.length], created_at: ts(requestedAt),
        consultation_status: 'ended', consultation_ended_at: ts(endedAt), consultation_ended_by: 'doctor',
      }])
      CHAT.forEach(([role, message], line) => rows.push(['Messages', null, {
        booking_id: doneId, sender_id: role === 'doctor' ? doctor.id : patient.id, sender_role: role, message,
        sent_at: ts(new Date(doneAt.getTime() + (line * 4 + 1) * MINUTE)),
      }]))
      rows.push(['Consultation_Notes', doneId, {
        booking_id: doneId, patient_id: patient.id, provider_id: doctor.id,
        summary: SUMMARIES[index % SUMMARIES.length], advice: ADVICE[index % ADVICE.length],
        follow_up_at: ts(nextAt), updated_at: ts(endedAt),
      }])
      toSettle.push({ bookingId: doneId, doctorId: doctor.id, at: endedAt })

      rows.push(['Bookings', nextId, {
        ...base, status: 'confirmed', scheduled_at: ts(nextAt), payment_status: index % 2 ? 'onsite' : 'paid',
        payment_method: index % 2 ? 'Pay On-Site' : 'Maya', queue_number: null, created_at: ts(earlier(new Date(endedAt.getTime() + HOUR), now)),
        concern: 'Follow-up on my last consultation.',
      }])
      rows.push(['Bookings', laterId, {
        ...base, status: 'pending', scheduled_at: ts(laterAt), payment_status: 'unpaid', payment_method: null, queue_number: null,
        created_at: ts(new Date(now.getTime() - 3 * HOUR)), concern: CONCERNS[(index + 1) % CONCERNS.length],
      }])
      for (const [id, at] of [[doneId, doneAt], [nextId, nextAt], [laterId, laterAt]]) {
        rows.push(['Booked_Slots', `${doctor.id}_${at.getTime()}`, { provider_id: doctor.id, scheduled_at: ts(at), booking_id: id, active: true }])
      }
      rows.push(['Care_Links', `${doctor.id}_${patient.id}`, { provider_id: doctor.id, patient_id: patient.id, booking_id: laterId, updated_at: ts(new Date(now.getTime() - 3 * HOUR)) }])

      // The patient's inbox, as the app writes it (booking-service.ts updateBookingStatus, consultation-service.ts).
      // The text quotes the queue number, which is known only at the end, so it is filled in there.
      const confirmed = (id, at) => () => `${doctor.name} confirmed your consultation on ${bookingWhen(at)}. You are number ${queueOf(id)} in the queue for that day.`
      notify(patient.id, 'booking_update', confirmed(doneId, doneAt), 'info', doneId, new Date(requestedAt.getTime() + 2 * HOUR))
      notify(patient.id, 'booking_update', `${doctor.name} ended the consultation.`, 'info', doneId, endedAt)
      const confirmedAt = earlier(new Date(endedAt.getTime() + 3 * HOUR), now)
      notify(patient.id, 'booking_update', confirmed(nextId, nextAt), 'info', nextId, confirmedAt)
    }

    // Readings, and the alert the app sends for each one out of range (glucose-service.ts addGlucoseLog).
    for (const reading of makeReadings(patient, index, now)) {
      const interpretation = interpretGlucose(reading.value, reading.context, patient.diabetesType)
      const savedAt = earlier(new Date(reading.loggedAt.getTime() + MINUTE), now)
      rows.push(['Glucose_Logs', null, {
        patient_id: patient.id, reading_mgdl: reading.value, context: reading.context, notes: reading.notes,
        logged_at: ts(reading.loggedAt), interpretation, created_at: ts(savedAt),
      }])
      if (interpretation === 'normal') continue
      const key = interpretation === 'critical'
        ? (glucoseDirection(reading.value, reading.context) === 'low' ? 'alert.criticalLow' : 'alert.criticalHigh')
        : (interpretation === 'low' ? 'alert.low' : 'alert.high')
      notify(patient.id, 'glucose_alert', translate(patient.language, key, { value: reading.value }), interpretation === 'critical' ? 'critical' : 'warning', '', savedAt)
      // A critical reading also tells the doctors the patient shares readings with (D28).
      if (interpretation === 'critical' && doctor && linkedSince.some((since) => since <= reading.loggedAt)) {
        notify(doctor.id, 'glucose_alert', doctorCriticalAlert(patient.name, reading.value, reading.context, reading.loggedAt), 'critical', patient.id, savedAt)
      }
    }
  })

  // Queue numbers: confirmed and completed bookings of one doctor on one Philippine day, in time order (booking-service.ts).
  const queues = new Map()
  for (const [collection, id, data] of rows) {
    if (collection !== 'Bookings') continue
    bookingById.set(id, data)
    if (data.status === 'pending') continue
    const key = `${data.provider_id}_${manilaDayKey(data.scheduled_at.toDate())}`
    queues.set(key, [...(queues.get(key) ?? []), data])
  }
  for (const day of queues.values()) day.sort((a, b) => a.scheduled_at.toMillis() - b.scheduled_at.toMillis()).forEach((data, position) => { data.queue_number = position + 1 })
  for (const [collection, , data] of rows) if (collection === 'Notifications' && typeof data.message === 'function') data.message = data.message()

  return { rows, toSettle }
}

// ---------------------------------------------------------------- plan, print, apply

async function plan(db) {
  const collections = (await db.listCollections()).map((collection) => collection.id)
  const counts = {}
  for (const name of collections) counts[name] = (await db.collection(name).count().get()).data().count
  const notifications = collections.includes('Notifications') ? await db.collection('Notifications').get() : { docs: [] }
  const notificationsToDelete = notifications.docs.filter((doc) => !KEEP_NOTIFICATION_TYPES.includes(doc.data().notification_type))
  return {
    counts,
    wipe: collections.filter((name) => WIPE.includes(name)),
    unknown: collections.filter((name) => !WIPE.includes(name) && !KEEP.includes(name) && name !== 'Notifications'),
    notificationsToDelete,
    ...(await loadPeople(db)),
  }
}

function printPlan(p, demo) {
  console.log('WILL DELETE (documents):')
  for (const name of p.wipe) console.log(`  ${name.padEnd(24)} ${p.counts[name]}`)
  console.log(`  ${'Notifications'.padEnd(24)} ${p.notificationsToDelete.length} (keeps ${(p.counts.Notifications ?? 0) - p.notificationsToDelete.length}: ${KEEP_NOTIFICATION_TYPES.join(', ')})`)
  console.log(`WILL RENAME: ${p.patients.length} patients, ${p.doctors.length} doctors (account ids only; names are not printed)`)
  for (const person of [...p.patients, ...p.doctors]) console.log(`  ${person.id} -> ${person.name}`)
  const count = (collection) => demo.rows.filter(([name]) => name === collection).length
  console.log('WILL WRITE:')
  console.log(`  Glucose_Logs ${count('Glucose_Logs')}, Bookings ${count('Bookings')}, Messages ${count('Messages')}, Consultation_Notes ${count('Consultation_Notes')}, Notifications ${count('Notifications')}`)
  console.log(`  bookable doctors: ${p.doctors.filter((doctor) => doctor.bookable).length}; patients with readings: ${p.patients.filter((patient) => patient.onboarded).length}`)
  if (!p.doctors.some((doctor) => doctor.bookable)) console.log('  NOTE: no verified doctor with a fee, so no bookings will be made.')
  if (p.unknown.length) console.log(`NOT TOUCHED (not in either list, check by hand): ${p.unknown.join(', ')}`)
}

async function rename(db, auth, p) {
  const writer = db.bulkWriter()
  const setIfExists = async (ref, fields) => { if ((await ref.get()).exists) writer.set(ref, fields, { merge: true }) }
  for (const patient of p.patients) {
    writer.set(db.doc(`Users/${patient.id}`), { full_name: patient.name, ...(patient.guardianName ? { guardian_full_name: patient.guardianName } : {}) }, { merge: true })
    if (patient.guardianName) await setIfExists(db.doc(`Guardian_Verifications/${patient.id}`), { guardian_full_name: patient.guardianName })
    const contacts = await db.doc(`Emergency_Contacts/${patient.id}`).get()
    if (contacts.exists && Array.isArray(contacts.data().contacts)) {
      writer.set(contacts.ref, { contacts: contacts.data().contacts.map((contact, n) => ({ ...contact, name: `Family Contact ${n + 1}` })) }, { merge: true })
    }
  }
  for (const doctor of p.doctors) {
    await setIfExists(db.doc(`Users/${doctor.id}`), { full_name: doctor.name })
    // The wallet is emptied below, so nothing is owed: the doctor shows in Find a Doctor again.
    await setIfExists(db.doc(`Providers/${doctor.id}`), { full_name: doctor.name, wallet_blocked: false })
    await setIfExists(db.doc(`Payout_Accounts/${doctor.id}`), { account_name: doctor.name })
  }
  await writer.close()
  for (const person of [...p.patients, ...p.doctors]) {
    try { await auth.updateUser(person.id, { displayName: person.name }) } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error
    }
  }
}

async function apply(db, auth, p, demo) {
  for (const name of p.wipe) await db.recursiveDelete(db.collection(name)) // recursive: readings carry an Edits history
  const deleter = db.bulkWriter()
  for (const doc of p.notificationsToDelete) deleter.delete(doc.ref)
  await deleter.close()

  await rename(db, auth, p)

  const writer = db.bulkWriter()
  for (const [collection, id, data] of demo.rows) writer.set(id ? db.doc(`${collection}/${id}`) : db.collection(collection).doc(), data)
  await writer.close()

  // Settle the completed consultations with the server's own wallet code, then date each entry to when it happened.
  for (const doctorId of new Set(demo.toSettle.map((item) => item.doctorId))) await settleBookings({ db, uid: doctorId })
  for (const { bookingId, at } of demo.toSettle) {
    for (const suffix of ['earning', 'commission']) {
      const ref = db.doc(`Wallet_Transactions/${bookingId}_${suffix}`)
      if ((await ref.get()).exists) await ref.update({ created_at: ts(at) })
    }
  }
}

async function main() {
  const doApply = process.argv.includes('--apply')
  const live = process.argv.includes('--live')
  const emulator = process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST
  if (!emulator && !live) { console.error('Refusing to run: set FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST for the emulators, or pass --live.'); process.exit(1) }
  if (emulator && live) { console.error('Both the emulators and --live are set; pick one.'); process.exit(1) }

  // Every demo date is counted from this computer's clock, and Google refuses sign-in when it is off, so check it first
  // against Google's own time (found 14 hours slow on 2026-12-06).
  const now = new Date()
  try {
    const serverTime = new Date((await fetch('https://www.google.com', { method: 'HEAD' })).headers.get('date'))
    if (Math.abs(serverTime.getTime() - now.getTime()) > 5 * MINUTE) {
      console.error(`Refusing to run: this computer's clock says ${now.toISOString()}, but the real time is ${serverTime.toISOString()}. Turn on "Set time automatically" in Windows and press "Sync now".`)
      process.exit(1)
    }
  } catch {
    if (live) { console.error('Refusing to run: could not check the clock (no internet?).'); process.exit(1) }
  }

  initializeApp(live ? { credential: applicationDefault() } : { projectId: process.env.GCLOUD_PROJECT || 'demo-diabeatis360' })
  const db = getFirestore()
  const auth = getAuth()

  console.log(`${live ? 'LIVE PROJECT' : `EMULATORS (${process.env.FIRESTORE_EMULATOR_HOST})`}, demo days ${manilaDayKey(new Date(now.getTime() - (DAYS - 1) * DAY))} to ${manilaDayKey(now)} (Philippine time)`)
  const p = await plan(db)
  const demo = buildDemo(p.patients, p.doctors, now)
  printPlan(p, demo)
  if (!doApply) { console.log('Dry run: nothing changed. Add --apply to do it.'); return }

  // An emulator run keeps its backup out of the real backups folder.
  const file = await writeBackup(db, auth, ...(live ? [] : [path.join(os.tmpdir(), 'diabeatis360-emulator-backups')]))
  console.log(`Backup written: ${file}`)
  await apply(db, auth, p, demo)
  console.log('Done.')
}

main().catch((error) => { console.error(error); process.exit(1) })
