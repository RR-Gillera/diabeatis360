import type { Timestamp } from 'firebase/firestore';

import type { AvailabilityMode, BookingStatus, PaymentStatus } from '@/constants/enums';

// The status enums live in one place (constants/enums.ts, DECISIONS.md D6);
// re-exported here so existing imports keep working.
export type { BookingStatus, PaymentStatus };

export type Provider = {
  id: string;
  fullName: string;
  specialty: string;
  prcLicenseNumber: string;
  city: string;
  consultationFee: number;
  isVerified: boolean;
  isActive: boolean;
  /** Specialty, PRC number, city, a fee and a profile photo are really there (profile-complete.ts), read before any display default. */
  profileComplete: boolean;
  /** 'always' when the doctor is open every day at any time (D43); shown as a chip on the Find a Doctor card. */
  availabilityMode: AvailabilityMode;
  /** The doctor's wallet is below ₱0 (D47): hidden from Find a Doctor until they top up. */
  walletBlocked: boolean;
  /** The admin-approved suffix after the name, e.g. "MD, FPCP" (Providers.credentials, D55). '' = none. Shown with providerName(). */
  credentials: string;
};

export type PaymentMethod = 'GCash' | 'Maya' | 'Credit / Debit Card' | 'Pay On-Site';

// Payment now happens AFTER the doctor confirms, so a booking carries a payment
// state of its own (PaymentStatus) rather than only existing once money changed
// hands. 'onsite' means settled in person at the clinic, not online.

export type BookingDraft = {
  provider: Provider | null;
  selectedDate: Date | null;
  selectedTime: string | null;
  paymentMethod: PaymentMethod | null;
  bookingId: string | null;
};

export type BookingRecord = {
  patient_id: string;
  provider_id: string;
  status: BookingStatus;
  scheduled_at: Timestamp;
  fee: number;
  /** 15% of the fee (DECISIONS.md D3), stored so admin revenue never depends on the current rate. */
  platform_commission: number;
  payment_status: PaymentStatus;
  payment_method: PaymentMethod | null;
  /** Assigned when the doctor accepts — null while the request is pending. */
  queue_number: number | null;
  /** What the patient wants to discuss, in their own words (optional, at most 300 characters; DECISIONS D24). */
  concern?: string;
  created_at: ReturnType<typeof import('firebase/firestore').serverTimestamp>;
};

export type AppointmentHistoryEntry = {
  id: string;
  provider: Provider | null;
  patientId: string;
  /** Resolved by subscribeToBooking only — the list query would need one extra
   *  read per booking, and the patient viewing their own history already knows
   *  their name. Empty string when not resolved. */
  patientName: string;
  status: string;
  scheduledAt: Date | null;
  fee: number;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | null;
  /** Position in this doctor's queue for that day. Null until accepted. */
  queueNumber: number | null;
  /** The patient's own words when booking, and the doctor's reason when declining (D24). Empty when none. */
  concern: string;
  declineReason: string;
  /** D66: why it was cancelled and by whom ('' / null when it was not). */
  cancelReason: string;
  cancelledBy: 'patient' | 'doctor' | null;
  /** 'not_started' | 'active' | 'ended': a booking can be cancelled only before the consultation starts (D66). */
  consultationStatus: string;
};

// The doctor-side mirror of AppointmentHistoryEntry — needs patient identity, not
// provider identity, since this is the doctor's own booking queue.
export type ProviderBookingEntry = {
  id: string;
  patientId: string;
  patientName: string;
  scheduledAt: Date | null;
  fee: number;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | null;
  queueNumber: number | null;
  /** When the patient sent the request (Bookings.created_at): the time of its row in Recent Activity. */
  createdAt: Date | null;
  /** When the consultation ended (consultation_ended_at) and who ended it, for Recent Activity's "Consultation completed" row. */
  endedAt: Date | null;
  endedBy: 'doctor' | 'patient' | null;
  /** D66: who cancelled ('' reason / null when it was not cancelled). */
  cancelledBy: 'patient' | 'doctor' | null;
  cancelReason: string;
};
