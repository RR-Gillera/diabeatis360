// Unit tests for the family alert text (DECISIONS.md D45). Run with: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { familyMessage, firstName, manilaClock, manilaDayKey } from './family-message.ts';

const at = new Date(Date.UTC(2026, 10, 13, 7, 42)); // 3:42 PM in Manila

test('the time in the text is Philippine time, whatever the phone is set to', () => {
  assert.equal(manilaClock(at), '3:42 PM');
  assert.equal(manilaClock(new Date(Date.UTC(2026, 10, 13, 16, 5))), '12:05 AM');
  assert.equal(manilaClock(new Date(Date.UTC(2026, 10, 13, 4, 0))), '12:00 PM');
  // 11 PM UTC on the 12th is already the 13th in Manila.
  assert.equal(manilaDayKey(new Date(Date.UTC(2026, 10, 12, 23, 0))), '2026-11-13');
});

test('the text says high or low, the value and time, and to call 911, in the patient\'s language', () => {
  assert.equal(
    familyMessage({ name: 'Juan', readingMgdl: 320, low: false, at, language: 'English' }),
    "Diabeatis360: Juan's blood sugar is critically high (320 mg/dL) at 3:42 PM. Please check on them now. If they can't respond, call 911.",
  );
  assert.match(familyMessage({ name: 'Juan', readingMgdl: 48, low: true, at, language: 'English' }), /critically low \(48 mg\/dL\)/);
  assert.equal(
    familyMessage({ name: 'Juan', readingMgdl: 320, low: false, at, language: 'Filipino' }),
    'Diabeatis360: Kritikal na mataas ang blood sugar ni Juan (320 mg/dL) noong 3:42 PM. Pakitingnan siya ngayon. Kung hindi siya sumasagot, tumawag sa 911.',
  );
  assert.match(familyMessage({ name: '', readingMgdl: 48, low: true, at, language: 'Filipino' }), /mababa ang blood sugar ng kapamilya mo/);
  assert.match(familyMessage({ name: '', readingMgdl: 320, low: false, at, language: 'English' }), /^Diabeatis360: Your family member's blood sugar/);
});

test('the text fits one plain SMS (160 characters, no characters that force a costlier encoding)', () => {
  for (const language of ['English', 'Filipino']) {
    for (const low of [true, false]) {
      const text = familyMessage({ name: 'Maximilianoo', readingMgdl: 600, low, at: new Date(Date.UTC(2026, 0, 1, 2, 59)), language });
      assert.ok(text.length <= 160, `${language} ${low ? 'low' : 'high'} is ${text.length} characters`);
      assert.match(text, /^[\x20-\x7E]+$/, 'only plain ASCII');
    }
  }
});

test('the patient\'s name is cut to a short first name, so a link or a sentence cannot ride along', () => {
  assert.equal(firstName('Niño Dave Gulay'), 'Niño');
  assert.equal(firstName('  Maria   Clara '), 'Maria');
  assert.equal(firstName('www.example.com/win-a-prize'), 'wwwexampleco');
  assert.equal(firstName('Ma. Clara'), 'Ma');
  assert.equal(firstName("O'Neil-Cruz"), "O'Neil-Cruz");
  assert.equal(firstName(''), '');
  assert.equal(firstName(undefined), '');
});
