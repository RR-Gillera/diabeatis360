import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';

import { db } from '@/firebase';

import { rememberFamilyContacts } from './family-alert';
import type { FamilyContact } from './phone';

// Family contacts (DECISIONS.md D45). The patient keeps up to two family contacts in Emergency_Contacts/{uid}, a private
// document only they can read (not on Users, which a booked doctor can read). Since 2026-12-02 the alert text is sent
// by the patient's OWN phone, not by a server (family-alert.ts), so a copy of the contacts is also kept on the phone
// whenever they are loaded or saved: that way a critical reading logged with no internet still alerts the family.

export function subscribeToFamilyContacts(uid: string, onChange: (contacts: FamilyContact[]) => void, onError: (error: Error) => void) {
  return onSnapshot(
    doc(db, 'Emergency_Contacts', uid),
    (snapshot) => {
      const stored = snapshot.data()?.contacts;
      const contacts: FamilyContact[] = Array.isArray(stored)
        ? stored.map((contact) => ({
          name: String(contact?.name ?? ''),
          relationship: String(contact?.relationship ?? ''),
          phone: String(contact?.phone ?? ''),
        }))
        : [];
      void rememberFamilyContacts(uid, contacts);
      onChange(contacts);
    },
    (error) => onError(error),
  );
}

/** Saves the whole list (0, 1 or 2 contacts); an empty list turns the alerts off. The rules check every field. */
export async function saveFamilyContacts(uid: string, contacts: FamilyContact[]) {
  await setDoc(doc(db, 'Emergency_Contacts', uid), {
    user_id: uid,
    contacts: contacts.map(({ name, relationship, phone }) => (relationship ? { name, relationship, phone } : { name, phone })),
    updated_at: serverTimestamp(),
  });
  await rememberFamilyContacts(uid, contacts);
}
