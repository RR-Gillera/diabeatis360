// Profile photos (DECISIONS.md D54): the numbers firestore.rules also checks. No imports, so plain Node tests it
// (photo-rules.test.mjs).
//
// Why a small photo inside Firestore instead of Firebase Storage: Storage needs the Blaze plan and the project stays on
// the free Spark plan (D18). A 256 x 256 JPEG at 70% quality is about 15 to 40 KB, far below Firestore's 1 MB document
// limit, so it can be saved as text in its own document (Profile_Photos/{uid}) and protected by the same rules file.

/** The saved photo is a square of this many pixels: big enough for the largest avatar on any screen (96 pt on a 2x phone). */
export const PHOTO_SIZE = 256;

/** JPEG quality (0 to 1). 0.7 keeps faces clear at a small size. */
export const PHOTO_QUALITY = 0.7;

/** The longest saved photo text firestore.rules accepts (about 150 KB of image). Keep both numbers the same. */
export const PHOTO_MAX_LENGTH = 200000;

const PREFIX = 'data:image/jpeg;base64,';

/** The text saved in Profile_Photos.photo: a JPEG as a "data:" address, which an <Image> can show directly. */
export function photoDataUri(base64: string) {
  return `${PREFIX}${base64}`;
}

/**
 * True when a photo is something the rules will accept: a JPEG data address, not empty, not too long.
 * `maxLength` is PHOTO_MAX_LENGTH for a profile photo and ID_PHOTO_MAX_LENGTH for a guardian's ID.
 */
export function isSavablePhoto(photo: string, maxLength: number = PHOTO_MAX_LENGTH) {
  return photo.startsWith(PREFIX) && photo.length > PREFIX.length && photo.length <= maxLength
    && /^[A-Za-z0-9+/=]+$/.test(photo.slice(PREFIX.length));
}

// The guardian's ID photo for a child's account (DECISIONS.md D61), saved in Guardian_Id_Photos/{childUid} for the same
// reason as profile photos: Storage needs the Blaze plan. An ID is not cropped to a square and needs more pixels than a
// face, because the admin must be able to read the name on it. 1200 px on the long side at 60% is about 100 to 250 KB
// of text; if a photo still comes out too long, it is made again at the smaller second size.

/** The ID photo's longer side in pixels, first try and second try. */
export const ID_PHOTO_SIZES = [{ longSide: 1200, quality: 0.6 }, { longSide: 900, quality: 0.45 }] as const;

/** The longest saved ID photo text firestore.rules accepts (about 300 KB of image; Firestore's limit is 1 MB a document). */
export const ID_PHOTO_MAX_LENGTH = 400000;

/**
 * How to shrink a width x height picture so its longer side is at most `longSide`, keeping its shape.
 * Returns only one side, so the image manipulator keeps the aspect ratio. A picture already small enough is not enlarged.
 */
export function fitLongSide(width: number, height: number, longSide: number): { width: number } | { height: number } {
  if (!width || !height) return { width: longSide }; // size unknown: assume a landscape ID card
  return width >= height ? { width: Math.min(width, longSide) } : { height: Math.min(height, longSide) };
}

/** The centered square of a width x height picture, for photos the phone did not crop (web, some Android pickers). */
export function centerSquare(width: number, height: number) {
  const side = Math.min(width, height);
  return { originX: Math.floor((width - side) / 2), originY: Math.floor((height - side) / 2), width: side, height: side };
}
