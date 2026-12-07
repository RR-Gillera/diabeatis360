// Firestore reads for My Scanned Products (DECISIONS.md D69). Only the AI server writes Nutrition_Scans; the app only
// reads, and firestore.rules let a person read only their own scans (`user_id == request.auth.uid`).
import { collection, doc, getDoc, onSnapshot, query, where } from 'firebase/firestore';

import { db } from '@/firebase';

import { newestFirst, toSavedScan, type SavedScan } from './saved-scan';

/** Every scan of this person, newest first, kept up to date while the screen is open. Returns the unsubscribe function. */
export function subscribeToMyScans(uid: string, onChange: (scans: SavedScan[]) => void, onError: (error: Error) => void) {
  // One `where` and no `orderBy`: that needs no composite index (mobile CLAUDE.md), and saved-scan.ts sorts instead.
  return onSnapshot(
    query(collection(db, 'Nutrition_Scans'), where('user_id', '==', uid)),
    (snapshot) => onChange(newestFirst(snapshot.docs.map((entry) => toSavedScan(entry.id, entry.data())))),
    onError,
  );
}

/** One saved scan, or null when it does not exist. Someone else's scan is refused by the rules (the promise rejects). */
export async function getMyScan(id: string): Promise<SavedScan | null> {
  const snapshot = await getDoc(doc(db, 'Nutrition_Scans', id));
  return snapshot.exists() ? toSavedScan(snapshot.id, snapshot.data()) : null;
}
