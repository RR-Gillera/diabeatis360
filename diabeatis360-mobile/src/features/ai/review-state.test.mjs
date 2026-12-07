// What the meal and exercise screens show while a doctor reviews the AI suggestions (review-state.ts, DECISIONS.md D67).
// Run with: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isWaiting, parseSuggestion, suggestionState } from './review-state.ts';

const at = (iso) => ({ toDate: () => new Date(iso) });
const doc = (over) => ({ suggestion_type: 'meal', generated_at: at('2026-12-07T01:00:00Z'), ...over });

test('a waiting suggestion carries no items, even if a response were somehow present', () => {
  const pending = parseSuggestion('a', doc({ review_status: 'pending', response: '[{"name":"x"}]' }));
  assert.equal(pending.status, 'pending');
  assert.deepEqual(pending.items, []);
});

test('an approved suggestion carries its items, the doctor\'s name and note', () => {
  const approved = parseSuggestion('a', doc({ review_status: 'approved', response: '[{"name":"Tinola"}]', reviewer_name: 'Dr. Ana', doctor_note: 'Less rice.', reviewed_at: at('2026-12-07T02:00:00Z') }));
  assert.deepEqual(approved.items, [{ name: 'Tinola' }]);
  assert.equal(approved.reviewerName, 'Dr. Ana');
  assert.equal(approved.doctorNote, 'Less rice.');
  assert.equal(approved.reviewedAt.toISOString(), '2026-12-07T02:00:00.000Z');
});

test('a rejected suggestion shows only the reason; a suggestion from before D67 counts as approved', () => {
  const rejected = parseSuggestion('a', doc({ review_status: 'rejected', doctor_note: 'Too salty for you.' }));
  assert.equal(rejected.status, 'rejected');
  assert.deepEqual(rejected.items, []);
  const old = parseSuggestion('b', doc({ response: '[{"name":"Old"}]' }));
  assert.equal(old.status, 'approved');
  assert.equal(old.reviewerName, '');
});

test('risk assessments and unreadable answers are not meal or exercise suggestions', () => {
  assert.equal(parseSuggestion('r', doc({ suggestion_type: 'risk', response: '{}' })), null);
  assert.equal(parseSuggestion('x', doc({ response: 'not json' })), null);
  assert.equal(parseSuggestion('y', doc({ response: '{"a":1}' })), null);
});

test('the screen shows the newest approved set and knows about a newer request still waiting or rejected', () => {
  const all = [
    parseSuggestion('old', doc({ review_status: 'approved', response: '[{"name":"A"}]', generated_at: at('2026-12-06T01:00:00Z') })),
    parseSuggestion('new', doc({ review_status: 'pending', generated_at: at('2026-12-07T05:00:00Z') })),
    parseSuggestion('ex', doc({ suggestion_type: 'exercise', review_status: 'approved', response: '[{"name":"Walk"}]', generated_at: at('2026-12-08T01:00:00Z') })),
  ];
  const meal = suggestionState(all, 'meal');
  assert.equal(meal.shown.id, 'old');
  assert.equal(meal.latest.id, 'new');
  assert.equal(meal.latest.status, 'pending');
  const exercise = suggestionState(all, 'exercise');
  assert.equal(exercise.shown.id, 'ex');
  assert.equal(exercise.latest.id, 'ex');
  assert.deepEqual(suggestionState([], 'meal'), { shown: null, latest: null });
});

test('a waiting request blocks a new one for one day only; approved and rejected ones never do', () => {
  const sent = parseSuggestion('w', doc({ review_status: 'pending', generated_at: at('2026-12-07T01:00:00Z') }));
  assert.equal(isWaiting(sent, Date.parse('2026-12-07T20:00:00Z')), true);
  assert.equal(isWaiting(sent, Date.parse('2026-12-08T01:00:01Z')), false);
  assert.equal(isWaiting(parseSuggestion('r', doc({ review_status: 'rejected' })), Date.parse('2026-12-07T02:00:00Z')), false);
  assert.equal(isWaiting(null, Date.now()), false);
});
