// Which onboarding screen a person should see next (DECISIONS.md D25). Kept free of Firebase so it can be
// unit-tested with plain Node (npm test).
//
// Why this exists: signing in again during onboarding used to restart at Language, and an account that stopped at
// the Allergies step was treated as finished, so its allergies were never asked. Now onboarding resumes at the first
// question that has no answer, and the allergy question always needs one ("None" counts).
import { allergiesDeclared } from './health-profile';

export type OnboardingAnswers = {
  language?: string;
  profileType?: string;
  accountType?: string;
  /** A child's account only (D16): its Guardian_Verifications status, or undefined while nothing was submitted. */
  guardianStatus?: 'pending' | 'approved' | 'rejected';
  dateOfBirth?: string;
  condition?: string;
  allergy?: string;
  activity?: string;
  diet?: string;
};

const answered = (value: unknown) => typeof value === 'string' ? value.trim().length > 0 : Boolean(value);

/** The path of the first onboarding screen without an answer, in the order the screens appear. */
export function firstUnansweredStep(answers: OnboardingAnswers): string {
  if (!answered(answers.language)) return '/onboarding/language';
  if (!answered(answers.profileType)) return '/onboarding/profile-type';
  if (answers.profileType === 'doctor') return '/onboarding/professional-info';
  if (!answered(answers.accountType)) return '/onboarding/account-for';
  if (answers.accountType === 'minor') {
    if (!answers.guardianStatus) return '/onboarding/guardian';
    // Setup stops here until an admin approves the guardian (D64): pending waits, rejected can resubmit from that screen.
    if (answers.guardianStatus !== 'approved') return '/onboarding/guardian-pending';
  }
  if (!answered(answers.dateOfBirth)) return '/onboarding/date-of-birth';
  if (!answered(answers.condition)) return '/onboarding/condition';
  if (!allergiesDeclared(answers.allergy)) return '/onboarding/allergies';
  if (!answered(answers.activity)) return '/onboarding/activity';
  // Dietary is the last step (D29): every answer given but setup not finished -> back to it, to tap Complete Setup.
  // The family contacts step (D45) comes before it but is optional, so it is never resumed: Profile > Family alerts.
  return '/onboarding/dietary';
}
