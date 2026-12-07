// Behavioural tests for ../firestore.rules, run against the Firestore emulator.
// Run from the repo root with:  npm install  (once)  then  npm run test:rules
// (needs Java for the emulator; it starts and stops the Firestore emulator itself and never touches the real project).
// Each test is allow(name, request) or deny(name, request); the run ends with "RULES TESTS: N passed, M failed".
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, addDoc, collection, getDocs, query, where, serverTimestamp, Timestamp, writeBatch, deleteDoc } = require('firebase/firestore');

let passed = 0;
const failures = [];
async function check(name, promise, expectOk) {
  try {
    await (expectOk ? assertSucceeds(promise) : assertFails(promise));
    passed += 1;
  } catch (error) {
    failures.push(`${expectOk ? 'SHOULD ALLOW' : 'SHOULD DENY '} ${name}`);
  }
}
const allow = (name, promise) => check(name, promise, true);
const deny = (name, promise) => check(name, promise, false);

// A change to a reading together with its edit record, in one write (D44), the way the app does it. A test can make one
// part dishonest: `record` / `log` change fields of the record or the reading, `recordId` files the record under another
// number, and skipLog / skipRecord leave a part out.
const editReading = (db, logId, number, before, after, { record = {}, log = {}, recordId, skipLog = false, skipRecord = false } = {}) => {
  const batch = writeBatch(db);
  if (!skipLog) batch.update(doc(db, `Glucose_Logs/${logId}`), { ...after, edit_count: number, ...log });
  if (!skipRecord) {
    batch.set(doc(db, `Glucose_Logs/${logId}/Edits/${recordId ?? number}`), {
      previous_reading_mgdl: before.reading_mgdl, previous_context: before.context, previous_notes: before.notes,
      ...after, edited_at: serverTimestamp(), ...record,
    });
  }
  return batch.commit();
};

// The two times the app writes with every new reading (QA DOC-012, DECISIONS D46): when it was taken (the phone's clock)
// and when it was saved (the server's clock). Tests that are about something else send them too, so they keep testing
// what they say.
const readingTimes = () => ({ logged_at: Timestamp.now(), created_at: serverTimestamp() });
const without = (data, key) => Object.fromEntries(Object.entries(data).filter(([name]) => name !== key));

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-diabeatis360',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8'), host: '127.0.0.1', port: Number(process.env.FIRESTORE_EMULATOR_HOST.split(':')[1]) },
  });

  // ---- booking helpers (D22: a booking, the time slot it holds and the patient's share with the doctor)
  // Each booking below gets its own time, because each one holds its own slot (Booked_Slots/<doctor>_<epoch ms>).
  // Bookings must be in the future (D26), so test slots start 30 days from now, on the hour, instead of a fixed date.
  const SLOT_START = Math.ceil((Date.now() + 30 * 24 * 60 * 60 * 1000) / 3600000) * 3600000;
  const slotTime = (n) => Timestamp.fromMillis(SLOT_START + n * 30 * 60 * 1000);
  const slotIdOf = (provider, when) => `${provider}_${when.toMillis()}`;
  const isLive = (status) => ['pending', 'confirmed', 'completed'].includes(status);
  // A booking as it looks in the database after the app wrote it, written with the rules OFF (test data only).
  const seedBooking = async (db, id, data, n) => {
    const when = slotTime(n);
    await setDoc(doc(db, 'Bookings', id), { scheduled_at: when, ...data });
    await setDoc(doc(db, 'Booked_Slots', slotIdOf(data.provider_id, when)), { provider_id: data.provider_id, scheduled_at: when, booking_id: id, active: isLive(data.status) });
    if (isLive(data.status)) {
      await setDoc(doc(db, 'Care_Links', `${data.provider_id}_${data.patient_id}`), { provider_id: data.provider_id, patient_id: data.patient_id, booking_id: id, updated_at: Timestamp.now() });
    }
  };
  // What the app does when a patient requests a booking: the booking, the slot it takes and the share with the doctor in ONE
  // write. A test can leave a part out (skip), change a part (booking / slot / link: an object to merge, or a function that
  // receives the normal data and returns what to write) or give a part a different document id (slotId / linkId).
  const book = (db, id, { patient = 'p1', provider = 'd1', n = 100, booking = {}, slot = {}, link = {}, skip = [], slotId, linkId } = {}) => {
    const when = slotTime(n);
    const shape = (base, change) => (typeof change === 'function' ? change(base) : { ...base, ...change });
    const batch = writeBatch(db);
    batch.set(doc(db, 'Bookings', id), shape({ patient_id: patient, provider_id: provider, status: 'pending', payment_status: 'unpaid', fee: 500, platform_commission: 75, scheduled_at: when }, booking));
    if (!skip.includes('slot')) batch.set(doc(db, 'Booked_Slots', slotId ?? slotIdOf(provider, when)), shape({ provider_id: provider, scheduled_at: when, booking_id: id, active: true }, slot));
    if (!skip.includes('link')) batch.set(doc(db, 'Care_Links', linkId ?? `${provider}_${patient}`), shape({ provider_id: provider, patient_id: patient, booking_id: id, updated_at: serverTimestamp() }, link));
    return batch.commit();
  };
  // What the doctor's app does on a decline: the booking, its slot and (when the patient has no other live booking with this
  // doctor) the share, in ONE write.
  const decline = (db, id, { provider = 'd1', patient = 'p1', n, dropLink = false, skip = [] } = {}) => {
    const batch = writeBatch(db);
    batch.update(doc(db, 'Bookings', id), { status: 'declined', queue_number: null });
    if (!skip.includes('slot')) batch.update(doc(db, 'Booked_Slots', slotIdOf(provider, slotTime(n))), { active: false });
    if (dropLink) batch.delete(doc(db, 'Care_Links', `${provider}_${patient}`));
    return batch.commit();
  };
  const note = (bookingId, patient, provider, over = {}) => ({ booking_id: bookingId, patient_id: patient, provider_id: provider, summary: 'Advised low-carb dinners.', updated_at: serverTimestamp(), ...over });

  // ---- seed data with rules disabled
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'Users/p1'), { full_name: 'Pat One', role: 'patient', is_active: true });
    await setDoc(doc(db, 'Users/p2'), { full_name: 'Pat Two', role: 'patient', is_active: true });
    await setDoc(doc(db, 'Users/p9'), { full_name: 'Pat Nine', role: 'patient', is_active: true });
    await setDoc(doc(db, 'Providers/d1'), { full_name: 'Dr One', is_verified: true, is_active: true, consultation_fee: 500 });
    await setDoc(doc(db, 'Providers/d5'), { full_name: 'Dr Five', is_verified: false, consultation_fee: 300 });
    await setDoc(doc(db, 'Providers/d2'), { full_name: 'Dr Two', is_verified: false, consultation_fee: 300 });
    await setDoc(doc(db, 'Admins/a1'), { full_name: 'Admin', role: 'super_admin' });
    // D16: pediatric accounts. pMinorPending has no Guardian_Verifications doc yet; pMinorApproved and
    // pMinorRejected each start with one already reviewed.
    await setDoc(doc(db, 'Users/pMinorPending'), { full_name: 'Minor Pending', role: 'patient', is_active: true, account_type: 'minor' });
    await setDoc(doc(db, 'Users/pMinorApproved'), { full_name: 'Minor Approved', role: 'patient', is_active: true, account_type: 'minor' });
    await setDoc(doc(db, 'Guardian_Verifications/pMinorApproved'), { user_id: 'pMinorApproved', guardian_full_name: 'Maria Guardian', relationship_to_minor: 'parent', verification_status: 'approved', reviewed_by: 'a1' });
    await setDoc(doc(db, 'Users/pMinorRejected'), { full_name: 'Minor Rejected', role: 'patient', is_active: true, account_type: 'minor' });
    await setDoc(doc(db, 'Guardian_Verifications/pMinorRejected'), { user_id: 'pMinorRejected', guardian_full_name: 'Old Name', relationship_to_minor: 'parent', verification_status: 'rejected', rejection_reason: 'Blurry photo' });
    // D64: a child's account whose guardian was sent and is still waiting for the admin.
    await setDoc(doc(db, 'Users/pMinorWaiting'), { full_name: 'Minor Waiting', role: 'patient', is_active: true, account_type: 'minor' });
    await setDoc(doc(db, 'Guardian_Verifications/pMinorWaiting'), { user_id: 'pMinorWaiting', guardian_full_name: 'Ana Guardian', relationship_to_minor: 'parent', verification_status: 'pending' });
    // D64: a child's account that finished setup before D64 while still pending; it keeps working.
    await setDoc(doc(db, 'Users/pMinorOldDone'), { full_name: 'Minor Old', role: 'patient', is_active: true, account_type: 'minor', onboarding_completed: true });
    await setDoc(doc(db, 'Guardian_Verifications/pMinorOldDone'), { user_id: 'pMinorOldDone', guardian_full_name: 'Ben Guardian', relationship_to_minor: 'parent', verification_status: 'pending' });
    await setDoc(doc(db, 'Glucose_Logs/g1'), { patient_id: 'p1', reading_mgdl: 110, context: 'before_meal' });
    // D25: a profile saved by an older app version, with the old condition label and no allergies.
    await setDoc(doc(db, 'Users/pLegacy'), { full_name: 'Legacy', role: 'patient', is_active: true, diabetes_type: 'Pre-Diabetic', allergies: '', dietary_preference: 'No Pork' });
    await setDoc(doc(db, 'Glucose_Logs/g9'), { patient_id: 'p9', reading_mgdl: 99, context: 'before_meal' });
    // Each booking holds its own time slot and, while live, the patient's share with the doctor (D22).
    await seedBooking(db, 'bPending', { patient_id: 'p1', provider_id: 'd1', status: 'pending', payment_status: 'unpaid', fee: 500 }, 1);
    await seedBooking(db, 'bPendingB', { patient_id: 'p1', provider_id: 'd1', status: 'pending', payment_status: 'unpaid', fee: 500 }, 2);
    await seedBooking(db, 'bConfirmed', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'unpaid', fee: 500 }, 3);
    await seedBooking(db, 'bConfirmed2', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'paid', fee: 500 }, 4);
    await seedBooking(db, 'bDone', { patient_id: 'p1', provider_id: 'd1', status: 'completed', consultation_status: 'ended', fee: 500 }, 5);
    await setDoc(doc(db, 'Messages/m1'), { booking_id: 'bConfirmed', sender_id: 'p1', sender_role: 'patient', message: 'hi' });
    await setDoc(doc(db, 'Notifications/n1'), { user_id: 'p1', message: 'x', is_read: false });
    await setDoc(doc(db, 'Subscriptions/s1'), { user_id: 'p1', plan_id: 'x', status: 'active' });
    // Plans for the subscription rules (D20): two paid plans, the Free plan (price 0) and a paid plan with no length.
    await setDoc(doc(db, 'Subscription_Plans/planMonthly'), { plan_name: 'Premium Monthly', price: 99, duration_days: 30 });
    await setDoc(doc(db, 'Subscription_Plans/planAnnual'), { plan_name: 'Premium Annual', price: 899, duration_days: 365 });
    await setDoc(doc(db, 'Subscription_Plans/planFree'), { plan_name: 'Free', price: 0, duration_days: 0 });
    await setDoc(doc(db, 'Subscription_Plans/planNoLength'), { plan_name: 'Broken', price: 50 });
  });

  // Every identity below is someone who has CONFIRMED their email address: the email_verified claim in the signed sign-in
  // token (DECISIONS.md D21), which a person cannot fake. A test that wants an unconfirmed person says so with a claim.
  const signedIn = (uid, claims = {}) => env.authenticatedContext(uid, { email_verified: true, ...claims });
  const p1 = signedIn('p1').firestore();
  const p2 = signedIn('p2').firestore();
  const d1 = signedIn('d1').firestore(); // verified doctor
  const d2 = signedIn('d2').firestore(); // unverified doctor
  const a1 = signedIn('a1').firestore(); // admin
  const d5 = signedIn('d5').firestore(); // never-verified doctor
  const anon = env.unauthenticatedContext().firestore();
  const pMinorPending = signedIn('pMinorPending').firestore();
  const pMinorApproved = signedIn('pMinorApproved').firestore();
  const pMinorRejected = signedIn('pMinorRejected').firestore();

  // ---- Users
  await allow('p1 reads own Users doc', getDoc(doc(p1, 'Users/p1')));
  await deny('p2 reads p1 Users doc', getDoc(doc(p2, 'Users/p1')));
  await allow('verified doctor reads patient Users doc', getDoc(doc(d1, 'Users/p1')));
  await deny('UNverified doctor reads patient Users doc', getDoc(doc(d2, 'Users/p1')));
  await allow('admin reads Users doc', getDoc(doc(a1, 'Users/p1')));
  await deny('anonymous reads Users doc', getDoc(doc(anon, 'Users/p1')));
  await allow('p1 edits own profile', updateDoc(doc(p1, 'Users/p1'), { diabetes_type: 'Type 2' }));
  await deny('p1 deactivates self (is_active)', updateDoc(doc(p1, 'Users/p1'), { is_active: false }));
  await allow('admin sets is_active', updateDoc(doc(a1, 'Users/p1'), { is_active: false }));
  await deny('p2 edits p1 profile', updateDoc(doc(p2, 'Users/p1'), { full_name: 'hacked' }));
  await allow('p1 creates own new Users doc', setDoc(doc(signedIn('p3').firestore(), 'Users/p3'), { full_name: 'New', role: 'patient' }));
  await deny('p1 creates Users doc for someone else', setDoc(doc(p1, 'Users/p9'), { full_name: 'x' }));
  await deny('delete Users doc', require('firebase/firestore').deleteDoc(doc(p1, 'Users/p1')));

  // ---- Users.account_type (D16)
  await allow('new patient creates a Users doc with account_type self', setDoc(doc(signedIn('pSelfNew').firestore(), 'Users/pSelfNew'), { full_name: 'Self New', role: 'patient', is_active: true, account_type: 'self' }));
  await deny('a Users doc cannot be created with an invalid account_type', setDoc(doc(signedIn('pBadType').firestore(), 'Users/pBadType'), { full_name: 'Bad', role: 'patient', is_active: true, account_type: 'adult' }));
  await allow('account_type can be set once after the account already exists (the account-for screen)', updateDoc(doc(p1, 'Users/p1'), { account_type: 'self' }));
  await deny('account_type cannot be changed once it is set', updateDoc(doc(p1, 'Users/p1'), { account_type: 'minor' }));
  await deny('a minor cannot relabel themselves self to dodge guardian approval', updateDoc(doc(pMinorPending, 'Users/pMinorPending'), { account_type: 'self' }));

  // ---- D64: a child's account finishes setup only after its guardian is approved
  const finishSetup = (db, uid) => setDoc(doc(db, `Users/${uid}`), { onboarding_completed: true, role: 'patient' }, { merge: true });
  await deny('D64: a child account with no guardian sent cannot finish setup', finishSetup(pMinorPending, 'pMinorPending'));
  await deny('D64: a child account waiting for approval cannot finish setup', finishSetup(signedIn('pMinorWaiting').firestore(), 'pMinorWaiting'));
  await deny('D64: a child account whose guardian was rejected cannot finish setup', finishSetup(pMinorRejected, 'pMinorRejected'));
  await deny('D64: a new child Users doc cannot be created already finished', setDoc(doc(signedIn('pMinorFresh').firestore(), 'Users/pMinorFresh'), { full_name: 'Fresh', role: 'patient', is_active: true, account_type: 'minor', onboarding_completed: true }));
  await allow('D64: a child account still saves setup answers while waiting', updateDoc(doc(signedIn('pMinorWaiting').firestore(), 'Users/pMinorWaiting'), { language_preference: 'English' }));
  await allow('D64: a child account finishes setup once its guardian is approved', finishSetup(pMinorApproved, 'pMinorApproved'));
  await allow('D64: an account "for me" finishes setup with no guardian', finishSetup(signedIn('pSelfNew').firestore(), 'pSelfNew'));
  await allow('D64: a child account that finished before D64 keeps saving its profile', setDoc(doc(signedIn('pMinorOldDone').firestore(), 'Users/pMinorOldDone'), { onboarding_completed: true, language_preference: 'English' }, { merge: true }));

  // ---- Providers
  await allow('patient reads provider directory', getDocs(collection(p1, 'Providers')));
  await deny('anonymous reads provider directory', getDocs(collection(anon, 'Providers')));
  await allow('d2 edits own city', updateDoc(doc(d2, 'Providers/d2'), { city: 'Cebu' }));
  await deny('d2 self-verifies', updateDoc(doc(d2, 'Providers/d2'), { is_verified: true }));
  await deny('d2 sets verified_by', updateDoc(doc(d2, 'Providers/d2'), { verified_by: 'd2' }));
  await allow('admin verifies doctor', updateDoc(doc(a1, 'Providers/d2'), { is_verified: true, verified_by: 'a1' }));
  await allow('doctor creates own Providers doc unverified', setDoc(doc(signedIn('d3').firestore(), 'Providers/d3'), { full_name: 'New Dr', is_verified: false }));
  await deny('doctor creates own Providers doc pre-verified', setDoc(doc(signedIn('d4').firestore(), 'Providers/d4'), { full_name: 'Sneaky', is_verified: true }));
  // ---- admin Figma pass: Providers reject-with-reason, created_by_admin one-shot (UT-A006)
  await allow('admin rejects with a reason and records the reviewer', updateDoc(doc(a1, 'Providers/d5'), { rejection_reason: 'License photo unreadable', reviewed_by: 'a1', reviewed_at: serverTimestamp() }));
  await deny('doctor sets reviewed_by on themself', updateDoc(doc(signedIn('d5').firestore(), 'Providers/d5'), { reviewed_by: 'd5' }));
  await allow('doctor clears their own rejection_reason on resubmit', updateDoc(doc(signedIn('d5').firestore(), 'Providers/d5'), { rejection_reason: '' }));
  await allow('admin sets created_by_admin the first time', updateDoc(doc(a1, 'Providers/d2'), { created_by_admin: 'a1' }));
  await deny('admin changes created_by_admin a second time', updateDoc(doc(a1, 'Providers/d2'), { created_by_admin: 'someone-else' }));
  await deny('doctor sets their own created_by_admin', updateDoc(doc(signedIn('d2').firestore(), 'Providers/d2'), { created_by_admin: 'd2' }));
  // ---- Providers audit trail hardening: a self-created doc cannot carry ANY admin/review field, and the admin
  // fields must name the admin who wrote them (so created_by_admin proves WHICH admin account did it).
  const asDoctor = (uid) => signedIn(uid).firestore();
  await deny('doctor self-creates with is_verified true', setDoc(doc(asDoctor('d11'), 'Providers/d11'), { full_name: 'Sneaky', is_verified: true }));
  await deny('doctor self-creates with is_verified as the string "true"', setDoc(doc(asDoctor('d12'), 'Providers/d12'), { full_name: 'Sneaky', is_verified: 'true' }));
  await deny('doctor self-creates already deactivated', setDoc(doc(asDoctor('d13'), 'Providers/d13'), { full_name: 'X', is_verified: false, is_active: false }));
  await deny('doctor self-creates with a forged created_by_admin', setDoc(doc(asDoctor('d14'), 'Providers/d14'), { full_name: 'Forger', is_verified: false, created_by_admin: 'a1' }));
  await deny('doctor self-creates with a forged reviewed_by', setDoc(doc(asDoctor('d15'), 'Providers/d15'), { full_name: 'Forger', is_verified: false, reviewed_by: 'a1' }));
  await deny('doctor self-creates with a forged reviewed_at', setDoc(doc(asDoctor('d16'), 'Providers/d16'), { full_name: 'Forger', is_verified: false, reviewed_at: serverTimestamp() }));
  await deny('doctor creates a Providers doc under someone else\'s uid', setDoc(doc(asDoctor('d17'), 'Providers/d18'), { full_name: 'X', is_verified: false }));
  await allow('Add Provider flow: doctor-side create (unverified), then admin promotes with their own uid', setDoc(doc(asDoctor('d19'), 'Providers/d19'), { full_name: 'Added', is_verified: false, is_active: true }));
  await allow('admin promotes the new doctor recording themself as verifier, reviewer and creator', updateDoc(doc(a1, 'Providers/d19'), { is_verified: true, verified_by: 'a1', created_by_admin: 'a1' }));
  await deny('admin records ANOTHER admin as created_by_admin', updateDoc(doc(a1, 'Providers/d1'), { created_by_admin: 'a-someone-else' }));
  await deny('admin records ANOTHER admin as reviewed_by', updateDoc(doc(a1, 'Providers/d1'), { reviewed_by: 'a-someone-else' }));
  await deny('admin records ANOTHER admin as verified_by', updateDoc(doc(a1, 'Providers/d1'), { verified_by: 'a-someone-else' }));
  await deny('admin verifies a doctor but names someone else as verified_by', updateDoc(doc(a1, 'Providers/d5'), { is_verified: true, verified_by: 'a-someone-else' }));
  // ---- D55 part 1: the credentials after a doctor's name ("MD, FPCP"). Patients see `credentials`; only an admin fills
  // it, and only with exactly what the doctor asked for in `credentials_requested`. The steps below run in order on dc1.
  const dc1 = doc(asDoctor('dc1'), 'Providers/dc1');
  const dc1AsAdmin = doc(a1, 'Providers/dc1');
  await allow('doctor creates their profile asking for credentials', setDoc(dc1, { full_name: 'Cred Doc', is_verified: false, credentials_requested: 'MD, FPCP' }));
  await deny('doctor creates their profile with credentials already approved', setDoc(doc(asDoctor('dc2'), 'Providers/dc2'), { full_name: 'Sneaky', is_verified: false, credentials: 'MD' }));
  await deny('doctor creates their profile with a credentials rejection reason', setDoc(doc(asDoctor('dc3'), 'Providers/dc3'), { full_name: 'Sneaky', is_verified: false, credentials_rejection_reason: 'x' }));
  await deny('doctor approves their own credentials', updateDoc(dc1, { credentials: 'MD, FPCP' }));
  await deny('doctor asks for credentials with symbols outside letters . , ( ) -', updateDoc(dc1, { credentials_requested: 'MD; FPCP' }));
  await deny('doctor asks for credentials with digits', updateDoc(dc1, { credentials_requested: 'MD 2020' }));
  await deny('doctor asks for credentials longer than 60 characters', updateDoc(dc1, { credentials_requested: 'M'.repeat(61) }));
  await deny('doctor asks for credentials starting with a comma', updateDoc(dc1, { credentials_requested: ', MD' }));
  await deny('doctor asks for credentials that are not text', updateDoc(dc1, { credentials_requested: 42 }));
  await allow('doctor asks for credentials written with periods and brackets', updateDoc(dc1, { credentials_requested: 'M.D., Ph.D. (Hon)' }));
  await allow('doctor changes the request', updateDoc(dc1, { credentials_requested: 'MD, FPCP, FPSEDM' }));
  await deny('a patient writes a doctor\'s credentials', updateDoc(doc(p1, 'Providers/dc1'), { credentials: 'MD' }));
  await deny('admin approves something other than the request', updateDoc(dc1AsAdmin, { credentials: 'MD, PhD', credentials_requested: '' }));
  await deny('admin puts words in the doctor\'s request', updateDoc(dc1AsAdmin, { credentials_requested: 'MD' }));
  await deny('admin rejects with a reason longer than 500 characters', updateDoc(dc1AsAdmin, { credentials_rejection_reason: 'x'.repeat(501) }));
  await allow('admin rejects the request with a reason (the request stays for the doctor to see)', updateDoc(dc1AsAdmin, { credentials_rejection_reason: 'FPSEDM not found in the society directory' }));
  await deny('doctor writes their own credentials rejection reason', updateDoc(dc1, { credentials_rejection_reason: 'all fine' }));
  await allow('doctor asks again and clears the reason', updateDoc(dc1, { credentials_requested: 'MD, FPCP', credentials_rejection_reason: '' }));
  await allow('admin approves exactly the request and clears it', updateDoc(dc1AsAdmin, { credentials: 'MD, FPCP', credentials_requested: '', credentials_rejection_reason: '' }));
  await deny('doctor changes their approved credentials directly', updateDoc(dc1, { credentials: 'MD, FPCP, PhD' }));
  await allow('admin removes credentials that turn out to be false', updateDoc(dc1AsAdmin, { credentials: '' }));
  await allow('doctor asks for credentials once more', updateDoc(dc1, { credentials_requested: 'MD' }));
  await allow('admin approves it', updateDoc(dc1AsAdmin, { credentials: 'MD', credentials_requested: '' }));
  await allow('doctor removes their own approved credentials', updateDoc(dc1, { credentials: '' }));
  // ---- Routing / role (mobile decides patient vs doctor from Users.role ONLY — auth-context.tsx). These tests pin
  // what a Providers doc does and does not give a patient, so a future change is deliberate, not accidental.
  await allow('a patient may create their own UNVERIFIED Providers doc (it does not change their routing: Users.role does)', setDoc(doc(asDoctor('p9'), 'Providers/p9'), { full_name: 'Pat Nine', is_verified: false }));
  await deny('an unverified Providers doc does not let that patient read another patient\'s profile', getDoc(doc(asDoctor('p9'), 'Users/p1')));
  await allow('a user can set their own Users.role to doctor (role is chosen at signup; the doctor onboarding does exactly this)', updateDoc(doc(asDoctor('p9'), 'Users/p9'), { role: 'doctor' }));
  await deny('...but role doctor alone still does not unlock other patients\' profiles (needs an admin-verified Providers doc)', getDoc(doc(asDoctor('p9'), 'Users/p1')));
  // ---- admin Figma pass: Food_Database CRUD validation (UT-A008-UT-A010)
  const newFood = (over = {}) => ({ food_name: 'Rice', glycemic_index: 73, category: 'Grains', calories: 130, status: 'active', added_by_admin_id: 'a1', ...over });
  await allow('admin adds a valid food', setDoc(doc(a1, 'Food_Database/riceCup'), newFood()));
  await deny('patient adds a food', setDoc(doc(p1, 'Food_Database/hack'), newFood()));
  await deny('admin adds a food with GI over 100', setDoc(doc(a1, 'Food_Database/badGi'), newFood({ glycemic_index: 140 })));
  await deny('admin adds a food with negative calories', setDoc(doc(a1, 'Food_Database/badCal'), newFood({ calories: -5 })));
  await deny('admin adds a food with a bad status', setDoc(doc(a1, 'Food_Database/badStatus'), newFood({ status: 'deleted' })));
  await allow('admin hides a food', updateDoc(doc(a1, 'Food_Database/riceCup'), { status: 'hidden' }));
  await allow('admin deletes a food', require('firebase/firestore').deleteDoc(doc(a1, 'Food_Database/riceCup')));
  await allow('signed-in patient reads the food list', getDoc(doc(p1, 'Food_Database/riceCup')));
  // ---- admin Figma pass: Announcements history/drafts (Settings page)
  const newAnnouncement = (over = {}) => ({ title: 'New feature', message: 'Check out meal suggestions.', audience: 'all', status: 'draft', created_by: 'a1', ...over });
  await allow('admin creates a draft announcement', setDoc(doc(a1, 'Announcements/ann1'), newAnnouncement()));
  await deny('patient creates an announcement', setDoc(doc(p1, 'Announcements/hack'), newAnnouncement({ created_by: 'p1' })));
  await deny('admin creates an announcement for someone else', setDoc(doc(a1, 'Announcements/ann2'), newAnnouncement({ created_by: 'd1' })));
  await deny('admin creates an announcement with a bad audience', setDoc(doc(a1, 'Announcements/ann3'), newAnnouncement({ audience: 'everyone' })));
  await allow('admin saves a long announcement (10,000 characters)', setDoc(doc(a1, 'Announcements/annLong'), newAnnouncement({ message: 'x'.repeat(10000) })));
  await deny('admin saves an announcement over 10,000 characters', setDoc(doc(a1, 'Announcements/annTooLong'), newAnnouncement({ message: 'x'.repeat(10001) })));
  await allow('admin publishes the draft',updateDoc(doc(a1, 'Announcements/ann1'), { status: 'published' }));
  await allow('admin reads announcement history', getDoc(doc(a1, 'Announcements/ann1')));
  await deny('patient reads announcement history', getDoc(doc(p1, 'Announcements/ann1')));
  await allow('admin deletes an announcement', require('firebase/firestore').deleteDoc(doc(a1, 'Announcements/ann1')));
  await deny('client writes Admins doc', setDoc(doc(p1, 'Admins/p1'), { full_name: 'me' }));
  await allow('admin reads own Admins doc', getDoc(doc(a1, 'Admins/a1')));
  await deny('patient reads Admins doc', getDoc(doc(p1, 'Admins/a1')));
  await allow('admin updates own full_name', updateDoc(doc(a1, 'Admins/a1'), { full_name: 'New Name' }));
  await allow('admin records last_login', updateDoc(doc(a1, 'Admins/a1'), { last_login: serverTimestamp() }));
  await deny('admin changes own role', updateDoc(doc(a1, 'Admins/a1'), { role: 'root' }));
  await deny('patient updates an Admins doc', updateDoc(doc(p1, 'Admins/a1'), { full_name: 'x' }));

  // ---- Guardian_Verifications (DECISIONS.md D16, UT-005): doc id == the child's own uid
  const newGuardian = (uid, over = {}) => ({ user_id: uid, guardian_full_name: 'Maria Dela Cruz', relationship_to_minor: 'parent', verification_status: 'pending', ...over });
  // D61: the ID photo is saved as text in Guardian_Id_Photos/{childUid}, in the same batch as the verification (the app's write).
  const idPhoto = (extra = {}) => ({ photo: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==', updated_at: serverTimestamp(), ...extra });
  const submitGuardian = (db, uid, verification, { photo = true } = {}) => {
    const batch = writeBatch(db);
    if (photo) batch.set(doc(db, `Guardian_Id_Photos/${uid}`), idPhoto());
    batch.set(doc(db, `Guardian_Verifications/${uid}`), verification, { merge: true });
    return batch.commit();
  };
  await allow('a minor submits their own guardian verification with the ID photo', submitGuardian(pMinorPending, 'pMinorPending', newGuardian('pMinorPending')));
  await deny('a stranger submits a guardian verification for someone else', submitGuardian(p1, 'pMinorPending', newGuardian('pMinorPending')));
  await deny('a new guardian verification cannot start already approved', submitGuardian(signedIn('pMinorSneaky').firestore(), 'pMinorSneaky', newGuardian('pMinorSneaky', { verification_status: 'approved' })));
  await deny('guardian verification with an invalid relationship', submitGuardian(signedIn('pMinorBadRel').firestore(), 'pMinorBadRel', newGuardian('pMinorBadRel', { relationship_to_minor: 'uncle' })));
  await deny('D61: guardian verification with no photo in the same write', submitGuardian(signedIn('pMinorNoPhoto').firestore(), 'pMinorNoPhoto', newGuardian('pMinorNoPhoto'), { photo: false }));
  {
    // A photo saved earlier on its own is not enough: the verification must bring its photo in the same write.
    const early = signedIn('pMinorEarly').firestore();
    await allow('D61: a child account may save its ID photo before submitting', setDoc(doc(early, 'Guardian_Id_Photos/pMinorEarly'), idPhoto()));
    await deny('D61: ...but the verification must be saved in the same write as a photo', setDoc(doc(early, 'Guardian_Verifications/pMinorEarly'), newGuardian('pMinorEarly')));
  }
  // ---- Guardian_Id_Photos (D61): the child's own account and admins only
  await allow('D61: the child account reads its own ID photo', getDoc(doc(pMinorPending, 'Guardian_Id_Photos/pMinorPending')));
  await allow('D61: an admin reads the ID photo', getDoc(doc(a1, 'Guardian_Id_Photos/pMinorPending')));
  await deny('D61: another patient cannot read the ID photo', getDoc(doc(p1, 'Guardian_Id_Photos/pMinorPending')));
  await deny('D61: a doctor cannot read the ID photo', getDoc(doc(d1, 'Guardian_Id_Photos/pMinorPending')));
  await deny('D61: signed-out cannot read the ID photo', getDoc(doc(anon, 'Guardian_Id_Photos/pMinorPending')));
  await deny('D61: a pending account cannot swap the ID photo under review', setDoc(doc(pMinorPending, 'Guardian_Id_Photos/pMinorPending'), idPhoto()));
  await deny('D61: another patient cannot write a child\'s ID photo', setDoc(doc(p1, 'Guardian_Id_Photos/pMinorFresh'), idPhoto()));
  {
    const fresh = signedIn('pMinorFresh').firestore();
    await deny('D61: no PNG', setDoc(doc(fresh, 'Guardian_Id_Photos/pMinorFresh'), idPhoto({ photo: 'data:image/png;base64,iVBORw0KGgo=' })));
    await deny('D61: no link to a photo elsewhere', setDoc(doc(fresh, 'Guardian_Id_Photos/pMinorFresh'), idPhoto({ photo: 'https://example.com/id.jpg' })));
    await deny('D61: an ID photo over 400,000 characters', setDoc(doc(fresh, 'Guardian_Id_Photos/pMinorFresh'), idPhoto({ photo: `data:image/jpeg;base64,${'A'.repeat(400000)}` })));
    await allow('D61: an ID photo up to 400,000 characters (more than a profile photo)', setDoc(doc(fresh, 'Guardian_Id_Photos/pMinorFresh'), idPhoto({ photo: `data:image/jpeg;base64,${'A'.repeat(300000)}` })));
    await deny('D61: no extra fields', setDoc(doc(fresh, 'Guardian_Id_Photos/pMinorFresh'), idPhoto({ note: 'x' })));
    await deny('D61: the time must be the server\'s', setDoc(doc(fresh, 'Guardian_Id_Photos/pMinorFresh'), idPhoto({ updated_at: Timestamp.now() })));
    await deny('D61: nobody deletes an ID photo', deleteDoc(doc(fresh, 'Guardian_Id_Photos/pMinorFresh')));
  }
  await allow('the minor reads their own guardian verification', getDoc(doc(pMinorApproved, 'Guardian_Verifications/pMinorApproved')));
  await deny("a stranger reads someone else's guardian verification", getDoc(doc(p1, 'Guardian_Verifications/pMinorApproved')));
  await allow('an admin reads any guardian verification', getDoc(doc(a1, 'Guardian_Verifications/pMinorApproved')));
  await deny('the minor cannot approve their own guardian verification', updateDoc(doc(pMinorPending, 'Guardian_Verifications/pMinorPending'), { verification_status: 'approved' }));
  await allow('an admin approves a guardian verification', updateDoc(doc(a1, 'Guardian_Verifications/pMinorPending'), { verification_status: 'approved', reviewed_by: 'a1', reviewed_at: serverTimestamp() }));
  await deny('an owner cannot re-open an approved verification', updateDoc(doc(pMinorPending, 'Guardian_Verifications/pMinorPending'), { verification_status: 'pending' }));
  await deny('an admin cannot also edit the guardian name while deciding', updateDoc(doc(a1, 'Guardian_Verifications/pMinorRejected'), { verification_status: 'approved', guardian_full_name: 'Changed' }));
  const resubmission = { guardian_full_name: 'Maria Dela Cruz', relationship_to_minor: 'parent', verification_status: 'pending', submitted_at: serverTimestamp() };
  await deny('D61: a resubmission without a new ID photo is refused', submitGuardian(pMinorRejected, 'pMinorRejected', resubmission, { photo: false }));
  await allow('the rejected minor resubmits with a new photo', submitGuardian(pMinorRejected, 'pMinorRejected', resubmission));
  await deny('delete a guardian verification', require('firebase/firestore').deleteDoc(doc(a1, 'Guardian_Verifications/pMinorApproved')));

  // ---- The guardian's name copied onto the child's Users doc for the booked doctor (QA DOC-013 part 2, PAT-011)
  const pMinorBatch = signedIn('pMinorBatch').firestore();
  await allow('a new child account creates its Users doc', setDoc(doc(pMinorBatch, 'Users/pMinorBatch'), { full_name: 'Parent Typed At Signup', role: 'patient', is_active: true, account_type: 'minor' }));
  await deny('the guardian copy cannot be written before a verification exists', updateDoc(doc(pMinorBatch, 'Users/pMinorBatch'), { guardian_full_name: 'Maria Dela Cruz', guardian_relationship: 'parent' }));
  {
    const batch = writeBatch(pMinorBatch);
    batch.set(doc(pMinorBatch, 'Guardian_Id_Photos/pMinorBatch'), idPhoto());
    batch.set(doc(pMinorBatch, 'Guardian_Verifications/pMinorBatch'), newGuardian('pMinorBatch'));
    batch.set(doc(pMinorBatch, 'Users/pMinorBatch'), { guardian_full_name: 'Maria Dela Cruz', guardian_relationship: 'parent' }, { merge: true });
    await allow('the verification and its Users copy are saved together (the app\'s batch)', batch.commit());
  }
  await allow("the child's own name replaces the parent's in full_name", updateDoc(doc(pMinorBatch, 'Users/pMinorBatch'), { full_name: 'Juan Dela Cruz' }));
  await deny('the guardian copy cannot name someone the admin did not review', updateDoc(doc(pMinorBatch, 'Users/pMinorBatch'), { guardian_full_name: 'Someone Else' }));
  await deny('the guardian copy cannot change the relationship on its own', updateDoc(doc(pMinorBatch, 'Users/pMinorBatch'), { guardian_relationship: 'legal_guardian' }));
  {
    const batch = writeBatch(pMinorBatch);
    batch.set(doc(pMinorBatch, 'Guardian_Verifications/pMinorBatch'), { guardian_full_name: 'Someone Else' }, { merge: true });
    batch.set(doc(pMinorBatch, 'Users/pMinorBatch'), { guardian_full_name: 'Someone Else' }, { merge: true });
    await deny('a pending verification cannot be renamed together with its copy', batch.commit());
  }
  await allow('an approved child account may write a copy equal to its verification', updateDoc(doc(pMinorApproved, 'Users/pMinorApproved'), { guardian_full_name: 'Maria Guardian', guardian_relationship: 'parent' }));
  await deny("a 'self' account cannot carry a guardian copy", updateDoc(doc(p1, 'Users/p1'), { guardian_full_name: 'Maria Guardian', guardian_relationship: 'parent' }));

  await deny('admin creates another Admins doc', setDoc(doc(a1, 'Admins/a9'), { full_name: 'x' }));

  // ---- Glucose_Logs
  await allow('p1 logs own reading', addDoc(collection(p1, 'Glucose_Logs'), { patient_id: 'p1', reading_mgdl: 120, context: 'before_meal', ...readingTimes() }));
  await deny('p1 logs reading for p2', addDoc(collection(p1, 'Glucose_Logs'), { patient_id: 'p2', reading_mgdl: 120, ...readingTimes() }));
  await deny('non-numeric reading', addDoc(collection(p1, 'Glucose_Logs'), { patient_id: 'p1', reading_mgdl: 'abc', ...readingTimes() }));
  await allow('p1 queries own logs', getDocs(query(collection(p1, 'Glucose_Logs'), where('patient_id', '==', 'p1'))));
  await deny('p2 queries p1 logs', getDocs(query(collection(p2, 'Glucose_Logs'), where('patient_id', '==', 'p1'))));
  await allow('verified doctor queries patient logs', getDocs(query(collection(d1, 'Glucose_Logs'), where('patient_id', '==', 'p1'))));
  await deny('unverified doctor queries patient logs', getDocs(query(collection(d5, 'Glucose_Logs'), where('patient_id', '==', 'p1'))));
  // g1 was seeded like an older app's reading: no notes field and no edit count.
  await deny('D44: p1 changes a reading without leaving an edit record', updateDoc(doc(p1, 'Glucose_Logs/g1'), { reading_mgdl: 115 }));
  await allow('p1 edits own log (with its edit record, D44)', editReading(p1, 'g1', 1,
    { reading_mgdl: 110, context: 'before_meal', notes: '' }, { reading_mgdl: 115, context: 'before_meal', notes: '' }));
  await deny('p1 reassigns log to p2', updateDoc(doc(p1, 'Glucose_Logs/g1'), { patient_id: 'p2' }));
  await deny('p2 edits p1 log', updateDoc(doc(p2, 'Glucose_Logs/g1'), { reading_mgdl: 1 }));
  await deny('p2 deletes p1 log', require('firebase/firestore').deleteDoc(doc(p2, 'Glucose_Logs/g1')));

  // ---- Bookings: create (D22: the same write takes the time slot and shares the profile with the doctor)
  await allow('p1 books d1 at listed fee', book(p1, 'bk-fee', { n: 10 }));
  await deny('p1 books with a lower fee', book(p1, 'bk-lowfee', { n: 11, booking: { fee: 1 } }));
  await deny('p1 books as already confirmed', book(p1, 'bk-confirmed', { n: 12, booking: { status: 'confirmed' } }));
  await deny('p1 books as already paid', book(p1, 'bk-paid', { n: 13, booking: { payment_status: 'paid' } }));
  await deny('p1 books in the name of p2', book(p1, 'bk-name', { n: 14, booking: { patient_id: 'p2' } }));
  await deny('booking without platform_commission', book(p1, 'bk-nocomm', { n: 15, booking: (base) => { delete base.platform_commission; return base; } }));
  await deny('booking with a wrong commission', book(p1, 'bk-wrongcomm', { n: 16, booking: { platform_commission: 1 } }));
  await deny('booking with a non-numeric commission', book(p1, 'bk-textcomm', { n: 17, booking: { platform_commission: '75' } }));
  await deny('booking whose time is not a timestamp', book(p1, 'bk-text-time', { n: 18, booking: { scheduled_at: 'tomorrow' }, slot: { scheduled_at: 'tomorrow' }, slotId: 'd1_tomorrow' }));
  // double-booking: one live booking per doctor and time, whatever the booking ids are
  await allow('p1 books a slot with a deterministic id', book(p1, 'd1_202609281400', { n: 20 }));
  await deny('p2 books the SAME slot with the same booking id (double booking)', book(p2, 'd1_202609281400', { patient: 'p2', n: 20 }));
  await deny('p2 books the same doctor and time under a DIFFERENT booking id (the slot is taken)', book(p2, 'p2-picks-own-id', { patient: 'p2', n: 20 }));
  await deny('p1 overwrites own active booking', book(p1, 'd1_202609281400', { n: 20 }));
  await allow('d1 declines that booking (booking and slot in one write)', decline(d1, 'd1_202609281400', { n: 20 }));
  await allow('p2 re-books the freed slot', book(p2, 'd1_202609281400', { patient: 'p2', n: 20 }));
  await deny('p2 overwrites someone else confirmed booking', book(p2, 'bConfirmed', { patient: 'p2', n: 3 }));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await seedBooking(ctx.firestore(), 'd1_202609281500', { patient_id: 'p1', provider_id: 'd1', status: 'cancelled', fee: 500 }, 30);
    await seedBooking(ctx.firestore(), 'd1_202609281530', { patient_id: 'p1', provider_id: 'd1', status: 'cancelled', fee: 500 }, 31);
  });
  await deny('re-book a freed slot with a wrong commission', book(p2, 'd1_202609281500', { patient: 'p2', n: 30, booking: { platform_commission: 5 } }));
  await allow('p2 re-books a freed (cancelled) slot with a correct commission', book(p2, 'd1_202609281530', { patient: 'p2', n: 31 }));
  // a booking is private (D22): only its patient, its doctor and admins read it
  await allow('p1 lists own bookings', getDocs(query(collection(p1, 'Bookings'), where('patient_id', '==', 'p1'))));
  await allow('d1 lists own bookings', getDocs(query(collection(d1, 'Bookings'), where('provider_id', '==', 'd1'))));
  await allow('p1 reads own booking by id', getDoc(doc(p1, 'Bookings/bConfirmed')));
  await deny('p2 (another patient) lists a doctor\'s bookings (no more reading bookings to grey out times)', getDocs(query(collection(p2, 'Bookings'), where('provider_id', '==', 'd1'))));
  await deny('p2 lists p1 bookings', getDocs(query(collection(p2, 'Bookings'), where('patient_id', '==', 'p1'))));
  await deny('p2 reads a p1 booking by id', getDoc(doc(p2, 'Bookings/bConfirmed')));
  await deny('another doctor lists d1 bookings', getDocs(query(collection(d2, 'Bookings'), where('provider_id', '==', 'd1'))));
  await deny('a signed-in user lists the whole Bookings collection', getDocs(collection(p2, 'Bookings')));
  await allow('admin lists all bookings (revenue and analytics)', getDocs(collection(a1, 'Bookings')));
  await allow('a signed-in user reads the taken times of a doctor (Booked_Slots, no patient information)', getDocs(query(collection(p2, 'Booked_Slots'), where('provider_id', '==', 'd1'))));

  // ---- Bookings: a pediatric account cannot book until its guardian verification is approved (D16)
  await deny('an unapproved minor cannot book a consultation', book(pMinorRejected, 'bk-minor-no', { patient: 'pMinorRejected', n: 40 }));
  await allow('an approved minor can book a consultation', book(pMinorApproved, 'bk-minor-yes', { patient: 'pMinorApproved', n: 41 }));
  await deny('anonymous reads bookings', getDocs(collection(anon, 'Bookings')));

  // ---- Bookings: updates
  await allow('d1 confirms pending booking', updateDoc(doc(d1, 'Bookings/bPending'), { status: 'confirmed', queue_number: 1 }));
  await deny('p1 confirms own booking', updateDoc(doc(p1, 'Bookings/bPending'), { status: 'confirmed' }));
  await deny('p2 (stranger) confirms booking', updateDoc(doc(p2, 'Bookings/bPending'), { status: 'confirmed' }));
  await deny('d2 (other doctor) confirms booking', updateDoc(doc(d2, 'Bookings/bPending'), { status: 'confirmed' }));
  await deny('d1 changes fee', updateDoc(doc(d1, 'Bookings/bPending'), { fee: 1 }));
  await deny('d1 moves a booking to another time', updateDoc(doc(d1, 'Bookings/bPending'), { scheduled_at: slotTime(99) }));
  await allow('p1 pays a confirmed booking', updateDoc(doc(p1, 'Bookings/bConfirmed'), { payment_status: 'paid', payment_method: 'GCash' }));
  await deny('p1 pays a pending booking', updateDoc(doc(p1, 'Bookings/bPendingB'), { payment_status: 'paid', payment_method: 'GCash' }));
  await deny('p1 marks payment as unpaid->weird value', updateDoc(doc(p1, 'Bookings/bConfirmed'), { payment_status: 'free' }));
  await allow('p1 ends own confirmed consultation', updateDoc(doc(p1, 'Bookings/bConfirmed2'), { status: 'completed', consultation_status: 'ended', consultation_ended_at: serverTimestamp(), consultation_ended_by: 'patient' }));
  await env.withSecurityRulesDisabled(async (ctx) => { await seedBooking(ctx.firestore(), 'bConfirmed3', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'paid', fee: 500 }, 6); });
  await deny('p1 ends consultation pretending to be doctor', updateDoc(doc(p1, 'Bookings/bConfirmed3'), { status: 'completed', consultation_status: 'ended', consultation_ended_at: serverTimestamp(), consultation_ended_by: 'doctor' }));
  await deny('p2 (stranger) ends p1 consultation', updateDoc(doc(p2, 'Bookings/bConfirmed3'), { status: 'completed', consultation_status: 'ended', consultation_ended_by: 'patient' }));
  await deny('a summary can no longer be written onto the booking (it is a Consultation_Notes document)', updateDoc(doc(d1, 'Bookings/bConfirmed3'), { consultation_summary: 'on the booking' }));
  await deny('p1 ends consultation while also writing a summary on the booking', updateDoc(doc(p1, 'Bookings/bConfirmed3'), { status: 'completed', consultation_status: 'ended', consultation_summary: 'mine', consultation_ended_at: serverTimestamp(), consultation_ended_by: 'patient' }));
  // the doctor ends the consultation and writes the summary: the booking and the note in ONE write
  await allow('d1 ends consultation with a written summary (booking + note in one write)', (async () => {
    const batch = writeBatch(d1);
    batch.update(doc(d1, 'Bookings/bConfirmed3'), { status: 'completed', consultation_status: 'ended', consultation_ended_at: serverTimestamp(), consultation_ended_by: 'doctor' });
    batch.set(doc(d1, 'Consultation_Notes/bConfirmed3'), note('bConfirmed3', 'p1', 'd1'));
    return batch.commit();
  })());
  await allow('d1 adds a summary afterwards', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { summary: 'Late summary.' })));
  await deny('p1 writes a summary note', setDoc(doc(p1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'p1', { summary: 'I wrote this' })));
  // ---- D66: cancelling, by the patient (pending or accepted) or the doctor (accepted), always with a reason
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await seedBooking(db, 'cxPending', { patient_id: 'p1', provider_id: 'd1', status: 'pending', payment_status: 'unpaid', fee: 500 }, 400);
    await seedBooking(db, 'cxPaid', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'paid', payment_method: 'GCash', queue_number: 1, fee: 500 }, 401);
    await seedBooking(db, 'cxUnpaid', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'unpaid', queue_number: 2, fee: 500 }, 402);
    await seedBooking(db, 'cxActive', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'paid', consultation_status: 'active', fee: 500 }, 403);
    await seedBooking(db, 'cxDocPaid', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'paid', queue_number: 1, fee: 500 }, 404);
    await seedBooking(db, 'cxDocPending', { patient_id: 'p1', provider_id: 'd1', status: 'pending', payment_status: 'unpaid', fee: 500 }, 405);
    await seedBooking(db, 'cxOnsite', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'onsite', payment_method: 'Pay On-Site', fee: 500 }, 406);
    await seedBooking(db, 'cxDone', { patient_id: 'p1', provider_id: 'd1', status: 'completed', payment_status: 'paid', consultation_status: 'ended', fee: 500 }, 407);
  });
  // The cancel write the app makes: the booking (with the given changes) and its freed slot in ONE batch.
  const cancelBy = (db, id, n, by, changes = {}, { freeSlot = true } = {}) => {
    const batch = writeBatch(db);
    batch.update(doc(db, 'Bookings', id), { status: 'cancelled', queue_number: null, cancelled_by: by, cancel_reason: 'Schedule conflict', cancelled_at: serverTimestamp(), ...changes });
    if (freeSlot) batch.update(doc(db, `Booked_Slots/${slotIdOf('d1', slotTime(n))}`), { active: false });
    return batch.commit();
  };
  await deny('D66: p1 cancels without a reason', cancelBy(p1, 'cxPending', 400, 'patient', { cancel_reason: '' }));
  await deny('D66: p1 cancels with a reason of only spaces', cancelBy(p1, 'cxPending', 400, 'patient', { cancel_reason: '    ' }));
  await deny('D66: p1 cancels with a reason over 500 characters', cancelBy(p1, 'cxPending', 400, 'patient', { cancel_reason: 'a'.repeat(501) }));
  await deny('D66: p1 cancels pretending the doctor cancelled', cancelBy(p1, 'cxPending', 400, 'doctor'));
  await deny('D66: p1 cancels with a made-up time', cancelBy(p1, 'cxPending', 400, 'patient', { cancelled_at: Timestamp.fromMillis(0) }));
  await deny('D66: p1 cancels WITHOUT freeing the slot', cancelBy(p1, 'cxPending', 400, 'patient', {}, { freeSlot: false }));
  await deny('D66: p1 cancels the old way (no reason, as before D66)', (async () => {
    const batch = writeBatch(p1);
    batch.update(doc(p1, 'Bookings/cxPending'), { status: 'cancelled', queue_number: null });
    batch.update(doc(p1, `Booked_Slots/${slotIdOf('d1', slotTime(400))}`), { active: false });
    return batch.commit();
  })());
  await deny('p2 (stranger) cancels p1 booking', cancelBy(p2, 'cxPending', 400, 'patient'));
  await allow('D66: p1 cancels own PENDING request with a reason (booking and slot in one write)', cancelBy(p1, 'cxPending', 400, 'patient', { cancel_reason: 'Doctor took too long to respond' }));
  await deny('D66: p1 cancels a PAID booking but keeps it "paid" (must become refunded)', cancelBy(p1, 'cxPaid', 401, 'patient'));
  await allow('D66: p1 cancels an accepted PAID booking: payment becomes refunded', cancelBy(p1, 'cxPaid', 401, 'patient', { payment_status: 'refunded' }));
  await deny('D66: p1 marks an UNPAID booking refunded while cancelling', cancelBy(p1, 'cxUnpaid', 402, 'patient', { payment_status: 'refunded' }));
  await allow('D66: p1 cancels an accepted UNPAID booking (payment stays unpaid)', cancelBy(p1, 'cxUnpaid', 402, 'patient'));
  await deny('D66: p1 cancels a consultation that has already started', cancelBy(p1, 'cxActive', 403, 'patient', { payment_status: 'refunded' }));
  await deny('D66: p1 cancels a completed consultation', cancelBy(p1, 'cxDone', 407, 'patient', { payment_status: 'refunded' }));
  await deny('D66: d1 cancels an accepted booking with no reason', cancelBy(d1, 'cxDocPaid', 404, 'doctor', { cancel_reason: '', payment_status: 'refunded' }));
  await deny('D66: d1 cancels through the old doctor branch (status only, no reason)', (async () => {
    const batch = writeBatch(d1);
    batch.update(doc(d1, 'Bookings/cxDocPaid'), { status: 'cancelled', queue_number: null });
    batch.update(doc(d1, `Booked_Slots/${slotIdOf('d1', slotTime(404))}`), { active: false });
    return batch.commit();
  })());
  await deny('D66: d1 cancels as if the patient did', cancelBy(d1, 'cxDocPaid', 404, 'patient', { payment_status: 'refunded' }));
  await deny('D66: d2 (another doctor) cancels d1 booking', cancelBy(d2, 'cxDocPaid', 404, 'doctor', { payment_status: 'refunded' }));
  await deny('D66: d1 "cancels" a PENDING request (that is a decline)', cancelBy(d1, 'cxDocPending', 405, 'doctor'));
  await allow('D66: d1 cancels an accepted paid booking with a reason; payment refunded', cancelBy(d1, 'cxDocPaid', 404, 'doctor', { cancel_reason: 'Emergency at the clinic', payment_status: 'refunded' }));
  await allow('D66: d1 cancels an accepted on-site booking (payment stays onsite)', (async () => {
    const batch = writeBatch(d1);
    batch.update(doc(d1, 'Bookings/cxOnsite'), { status: 'cancelled', queue_number: null, cancelled_by: 'doctor', cancel_reason: 'Patient needs in-person care', cancelled_at: serverTimestamp() });
    batch.update(doc(d1, `Booked_Slots/${slotIdOf('d1', slotTime(406))}`), { active: false });
    return batch.commit();
  })());
  await allow('D66: d1 notifies the patient of the cancellation (tagged with the booking)', addDoc(collection(d1, 'Notifications'), { user_id: 'p1', notification_type: 'booking_update', message: 'Cancelled', severity: 'info', is_read: false, related_id: 'cxDocPaid' }));
  await deny('p1 cancels a booking WITHOUT freeing its slot', updateDoc(doc(p1, 'Bookings/bPendingB'), { status: 'cancelled', queue_number: null }));
  await deny('d1 declines a booking WITHOUT freeing its slot', decline(d1, 'bPendingB', { n: 2, skip: ['slot'] }));
  await deny('delete booking', deleteDoc(doc(p1, 'Bookings/bDone')));

  // ---- Messages
  await allow('p1 sends into own confirmed booking', addDoc(collection(p1, 'Messages'), { booking_id: 'bConfirmed', sender_id: 'p1', sender_role: 'patient', message: 'hello' }));
  await allow('d1 replies', addDoc(collection(d1, 'Messages'), { booking_id: 'bConfirmed', sender_id: 'd1', sender_role: 'doctor', message: 'hi' }));
  await deny('p2 (stranger) sends into booking', addDoc(collection(p2, 'Messages'), { booking_id: 'bConfirmed', sender_id: 'p2', sender_role: 'patient', message: 'x' }));
  await deny('p1 sends as d1', addDoc(collection(p1, 'Messages'), { booking_id: 'bConfirmed', sender_id: 'd1', sender_role: 'doctor', message: 'x' }));
  await deny('p1 sends into completed booking', addDoc(collection(p1, 'Messages'), { booking_id: 'bDone', sender_id: 'p1', sender_role: 'patient', message: 'x' }));
  await deny('p1 sends into pending booking', addDoc(collection(p1, 'Messages'), { booking_id: 'bPendingB', sender_id: 'p1', sender_role: 'patient', message: 'x' }));
  await deny('message over 2000 chars', addDoc(collection(p1, 'Messages'), { booking_id: 'bConfirmed', sender_id: 'p1', sender_role: 'patient', message: 'a'.repeat(2001) }));
  await allow('p1 reads chat of own booking', getDocs(query(collection(p1, 'Messages'), where('booking_id', '==', 'bConfirmed'))));
  await allow('d1 reads chat of own booking', getDocs(query(collection(d1, 'Messages'), where('booking_id', '==', 'bConfirmed'))));
  await deny('p2 reads chat of p1 booking', getDocs(query(collection(p2, 'Messages'), where('booking_id', '==', 'bConfirmed'))));
  await deny('admin reads a chat nobody reported (D58)', getDocs(query(collection(a1, 'Messages'), where('booking_id', '==', 'bConfirmed'))));
  await deny('edit a message', updateDoc(doc(p1, 'Messages/m1'), { message: 'changed' }));
  await deny('delete a message', require('firebase/firestore').deleteDoc(doc(p1, 'Messages/m1')));

  // ---- Notifications
  await allow('p1 notifies self', addDoc(collection(p1, 'Notifications'), { user_id: 'p1', message: 'alert', is_read: false, related_id: '' }));
  await allow('p1 notifies doctor of shared booking', addDoc(collection(p1, 'Notifications'), { user_id: 'd1', message: 'msg', is_read: false, related_id: 'bConfirmed' }));
  await allow('d1 notifies patient of shared booking', addDoc(collection(d1, 'Notifications'), { user_id: 'p1', message: 'confirmed', is_read: false, related_id: 'bConfirmed' }));
  await deny('p1 notifies stranger p2 (no booking)', addDoc(collection(p1, 'Notifications'), { user_id: 'p2', message: 'spam', is_read: false, related_id: '' }));
  await deny('p1 notifies p2 citing own booking', addDoc(collection(p1, 'Notifications'), { user_id: 'p2', message: 'spam', is_read: false, related_id: 'bConfirmed' }));
  await allow('admin announces to anyone', addDoc(collection(a1, 'Notifications'), { user_id: 'p2', message: 'Maintenance tonight', is_read: false, related_id: '' }));
  await allow('p1 reads own notifications', getDocs(query(collection(p1, 'Notifications'), where('user_id', '==', 'p1'))));
  await deny('p2 reads p1 notifications', getDocs(query(collection(p2, 'Notifications'), where('user_id', '==', 'p1'))));
  await allow('p1 marks notification read', updateDoc(doc(p1, 'Notifications/n1'), { is_read: true }));
  await deny('p1 rewrites notification text', updateDoc(doc(p1, 'Notifications/n1'), { message: 'edited' }));
  await deny('p2 marks p1 notification read', updateDoc(doc(p2, 'Notifications/n1'), { is_read: true }));
  // D28: a critical reading is sent to every doctor the patient shares readings with (their Care_Links), tagged with the
  // booking behind the share. No new rule: these lock in that the existing ones allow exactly that and nothing more.
  const criticalAlert = (userId, relatedId) => ({ user_id: userId, notification_type: 'glucose_alert', severity: 'critical', message: 'Critical reading: 262 mg/dL', is_read: false, related_id: relatedId, sent_at: serverTimestamp() });
  await allow('D28: p1 lists their own shares to find their doctors', getDocs(query(collection(p1, 'Care_Links'), where('patient_id', '==', 'p1'))));
  await deny('D28: p2 cannot list p1\'s doctors', getDocs(query(collection(p2, 'Care_Links'), where('patient_id', '==', 'p1'))));
  await allow('D28: p1 sends a critical-reading alert to d1, tagged with their finished consultation', addDoc(collection(p1, 'Notifications'), criticalAlert('d1', 'bDone')));
  await deny('D28: p1 cannot send it to a doctor they never booked (d9), even citing their own booking', addDoc(collection(p1, 'Notifications'), criticalAlert('d9', 'bConfirmed')));
  await deny('D28: p1 cannot send it untagged to a doctor', addDoc(collection(p1, 'Notifications'), criticalAlert('d1', '')));

  // ---- Subscriptions, plans, gamification
  // A subscription's terms are the rules' business, not the app's (D20): a real paid plan, the server's start time, and
  // an expiry of start + the plan's length. The AI server reads these documents to decide who is Premium.
  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;
  const inDays = (days, extraMs = 0) => Timestamp.fromMillis(Date.now() + days * DAY + extraMs);
  const newSubscription = () => ({ user_id: 'p1', plan_id: 'planMonthly', status: 'active', started_at: serverTimestamp(), expires_at: inDays(30), created_at: serverTimestamp() });
  const subscribe = (db, change = (data) => data) => addDoc(collection(db, 'Subscriptions'), change(newSubscription()));
  const withField = (field, value) => (data) => ({ ...data, [field]: value });
  const withoutField = (field) => (data) => { delete data[field]; return data; };
  await allow('p1 subscribes to a paid plan for self, on its real terms', subscribe(p1));
  await allow('p1 subscribes to the annual plan (365 days)', subscribe(p1, (data) => ({ ...data, plan_id: 'planAnnual', expires_at: inDays(365) })));
  await allow('a phone clock a few hours fast is tolerated (within a day of the plan length)', subscribe(p1, withField('expires_at', inDays(30, 6 * HOUR))));
  await allow('a phone clock a few hours slow is tolerated', subscribe(p1, withField('expires_at', inDays(30, -6 * HOUR))));
  await deny('p1 subscribes for p2', subscribe(p1, withField('user_id', 'p2')));
  await deny('anonymous subscribes', subscribe(anon));
  await deny('forged expiry in the year 2099', subscribe(p1, withField('expires_at', Timestamp.fromDate(new Date('2099-01-01')))));
  await deny('annual-length expiry on the monthly plan', subscribe(p1, withField('expires_at', inDays(365))));
  await deny('expiry 40 days away on a 30-day plan', subscribe(p1, withField('expires_at', inDays(40))));
  await deny('expiry only 10 days away on a 30-day plan (the plan sets the length, not the app)', subscribe(p1, withField('expires_at', inDays(10))));
  await deny('no expires_at at all (the server would read that as Premium forever)', subscribe(p1, withoutField('expires_at')));
  await deny('expires_at null', subscribe(p1, withField('expires_at', null)));
  await deny('expires_at as text', subscribe(p1, withField('expires_at', '2030-01-01')));
  await deny('a plan that does not exist', subscribe(p1, withField('plan_id', 'planNope')));
  await deny('the Free plan (price 0) cannot be subscribed to', subscribe(p1, withField('plan_id', 'planFree')));
  await deny('a plan with no duration', subscribe(p1, withField('plan_id', 'planNoLength')));
  await deny('a plan_id with a slash pointing somewhere else', subscribe(p1, withField('plan_id', 'planMonthly/x')));
  await deny('no plan_id', subscribe(p1, withoutField('plan_id')));
  await deny('started_at from the phone clock instead of the server', subscribe(p1, withField('started_at', Timestamp.fromMillis(Date.now()))));
  await deny('a backdated started_at', subscribe(p1, withField('started_at', inDays(-400))));
  await deny('a subscription that starts cancelled', subscribe(p1, withField('status', 'cancelled')));
  await deny('a subscription that starts expired', subscribe(p1, withField('status', 'expired')));
  await deny('an extra field the rules do not know (discount)', subscribe(p1, withField('discount', 100)));
  await allow('p1 cancels own subscription', updateDoc(doc(p1, 'Subscriptions/s1'), { status: 'cancelled' }));
  await deny('p1 extends own subscription', updateDoc(doc(p1, 'Subscriptions/s1'), { expires_at: new Date('2030-01-01') }));
  await deny('p1 deletes own subscription', require('firebase/firestore').deleteDoc(doc(p1, 'Subscriptions/s1')));
  // The server's daily usage counters (D20) are closed to every app, so nobody can reset their own count.
  await deny('p1 reads a Usage_Counters document', getDoc(doc(p1, 'Usage_Counters/2026-10-16_p1')));
  await deny('p1 lists Usage_Counters', getDocs(collection(p1, 'Usage_Counters')));
  await deny('p1 resets their own usage counter', setDoc(doc(p1, 'Usage_Counters/2026-10-16_p1'), { day: '2026-10-16', user_id: 'p1', ai: 0, scan: 0 }));
  await deny('p1 resets the project-wide counter', setDoc(doc(p1, 'Usage_Counters/2026-10-16'), { day: '2026-10-16', gemini: 0 }));
  await deny('even an admin cannot write a usage counter from the panel', setDoc(doc(a1, 'Usage_Counters/2026-10-16'), { day: '2026-10-16', gemini: 0 }));
  await allow('signed-in reads plans', getDocs(collection(p1, 'Subscription_Plans')));
  await deny('patient writes a plan', setDoc(doc(p1, 'Subscription_Plans/x'), { plan_name: 'Free forever', price: 0 }));
  await allow('admin writes a plan', setDoc(doc(a1, 'Subscription_Plans/x'), { plan_name: 'Monthly', price: 99 }));
  await allow('p1 writes own gamification', setDoc(doc(p1, 'Gamification/p1'), { user_id: 'p1', streak_count: 2, total_points: 10 }));
  await deny('p1 writes p2 gamification', setDoc(doc(p1, 'Gamification/p2'), { user_id: 'p2', streak_count: 99, total_points: 9999 }));
  await deny('p1 writes own gamification with another user_id', setDoc(doc(p1, 'Gamification/p1'), { user_id: 'p2', streak_count: 2, total_points: 10 }));
  await allow('p1 earns badge for self', addDoc(collection(p1, 'User_Badges'), { user_id: 'p1', badge_id: 'b' }));
  await deny('p1 earns badge for p2', addDoc(collection(p1, 'User_Badges'), { user_id: 'p2', badge_id: 'b' }));
  await deny('patient edits badge catalogue', setDoc(doc(p1, 'Badges/x'), { badge_name: 'cheat' }));
  await allow('admin edits badge catalogue', setDoc(doc(a1, 'Badges/x'), { badge_name: 'ok' }));
  await allow('signed-in reads Food_Database', getDocs(collection(p1, 'Food_Database')));
  await deny('patient writes Food_Database', setDoc(doc(p1, 'Food_Database/x'), { food_name: 'x' }));

  // ---- AI data is server-only (Cloud Functions write it with the Admin SDK)
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'AI_Suggestions/s1'), { user_id: 'p1', suggestion_type: 'meal', response: '[]' }); await setDoc(doc(ctx.firestore(), 'Nutrition_Scans/n1'), { user_id: 'p1', product_name: 'x' }); });
  await deny('client creates an AI suggestion for self', addDoc(collection(p1, 'AI_Suggestions'), { user_id: 'p1', suggestion_type: 'meal', response: '[]' }));
  await deny('client creates a Nutrition scan for self', addDoc(collection(p1, 'Nutrition_Scans'), { user_id: 'p1', product_name: 'x' }));
  await deny('client creates an AI foods link', addDoc(collection(p1, 'AI_Suggestions_Foods'), { suggestion_id: 's1', food_id: 'f' }));
  await deny('client edits an AI suggestion', updateDoc(doc(p1, 'AI_Suggestions/s1'), { response: 'tampered' }));
  await allow('owner reads own AI suggestions', getDocs(query(collection(p1, 'AI_Suggestions'), where('user_id', '==', 'p1'))));
  await deny('another patient reads them', getDocs(query(collection(p2, 'AI_Suggestions'), where('user_id', '==', 'p1'))));
  // ---- D67: the doctor reviews meal and exercise suggestions before the patient sees them. p1 booked d1 (seeded above);
  // d2 is not verified; pNoLink never booked anyone.
  await env.withSecurityRulesDisabled(async (ctx) => {
    const admin = ctx.firestore();
    await setDoc(doc(admin, 'AI_Suggestions/pending1'), { user_id: 'p1', suggestion_type: 'meal', review_status: 'pending' });
    await setDoc(doc(admin, 'AI_Suggestion_Drafts/pending1'), { user_id: 'p1', suggestion_type: 'meal', response: '[{"name":"x"}]' });
    await setDoc(doc(admin, 'AI_Suggestions/p2meal'), { user_id: 'pNoLink', suggestion_type: 'meal', review_status: 'pending' });
    await setDoc(doc(admin, 'AI_Suggestion_Drafts/p2meal'), { user_id: 'pNoLink', suggestion_type: 'meal', response: '[]' });
  });
  await deny('D67: the patient cannot read the suggestions while they wait for the doctor', getDoc(doc(p1, 'AI_Suggestion_Drafts/pending1')));
  await allow('D67: the patient sees that a request is waiting (no suggestions in it)', getDoc(doc(p1, 'AI_Suggestions/pending1')));
  await allow('D67: their doctor reads the waiting suggestions', getDoc(doc(d1, 'AI_Suggestion_Drafts/pending1')));
  await allow('D67: their doctor lists the patient\'s suggestions (the query names the patient)', getDocs(query(collection(d1, 'AI_Suggestions'), where('user_id', '==', 'p1'))));
  await deny('D67: a doctor the patient did not book cannot read their draft', getDoc(doc(d1, 'AI_Suggestion_Drafts/p2meal')));
  await deny('D67: ... nor list their suggestions', getDocs(query(collection(d1, 'AI_Suggestions'), where('user_id', '==', 'pNoLink'))));
  await deny('D67: an unverified doctor cannot read a draft', getDoc(doc(d2, 'AI_Suggestion_Drafts/pending1')));
  await deny('D67: another patient cannot read a draft', getDoc(doc(p2, 'AI_Suggestion_Drafts/pending1')));
  await allow('D67: an admin reads a draft (records of rejected suggestions)', getDoc(doc(a1, 'AI_Suggestion_Drafts/pending1')));
  await deny('D67: the doctor cannot approve from the app (only the server reviews)', updateDoc(doc(d1, 'AI_Suggestions/pending1'), { review_status: 'approved', response: '[]' }));
  await deny('D67: the patient cannot approve their own', updateDoc(doc(p1, 'AI_Suggestions/pending1'), { review_status: 'approved' }));
  await deny('D67: nobody writes a draft from an app', setDoc(doc(d1, 'AI_Suggestion_Drafts/pending1'), { user_id: 'p1', response: '[]' }));
  await deny('D67: the patient cannot delete the draft to dodge the review', deleteDoc(doc(p1, 'AI_Suggestion_Drafts/pending1')));

  // ---- D68: the food list's nutrients (the AI meal numbers are added up from them)
  await allow('D68: admin adds a food with its nutrients', setDoc(doc(a1, 'Food_Database/withGrams'), newFood({ carbs_g: 28.2, protein_g: 2.7, fiber_g: 0.4, sugar_g: null })));
  await allow('D68: a food without them is still valid (shown as "—")', setDoc(doc(a1, 'Food_Database/noGrams'), newFood()));
  await deny('D68: negative grams', setDoc(doc(a1, 'Food_Database/negGrams'), newFood({ carbs_g: -1 })));
  await deny('D68: grams as text', setDoc(doc(a1, 'Food_Database/textGrams'), newFood({ protein_g: '12' })));
  await deny('D68: an impossible amount', setDoc(doc(a1, 'Food_Database/hugeGrams'), newFood({ sugar_g: 5000 })));

  await allow('owner reads own scan', getDoc(doc(p1, 'Nutrition_Scans/n1')));
  await deny('another patient reads that scan', getDoc(doc(p2, 'Nutrition_Scans/n1')));
  // D69: My Scanned Products lists the person's own scans with one `where`.
  await allow('D69: owner lists own scans', getDocs(query(collection(p1, 'Nutrition_Scans'), where('user_id', '==', 'p1'))));
  await deny('D69: another patient lists those scans', getDocs(query(collection(p2, 'Nutrition_Scans'), where('user_id', '==', 'p1'))));
  await deny('D69: listing every scan without the owner filter', getDocs(collection(p1, 'Nutrition_Scans')));
  await deny('D69: the owner cannot delete a scan (only the AI server writes them)', deleteDoc(doc(p1, 'Nutrition_Scans/n1')));
  // ---- video calls (D11): Calls/{bookingId}, bConfirmed = patient p1 + doctor d1
  const newCall = (over = {}) => ({ booking_id: 'bConfirmed', caller_id: 'p1', callee_id: 'd1', status: 'ringing', room: 'r00m-token-0123456789', created_at: serverTimestamp(), ended_at: null, ...over });
  await allow('patient starts a call on a confirmed booking', setDoc(doc(p1, 'Calls/bConfirmed'), newCall()));
  await deny('stranger starts a call on that booking', setDoc(doc(p2, 'Calls/bConfirmed'), newCall({ caller_id: 'p2' })));
  await deny('call spoofing another caller', setDoc(doc(p1, 'Calls/bConfirmed2'), newCall({ booking_id: 'bConfirmed2', caller_id: 'd1', callee_id: 'p1' })));
  await deny('call to a person who is not on the booking', setDoc(doc(p1, 'Calls/bConfirmed3'), newCall({ booking_id: 'bConfirmed3', callee_id: 'p2' })));
  await deny('call without a room token', setDoc(doc(p1, 'Calls/bConfirmed3'), (() => { const c = newCall({ booking_id: 'bConfirmed3' }); delete c.room; return c; })()));
  await deny('call with a too-short room token', setDoc(doc(p1, 'Calls/bConfirmed3'), newCall({ booking_id: 'bConfirmed3', room: 'abc' })));
  await deny('call created already accepted', setDoc(doc(p1, 'Calls/bConfirmed3'), newCall({ booking_id: 'bConfirmed3', status: 'accepted' })));
  await deny('call on a pending booking', setDoc(doc(p1, 'Calls/bPendingB'), newCall({ booking_id: 'bPendingB' })));
  await deny('call on a completed booking', setDoc(doc(p1, 'Calls/bDone'), newCall({ booking_id: 'bDone' })));
  await deny('caller cannot accept their own call', updateDoc(doc(p1, 'Calls/bConfirmed'), { status: 'accepted' }));
  await deny('stranger cannot answer', updateDoc(doc(p2, 'Calls/bConfirmed'), { status: 'accepted' }));
  await allow('callee (doctor) can read the call', getDoc(doc(d1, 'Calls/bConfirmed')));
  await deny('stranger cannot read the call', getDoc(doc(p2, 'Calls/bConfirmed')));
  await allow('a participant can read a booking with NO call yet', getDoc(doc(p1, 'Calls/bConfirmed3')));
  await allow('callee lists incoming calls', getDocs(query(collection(d1, 'Calls'), where('callee_id', '==', 'd1'))));
  await deny('someone lists another person\'s incoming calls', getDocs(query(collection(p2, 'Calls'), where('callee_id', '==', 'd1'))));
  await allow('callee accepts', updateDoc(doc(d1, 'Calls/bConfirmed'), { status: 'accepted' }));
  await deny('callee cannot change other fields when answering', updateDoc(doc(d1, 'Calls/bConfirmed'), { status: 'ended', caller_id: 'd1' }));
  await allow('either side ends an accepted call', updateDoc(doc(p1, 'Calls/bConfirmed'), { status: 'ended', ended_at: serverTimestamp() }));
  await allow('ring again after an ended call', setDoc(doc(d1, 'Calls/bConfirmed'), newCall({ caller_id: 'd1', callee_id: 'p1' })));
  await deny('cannot overwrite a ringing call', setDoc(doc(p1, 'Calls/bConfirmed'), newCall()));
  await allow('callee declines', updateDoc(doc(p1, 'Calls/bConfirmed'), { status: 'declined' }));
  await allow('ring again after a declined call', setDoc(doc(p1, 'Calls/bConfirmed'), newCall()));
  await allow('caller marks the ring as missed', updateDoc(doc(p1, 'Calls/bConfirmed'), { status: 'missed', ended_at: serverTimestamp() }));
  await deny('delete a call record', require('firebase/firestore').deleteDoc(doc(p1, 'Calls/bConfirmed')));
  // ---- barcode product memory was removed (D12 reversed): the Products collection has no rule, so nobody can use it
  await deny('patient reads a Products doc', getDoc(doc(p1, 'Products/4800016123456')));
  await deny('patient creates a Products doc', setDoc(doc(p1, 'Products/4800016123456'), { product_name: 'Berry Bar', created_by: 'p1', verified: false }));
  // ---- email confirmation (D21): booking, chat, video calls and a doctor's access to patient data need the signed
  // email_verified claim. Each case below differs from a known-good case ABOVE only in that claim.
  const p1Unconfirmed = signedIn('p1', { email_verified: false }).firestore();
  const p1NoClaim = env.authenticatedContext('p1').firestore(); // a token with no email_verified claim at all
  const p1TextClaim = signedIn('p1', { email_verified: 'true' }).firestore(); // the TEXT "true" is not the real boolean
  const p2Unconfirmed = signedIn('p2', { email_verified: false }).firestore();
  const d1Unconfirmed = signedIn('d1', { email_verified: false }).firestore(); // admin-verified doctor, email not confirmed
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await seedBooking(db, 'bConfirmedEmail', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'paid', fee: 500 }, 50);
    await seedBooking(db, 'd1_202609291000', { patient_id: 'p1', provider_id: 'd1', status: 'cancelled', fee: 500 }, 51);
  });
  // The identical booking is refused for each unconfirmed token and then accepted for a confirmed one, so only the claim differs.
  await deny('unconfirmed patient cannot book', book(p1Unconfirmed, 'bk-claim', { n: 60 }));
  await deny('a token with no email_verified claim cannot book', book(p1NoClaim, 'bk-claim', { n: 60 }));
  await deny('the text "true" instead of the real claim cannot book', book(p1TextClaim, 'bk-claim', { n: 60 }));
  await allow('the same booking by a person with a confirmed email IS accepted', book(p1, 'bk-claim', { n: 60 }));
  await deny('unconfirmed patient cannot re-book a freed slot', book(p2Unconfirmed, 'd1_202609291000', { patient: 'p2', n: 51 }));
  await allow('the same person with a confirmed email CAN re-book it', book(p2, 'd1_202609291000', { patient: 'p2', n: 51 }));
  await deny('unconfirmed patient cannot chat in their own confirmed booking', addDoc(collection(p1Unconfirmed, 'Messages'), { booking_id: 'bConfirmedEmail', sender_id: 'p1', sender_role: 'patient', message: 'hello' }));
  await deny('unconfirmed doctor cannot reply in chat', addDoc(collection(d1Unconfirmed, 'Messages'), { booking_id: 'bConfirmedEmail', sender_id: 'd1', sender_role: 'doctor', message: 'hi' }));
  await allow('confirmed patient CAN chat in that booking', addDoc(collection(p1, 'Messages'), { booking_id: 'bConfirmedEmail', sender_id: 'p1', sender_role: 'patient', message: 'hello' }));
  await deny('unconfirmed patient cannot start a video call', setDoc(doc(p1Unconfirmed, 'Calls/bConfirmedEmail'), newCall({ booking_id: 'bConfirmedEmail' })));
  await deny('unconfirmed doctor cannot start a video call', setDoc(doc(d1Unconfirmed, 'Calls/bConfirmedEmail'), newCall({ booking_id: 'bConfirmedEmail', caller_id: 'd1', callee_id: 'p1' })));
  await allow('confirmed patient CAN start it', setDoc(doc(p1, 'Calls/bConfirmedEmail'), newCall({ booking_id: 'bConfirmedEmail' })));
  await deny('an admin-verified doctor whose email is NOT confirmed cannot read a patient profile', getDoc(doc(d1Unconfirmed, 'Users/p1')));
  await deny('...nor the patient\'s blood sugar logs', getDocs(query(collection(d1Unconfirmed, 'Glucose_Logs'), where('patient_id', '==', 'p1'))));
  await allow('the same doctor with a confirmed email CAN read the patient profile', getDoc(doc(d1, 'Users/p1')));
  // Nobody can mark themselves confirmed by writing to Firestore: the claim lives in the signed token, not in a document.
  await allow('an unconfirmed person may write any field on their own profile, even a fake "verified" flag', updateDoc(doc(p1Unconfirmed, 'Users/p1'), { email_verified: true, emailVerified: true, is_email_verified: true }));
  await deny('...but that flag is worthless: booking is still refused', book(p1Unconfirmed, 'bk-flag', { n: 61 }));
  // What is deliberately NOT gated, pinned so a later tightening cannot silently break it: profile creation (the admin
  // panel's "Add Provider" writes a new doctor's profile before that doctor can open any email), and the admin panel itself.
  const dProvisioned = signedIn('dProvisioned', { email_verified: false }).firestore(); // the scratch session Add Provider uses
  const a1Unconfirmed = signedIn('a1', { email_verified: false }).firestore();
  await allow('an unconfirmed new account can create its own Users profile (Add Provider relies on this)', setDoc(doc(dProvisioned, 'Users/dProvisioned'), { full_name: 'New Dr', role: 'doctor', is_active: true }));
  await allow('...and its own unverified Providers profile', setDoc(doc(dProvisioned, 'Providers/dProvisioned'), { full_name: 'New Dr', is_verified: false, is_active: true }));
  await allow('an admin whose own email is not confirmed still reads their admin record (the panel is not gated)', getDoc(doc(a1Unconfirmed, 'Admins/a1')));
  // ---- booking privacy (D22): doctor access to patients, taken time slots, shares and written summaries
  // A doctor reads a patient's profile and readings ONLY if that patient shared them by booking that doctor (Care_Links).
  const p9 = signedIn('p9').firestore(); // a patient with no bookings yet
  const d9 = signedIn('d9').firestore(); // a second doctor, verified below, with no booking from anyone
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'Providers/d9'), { full_name: 'Dr Nine', is_verified: true, is_active: true, consultation_fee: 400 });
  });
  await allow('d1 reads the profile of p1, who shared it by booking d1', getDoc(doc(d1, 'Users/p1')));
  await allow('d1 queries the readings of p1 (a list query that names the patient)', getDocs(query(collection(d1, 'Glucose_Logs'), where('patient_id', '==', 'p1'))));
  await deny('d1 cannot read p9, who never booked d1 (profile)', getDoc(doc(d1, 'Users/p9')));
  await deny('d1 cannot read p9, who never booked d1 (readings)', getDocs(query(collection(d1, 'Glucose_Logs'), where('patient_id', '==', 'p9'))));
  await deny('d1 cannot list every patient\'s readings', getDocs(collection(d1, 'Glucose_Logs')));
  await deny('d1 cannot list every patient profile', getDocs(collection(d1, 'Users')));
  await deny('d9, a verified doctor nobody booked, cannot read p1 (profile)', getDoc(doc(d9, 'Users/p1')));
  await deny('d9 cannot read p1 (readings)', getDocs(query(collection(d9, 'Glucose_Logs'), where('patient_id', '==', 'p1'))));
  await deny('d9 cannot read p2 either, who booked only d1', getDoc(doc(d9, 'Users/p2')));
  // the whole life of a share, with one patient (p9) who has no other bookings
  await allow('p9 requests a booking with d1 (the share is made in the same write)', book(p9, 'bk-p9', { patient: 'p9', n: 70 }));
  await allow('...and now d1 can read p9\'s profile', getDoc(doc(d1, 'Users/p9')));
  await allow('...and p9\'s readings', getDocs(query(collection(d1, 'Glucose_Logs'), where('patient_id', '==', 'p9'))));
  await deny('...but d9 still cannot', getDoc(doc(d9, 'Users/p9')));
  await deny('d1 cannot remove the share while the booking is live', deleteDoc(doc(d1, 'Care_Links/d1_p9')));
  await allow('d1 declines p9\'s request and drops the share in the same write', decline(d1, 'bk-p9', { patient: 'p9', n: 70, dropLink: true }));
  await deny('after the decline d1 can no longer read p9 (profile)', getDoc(doc(d1, 'Users/p9')));
  await deny('after the decline d1 can no longer read p9 (readings)', getDocs(query(collection(d1, 'Glucose_Logs'), where('patient_id', '==', 'p9'))));
  await allow('p9 can still read their own data', getDocs(query(collection(p9, 'Glucose_Logs'), where('patient_id', '==', 'p9'))));
  // a decline that drops the share while its booking is still live is refused
  await deny('d1 cannot drop a share whose booking it did not decline (the booking stays live)', (async () => {
    const batch = writeBatch(d1);
    batch.update(doc(d1, 'Bookings/bPendingB'), { queue_number: 2 });
    batch.delete(doc(d1, 'Care_Links/d1_p1'));
    return batch.commit();
  })());
  // the patient can stop sharing at any time
  await allow('p2 stops sharing with d1', deleteDoc(doc(p2, 'Care_Links/d1_p2')));
  await deny('...and then d1 cannot read p2', getDoc(doc(d1, 'Users/p2')));

  // ---- Care_Links: who may read and write one
  await allow('the patient reads their own link', getDoc(doc(p1, 'Care_Links/d1_p1')));
  await allow('the doctor reads a link that names them', getDoc(doc(d1, 'Care_Links/d1_p1')));
  await allow('an admin reads a link', getDoc(doc(a1, 'Care_Links/d1_p1')));
  await deny('another patient cannot read it', getDoc(doc(p2, 'Care_Links/d1_p1')));
  await deny('another doctor cannot read it', getDoc(doc(d9, 'Care_Links/d1_p1')));
  await deny('a doctor cannot make a share for themselves (nobody booked them)', setDoc(doc(d9, 'Care_Links/d9_p2'), { provider_id: 'd9', patient_id: 'p2', booking_id: 'bConfirmed', updated_at: serverTimestamp() }));
  await deny('a patient cannot share without a booking in the same write', setDoc(doc(p2, 'Care_Links/d9_p2'), { provider_id: 'd9', patient_id: 'p2', booking_id: 'bConfirmed', updated_at: serverTimestamp() }));
  await deny('a patient cannot share through someone else\'s booking', book(p2, 'bk-borrow', { patient: 'p2', n: 80, link: { booking_id: 'bConfirmed' } }));
  await deny('a share with a made-up document id is refused', book(p2, 'bk-badlink', { patient: 'p2', n: 81, linkId: 'd1_p9' }));
  await deny('a share naming a different doctor than the booking is refused', book(p2, 'bk-otherdoc', { patient: 'p2', n: 82, link: { provider_id: 'd9' }, linkId: 'd9_p2' }));
  await deny('a share with an extra field is refused', book(p2, 'bk-extra', { patient: 'p2', n: 83, link: { can_edit: true } }));
  await deny('a share whose fields name a different patient than the caller is refused', book(p2, 'bk-link-patient', { patient: 'p2', n: 95, link: { patient_id: 'p9' } }));
  await deny('a share with a client-chosen timestamp is refused', book(p2, 'bk-clock', { patient: 'p2', n: 84, link: { updated_at: Timestamp.fromMillis(1) } }));
  await deny('no booking can exist without its share', book(p2, 'bk-nolink', { patient: 'p2', n: 85, skip: ['link'] }));

  // ---- Booked_Slots: only the times, only through a booking
  await deny('anonymous cannot read taken times', getDocs(collection(anon, 'Booked_Slots')));
  await allow('a patient lists a doctor\'s taken times', getDocs(query(collection(p2, 'Booked_Slots'), where('provider_id', '==', 'd1'))));
  await deny('no booking can exist without its time slot', book(p2, 'bk-noslot', { patient: 'p2', n: 86, skip: ['slot'] }));
  await deny('a slot that names another booking is refused', book(p2, 'bk-slot-other', { patient: 'p2', n: 87, slot: { booking_id: 'bConfirmed' } }));
  await deny('a slot with a time different from the booking is refused', book(p2, 'bk-slot-time', { patient: 'p2', n: 88, slot: { scheduled_at: slotTime(89) }, slotId: slotIdOf('d1', slotTime(89)) }));
  await deny('a slot with a document id the rules would not build is refused', book(p2, 'bk-slot-id', { patient: 'p2', n: 90, slotId: 'my-own-slot-id' }));
  await deny('a slot for another doctor than the booking is refused', book(p2, 'bk-slot-doc', { patient: 'p2', n: 91, slot: { provider_id: 'd9' }, slotId: slotIdOf('d9', slotTime(91)) }));
  await deny('a slot created already free for a new booking is refused', book(p2, 'bk-slot-free', { patient: 'p2', n: 92, slot: { active: false } }));
  await deny('a slot with an extra field is refused', book(p2, 'bk-slot-extra', { patient: 'p2', n: 93, slot: { patient_name: 'Pat Two' } }));
  await deny('a stranger cannot take a slot on their own (no booking of theirs in the write)', setDoc(doc(p9, `Booked_Slots/${slotIdOf('d1', slotTime(94))}`), { provider_id: 'd1', scheduled_at: slotTime(94), booking_id: 'bConfirmed', active: true }));
  await deny('a patient cannot free the slot of a booking that is still live', updateDoc(doc(p1, `Booked_Slots/${slotIdOf('d1', slotTime(2))}`), { active: false }));
  await deny('a doctor cannot free the slot of a booking that is still live', updateDoc(doc(d1, `Booked_Slots/${slotIdOf('d1', slotTime(3))}`), { active: false }));
  await deny('nobody deletes a slot', deleteDoc(doc(p1, `Booked_Slots/${slotIdOf('d1', slotTime(3))}`)));

  // ---- Consultation_Notes: what the doctor wrote, for the two people on the booking only
  await allow('the patient reads the note of their consultation', getDoc(doc(p1, 'Consultation_Notes/bDone')));
  await allow('the doctor reads their own note', getDoc(doc(d1, 'Consultation_Notes/bDone')));
  await deny('another patient cannot read it', getDoc(doc(p2, 'Consultation_Notes/bDone')));
  await deny('another doctor cannot read it', getDoc(doc(d9, 'Consultation_Notes/bDone')));
  await deny('an admin cannot read it while nobody has reported the consultation (D58)', getDoc(doc(a1, 'Consultation_Notes/bDone')));
  await deny('anonymous cannot read it', getDoc(doc(anon, 'Consultation_Notes/bDone')));
  await allow('the doctor edits their note', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { summary: 'Edited.' })));
  await deny('the patient cannot edit it', setDoc(doc(p1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { summary: 'Edited by patient.' })));
  await deny('another doctor cannot write a note on d1\'s booking', setDoc(doc(d9, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd9')));
  await deny('no note for a booking still waiting for the doctor', setDoc(doc(d1, 'Consultation_Notes/bPendingB'), note('bPendingB', 'p1', 'd1')));
  await deny('a note that names a different patient is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p2', 'd1')));
  await deny('a note that names a different booking is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bConfirmed', 'p1', 'd1')));
  await deny('a note over 5,000 characters is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { summary: 'a'.repeat(5001) })));
  await deny('a note that is not text is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { summary: 42 })));
  await deny('a note with an extra field is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { visible_to_admin: true })));
  await deny('a note with a client-chosen timestamp is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { updated_at: Timestamp.fromMillis(1) })));
  await deny('a doctor whose email is not confirmed cannot write a note', setDoc(doc(d1Unconfirmed, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1')));
  await deny('nobody deletes a note', deleteDoc(doc(d1, 'Consultation_Notes/bDone')));

  // ---- D24: the patient's concern, the decline reason, and the split doctor notes
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await seedBooking(db, 'bD24a', { patient_id: 'p1', provider_id: 'd1', status: 'pending', payment_status: 'unpaid', fee: 500 }, 201);
    await seedBooking(db, 'bD24b', { patient_id: 'p1', provider_id: 'd1', status: 'pending', payment_status: 'unpaid', fee: 500 }, 202);
    await seedBooking(db, 'bD24c', { patient_id: 'p1', provider_id: 'd1', status: 'confirmed', payment_status: 'paid', fee: 500 }, 203);
  });
  const declineWith = (db, id, n, reason) => {
    const batch = writeBatch(db);
    batch.update(doc(db, 'Bookings', id), { status: 'declined', queue_number: null, decline_reason: reason });
    batch.update(doc(db, 'Booked_Slots', slotIdOf('d1', slotTime(n))), { active: false });
    return batch.commit();
  };
  await allow('a booking may carry the patient\'s short concern', book(p1, 'bk-d24-concern', { n: 210, booking: { concern: 'Spikes after breakfast.' } }));
  await deny('a concern over 300 characters is refused', book(p1, 'bk-d24-long', { n: 211, booking: { concern: 'a'.repeat(301) } }));
  await deny('a concern that is not text is refused', book(p1, 'bk-d24-num', { n: 212, booking: { concern: 42 } }));
  await deny('a patient cannot put a decline reason on a new booking', book(p1, 'bk-d24-fake', { n: 213, booking: { decline_reason: 'fake' } }));
  await deny('a new booking with any unknown field is refused', book(p1, 'bk-d24-extra', { n: 214, booking: { priority: 'urgent' } }));
  await deny('a decline reason over 500 characters is refused', declineWith(d1, 'bD24b', 202, 'a'.repeat(501)));
  await deny('a decline reason that is not text is refused', declineWith(d1, 'bD24b', 202, 42));
  await allow('the doctor declines with a reason, freeing the slot in the same write', declineWith(d1, 'bD24a', 201, 'Fully booked that week, please pick another day.'));
  await allow('the patient reads the reason on their booking', getDoc(doc(p1, 'Bookings/bD24a')));
  await deny('a reason without a decline is refused', updateDoc(doc(d1, 'Bookings/bD24c'), { decline_reason: 'not declining' }));
  await deny('the patient cannot write a decline reason', updateDoc(doc(p1, 'Bookings/bD24c'), { decline_reason: 'I declined myself' }));
  await allow('a note with advice and a follow-up date', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { advice: 'Keep logging bedtime readings.', follow_up_at: Timestamp.fromMillis(SLOT_START + 14 * 86400000) })));
  await allow('a note whose follow-up is cleared (null)', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { advice: '', follow_up_at: null })));
  await deny('advice over 2,000 characters is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { advice: 'a'.repeat(2001) })));
  await deny('advice that is not text is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { advice: 7 })));
  await deny('a follow-up that is not a date is refused', setDoc(doc(d1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { follow_up_at: 'next week' })));
  await deny('the patient still cannot write advice', setDoc(doc(p1, 'Consultation_Notes/bDone'), note('bDone', 'p1', 'd1', { advice: 'Eat cake.' })));
  // ---- D25: health-profile values and reading limits
  const pLegacy = signedIn('pLegacy').firestore();
  await allow('D25: a profile may store Prediabetes', updateDoc(doc(p1, 'Users/p1'), { diabetes_type: 'Prediabetes' }));
  await deny('D25: the old label Pre-Diabetic is refused', updateDoc(doc(p1, 'Users/p1'), { diabetes_type: 'Pre-Diabetic' }));
  await deny('D25: an unknown diabetes type is refused', updateDoc(doc(p1, 'Users/p1'), { diabetes_type: 'Type 3' }));
  await allow('D25: allergies may be None', updateDoc(doc(p1, 'Users/p1'), { allergies: 'None' }));
  await allow('D25: allergies may be a list', updateDoc(doc(p1, 'Users/p1'), { allergies: 'Peanuts, Shellfish' }));
  await deny('D25: allergies cannot be cleared to an empty string', updateDoc(doc(p1, 'Users/p1'), { allergies: '' }));
  await deny('D25: allergies over 500 characters are refused', updateDoc(doc(p1, 'Users/p1'), { allergies: 'a'.repeat(501) }));
  await allow('D25: birthdate as a date', updateDoc(doc(p1, 'Users/p1'), { birthdate: Timestamp.fromDate(new Date('1985-03-15')) }));
  await deny('D25: birthdate saved as text (the old blank-save bug) is refused', updateDoc(doc(p1, 'Users/p1'), { birthdate: '' }));
  await deny('D25: activity level outside the list is refused', updateDoc(doc(p1, 'Users/p1'), { activity_level: '' }));
  await deny('D25: dietary preference outside the list is refused', updateDoc(doc(p1, 'Users/p1'), { dietary_preference: 'Keto' }));
  await allow('D25: an old profile can still change other fields', updateDoc(doc(pLegacy, 'Users/pLegacy'), { full_name: 'Legacy Renamed' }));
  await allow('D25: an old profile can move to Prediabetes', updateDoc(doc(pLegacy, 'Users/pLegacy'), { diabetes_type: 'Prediabetes' }));
  // ---- D40: two diets, and the ingredients someone does not eat
  await allow('D40: a diet of Vegetarian', updateDoc(doc(p1, 'Users/p1'), { dietary_preference: 'Vegetarian' }));
  await allow('D40: a diet of Everything', updateDoc(doc(p1, 'Users/p1'), { dietary_preference: 'Everything' }));
  await deny('D40: Diabetic Diet can no longer be written', updateDoc(doc(p1, 'Users/p1'), { dietary_preference: 'Diabetic Diet' }));
  await deny('D40: No Pork can no longer be written (pork is an ingredient not eaten now)', updateDoc(doc(p1, 'Users/p1'), { dietary_preference: 'No Pork' }));
  await allow('D40: an old profile that still says No Pork can change its other fields', updateDoc(doc(pLegacy, 'Users/pLegacy'), { full_name: 'Legacy Again' }));
  await allow('D40: ingredients not eaten, as text', updateDoc(doc(p1, 'Users/p1'), { disliked_ingredients: 'Pork, Bitter gourd' }));
  await allow('D40: no ingredients not eaten (an empty text is an answer)', updateDoc(doc(p1, 'Users/p1'), { disliked_ingredients: '' }));
  await deny('D40: ingredients not eaten over 300 characters are refused', updateDoc(doc(p1, 'Users/p1'), { disliked_ingredients: 'a'.repeat(301) }));
  await deny('D40: ingredients not eaten that are not text are refused', updateDoc(doc(p1, 'Users/p1'), { disliked_ingredients: ['Pork'] }));
  await deny('D25: a new profile cannot be created with an empty allergy list', setDoc(doc(signedIn('pNew').firestore(), 'Users/pNew'), { full_name: 'New', role: 'patient', allergies: '' }));
  for (const [value, ok] of [[20, true], [600, true], [19, false], [601, false], [9999, false], [1.5, false], [120.5, false]]) {
    await check(`D25: a reading of ${value} mg/dL is ${ok ? 'saved' : 'refused'}`, addDoc(collection(p1, 'Glucose_Logs'), { patient_id: 'p1', reading_mgdl: value, context: 'before_meal', ...readingTimes() }), ok);
  }
  // Honest edit records (D44), so only the value decides these two.
  const g1Now = { reading_mgdl: 115, context: 'before_meal', notes: '' };
  await deny('D25: editing a reading to an impossible value is refused', editReading(p1, 'g1', 2, g1Now, { ...g1Now, reading_mgdl: 0 }));
  await allow('D25: editing a reading to a possible value', editReading(p1, 'g1', 2, g1Now, { ...g1Now, reading_mgdl: 145 }));

  // ---- D26: a booking must be in the future by the server's clock. SLOT_START is 30 days ahead (on the hour), so
  // slot -1442 is about an hour ago, -1438 about an hour from now.
  await deny('D26: a booking for a time that has already passed is refused', book(p1, 'bk-d26-past', { n: -1442 }));
  await deny('D26: a booking 30 days in the past is refused', book(p1, 'bk-d26-old', { n: -2880 }));
  await allow('D26: a booking an hour from now is allowed', book(p1, 'bk-d26-soon', { n: -1438 }));

  // ---- D44: a reading's edit history cannot be skipped, faked, rewritten or erased
  await allow('D44: p1 logs a reading of 280 (with notes)', setDoc(doc(p1, 'Glucose_Logs/gEdit'), { patient_id: 'p1', reading_mgdl: 280, context: 'after_meal', notes: 'after lunch', ...readingTimes() }));
  const was = { reading_mgdl: 280, context: 'after_meal', notes: 'after lunch' };
  const now = { reading_mgdl: 120, context: 'after_meal', notes: 'after lunch' };
  await deny('D44: a new reading cannot start with an edit count', addDoc(collection(p1, 'Glucose_Logs'), { patient_id: 'p1', reading_mgdl: 120, context: 'before_meal', edit_count: 3, ...readingTimes() }));
  await deny('D44: the record cannot lie about the value before', editReading(p1, 'gEdit', 1, was, now, { record: { previous_reading_mgdl: 120 } }));
  await deny('D44: the record cannot lie about the value after', editReading(p1, 'gEdit', 1, was, now, { record: { reading_mgdl: 280 } }));
  await deny('D44: the record cannot lie about the meal context before', editReading(p1, 'gEdit', 1, was, now, { record: { previous_context: 'before_meal' } }));
  await deny('D44: the record cannot lie about the notes before', editReading(p1, 'gEdit', 1, was, now, { record: { previous_notes: '' } }));
  await deny('D44: the record cannot be backdated (the time must be the server\'s)', editReading(p1, 'gEdit', 1, was, now, { record: { edited_at: Timestamp.fromMillis(Date.now() - 86400000) } }));
  await deny('D44: the record cannot carry extra fields', editReading(p1, 'gEdit', 1, was, now, { record: { reason: 'typo' } }));
  const recordWithoutOldNotes = () => {
    const batch = writeBatch(p1);
    batch.update(doc(p1, 'Glucose_Logs/gEdit'), { ...now, edit_count: 1 });
    batch.set(doc(p1, 'Glucose_Logs/gEdit/Edits/1'), { previous_reading_mgdl: 280, previous_context: 'after_meal', ...now, edited_at: serverTimestamp() });
    return batch.commit();
  };
  await deny('D44: the record cannot leave a field out', recordWithoutOldNotes());
  await deny('D44: the count cannot skip a number', editReading(p1, 'gEdit', 2, was, now));
  await deny('D44: the record must be filed under the edit it records', editReading(p1, 'gEdit', 1, was, now, { recordId: 7 }));
  await deny('D44: a record cannot be written without changing the reading', editReading(p1, 'gEdit', 1, was, now, { skipLog: true }));
  await deny('D44: another patient cannot change the reading, even with a record', editReading(p2, 'gEdit', 1, was, now));
  await allow('D44: p1 changes 280 to 120 and the record keeps both numbers', editReading(p1, 'gEdit', 1, was, now));
  await allow('D44: p1 reads the edit history', getDocs(collection(p1, 'Glucose_Logs/gEdit/Edits')));
  await allow('D44: a doctor p1 booked reads the edit history', getDocs(collection(d1, 'Glucose_Logs/gEdit/Edits')));
  await allow('D44: an admin reads the edit history', getDocs(collection(a1, 'Glucose_Logs/gEdit/Edits')));
  await deny('D44: a doctor p1 never booked cannot read it', getDocs(collection(d9, 'Glucose_Logs/gEdit/Edits')));
  await deny('D44: an unverified doctor cannot read it', getDocs(collection(d5, 'Glucose_Logs/gEdit/Edits')));
  await deny('D44: another patient cannot read it', getDocs(collection(p2, 'Glucose_Logs/gEdit/Edits')));
  await deny('D44: p1 cannot rewrite a record', updateDoc(doc(p1, 'Glucose_Logs/gEdit/Edits/1'), { previous_reading_mgdl: 120 }));
  await deny('D44: p1 cannot delete a record and keep the reading', deleteDoc(doc(p1, 'Glucose_Logs/gEdit/Edits/1')));
  await deny('D44: p1 cannot reset the edit count', updateDoc(doc(p1, 'Glucose_Logs/gEdit'), { edit_count: 0 }));
  await deny('D44: p1 cannot move the reading to another time', updateDoc(doc(p1, 'Glucose_Logs/gEdit'), { logged_at: Timestamp.now() }));
  await allow('D44: saving the class alone needs no record (nothing the reading says changed)', updateDoc(doc(p1, 'Glucose_Logs/gEdit'), { interpretation: 'normal' }));
  const later = { reading_mgdl: 120, context: 'before_meal', notes: 'meter was wrong' };
  await allow('D44: a second change (meal context and notes) adds record 2', editReading(p1, 'gEdit', 2, now, later));
  await deny('D44: a third change cannot overwrite record 2', editReading(p1, 'gEdit', 2, later, { ...later, reading_mgdl: 130 }));
  const deleteWithHistory = () => {
    const batch = writeBatch(p1);
    batch.delete(doc(p1, 'Glucose_Logs/gEdit/Edits/1'));
    batch.delete(doc(p1, 'Glucose_Logs/gEdit/Edits/2'));
    batch.delete(doc(p1, 'Glucose_Logs/gEdit'));
    return batch.commit();
  };
  await allow('D44: p1 deletes the reading together with its history', deleteWithHistory());

  // ---- D45: family contacts (private to the patient) and family alert outcomes (written only by the server)
  const contactsDoc = (contacts, extra = {}) => ({ user_id: 'p1', contacts, updated_at: serverTimestamp(), ...extra });
  const maria = { name: 'Maria', relationship: 'Mother', phone: '+639171234567' };
  const jose = { name: 'Jose', phone: '+639181234567' };
  await allow('D45: p1 saves two family contacts', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([maria, jose])));
  await allow('D45: p1 reads their own contacts', getDoc(doc(p1, 'Emergency_Contacts/p1')));
  await allow('D45: p1 saves no contacts at all (they are optional)', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([])));
  await deny('D45: a third contact is refused', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([maria, jose, { name: 'Ana', phone: '+639191234567' }])));
  await deny('D45: a number that is not a Philippine mobile number is refused', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([{ name: 'X', phone: '+15551234567' }])));
  await deny('D45: a local-format number must be saved as +639…', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([{ name: 'X', phone: '09171234567' }])));
  await deny('D45: the same number twice is refused', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([maria, { ...jose, phone: maria.phone }])));
  await deny('D45: a contact with no name is refused', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([{ name: '', phone: '+639171234567' }])));
  await deny('D45: a contact with extra fields is refused', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([{ ...maria, email: 'm@x.com' }])));
  await deny('D45: the document cannot carry extra fields', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([maria], { notes: 'x' })));
  await deny('D45: the time must be the server\'s', setDoc(doc(p1, 'Emergency_Contacts/p1'), contactsDoc([maria], { updated_at: Timestamp.now() })));
  await deny('D45: p1 cannot save contacts for p2', setDoc(doc(p1, 'Emergency_Contacts/p2'), { ...contactsDoc([maria]), user_id: 'p2' }));
  await deny('D45: a doctor p1 booked cannot read p1\'s family contacts', getDoc(doc(d1, 'Emergency_Contacts/p1')));
  await deny('D45: another patient cannot read them', getDoc(doc(p2, 'Emergency_Contacts/p1')));
  await deny('D45: an admin cannot read them either', getDoc(doc(a1, 'Emergency_Contacts/p1')));

  // Since 2026-12-02 the alert is texted by the patient's own phone and nothing records it in Firestore, so the old
  // server-written Family_Alerts collection is closed like any unknown collection.
  await deny('D45: Family_Alerts is no longer readable', getDoc(doc(p1, 'Family_Alerts/anything')));
  await deny('D45: Family_Alerts is no longer writable', setDoc(doc(p1, 'Family_Alerts/fake'), { patient_id: 'p1', status: 'sent' }));

  // ---- D46 (QA run 2026-11-16): a consultation fee from 0 to 20,000 (ADM-005), a reading's time at most 5 minutes past
  // the server's clock (DOC-012), and a birthdate that fits the account (PAT-001)
  const feeDoctor = (uid, fee) => setDoc(doc(asDoctor(uid), `Providers/${uid}`),
    { full_name: 'Fee Test', is_verified: false, is_active: true, ...(fee === undefined ? {} : { consultation_fee: fee }) });
  await deny('ADM-005: a doctor profile cannot be created with a fee of -100', feeDoctor('dFeeNeg', -100));
  await deny('ADM-005: a doctor profile cannot be created with a fee of -1', feeDoctor('dFeeNeg1', -1));
  await deny('ADM-005: a doctor profile cannot be created with a fee above 20,000', feeDoctor('dFeeHigh', 20001));
  await deny('ADM-005: a fee written as text is refused', feeDoctor('dFeeText', '500'));
  await allow('ADM-005: a doctor profile with a fee of 500', feeDoctor('dFee500', 500));
  await allow('ADM-005: a doctor profile with a fee of 20,000 (the ceiling)', feeDoctor('dFeeMax', 20000));
  await allow('ADM-005: a doctor profile with a fee of 0 (not set yet; such a doctor is not listed)', feeDoctor('dFeeZero', 0));
  await allow('ADM-005: a doctor profile with no fee (a doctor who signs up)', feeDoctor('dFeeNone'));
  await deny('ADM-005: a doctor cannot change their fee to -100', updateDoc(doc(asDoctor('dFee500'), 'Providers/dFee500'), { consultation_fee: -100 }));
  await deny('ADM-005: a doctor cannot change their fee to 20,000.01', updateDoc(doc(asDoctor('dFee500'), 'Providers/dFee500'), { consultation_fee: 20000.01 }));
  await allow('ADM-005: a doctor changes their fee to 750.50', updateDoc(doc(asDoctor('dFee500'), 'Providers/dFee500'), { consultation_fee: 750.5 }));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'Providers/dFeeOld'), { full_name: 'Old Fee', is_verified: true, is_active: true, consultation_fee: -100 }));
  await allow('ADM-005: a doctor with an old negative fee can still change their city', updateDoc(doc(asDoctor('dFeeOld'), 'Providers/dFeeOld'), { city: 'Cebu' }));
  await allow('ADM-005: ...and can correct the fee', updateDoc(doc(asDoctor('dFeeOld'), 'Providers/dFeeOld'), { consultation_fee: 500 }));
  // Add Provider (UT-A006) writes the new doctor's Users and Providers documents in ONE batch, as the new doctor.
  const addProviderBatch = (uid, fee) => {
    const db = asDoctor(uid);
    const batch = writeBatch(db);
    batch.set(doc(db, `Users/${uid}`), { full_name: 'Added Dr', email: `${uid}@test.com`, role: 'doctor', is_active: true, onboarding_completed: true, created_at: serverTimestamp() });
    batch.set(doc(db, `Providers/${uid}`), { full_name: 'Added Dr', specialty: 'Endocrinologist', prc_license_number: '0123456', city: 'Cebu', consultation_fee: fee, is_verified: false, is_active: true, created_at: serverTimestamp() });
    return batch.commit();
  };
  await deny('ADM-005: Add Provider with a fee of -100 is refused', addProviderBatch('dAddNeg', -100));
  await allow('ADM-005: ...and the refused batch leaves no Users document behind', env.withSecurityRulesDisabled(async (ctx) => {
    if ((await getDoc(doc(ctx.firestore(), 'Users/dAddNeg'))).exists()) throw new Error('a Users document was left behind');
  }));
  await allow('ADM-005: Add Provider with a fee of 500', addProviderBatch('dAdd500', 500));

  const minutesFromNow = (n) => Timestamp.fromMillis(Date.now() + n * 60 * 1000);
  const newReading = (over = {}) => ({ patient_id: 'p1', reading_mgdl: 120, context: 'before_meal', notes: '', ...readingTimes(), ...over });
  await allow('DOC-012: a reading dated now', addDoc(collection(p1, 'Glucose_Logs'), newReading()));
  await allow('DOC-012: a phone clock 2 minutes fast is tolerated', addDoc(collection(p1, 'Glucose_Logs'), newReading({ logged_at: minutesFromNow(2) })));
  await allow('DOC-012: a reading from 3 days ago (kept offline, sent later)', addDoc(collection(p1, 'Glucose_Logs'), newReading({ logged_at: minutesFromNow(-3 * 24 * 60) })));
  await allow('DOC-012: a reading dated by the server\'s own clock (the app\'s second try for a fast phone clock)', addDoc(collection(p1, 'Glucose_Logs'), newReading({ logged_at: serverTimestamp() })));
  await deny('DOC-012: a reading dated tomorrow is refused', addDoc(collection(p1, 'Glucose_Logs'), newReading({ logged_at: minutesFromNow(24 * 60) })));
  await deny('DOC-012: a reading 10 minutes in the future is refused', addDoc(collection(p1, 'Glucose_Logs'), newReading({ logged_at: minutesFromNow(10) })));
  await deny('DOC-012: a reading with no time is refused', addDoc(collection(p1, 'Glucose_Logs'), without(newReading(), 'logged_at')));
  await deny('DOC-012: a reading whose time is text is refused', addDoc(collection(p1, 'Glucose_Logs'), newReading({ logged_at: '2026-11-17 10:00' })));
  await deny('DOC-012: created_at must be the server\'s time, not a backdated one', addDoc(collection(p1, 'Glucose_Logs'), newReading({ created_at: minutesFromNow(-60) })));
  await deny('DOC-012: created_at cannot be left out', addDoc(collection(p1, 'Glucose_Logs'), without(newReading(), 'created_at')));

  const yearsAgo = (years) => { const date = new Date(); date.setFullYear(date.getFullYear() - years); return Timestamp.fromDate(date); };
  const januaryFirstThisYear = Timestamp.fromDate(new Date(new Date().getFullYear(), 0, 1));
  // p1 is an account "for me" (account_type self, set earlier in this file); pMinorApproved is a child's account; p9 has
  // no account_type, like the accounts made before D16.
  await allow('PAT-001: an account for me stores a birthdate 40 years ago', updateDoc(doc(p1, 'Users/p1'), { birthdate: yearsAgo(40) }));
  await allow('PAT-001: an account for me stores a birthdate exactly 18 years ago', updateDoc(doc(p1, 'Users/p1'), { birthdate: yearsAgo(18) }));
  await deny('PAT-001: an account for me cannot store January 1 of this year (the wheel bug)', updateDoc(doc(p1, 'Users/p1'), { birthdate: januaryFirstThisYear }));
  await deny('PAT-001: an account for me cannot store a 17-year-old\'s birthdate', updateDoc(doc(p1, 'Users/p1'), { birthdate: yearsAgo(17) }));
  await allow('PAT-001: a child\'s account stores a 10-year-old\'s birthdate', updateDoc(doc(pMinorApproved, 'Users/pMinorApproved'), { birthdate: yearsAgo(10) }));
  await deny('PAT-001: a child\'s account cannot store an adult\'s birthdate', updateDoc(doc(pMinorApproved, 'Users/pMinorApproved'), { birthdate: yearsAgo(30) }));
  await deny('PAT-001: a birthdate in the future is refused', updateDoc(doc(pMinorApproved, 'Users/pMinorApproved'), { birthdate: minutesFromNow(3 * 24 * 60) }));
  await allow('PAT-001: an account with no account_type counts as for me: 1990 is fine', updateDoc(doc(asDoctor('p9'), 'Users/p9'), { birthdate: Timestamp.fromDate(new Date(1990, 4, 1)) }));
  await deny('PAT-001: ...and a 2020 birthdate is refused', updateDoc(doc(asDoctor('p9'), 'Users/p9'), { birthdate: Timestamp.fromDate(new Date(2020, 4, 1)) }));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'Users/pOldBirth'), { full_name: 'Old Birth', role: 'patient', is_active: true, account_type: 'self', birthdate: januaryFirstThisYear }));
  const pOldBirth = signedIn('pOldBirth').firestore();
  await allow('PAT-001: a profile with an old wrong birthdate can still change its other fields', updateDoc(doc(pOldBirth, 'Users/pOldBirth'), { diabetes_type: 'Type 2' }));
  await allow('PAT-001: ...and can correct the birthdate', updateDoc(doc(pOldBirth, 'Users/pOldBirth'), { birthdate: yearsAgo(35) }));

  // ---- the doctor's wallet (D47): only the server moves money; a wallet below 0 blocks new bookings
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'Providers/dWallet'), { full_name: 'Dr Wallet', is_verified: true, is_active: true, consultation_fee: 500 });
    await setDoc(doc(db, 'Wallets/dWallet'), { balance: -75 });
    await setDoc(doc(db, 'Providers/dZero'), { full_name: 'Dr Zero', is_verified: true, is_active: true, consultation_fee: 500 });
    await setDoc(doc(db, 'Wallets/dZero'), { balance: 0 });
    await setDoc(doc(db, 'Wallet_Transactions/dWallet_tx1'), { provider_id: 'dWallet', type: 'commission', amount: -75 });
  });
  const dWallet = signedIn('dWallet').firestore();
  await deny('D47: a doctor whose wallet is below 0 cannot be booked', book(p1, 'bk-wallet-neg', { provider: 'dWallet', n: 300 }));
  await allow('D47: a doctor at exactly 0 can be booked', book(p1, 'bk-wallet-zero', { provider: 'dZero', n: 301 }));
  await allow('D47: a doctor with no wallet yet can be booked (d1)', book(p2, 'bk-wallet-none', { n: 302, patient: 'p2' }));
  await allow('D47: the doctor reads their own wallet', getDoc(doc(dWallet, 'Wallets/dWallet')));
  await allow('D47: an admin reads a wallet', getDoc(doc(a1, 'Wallets/dWallet')));
  await deny('D47: a patient cannot read a doctor\'s wallet', getDoc(doc(p1, 'Wallets/dWallet')));
  await deny('D47: another doctor cannot read the wallet', getDoc(doc(d1, 'Wallets/dWallet')));
  await deny('D47: the doctor cannot write their own balance', setDoc(doc(dWallet, 'Wallets/dWallet'), { balance: 1000 }));
  await deny('D47: an admin cannot write a balance from the panel either', updateDoc(doc(a1, 'Wallets/dWallet'), { balance: 0 }));
  await allow('D47: the doctor reads their own transactions', getDocs(query(collection(dWallet, 'Wallet_Transactions'), where('provider_id', '==', 'dWallet'))));
  await deny('D47: a patient cannot list a doctor\'s transactions', getDocs(query(collection(p1, 'Wallet_Transactions'), where('provider_id', '==', 'dWallet'))));
  await deny('D47: the doctor cannot add a transaction', addDoc(collection(dWallet, 'Wallet_Transactions'), { provider_id: 'dWallet', type: 'topup', amount: 1000 }));
  await deny('D47: the doctor cannot unblock themselves on their profile', updateDoc(doc(dWallet, 'Providers/dWallet'), { wallet_blocked: false }));
  await allow('D47: ...but can still edit the rest of their profile', updateDoc(doc(dWallet, 'Providers/dWallet'), { city: 'Cebu City' }));
  // The payout account (D47): the doctor saves it; only a known bank or GCash, a name and the last 4 digits.
  const payout = (fields = {}) => ({ kind: 'bank', provider_name: 'BDO', account_name: 'Dr Wallet', last4: '4821', updated_at: serverTimestamp(), ...fields });
  await allow('D47: the doctor saves a bank payout account', setDoc(doc(dWallet, 'Payout_Accounts/dWallet'), payout()));
  await allow('D47: ...and can change it to GCash', setDoc(doc(dWallet, 'Payout_Accounts/dWallet'), payout({ kind: 'gcash', provider_name: 'GCash', last4: '4567' })));
  await deny('D47: a full account number cannot be stored', setDoc(doc(dWallet, 'Payout_Accounts/dWallet'), payout({ last4: '001234564821' })));
  await deny('D47: no extra fields (e.g. account_number)', setDoc(doc(dWallet, 'Payout_Accounts/dWallet'), payout({ account_number: '001234564821' })));
  await deny('D47: an unknown bank is refused', setDoc(doc(dWallet, 'Payout_Accounts/dWallet'), payout({ provider_name: 'Fake Bank' })));
  await deny('D47: GCash must be kind gcash', setDoc(doc(dWallet, 'Payout_Accounts/dWallet'), payout({ provider_name: 'GCash' })));
  await deny('D47: a patient cannot create a payout account', setDoc(doc(p1, 'Payout_Accounts/p1'), payout()));
  await deny('D47: nobody saves an account for another doctor', setDoc(doc(d1, 'Payout_Accounts/dWallet'), payout()));
  await allow('D47: the doctor reads their payout account', getDoc(doc(dWallet, 'Payout_Accounts/dWallet')));
  await allow('D47: an admin reads a payout account', getDoc(doc(a1, 'Payout_Accounts/dWallet')));
  await deny('D47: a patient cannot read a payout account', getDoc(doc(p1, 'Payout_Accounts/dWallet')));

  // ---- the doctor's mobile number on their own Users doc (D49)
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'Users/dWallet'), { full_name: 'Dr Wallet', role: 'doctor', onboarding_completed: true });
  });
  await allow('D49: the doctor saves a mobile number', updateDoc(doc(dWallet, 'Users/dWallet'), { phone_number: '+639171234567' }));
  await allow('D49: ...and can clear it', updateDoc(doc(dWallet, 'Users/dWallet'), { phone_number: '' }));
  await deny('D49: a number in another form is refused', updateDoc(doc(dWallet, 'Users/dWallet'), { phone_number: '0917 123 4567' }));
  await deny('D49: a landline or short number is refused', updateDoc(doc(dWallet, 'Users/dWallet'), { phone_number: '+63321234567' }));
  await deny('D49: a patient cannot read the doctor\'s number', getDoc(doc(p1, 'Users/dWallet')));

  // ---- D51: Report a problem, and flagging the other person on a shared booking (Table 31 #6)
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'Users/d1'), { full_name: 'Dr One', role: 'doctor' });
    await setDoc(doc(ctx.firestore(), 'Users/d5'), { full_name: 'Dr Five', role: 'doctor' });
  });
  const report = (reporter, over = {}) => ({
    reporter_id: reporter, reporter_role: 'patient', category: 'app_problem',
    message: 'The chart does not load on my phone.', status: 'open', created_at: serverTimestamp(), ...over,
  });
  const flagDoctor = (over = {}) => report('p1', { category: 'doctor_conduct', reported_user_id: 'd1', booking_id: 'bConfirmed', message: 'The doctor did not join the call.', ...over });
  const flagPatient = (over = {}) => report('d1', { reporter_role: 'doctor', category: 'patient_conduct', reported_user_id: 'p1', booking_id: 'bConfirmed', message: 'The patient was abusive in chat.', ...over });
  await allow('D51: p1 reports an app problem', setDoc(doc(p1, 'Reports/r1'), report('p1')));
  await allow('D51: p1 reads their own report', getDoc(doc(p1, 'Reports/r1')));
  await allow('D51: p1 lists their own reports', getDocs(query(collection(p1, 'Reports'), where('reporter_id', '==', 'p1'))));
  await deny('D51: p2 cannot read p1\'s report', getDoc(doc(p2, 'Reports/r1')));
  await deny('D51: the doctor cannot read a report they are not the reporter of', getDoc(doc(d1, 'Reports/r1')));
  await allow('D51: an admin reads any report', getDoc(doc(a1, 'Reports/r1')));
  await allow('D51: an admin lists all reports', getDocs(collection(a1, 'Reports')));
  await allow('D51: an unconfirmed account can still report a problem', setDoc(doc(signedIn('p2', { email_verified: false }).firestore(), 'Reports/rUnconfirmed'), report('p2')));
  await allow('D51: ...even before it has a profile (it counts as a patient)', setDoc(doc(signedIn('pNoProfile', { email_verified: false }).firestore(), 'Reports/rNoProfile'), report('pNoProfile')));
  await deny('D51: ...and such an account cannot call itself a doctor', setDoc(doc(signedIn('pNoProfile2', { email_verified: false }).firestore(), 'Reports/rNoProfile2'), report('pNoProfile2', { reporter_role: 'doctor' })));
  await deny('D51: anonymous cannot report', setDoc(doc(anon, 'Reports/rAnon'), report('nobody')));
  await deny('D51: a report cannot be filed in someone else\'s name', setDoc(doc(p1, 'Reports/r2'), report('p2')));
  await deny('D51: a patient cannot label themselves a doctor', setDoc(doc(p1, 'Reports/r3'), report('p1', { reporter_role: 'doctor' })));
  await deny('D51: a report cannot start resolved', setDoc(doc(p1, 'Reports/r4'), report('p1', { status: 'resolved' })));
  await deny('D51: a message under 10 characters is refused', setDoc(doc(p1, 'Reports/r5'), report('p1', { message: 'broken' })));
  await deny('D51: a message over 1,000 characters is refused', setDoc(doc(p1, 'Reports/r6'), report('p1', { message: 'x'.repeat(1001) })));
  await deny('D51: an unknown category is refused', setDoc(doc(p1, 'Reports/r7'), report('p1', { category: 'spam' })));
  await deny('D51: the time must be the server\'s', setDoc(doc(p1, 'Reports/r8'), report('p1', { created_at: Timestamp.now() })));
  await deny('D51: no extra fields (e.g. admin_reply)', setDoc(doc(p1, 'Reports/r9'), report('p1', { admin_reply: 'Fixed!' })));
  await deny('D51: an app problem cannot name a person', setDoc(doc(p1, 'Reports/r10'), report('p1', { reported_user_id: 'd1', booking_id: 'bConfirmed' })));
  // A conduct report is filed as "<bookingId>_<reporterId>" (D58), so the refusals below use that id: each is refused
  // for the reason its name gives, not for a wrong id.
  await deny('D51: a conduct report needs the person', setDoc(doc(p1, 'Reports/bConfirmed_p1'), without(flagDoctor(), 'reported_user_id')));
  await deny('D51: a conduct report needs the booking', setDoc(doc(p1, 'Reports/bConfirmed_p1'), without(flagDoctor(), 'booking_id')));
  await deny('D51: p2 cannot flag a doctor through a booking that is not theirs', setDoc(doc(p2, 'Reports/bConfirmed_p2'), { ...flagDoctor(), reporter_id: 'p2' }));
  await deny('D51: p1 cannot flag a doctor who is not on the booking', setDoc(doc(p1, 'Reports/bConfirmed_p1'), flagDoctor({ reported_user_id: 'd2' })));
  await deny('D51: a patient cannot use "patient conduct" to flag another patient', setDoc(doc(p1, 'Reports/bConfirmed_p1'), flagDoctor({ category: 'patient_conduct', reported_user_id: 'p2' })));
  await deny('D51: a doctor cannot flag a patient through a booking that is not theirs', setDoc(doc(signedIn('d5').firestore(), 'Reports/bConfirmed_d5'), { ...flagPatient(), reporter_id: 'd5' }));
  await deny('D58: a conduct report under any other id is refused', setDoc(doc(p1, 'Reports/rFlagDoctor'), flagDoctor()));
  await deny('D58: ...including the id of the other person\'s report', setDoc(doc(p1, 'Reports/bConfirmed_d1'), flagDoctor()));
  await deny('D58: a doctor cannot take the id of the patient\'s report with a general report (to stop them reporting)', setDoc(doc(d1, 'Reports/bDone_p1'), report('d1', { reporter_role: 'doctor' })));
  await deny('D58: ...nor with a conduct report of their own', setDoc(doc(d1, 'Reports/bDone_p1'), flagPatient({ booking_id: 'bDone' })));
  await allow('D51: p1 flags the doctor of their booking', setDoc(doc(p1, 'Reports/bConfirmed_p1'), flagDoctor()));
  await allow('D51: the doctor flags the patient of their booking', setDoc(doc(d1, 'Reports/bConfirmed_d1'), flagPatient()));
  await deny('D58: one conduct report per person per booking (a second one would overwrite the first)', setDoc(doc(p1, 'Reports/bConfirmed_p1'), flagDoctor({ message: 'And another thing happened.' })));
  await deny('D51: the reporter cannot change their report', updateDoc(doc(p1, 'Reports/r1'), { message: 'Something else entirely.' }));
  await deny('D51: the reporter cannot resolve their own report', updateDoc(doc(p1, 'Reports/r1'), { status: 'resolved' }));
  await allow('D51: an admin replies and resolves under their own name', updateDoc(doc(a1, 'Reports/r1'), { status: 'resolved', admin_reply: 'Fixed in the latest update.', resolved_by: 'a1', resolved_at: serverTimestamp() }));
  await deny('D51: an admin cannot resolve in another admin\'s name', updateDoc(doc(a1, 'Reports/bConfirmed_p1'), { status: 'resolved', resolved_by: 'a-someone-else' }));
  await deny('D51: an admin cannot rewrite what the reporter said', updateDoc(doc(a1, 'Reports/bConfirmed_p1'), { message: 'Edited by admin.' }));
  await deny('D51: an admin reply over 1,000 characters is refused', updateDoc(doc(a1, 'Reports/bConfirmed_p1'), { admin_reply: 'x'.repeat(1001) }));
  await allow('D51: an admin reopens a report', updateDoc(doc(a1, 'Reports/r1'), { status: 'open' }));
  await deny('D51: nobody deletes a report, not even an admin', deleteDoc(doc(a1, 'Reports/r1')));

  // ---- D58: an admin investigating a conduct report reads that consultation's chat and notes, after recording it
  // bConfirmed now has reports both ways (bConfirmed_p1, bConfirmed_d1); bDone has none.
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'Admins/a1'), { full_name: 'Admin One', role: 'super_admin' });
    await setDoc(doc(ctx.firestore(), 'Admins/a2'), { full_name: 'Admin Two', role: 'admin' });
    await setDoc(doc(ctx.firestore(), 'Consultation_Notes/bConfirmed'), { booking_id: 'bConfirmed', patient_id: 'p1', provider_id: 'd1', summary: 'Notes.', updated_at: Timestamp.now() });
  });
  const a2 = signedIn('a2').firestore();
  const chatOf = (db, bookingId) => getDocs(query(collection(db, 'Messages'), where('booking_id', '==', bookingId)));
  const opening = (bookingId, admin = 'a1', over = {}) => ({
    admin_id: admin, admin_name: admin === 'a1' ? 'Admin One' : 'Admin Two', booking_id: bookingId, report_id: `${bookingId}_p1`,
    first_opened_at: serverTimestamp(), last_opened_at: serverTimestamp(), open_count: 1, ...over,
  });
  const logOf = (db, bookingId, admin = 'a1') => doc(db, `Admin_Access_Log/${bookingId}_${admin}`);

  await deny('D58: before recording it, an admin cannot read the reported chat', chatOf(a1, 'bConfirmed'));
  await deny('D58: ...nor the doctor\'s notes', getDoc(doc(a1, 'Consultation_Notes/bConfirmed')));
  await deny('D58: no record for a consultation nobody reported', setDoc(logOf(a1, 'bDone'), opening('bDone')));
  await deny('D58: no record that names a report on another booking', setDoc(logOf(a1, 'bDone'), opening('bDone', 'a1', { report_id: 'bConfirmed_p1' })));
  await deny('D58: no record in another admin\'s name', setDoc(logOf(a1, 'bConfirmed', 'a2'), opening('bConfirmed', 'a2')));
  await deny('D58: the name must be the one on the admin\'s own record', setDoc(logOf(a1, 'bConfirmed'), opening('bConfirmed', 'a1', { admin_name: 'Someone Else' })));
  await deny('D58: the time must be the server\'s', setDoc(logOf(a1, 'bConfirmed'), opening('bConfirmed', 'a1', { first_opened_at: Timestamp.now() })));
  await deny('D58: the count starts at 1', setDoc(logOf(a1, 'bConfirmed'), opening('bConfirmed', 'a1', { open_count: 0 })));
  await deny('D58: no extra fields', setDoc(logOf(a1, 'bConfirmed'), opening('bConfirmed', 'a1', { note: 'just looking' })));
  await deny('D58: a record must be filed under "<bookingId>_<adminUid>"', setDoc(doc(a1, 'Admin_Access_Log/anything'), opening('bConfirmed')));
  await deny('D58: a patient cannot make a record (and so cannot open the chat this way)', setDoc(logOf(p1, 'bConfirmed', 'p1'), opening('bConfirmed', 'p1', { admin_name: '' })));
  await allow('D58: an admin records opening the reported consultation', setDoc(logOf(a1, 'bConfirmed'), opening('bConfirmed')));
  await allow('D58: ...then reads its chat', chatOf(a1, 'bConfirmed'));
  await allow('D58: ...and the doctor\'s notes', getDoc(doc(a1, 'Consultation_Notes/bConfirmed')));
  await deny('D58: still no chat nobody reported', chatOf(a1, 'bDone'));
  await deny('D58: ...nor its notes', getDoc(doc(a1, 'Consultation_Notes/bDone')));
  await deny('D58: another admin who has not recorded opening it cannot read it', chatOf(a2, 'bConfirmed'));
  await deny('D58: the admin still cannot change a message', updateDoc(doc(a1, 'Messages/m1'), { message: 'changed by admin' }));
  await deny('D58: ...or delete one', deleteDoc(doc(a1, 'Messages/m1')));
  await deny('D58: ...or write the doctor\'s notes', setDoc(doc(a1, 'Consultation_Notes/bConfirmed'), { booking_id: 'bConfirmed', patient_id: 'p1', provider_id: 'd1', summary: 'Rewritten.', updated_at: serverTimestamp() }));
  await allow('D58: each later opening adds one to the count', updateDoc(logOf(a1, 'bConfirmed'), { last_opened_at: serverTimestamp(), open_count: 2 }));
  await allow('D58: ...and may name the other side\'s report', updateDoc(logOf(a1, 'bConfirmed'), { report_id: 'bConfirmed_d1', last_opened_at: serverTimestamp(), open_count: 3 }));
  // Exactly what the admin panel sends (services/conversationReview.js): the count as increment(1). The count is now 4.
  await allow('D58: the panel\'s increment(1) counts as one more opening', updateDoc(logOf(a1, 'bConfirmed'), { report_id: 'bConfirmed_p1', last_opened_at: serverTimestamp(), open_count: require('firebase/firestore').increment(1) }));
  await deny('D58: the count cannot be reset', updateDoc(logOf(a1, 'bConfirmed'), { last_opened_at: serverTimestamp(), open_count: 1 }));
  await deny('D58: the count goes up by exactly one', updateDoc(logOf(a1, 'bConfirmed'), { last_opened_at: serverTimestamp(), open_count: 10 }));
  await deny('D58: the first-opened time never changes', updateDoc(logOf(a1, 'bConfirmed'), { first_opened_at: serverTimestamp(), last_opened_at: serverTimestamp(), open_count: 5 }));
  await deny('D58: the later time must be the server\'s', updateDoc(logOf(a1, 'bConfirmed'), { last_opened_at: Timestamp.fromMillis(1), open_count: 5 }));
  await deny('D58: another admin cannot add to this admin\'s record', updateDoc(logOf(a2, 'bConfirmed'), { last_opened_at: serverTimestamp(), open_count: 5 }));
  await deny('D58: nobody deletes a record, not even its admin', deleteDoc(logOf(a1, 'bConfirmed')));
  await allow('D58: an admin can check for their own record before it exists (the panel does, before the first opening)', getDoc(logOf(a2, 'bConfirmed', 'a2')));
  await allow('D58: admins read the records of a consultation', getDocs(query(collection(a2, 'Admin_Access_Log'), where('booking_id', '==', 'bConfirmed'))));
  await deny('D58: the reported doctor cannot read them', getDoc(logOf(d1, 'bConfirmed')));
  await deny('D58: ...nor the patient', getDoc(logOf(p1, 'bConfirmed')));

  // ---- D59: a conversation on a report (the admin asks for details without resolving; the reporter answers)
  await env.withSecurityRulesDisabled(async (ctx) => {
    const base = { reporter_role: 'patient', category: 'app_problem', message: 'The app is acting strange.', created_at: Timestamp.now() };
    await setDoc(doc(ctx.firestore(), 'Reports/rAsk'), { ...base, reporter_id: 'p1', status: 'open' });
    await setDoc(doc(ctx.firestore(), 'Reports/rClosed'), { ...base, reporter_id: 'p1', status: 'resolved' });
  });
  const reply = (reportId, sender, role, over = {}) => ({
    report_id: reportId, reporter_id: 'p1', sender_id: sender, sender_role: role,
    message: 'Which screen were you on when it happened?', created_at: serverTimestamp(), ...over,
  });
  // The admin's "Send reply": the reply and the new status in one write, as services/reportedIssues.js does it.
  const adminAsks = (replyId, reportId = 'rAsk', over = {}) => {
    const batch = writeBatch(a1);
    batch.set(doc(a1, `Report_Replies/${replyId}`), reply(reportId, 'a1', 'admin', over));
    batch.update(doc(a1, `Reports/${reportId}`), { status: 'awaiting_reporter' });
    return batch.commit();
  };
  // The reporter's answer, as report-service.ts does it: back to the admin's Open list when the admin was waiting.
  const reporterAnswers = (db, uid, replyId, { reopen = true, over = {} } = {}) => {
    const batch = writeBatch(db);
    batch.set(doc(db, `Report_Replies/${replyId}`), reply('rAsk', uid, 'reporter', { message: 'The Log screen, after I tap Save.', ...over }));
    if (reopen) batch.update(doc(db, 'Reports/rAsk'), { status: 'open' });
    return batch.commit();
  };

  await deny('D59: an admin cannot reply in another admin\'s name', setDoc(doc(a1, 'Report_Replies/x1'), reply('rAsk', 'a-someone-else', 'admin')));
  await deny('D59: an admin cannot pose as the reporter', setDoc(doc(a1, 'Report_Replies/x2'), reply('rAsk', 'a1', 'reporter')));
  await deny('D59: the reply must carry the report\'s own reporter', setDoc(doc(a1, 'Report_Replies/x3'), reply('rAsk', 'a1', 'admin', { reporter_id: 'p2' })));
  await deny('D59: an empty reply is refused', setDoc(doc(a1, 'Report_Replies/x4'), reply('rAsk', 'a1', 'admin', { message: '' })));
  await deny('D59: a reply over 1,000 characters is refused', setDoc(doc(a1, 'Report_Replies/x5'), reply('rAsk', 'a1', 'admin', { message: 'x'.repeat(1001) })));
  await deny('D59: the time must be the server\'s', setDoc(doc(a1, 'Report_Replies/x6'), reply('rAsk', 'a1', 'admin', { created_at: Timestamp.now() })));
  await deny('D59: no extra fields', setDoc(doc(a1, 'Report_Replies/x7'), reply('rAsk', 'a1', 'admin', { is_read: false })));
  await deny('D59: no reply to a report that does not exist', setDoc(doc(a1, 'Report_Replies/x8'), reply('rMissing', 'a1', 'admin')));
  await deny('D59: an unknown status is refused', updateDoc(doc(a1, 'Reports/rAsk'), { status: 'pending' }));
  await allow('D59: an admin asks the reporter for details without resolving', adminAsks('q1'));
  await allow('D59: the reporter reads the replies on their reports', getDocs(query(collection(p1, 'Report_Replies'), where('reporter_id', '==', 'p1'))));
  await deny('D59: ...but cannot list everyone\'s replies', getDocs(collection(p1, 'Report_Replies')));
  await allow('D59: an admin reads the conversation on a report', getDocs(query(collection(a1, 'Report_Replies'), where('report_id', '==', 'rAsk'))));
  await deny('D59: another patient cannot read it', getDoc(doc(p2, 'Report_Replies/q1')));
  await deny('D59: a doctor cannot read it', getDoc(doc(d1, 'Report_Replies/q1')));
  await deny('D59: signed-out cannot read it', getDoc(doc(anon, 'Report_Replies/q1')));
  await deny('D59: a patient cannot reply as an admin', setDoc(doc(p1, 'Report_Replies/x9'), reply('rAsk', 'p1', 'admin')));
  await deny('D59: another patient cannot reply on p1\'s report', reporterAnswers(p2, 'p2', 'x10', { reopen: false }));
  await deny('D59: ...nor put it back in the admin\'s list', updateDoc(doc(p2, 'Reports/rAsk'), { status: 'open' }));
  await deny('D59: the reporter cannot resolve while the admin waits', updateDoc(doc(p1, 'Reports/rAsk'), { status: 'resolved' }));
  await deny('D59: ...nor change their report while answering', updateDoc(doc(p1, 'Reports/rAsk'), { status: 'open', message: 'Rewritten report text.' }));
  await allow('D59: the reporter answers, and the report goes back to Open', reporterAnswers(p1, 'p1', 'a1Answer'));
  await deny('D59: the reporter cannot mark it waiting themselves', updateDoc(doc(p1, 'Reports/rAsk'), { status: 'awaiting_reporter' }));
  await allow('D59: the reporter adds more details to an Open report', reporterAnswers(p1, 'p1', 'a2Answer', { reopen: false, over: { message: 'It also happens on the Home screen.' } }));
  await deny('D59: nobody edits a sent reply', updateDoc(doc(p1, 'Report_Replies/a1Answer'), { message: 'Edited.' }));
  await deny('D59: nobody deletes a reply, not even an admin', deleteDoc(doc(a1, 'Report_Replies/q1')));
  await deny('D59: no reply on a resolved report, from the reporter', setDoc(doc(p1, 'Report_Replies/x11'), reply('rClosed', 'p1', 'reporter')));
  await deny('D59: ...nor from an admin (reopen it first)', setDoc(doc(a1, 'Report_Replies/x12'), reply('rClosed', 'a1', 'admin')));
  await allow('D59: an admin resolves with a closing message in one write', (() => {
    const batch = writeBatch(a1);
    batch.set(doc(a1, 'Report_Replies/closing'), reply('rAsk', 'a1', 'admin', { message: 'Fixed in version 1.2.1. Thank you!' }));
    batch.update(doc(a1, 'Reports/rAsk'), { status: 'resolved', resolved_by: 'a1', resolved_at: serverTimestamp() });
    return batch.commit();
  })());
  await deny('D59: once resolved, the reporter can no longer reply', reporterAnswers(p1, 'p1', 'x13', { reopen: false }));
  await deny('D59: ...nor reopen it', updateDoc(doc(p1, 'Reports/rAsk'), { status: 'open' }));

  // ---- App_Pins (D53): the account's PIN hash, readable and writable by its owner only
  const pinDoc = (extra = {}) => ({ salt: 'a'.repeat(32), hash: 'b'.repeat(64), failed_attempts: 0, updated_at: serverTimestamp(), ...extra });
  await allow('D53: p1 saves their own PIN', setDoc(doc(p1, 'App_Pins/p1'), pinDoc()));
  await allow('D53: p1 reads their own PIN', getDoc(doc(p1, 'App_Pins/p1')));
  await allow('D53: p1 counts a wrong try', updateDoc(doc(p1, 'App_Pins/p1'), { failed_attempts: 2, updated_at: serverTimestamp() }));
  await allow('D53: a doctor saves their own PIN', setDoc(doc(d1, 'App_Pins/d1'), pinDoc()));
  await deny('D53: another patient cannot read p1\'s PIN', getDoc(doc(p2, 'App_Pins/p1')));
  await deny('D53: a doctor cannot read a patient\'s PIN', getDoc(doc(d1, 'App_Pins/p1')));
  await deny('D53: an admin cannot read a PIN', getDoc(doc(a1, 'App_Pins/p1')));
  await deny('D53: signed-out cannot read a PIN', getDoc(doc(anon, 'App_Pins/p1')));
  await deny('D53: another patient cannot replace p1\'s PIN', setDoc(doc(p2, 'App_Pins/p1'), pinDoc()));
  await deny('D53: another patient cannot delete p1\'s PIN', deleteDoc(doc(p2, 'App_Pins/p1')));
  await deny('D53: the PIN itself can never be stored', setDoc(doc(p1, 'App_Pins/p1'), pinDoc({ pin: '482915' })));
  await deny('D53: the hash must be a SHA-256 hash', setDoc(doc(p1, 'App_Pins/p1'), pinDoc({ hash: '482915' })));
  await deny('D53: the salt must be 16 random bytes in hex', setDoc(doc(p1, 'App_Pins/p1'), pinDoc({ salt: 'x' })));
  await deny('D53: wrong tries cannot go above five', updateDoc(doc(p1, 'App_Pins/p1'), { failed_attempts: 6, updated_at: serverTimestamp() }));
  await deny('D53: the time must be the server\'s', setDoc(doc(p1, 'App_Pins/p1'), pinDoc({ updated_at: Timestamp.now() })));
  await deny('D53: salt and hash are required', setDoc(doc(p1, 'App_Pins/p1'), without(pinDoc(), 'hash')));
  await allow('D53: p1 deletes their own PIN ("Forgot PIN?")', deleteDoc(doc(p1, 'App_Pins/p1')));

  // ---- Profile_Photos (D54): one small JPEG per person; doctors' photos are public to signed-in users, patients' are not
  const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  const photoDoc = (extra = {}) => ({ photo: jpeg, updated_at: serverTimestamp(), ...extra });
  await allow('D54: p1 saves their own photo', setDoc(doc(p1, 'Profile_Photos/p1'), photoDoc()));
  await allow('D54: p1 reads their own photo', getDoc(doc(p1, 'Profile_Photos/p1')));
  await allow('D54: the doctor p1 booked (Care_Links) sees p1\'s photo', getDoc(doc(d1, 'Profile_Photos/p1')));
  await allow('D54: an admin sees p1\'s photo', getDoc(doc(a1, 'Profile_Photos/p1')));
  await deny('D54: another patient cannot see p1\'s photo', getDoc(doc(p2, 'Profile_Photos/p1')));
  await deny('D54: an unverified doctor cannot see a patient\'s photo', getDoc(doc(d2, 'Profile_Photos/p1')));
  await deny('D54: signed-out cannot see a patient\'s photo', getDoc(doc(anon, 'Profile_Photos/p1')));
  await deny('D54: another patient cannot replace p1\'s photo', setDoc(doc(p2, 'Profile_Photos/p1'), photoDoc()));
  await deny('D54: a doctor cannot replace a patient\'s photo', setDoc(doc(d1, 'Profile_Photos/p1'), photoDoc()));
  await deny('D54: only JPEG data addresses (no links to elsewhere)', setDoc(doc(p1, 'Profile_Photos/p1'), photoDoc({ photo: 'https://example.com/me.jpg' })));
  await deny('D54: no PNG', setDoc(doc(p1, 'Profile_Photos/p1'), photoDoc({ photo: 'data:image/png;base64,iVBORw0KGgo=' })));
  await deny('D54: an empty photo', setDoc(doc(p1, 'Profile_Photos/p1'), photoDoc({ photo: 'data:image/jpeg;base64,' })));
  await deny('D54: a photo over 200,000 characters', setDoc(doc(p1, 'Profile_Photos/p1'), photoDoc({ photo: `data:image/jpeg;base64,${'A'.repeat(200000)}` })));
  await deny('D54: no extra fields', setDoc(doc(p1, 'Profile_Photos/p1'), photoDoc({ caption: 'me' })));
  await deny('D54: the time must be the server\'s', setDoc(doc(p1, 'Profile_Photos/p1'), photoDoc({ updated_at: Timestamp.now() })));
  await deny('D54: another patient cannot delete p1\'s photo', deleteDoc(doc(p2, 'Profile_Photos/p1')));
  await allow('D54: p1 removes their own photo', deleteDoc(doc(p1, 'Profile_Photos/p1')));

  // A doctor's photo and Providers.has_photo, which puts the doctor on Find a Doctor.
  const savePhotoAndFlag = (db, uid, { photo = true, flag = true } = {}) => {
    const batch = writeBatch(db);
    if (photo) batch.set(doc(db, `Profile_Photos/${uid}`), photoDoc());
    batch.update(doc(db, `Providers/${uid}`), { has_photo: flag });
    return batch.commit();
  };
  await deny('D54: a doctor cannot say has_photo without a photo', updateDoc(doc(d1, 'Providers/d1'), { has_photo: true }));
  await deny('D54: has_photo must be true or false', savePhotoAndFlag(d1, 'd1', { flag: 'yes' }));
  await allow('D54: a doctor saves a photo and has_photo in one write', savePhotoAndFlag(d1, 'd1'));
  await allow('D54: a patient sees a doctor\'s photo (the doctor directory)', getDoc(doc(p2, 'Profile_Photos/d1')));
  await deny('D54: signed-out cannot see a doctor\'s photo', getDoc(doc(anon, 'Profile_Photos/d1')));
  await allow('D54: a doctor replaces their photo', setDoc(doc(d1, 'Profile_Photos/d1'), photoDoc()));
  await deny('D54: a doctor cannot remove their photo (patients must recognise them)', deleteDoc(doc(d1, 'Profile_Photos/d1')));
  await deny('D54: another doctor cannot replace a doctor\'s photo', setDoc(doc(d2, 'Profile_Photos/d1'), photoDoc()));
  // Doctor setup (professional-info): a new Providers profile and its photo in one write.
  const dNew = signedIn('dNew').firestore();
  const newDoctor = (withPhoto) => {
    const batch = writeBatch(dNew);
    if (withPhoto) batch.set(doc(dNew, 'Profile_Photos/dNew'), photoDoc());
    batch.set(doc(dNew, 'Providers/dNew'), { full_name: 'Dr New', specialty: 'Endocrinologist', is_verified: false, has_photo: true });
    return batch.commit();
  };
  await deny('D54: doctor setup cannot claim has_photo without saving the photo', newDoctor(false));
  await allow('D54: doctor setup saves the profile and the photo together', newDoctor(true));

  // ---- default deny
  await deny('unknown collection read', getDoc(doc(p1, 'Secrets/x')));
  await deny('unknown collection write', setDoc(doc(a1, 'Secrets/x'), { a: 1 }));

  await env.cleanup();
  console.log(`\nRULES TESTS: ${passed} passed, ${failures.length} failed`);
  failures.forEach((line) => console.log('  FAIL: ' + line));
  process.exit(failures.length ? 1 : 0);
})().catch((error) => { console.error('HARNESS ERROR', error); process.exit(2); });
