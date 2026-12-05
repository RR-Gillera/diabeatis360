// Unit tests for cancelling a booking (src/features/booking/cancel-rules.ts, DECISIONS.md D66). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { canCancel, cancelChoicesFor, cancelReasonKey, cancelReasonText, CANCEL_REASON_LIMIT, paymentAfterCancel } from './cancel-rules.ts';

test('the patient cancels a pending or accepted booking; the doctor only an accepted one', () => {
  assert.equal(canCancel({ status: 'pending' }, 'patient'), true, 'the doctor is taking too long');
  assert.equal(canCancel({ status: 'confirmed' }, 'patient'), true, 'accepted, changed their mind');
  assert.equal(canCancel({ status: 'confirmed' }, 'doctor'), true, 'accepted, the patient has not paid');
  assert.equal(canCancel({ status: 'pending' }, 'doctor'), false, 'a pending request is declined instead');
  for (const status of ['completed', 'declined', 'cancelled']) {
    assert.equal(canCancel({ status }, 'patient'), false, status);
    assert.equal(canCancel({ status }, 'doctor'), false, status);
  }
});

test('nobody cancels once the consultation has started or ended', () => {
  assert.equal(canCancel({ status: 'confirmed', consultationStatus: 'active' }, 'patient'), false);
  assert.equal(canCancel({ status: 'confirmed', consultationStatus: 'active' }, 'doctor'), false);
  assert.equal(canCancel({ status: 'confirmed', consultationStatus: 'ended' }, 'patient'), false);
  assert.equal(canCancel({ status: 'confirmed', consultationStatus: 'not_started' }, 'patient'), true);
});

test('a reason is always required: a choice, or typed text for Other', () => {
  assert.equal(cancelReasonText(null, ''), '');
  assert.equal(cancelReasonText('other', '   '), '', 'only spaces is no reason');
  assert.equal(cancelReasonText('other', '  Family emergency  '), 'Family emergency');
  assert.equal(cancelReasonText('other', 'x'.repeat(600)).length, CANCEL_REASON_LIMIT);
  assert.equal(cancelReasonText('doctorSlow', 'ignored'), 'The doctor took too long to respond');
  assert.ok(cancelReasonText('notPaid', '').length > 0);
});

test('each side has its own choices, both ending with Other', () => {
  assert.ok(cancelChoicesFor('patient').includes('doctorSlow'));
  assert.ok(!cancelChoicesFor('patient').includes('notPaid'));
  assert.ok(cancelChoicesFor('doctor').includes('notPaid'));
  assert.equal(cancelChoicesFor('patient').at(-1), 'other');
  assert.equal(cancelChoicesFor('doctor').at(-1), 'other');
});

test('a saved choice is found again (to show it translated); typed text is not', () => {
  assert.equal(cancelReasonKey(cancelReasonText('schedule', '')), 'schedule');
  assert.equal(cancelReasonKey(cancelReasonText('inPerson', '')), 'inPerson');
  assert.equal(cancelReasonKey('Family emergency'), null);
});

test('a booking paid online is refunded; unpaid and on-site stay as they were', () => {
  assert.equal(paymentAfterCancel('paid'), 'refunded');
  assert.equal(paymentAfterCancel('unpaid'), 'unpaid');
  assert.equal(paymentAfterCancel('onsite'), 'onsite');
});
