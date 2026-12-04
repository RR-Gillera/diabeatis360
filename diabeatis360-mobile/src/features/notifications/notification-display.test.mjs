// Unit tests for how notifications are filtered, titled and timed (Figma P-22).
// Run with: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ANNOUNCEMENT_PREVIEW_CHARS, NOTIFICATION_FILTERS, announcementPreview, matchesFilter, notificationTitle, shortTime } from './notification-display.ts';

test('the four tabs are the ones in the frame, in order', () => {
  assert.deepEqual(NOTIFICATION_FILTERS.map((tab) => tab.label), ['All', 'Appointments', 'Messages', 'Alerts']);
});

test('each kind of notification lands under the right tab, and All shows everything', () => {
  const kinds = ['glucose_alert', 'booking_update', 'message', 'reminder', 'announcement', 'guardian_verification', 'doctor_verification'];
  for (const kind of kinds) assert.equal(matchesFilter(kind, 'all'), true, kind);
  assert.deepEqual(kinds.filter((kind) => matchesFilter(kind, 'appointments')), ['booking_update']);
  assert.deepEqual(kinds.filter((kind) => matchesFilter(kind, 'messages')), ['message']);
  assert.deepEqual(kinds.filter((kind) => matchesFilter(kind, 'alerts')), ['glucose_alert', 'guardian_verification', 'doctor_verification']);
});

test('every kind has a readable title', () => {
  assert.equal(notificationTitle('glucose_alert'), 'Out-of-range reading');
  assert.equal(notificationTitle('message'), 'New message');
  assert.equal(notificationTitle('something-new'), 'Notification');
});

test('a long announcement shows its first 500 characters then "...", a short one is unchanged', () => {
  assert.equal(ANNOUNCEMENT_PREVIEW_CHARS, 500);
  const short = 'Maintenance: the app is offline Sunday 2-4 AM.';
  assert.equal(announcementPreview(short), short);
  const exact = 'a'.repeat(500);
  assert.equal(announcementPreview(exact), exact);
  const long = `December 3, 2026\nDear Valued Clients,\n${'x'.repeat(2000)}`;
  const preview = announcementPreview(long);
  assert.ok(preview.endsWith('...'));
  assert.equal(preview, `${long.slice(0, 500)}...`);
  assert.ok(preview.startsWith('December 3, 2026\nDear Valued Clients,\n'), 'line breaks are kept');
  // Spaces before the cut are dropped so it never reads "word ...".
  assert.equal(announcementPreview('abc   def', 5), 'abc...');
  // An emoji counts as one character and is never split.
  assert.equal(announcementPreview('😀😀😀😀', 2), '😀😀...');
});

test('times read like the frame: minutes, hours today, Yesterday, then the date', () => {
  const now = new Date(2026, 9, 17, 15, 0);
  assert.equal(shortTime(null, now), 'Just now');
  assert.equal(shortTime(new Date(2026, 9, 17, 14, 59, 40), now), 'Just now');
  assert.equal(shortTime(new Date(2026, 9, 17, 14, 58), now), '2m');
  assert.equal(shortTime(new Date(2026, 9, 17, 12, 0), now), '3h');
  assert.equal(shortTime(new Date(2026, 9, 17, 0, 5), now), '14h');
  assert.equal(shortTime(new Date(2026, 9, 16, 23, 0), now), 'Yesterday');
  assert.equal(shortTime(new Date(2026, 9, 15, 9, 0), now), 'Oct 15');
  assert.equal(shortTime(new Date(2025, 11, 31, 9, 0), now), 'Dec 31, 2025');
});
