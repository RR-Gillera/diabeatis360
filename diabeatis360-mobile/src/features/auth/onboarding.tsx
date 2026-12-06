import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';

import { birthdateToTimestamp } from './birthdate';
import { allergiesDeclared, birthdateText } from './health-profile';
import { firstUnansweredStep, type OnboardingAnswers } from './onboarding-steps';

import { db } from '@/firebase';

// Onboarding answers are kept in AsyncStorage for the patient's own quick reads,
// AND mirrored onto their Users doc — without the Firestore copy a patient's
// health profile would be invisible to their doctor (and lost on reinstall),
// which is exactly what the doctor's "View Health Profile" module needs.
const firestoreFields: Record<string, string> = {
  dateOfBirth: 'birthdate',
  condition: 'diabetes_type',
  allergy: 'allergies',
  activity: 'activity_level',
  diet: 'dietary_preference',
  // The ingredients the person does not eat (D40): text like allergies; '' (none) is a valid answer.
  disliked: 'disliked_ingredients',
  language: 'language_preference',
  // 'self' or 'minor' (DECISIONS.md D16) — already the lowercase code the rules and enums.ts expect.
  accountType: 'account_type',
};

/**
 * Whether this account has finished onboarding.
 *
 * Firestore is the source of truth, not AsyncStorage: local storage is per
 * device (and per browser profile — a private window counts as a new one), so
 * a returning user on a new device would otherwise be marched through
 * onboarding all over again.
 */
export async function hasCompletedOnboarding(email: string, uid?: string | null) {
  if (uid) {
    try {
      const snapshot = await getDoc(doc(db, 'Users', uid));
      const data = snapshot.data();
      if (data?.onboarding_completed === true) return true;

      // A doctor an admin added (Add Provider) never runs onboarding; their Providers record is the proof.
      // There is no other shortcut any more: "has a birthdate or a diabetes type" used to count as finished, so a
      // person who stopped at the Allergies step was never asked about allergies (DECISIONS.md D25).
      if (data?.role === 'doctor') {
        const provider = await getDoc(doc(db, 'Providers', uid));
        if (provider.exists()) return true;
      }
      // Firestore answered and says "not finished": that is the answer. The phone's flag is kept by EMAIL, so it can
      // belong to an earlier account with the same address (deleted, then signed up again with Google) and would skip
      // the new account's whole setup, allergies included.
      return false;
    } catch {
      // Offline or permission trouble — fall through to the local flag rather
      // than locking a legitimate user out of their own account.
    }
  }
  return (await AsyncStorage.getItem(`diabeatis360:onboarding:${email.trim().toLowerCase()}`)) === 'complete';
}

/**
 * Forgets every onboarding answer this phone kept for an email address. Called when Firebase has just CREATED an
 * account: a brand-new account has answered nothing, so anything kept under its email is from an earlier account.
 */
export async function clearLocalOnboarding(email: string) {
  const address = email.trim().toLowerCase();
  if (!address) return;
  const done = `diabeatis360:onboarding:${address}`;
  const keys = (await AsyncStorage.getAllKeys()).filter((key) =>
    key === done || key.startsWith(`${done}:`) || key === `diabeatis360:profile:${address}`);
  if (keys.length > 0) await AsyncStorage.multiRemove(keys);
}

/**
 * The onboarding screen to open for someone who has not finished: the first question without an answer, read from
 * the Users document first and this phone's copy second (DECISIONS.md D25).
 */
export async function onboardingStartPath(email: string, uid?: string | null) {
  const local = async (key: string) => (await getOnboardingValue(email, key)) ?? '';
  let data: Record<string, unknown> = {};
  let guardianStatus: OnboardingAnswers['guardianStatus'];
  if (uid) {
    try {
      data = (await getDoc(doc(db, 'Users', uid))).data() ?? {};
      if (data.account_type === 'minor') guardianStatus = await guardianStatusOf(uid);
    } catch { /* offline: this phone's answers below */ }
  }
  return firstUnansweredStep({
    language: String(data.language_preference ?? '') || await local('language'),
    // Users.role is 'patient' from the moment the account exists (auth-context.tsx), so by itself it is not an answer
    // to "Choose Your Profile Type". Counting it sent a doctor who closed the app at the credentials step down the
    // patient's questions, with no way back. This phone's answer comes first; the document only counts once it shows
    // which way the person went: a doctor, or a patient who already answered "Who is this account for?".
    profileType: await local('profileType') || (data.role === 'doctor' ? 'doctor' : data.account_type ? 'patient' : ''),
    accountType: String(data.account_type ?? '') || await local('accountType'),
    guardianStatus,
    dateOfBirth: birthdateText(data.birthdate) || await local('dateOfBirth'),
    condition: String(data.diabetes_type ?? '') || await local('condition'),
    allergy: String(data.allergies ?? '') || await local('allergy'),
    activity: String(data.activity_level ?? '') || await local('activity'),
    diet: String(data.dietary_preference ?? '') || await local('diet'),
  });
}

/** The child account's guardian verification status (D16), or undefined when nothing was submitted yet. */
async function guardianStatusOf(uid: string): Promise<OnboardingAnswers['guardianStatus']> {
  const snapshot = await getDoc(doc(db, 'Guardian_Verifications', uid));
  if (!snapshot.exists()) return undefined;
  const status = snapshot.data().verification_status;
  return status === 'approved' || status === 'rejected' ? status : 'pending';
}

/** Thrown by completeOnboarding when a patient has not answered the allergy question; the screen sends them back to it. */
export const ALLERGIES_MISSING = 'onboarding/allergies-missing';
/** Thrown by completeOnboarding on a child's account whose guardian is not approved yet (D64); the screen sends it to wait. */
export const GUARDIAN_NOT_APPROVED = 'onboarding/guardian-not-approved';

export async function completeOnboarding(email: string, profileType: 'patient' | 'doctor', uid?: string | null) {
  // A child's account cannot finish setup until an admin approves its guardian (D64). firestore.rules refuses it too;
  // checking here first keeps the phone from marking setup "complete" when the server will not.
  if (profileType === 'patient' && uid) {
    const user = (await getDoc(doc(db, 'Users', uid))).data();
    if (user?.account_type === 'minor' && (await guardianStatusOf(uid)) !== 'approved') throw new Error(GUARDIAN_NOT_APPROVED);
  }
  // A patient cannot finish without answering the allergy question ("None" counts): AI suggestions depend on it.
  if (profileType === 'patient') {
    let stored: unknown = await getOnboardingValue(email, 'allergy');
    if (uid && !allergiesDeclared(stored)) {
      try { stored = (await getDoc(doc(db, 'Users', uid))).data()?.allergies; } catch { /* keep the local answer */ }
    }
    if (!allergiesDeclared(stored)) throw new Error(ALLERGIES_MISSING);
  }
  await AsyncStorage.setItem(`diabeatis360:onboarding:${email.trim().toLowerCase()}`, 'complete');
  await AsyncStorage.setItem(`diabeatis360:profile:${email.trim().toLowerCase()}`, profileType);
  if (!uid) return;
  // The durable copy — this is what lets the account skip onboarding on any
  // other device.
  await setDoc(doc(db, 'Users', uid), {
    onboarding_completed: true,
    role: profileType,
  }, { merge: true });
}

export async function saveOnboardingValue(email: string, key: string, value: string, uid?: string | null) {
  await AsyncStorage.setItem(`diabeatis360:onboarding:${email.trim().toLowerCase()}:${key}`, value);

  const field = firestoreFields[key];
  if (!uid || !field) return;
  // birthdate is a DATE in the ERD, so it goes in as a Timestamp rather than
  // the raw picker string.
  let stored: string | Timestamp = value;
  if (field === 'birthdate') stored = birthdateToTimestamp(value) ?? value;
  await setDoc(doc(db, 'Users', uid), { [field]: stored }, { merge: true });
}

/**
 * "For me" or "For my child" (D16): the Users document first, this phone's copy second, 'self' when neither says.
 * A new phone has no copy of its own, so reading only the phone made a child's account look like "For me" (D41).
 */
export async function accountTypeOf(email: string, uid?: string | null): Promise<'self' | 'minor'> {
  let stored: unknown = null;
  if (uid) {
    try { stored = (await getDoc(doc(db, 'Users', uid))).data()?.account_type; } catch { /* offline: this phone's answer below */ }
  }
  const value = String(stored ?? '') || (await getOnboardingValue(email, 'accountType')) || '';
  return value === 'minor' ? 'minor' : 'self';
}

export async function getOnboardingValue(email: string, key: string) {
  return AsyncStorage.getItem(`diabeatis360:onboarding:${email.trim().toLowerCase()}:${key}`);
}
