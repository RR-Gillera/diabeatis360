// Unit tests for the profile photo checks (src/features/photos/photo-rules.ts, D54). Run with: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { centerSquare, fitLongSide, ID_PHOTO_MAX_LENGTH, isSavablePhoto, PHOTO_MAX_LENGTH, photoDataUri } from './photo-rules.ts';

test('a JPEG data address of normal size can be saved', () => {
  assert.equal(isSavablePhoto(photoDataUri('/9j/4AAQSkZJRgABAQ==')), true);
});

test('empty, too long, non-JPEG or broken photos are refused before Firestore sees them', () => {
  assert.equal(isSavablePhoto(photoDataUri('')), false);
  assert.equal(isSavablePhoto(photoDataUri('A'.repeat(PHOTO_MAX_LENGTH))), false);
  assert.equal(isSavablePhoto('data:image/png;base64,iVBORw0KGgo='), false);
  assert.equal(isSavablePhoto('https://example.com/me.jpg'), false);
  assert.equal(isSavablePhoto(photoDataUri('abc def')), false);
});

test('the centered square of a picture', () => {
  assert.deepEqual(centerSquare(400, 300), { originX: 50, originY: 0, width: 300, height: 300 });
  assert.deepEqual(centerSquare(300, 401), { originX: 0, originY: 50, width: 300, height: 300 });
  assert.deepEqual(centerSquare(256, 256), { originX: 0, originY: 0, width: 256, height: 256 });
});

test("a guardian's ID photo may be longer than a profile photo, up to its own limit (D61)", () => {
  const between = photoDataUri('A'.repeat(PHOTO_MAX_LENGTH));
  assert.equal(isSavablePhoto(between), false);
  assert.equal(isSavablePhoto(between, ID_PHOTO_MAX_LENGTH), true);
  assert.equal(isSavablePhoto(photoDataUri('A'.repeat(ID_PHOTO_MAX_LENGTH)), ID_PHOTO_MAX_LENGTH), false);
});

test('an ID photo is shrunk on its longer side and never enlarged', () => {
  assert.deepEqual(fitLongSide(4000, 3000, 1200), { width: 1200 });
  assert.deepEqual(fitLongSide(3000, 4000, 1200), { height: 1200 });
  assert.deepEqual(fitLongSide(800, 600, 1200), { width: 800 });
  assert.deepEqual(fitLongSide(0, 0, 1200), { width: 1200 });
});
