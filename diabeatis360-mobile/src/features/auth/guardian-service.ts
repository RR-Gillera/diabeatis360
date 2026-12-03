import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { doc, onSnapshot, serverTimestamp, Timestamp, writeBatch } from 'firebase/firestore';

import { db } from '@/firebase';
import type { GuardianRelationship } from '@/constants/enums';
import { fitLongSide, ID_PHOTO_MAX_LENGTH, ID_PHOTO_SIZES, isSavablePhoto, photoDataUri } from '@/features/photos/photo-rules';

/**
 * Pediatric accounts under guardian supervision (DECISIONS.md D16; manuscript Scope & Limitations, UT-005).
 * One `Guardian_Verifications/{childUid}` document per child — there is no separate guardian login, the
 * guardian just fills this in once on the child's own account, which is what the manuscript's data
 * dictionary means by "Minor's Own User ID".
 *
 * The guardian's ID photo is kept in its own document, `Guardian_Id_Photos/{childUid}` (D61), as a JPEG saved as text,
 * like profile photos (D54): Firebase Storage needs the Blaze plan and the project stays on Spark (D18). Keeping it apart
 * from Guardian_Verifications means the admin's list does not download every ID just to show the table.
 */
export type GuardianVerification = {
  status: 'pending' | 'approved' | 'rejected';
  guardianFullName: string;
  relationship: GuardianRelationship;
  rejectionReason: string;
  submittedAt: Date | null;
};

/** The camera's picture: its local `file://` address and its size in pixels (expo-camera's takePictureAsync gives all three). */
export type CapturedPhoto = { uri: string; width: number; height: number };

/**
 * Shrinks the camera's picture of the ID to a JPEG "data:" address small enough for Firestore (photo-rules.ts says how
 * small and why). Tries the sharper size first, then the smaller one if the first is still too long.
 */
async function prepareGuardianIdPhoto(captured: CapturedPhoto): Promise<string> {
  for (const size of ID_PHOTO_SIZES) {
    const context = ImageManipulator.manipulate(captured.uri);
    context.resize(fitLongSide(captured.width, captured.height, size.longSide));
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: size.quality, base64: true });
    const photo = saved.base64 ? photoDataUri(saved.base64) : '';
    if (isSavablePhoto(photo, ID_PHOTO_MAX_LENGTH)) return photo;
  }
  throw new Error('We could not read the ID photo. Please take it again.');
}

/**
 * Submits (or resubmits after a rejection) the guardian verification for the signed-in child's own account.
 * One batch saves three things, so either all are saved or none:
 *  1. the ID photo (Guardian_Id_Photos/{uid});
 *  2. the verification itself, back to 'pending' (Guardian_Verifications/{uid}). `set(..., { merge: true })` covers both a
 *     first submission and a resubmission: firestore.rules picks `allow create` or `allow update` by whether it exists,
 *     and both demand that a new photo is saved in the same write;
 *  3. the guardian's name and relationship (never the photo) copied onto the child's Users doc, so a doctor the child
 *     booked can see who runs the account (QA DOC-013 part 2, D52): a doctor can read Users but not the other two.
 */
export async function submitGuardianVerification(
  uid: string,
  guardianFullName: string,
  relationship: GuardianRelationship,
  captured: CapturedPhoto,
) {
  let photo: string;
  try {
    photo = await prepareGuardianIdPhoto(captured);
  } catch {
    throw new Error('We could not read the ID photo. Please take it again.');
  }
  const name = guardianFullName.trim();
  const batch = writeBatch(db);
  batch.set(doc(db, 'Guardian_Id_Photos', uid), { photo, updated_at: serverTimestamp() });
  batch.set(doc(db, 'Guardian_Verifications', uid), {
    user_id: uid,
    guardian_full_name: name,
    relationship_to_minor: relationship,
    verification_status: 'pending',
    submitted_at: serverTimestamp(),
  }, { merge: true });
  batch.set(doc(db, 'Users', uid), { guardian_full_name: name, guardian_relationship: relationship }, { merge: true });
  await batch.commit();
}

export function subscribeToGuardianVerification(
  uid: string,
  onChange: (verification: GuardianVerification | null) => void,
  onError: (error: Error) => void,
) {
  return onSnapshot(
    doc(db, 'Guardian_Verifications', uid),
    (snapshot) => {
      if (!snapshot.exists()) { onChange(null); return; }
      const data = snapshot.data();
      onChange({
        status: (data.verification_status === 'approved' || data.verification_status === 'rejected') ? data.verification_status : 'pending',
        guardianFullName: String(data.guardian_full_name ?? ''),
        relationship: (data.relationship_to_minor ?? 'parent') as GuardianRelationship,
        rejectionReason: String(data.rejection_reason ?? ''),
        submittedAt: (data.submitted_at as Timestamp | undefined)?.toDate?.() ?? null,
      });
    },
    (error) => onError(error),
  );
}
