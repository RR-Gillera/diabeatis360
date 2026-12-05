// Unit tests for resuming onboarding at the first unanswered question (DECISIONS.md D25). Run with: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { firstUnansweredStep } from './onboarding-steps.ts';

const patientSoFar = { language: 'English', profileType: 'patient', accountType: 'self', dateOfBirth: 'March 15, 1985', condition: 'Type 2' };

test('a fresh account starts at Language', () => {
  assert.equal(firstUnansweredStep({}), '/onboarding/language');
});

test('stopping at Allergies resumes at Allergies (the QA ACC-17 case)', () => {
  assert.equal(firstUnansweredStep(patientSoFar), '/onboarding/allergies');
  assert.equal(firstUnansweredStep({ ...patientSoFar, allergy: '' }), '/onboarding/allergies');
});

test('"None" answers the allergy question', () => {
  assert.equal(firstUnansweredStep({ ...patientSoFar, allergy: 'None' }), '/onboarding/activity');
});

test('every answer given: the last screen (Complete Setup)', () => {
  assert.equal(firstUnansweredStep({ ...patientSoFar, allergy: 'Nuts', activity: 'Light', diet: 'Vegetarian' }), '/onboarding/dietary', 'all answered but not finished: back to the last step (D29)');
});

test('doctors go to their professional details; a child account needs the guardian step', () => {
  assert.equal(firstUnansweredStep({ language: 'English', profileType: 'doctor' }), '/onboarding/professional-info');
  assert.equal(firstUnansweredStep({ language: 'English', profileType: 'patient', accountType: 'minor' }), '/onboarding/guardian');
});

test('a child account waits for guardian approval before the rest of setup (D64)', () => {
  const child = { language: 'English', profileType: 'patient', accountType: 'minor' };
  assert.equal(firstUnansweredStep({ ...child, guardianStatus: 'pending' }), '/onboarding/guardian-pending');
  assert.equal(firstUnansweredStep({ ...child, guardianStatus: 'rejected' }), '/onboarding/guardian-pending');
  assert.equal(firstUnansweredStep({ ...child, guardianStatus: 'approved' }), '/onboarding/date-of-birth');
  // Even with every other answer given, an unapproved child account never reaches Complete Setup.
  const allAnswered = { ...child, dateOfBirth: 'March 15, 2015', condition: 'Type 1', allergy: 'None', activity: 'Light', diet: 'Everything' };
  assert.equal(firstUnansweredStep({ ...allAnswered, guardianStatus: 'pending' }), '/onboarding/guardian-pending');
});
