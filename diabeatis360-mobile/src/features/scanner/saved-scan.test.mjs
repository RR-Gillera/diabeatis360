// Unit tests for reading a saved scan back from Nutrition_Scans (DECISIONS.md D69). Run with: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { newestFirst, scanDateText, toSavedScan } from './saved-scan.ts';

const at = (iso) => ({ toDate: () => new Date(iso) });

// A document as functions/lib/handlers.js analyzeLabel saves it.
const saved = {
  user_id: 'u1', image_url: null, product_name: 'Pee Wee Sizzling BBQ', health_rating: 'caution', source: 'gemini_label',
  scanned_at: at('2026-12-07T07:14:00Z'),
  analysis: {
    brand: 'Pee Wee', serving_size: '1 pack (25 g)', calories: 142, carbs_g: 20, sugar_g: 4, fiber_g: null, protein_g: 2, sodium_mg: 390,
    insight: 'High in sodium.', allergen_warnings: ['Contains milk'], alternatives: [{ instead_of: 'Chips', try: 'Boiled peanuts' }],
    ingredients_text: 'corn, oil, salt',
  },
};

test('a saved scan comes back in the shape of the scan result screen', () => {
  const scan = toSavedScan('scan1', saved);
  assert.equal(scan.id, 'scan1');
  assert.equal(scan.scannedAt.toISOString(), '2026-12-07T07:14:00.000Z');
  assert.equal(scan.analysis.readable, true);
  assert.equal(scan.analysis.scan_id, 'scan1', 'Healthier Alternatives opens this document');
  assert.equal(scan.analysis.product_name, 'Pee Wee Sizzling BBQ');
  assert.equal(scan.analysis.brand, 'Pee Wee');
  assert.equal(scan.analysis.calories, 142);
  assert.equal(scan.analysis.sodium_mg, 390);
  assert.deepEqual(scan.analysis.allergen_warnings, ['Contains milk']);
  assert.deepEqual(scan.analysis.alternatives, [{ instead_of: 'Chips', try: 'Boiled peanuts' }]);
});

test('a value the scanner did not read stays null ("—"), never 0 (D65)', () => {
  const scan = toSavedScan('scan1', saved);
  assert.equal(scan.analysis.fiber_g, null);
  assert.equal(toSavedScan('x', { analysis: { carbs_g: 'twenty' } }).analysis.carbs_g, null);
  assert.equal(toSavedScan('x', { analysis: { sugar_g: 0 } }).analysis.sugar_g, 0, 'a printed 0 is a real 0');
});

test('an old or damaged document still opens', () => {
  const scan = toSavedScan('old', { product_name: '', health_rating: 'great', analysis: { alternatives: [{ instead_of: 'x' }, null] } });
  assert.equal(scan.analysis.product_name, 'Unknown product');
  assert.equal(scan.analysis.health_rating, 'caution');
  assert.equal(scan.scannedAt, null);
  assert.equal(scan.analysis.calories, null);
  assert.deepEqual(scan.analysis.alternatives, []);
  assert.deepEqual(scan.analysis.allergen_warnings, []);
});

test('the newest scan is first; one without a date goes last', () => {
  const list = newestFirst([
    toSavedScan('a', { scanned_at: at('2026-12-05T01:00:00Z') }),
    toSavedScan('b', {}),
    toSavedScan('c', { scanned_at: at('2026-12-07T01:00:00Z') }),
  ]);
  assert.deepEqual(list.map((scan) => scan.id), ['c', 'a', 'b']);
});

test('the scan date is written in the person\'s language', () => {
  const date = new Date(2026, 11, 7, 15, 14);
  assert.equal(scanDateText(date, 'English'), 'Dec 7, 2026 · 3:14 PM');
  assert.equal(scanDateText(date, 'Filipino'), 'Dis 7, 2026 · 3:14 PM');
});
