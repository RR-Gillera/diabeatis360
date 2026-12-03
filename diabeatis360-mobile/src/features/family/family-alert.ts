import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, getDoc } from 'firebase/firestore';
import { PermissionsAndroid, Platform } from 'react-native';

import { db } from '@/firebase';
import { GLUCOSE_THRESHOLDS } from '@/constants/glucose';

import { FamilySms } from '../../../modules/family-sms';
import { FAMILY_ALERTS_PER_DAY, familyMessage, firstName, manilaDayKey } from './family-message';
import type { FamilyContact } from './phone';

// The family alert (DECISIONS.md D45, amended 2026-12-02): when a patient logs a CRITICAL reading, THEIR OWN PHONE texts
// their 1-2 family contacts, in the background, from their own SIM. It is free for the team (no SMS company, no server),
// and it works with no internet: the contacts are kept on the phone too, and a text needs only a mobile signal.
// The native part is modules/family-sms (Android only). The outcome is kept in memory for the result screen.

export type FamilyAlertStatus = 'sending' | 'sent' | 'failed' | 'no-contacts' | 'limit' | 'no-permission' | 'unavailable';
export type FamilyAlertOutcome = { status: FamilyAlertStatus; count: number };

// ---- the outcome per reading, for the result screen (kept in memory: it only matters right after logging)

const outcomes = new Map<string, FamilyAlertOutcome>();
const listeners = new Map<string, Set<(outcome: FamilyAlertOutcome | null) => void>>();

function publish(logId: string, outcome: FamilyAlertOutcome) {
  outcomes.set(logId, outcome);
  listeners.get(logId)?.forEach((listener) => listener(outcome));
}

/** The family alert outcome for one reading (null until there is one). Returns the unsubscribe function. */
export function subscribeToFamilyAlert(logId: string, onChange: (outcome: FamilyAlertOutcome | null) => void) {
  const set = listeners.get(logId) ?? new Set();
  set.add(onChange);
  listeners.set(logId, set);
  onChange(outcomes.get(logId) ?? null);
  return () => { set.delete(onChange); };
}

// ---- a copy of the contacts and name on the phone, so an alert still goes out with no internet

const cacheKey = (uid: string) => `diabeatis360:family-alert:${uid}`;
type Cached = { contacts: FamilyContact[]; fullName: string };

/** Called whenever the contacts are loaded or saved (family-service.ts). */
export async function rememberFamilyContacts(uid: string, contacts: FamilyContact[], fullName?: string) {
  try {
    const previous = await readCache(uid);
    const value: Cached = { contacts, fullName: fullName ?? previous?.fullName ?? '' };
    await AsyncStorage.setItem(cacheKey(uid), JSON.stringify(value));
  } catch {
    // Only a convenience for offline alerts; Firestore stays the real copy.
  }
}

async function readCache(uid: string): Promise<Cached | null> {
  try {
    const raw = await AsyncStorage.getItem(cacheKey(uid));
    return raw ? (JSON.parse(raw) as Cached) : null;
  } catch {
    return null;
  }
}

/** The contacts and name: from Firestore when online (refreshing the phone's copy), else from the phone's copy. */
async function loadContacts(uid: string): Promise<Cached> {
  try {
    const [contactsSnap, userSnap] = await Promise.all([
      getDoc(doc(db, 'Emergency_Contacts', uid)),
      getDoc(doc(db, 'Users', uid)),
    ]);
    const stored = contactsSnap.data()?.contacts;
    const contacts: FamilyContact[] = Array.isArray(stored)
      ? stored.map((contact) => ({ name: String(contact?.name ?? ''), relationship: String(contact?.relationship ?? ''), phone: String(contact?.phone ?? '') }))
      : [];
    const fullName = String(userSnap.data()?.full_name ?? '');
    await rememberFamilyContacts(uid, contacts, fullName);
    return { contacts, fullName };
  } catch {
    return (await readCache(uid)) ?? { contacts: [], fullName: '' };
  }
}

// ---- permission and the daily limit

/** True when this phone can text at all: the installed Android app (not Expo Go, iPhone or the web). */
export function canTextFromThisPhone() {
  return Platform.OS === 'android' && FamilySms !== null;
}

/**
 * Asks Android for permission to send SMS. Called when the patient saves family contacts, so the question comes at a
 * calm moment, not in the middle of an emergency. Returns true when allowed.
 */
export async function askSmsPermission(): Promise<boolean> {
  if (!canTextFromThisPhone()) return false;
  try {
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.SEND_SMS);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

const countKey = (uid: string, day: string) => `diabeatis360:family-alert-count:${uid}:${day}`;

// ---- the alert

/**
 * Texts the family about a critical reading. Never throws and is never awaited by the caller: the reading is saved and
 * the result screen shows Call 911 whatever happens here. Each step's outcome is published for the result screen.
 */
export async function alertFamily({ uid, logId, readingMgdl, loggedAt, language }: {
  uid: string;
  logId: string;
  readingMgdl: number;
  loggedAt: Date;
  language: string;
}) {
  try {
    const { contacts, fullName } = await loadContacts(uid);
    const numbers = [...new Set(contacts.map((contact) => contact.phone).filter((phone) => /^\+639\d{9}$/.test(phone)))].slice(0, 2);
    if (!numbers.length) { publish(logId, { status: 'no-contacts', count: 0 }); return; }
    if (!canTextFromThisPhone()) { publish(logId, { status: 'unavailable', count: 0 }); return; }

    const day = countKey(uid, manilaDayKey(new Date()));
    const sentToday = Number((await AsyncStorage.getItem(day)) ?? 0);
    if (sentToday >= FAMILY_ALERTS_PER_DAY) { publish(logId, { status: 'limit', count: 0 }); return; }

    // Normally allowed already (asked when the contacts were saved); asked here only if it was skipped or turned off.
    const allowed = (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.SEND_SMS)) || (await askSmsPermission());
    if (!allowed) { publish(logId, { status: 'no-permission', count: 0 }); return; }

    publish(logId, { status: 'sending', count: numbers.length });
    const message = familyMessage({
      name: firstName(fullName),
      readingMgdl,
      low: readingMgdl < GLUCOSE_THRESHOLDS.criticalLow,
      at: loggedAt,
      language,
    });
    const results = await Promise.all(numbers.map((phone) => FamilySms!.send(phone, message).catch(() => 'failed' as const)));
    const sent = results.filter((result) => result === 'sent').length;
    await AsyncStorage.setItem(day, String(sentToday + 1)).catch(() => {});
    publish(logId, sent > 0 ? { status: 'sent', count: sent } : { status: 'failed', count: 0 });
  } catch {
    publish(logId, { status: 'failed', count: 0 });
  }
}
