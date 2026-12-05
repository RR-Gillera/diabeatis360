// Cancelling a booking (DECISIONS.md D66, reopens D15). Kept free of Firebase so it can be unit-tested (cancel-rules.test.mjs)
// and explained on its own. firestore.rules (validCancel) enforces the same rules on the server.
//
// Who may cancel, and when:
//  - the PATIENT: their own request while it waits for the doctor (pending), or after the doctor accepted it (confirmed);
//  - the DOCTOR: an accepted booking (confirmed). A request that is still pending is DECLINED instead (D24).
//  - neither once the consultation has started (the first chat message or call) or ended: it is ended, not cancelled.
// Either side must give a reason, which the other side sees.

export type CancelledBy = 'patient' | 'doctor';

/** The longest reason (the rules refuse anything longer). */
export const CANCEL_REASON_LIMIT = 500;

/** The reasons offered as one tap, per side. 'other' opens a text box. */
export const PATIENT_CANCEL_REASONS = ['doctorSlow', 'schedule', 'notNeeded', 'otherDoctor', 'other'] as const;
export const DOCTOR_CANCEL_REASONS = ['emergency', 'notPaid', 'inPerson', 'other'] as const;
export type CancelReasonChoice = (typeof PATIENT_CANCEL_REASONS)[number] | (typeof DOCTOR_CANCEL_REASONS)[number];

// The words SAVED on the booking for each choice. Stored data is English, like every stored notification (i18n/en.ts);
// cancelReasonKey() finds the choice again so each person reads it in their own language.
const STORED_TEXT: Record<Exclude<CancelReasonChoice, 'other'>, string> = {
  doctorSlow: 'The doctor took too long to respond',
  schedule: 'Schedule conflict',
  notNeeded: 'I no longer need the consultation',
  otherDoctor: 'I found another doctor',
  emergency: 'Emergency or schedule conflict',
  notPaid: 'The patient has not paid',
  inPerson: 'The patient needs in-person care',
};

export function cancelChoicesFor(by: CancelledBy): readonly CancelReasonChoice[] {
  return by === 'patient' ? PATIENT_CANCEL_REASONS : DOCTOR_CANCEL_REASONS;
}

/** The reason to save: the choice's words, or what the person typed for "Other" (trimmed, cut to the limit). '' = not given yet. */
export function cancelReasonText(choice: CancelReasonChoice | null, typed: string): string {
  if (!choice) return '';
  if (choice === 'other') return typed.trim().slice(0, CANCEL_REASON_LIMIT);
  return STORED_TEXT[choice];
}

/** The choice a saved reason came from, so it can be shown translated; null for a typed ("Other") reason. */
export function cancelReasonKey(saved: string): Exclude<CancelReasonChoice, 'other'> | null {
  const found = (Object.keys(STORED_TEXT) as Exclude<CancelReasonChoice, 'other'>[]).find((key) => STORED_TEXT[key] === saved);
  return found ?? null;
}

/** Whether this side may cancel this booking now. */
export function canCancel(booking: { status: string; consultationStatus?: string | null }, by: CancelledBy): boolean {
  if (booking.consultationStatus === 'active' || booking.consultationStatus === 'ended') return false;
  return by === 'doctor' ? booking.status === 'confirmed' : booking.status === 'pending' || booking.status === 'confirmed';
}

/** The payment status after a cancel: a booking paid online (demo) is refunded; anything else stays as it was. */
export function paymentAfterCancel(paymentStatus: string): string {
  return paymentStatus === 'paid' ? 'refunded' : paymentStatus;
}
