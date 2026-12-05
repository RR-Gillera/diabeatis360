// Every enum stored in Firestore, and its display labels, in one place (DECISIONS.md D6).
//
// Rule: the database stores a lowercase CODE (e.g. 'before_meal'); the UI shows a LABEL looked up
// here. Never compare against, or display, a hardcoded English string in a screen.
// Exception: the four onboarding profile fields (activity, diet, diabetes type, language) store the
// Figma display string itself ('Type 2', 'Vegetarian'), so their value and label are the same.
//
// Filipino ('fil') labels are a first draft; have a Filipino speaker review them before the defense.

export type Language = 'en' | 'fil';

type Labels<T extends string> = Record<T, Record<Language, string>>;

/** Booking lifecycle: pending (awaiting doctor) → confirmed (doctor accepted) → completed (consultation ended). */
export const BOOKING_STATUSES = ['pending', 'confirmed', 'completed', 'declined', 'cancelled'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

// 'refunded' (D66): the booking was paid online (demo) and then cancelled by either side; no real money moves.
export const PAYMENT_STATUSES = ['unpaid', 'paid', 'onsite', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const MEAL_CONTEXTS = ['before_meal', 'after_meal'] as const;
export type MealContext = (typeof MEAL_CONTEXTS)[number];

// D4 (closed 2026-09-26): the five-way table collapses to four classes. 'critical' covers both dangerously low
// and dangerously high; constants/glucose.ts tells them apart with glucoseDirection().
export const INTERPRETATIONS = ['low', 'normal', 'high', 'critical'] as const;
export type Interpretation = (typeof INTERPRETATIONS)[number];

export const SUBSCRIPTION_STATUSES = ['trial', 'active', 'expired', 'cancelled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Lives on the Bookings doc as `consultation_status`. */
export const CONSULTATION_STATUSES = ['not_started', 'active', 'ended'] as const;
export type ConsultationStatus = (typeof CONSULTATION_STATUSES)[number];

/** `Users.role`. (A doctor also has a Providers doc; an admin has an Admins doc.) */
export const USER_ROLES = ['patient', 'doctor'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** `Providers.availability_mode` (DECISIONS.md D43): open every day at any time, or the doctor's own days and hours. */
export const AVAILABILITY_MODES = ['always', 'custom'] as const;
export type AvailabilityMode = (typeof AVAILABILITY_MODES)[number];

/**
 * Reads a stored availability mode. Nothing stored (every doctor saved before D43) or an unknown value counts as
 * 'custom', so those doctors keep the weekly schedule they already had.
 */
export function toAvailabilityMode(value: unknown): AvailabilityMode {
  return value === 'always' ? 'always' : 'custom';
}

// Enums for collections the app does not write yet, so seed.cjs and the admin panel agree with the app.
export const HEALTH_RATINGS = ['suitable', 'caution', 'unsuitable'] as const;
export const SUGGESTION_TYPES = ['chat', 'meal', 'exercise', 'risk'] as const;
export const FOOD_STATUSES = ['active', 'hidden'] as const;
export const ADMIN_ROLES = ['super_admin', 'admin'] as const;
export const VERIFICATION_STATUSES = ['pending', 'approved', 'rejected'] as const;

/** `Users.account_type` (D16): a pediatric account is set up and operated by a guardian, per UT-005. */
export const ACCOUNT_TYPES = ['self', 'minor'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/** `Guardian_Verifications.relationship_to_minor`. */
export const GUARDIAN_RELATIONSHIPS = ['parent', 'legal_guardian', 'other'] as const;
export type GuardianRelationship = (typeof GUARDIAN_RELATIONSHIPS)[number];

// Onboarding profile fields: the stored value IS the display string (matches Figma).
export const ACTIVITY_LEVELS = ['Sedentary', 'Light', 'Active', 'Very Active'] as const;
// D40: 'No Pork' and 'Diabetic Diet' are no longer offered; health-profile.ts reads an old answer as Everything.
export const DIETARY_PREFERENCES = ['Everything', 'Vegetarian'] as const;
export const DIABETES_TYPES = ['Type 1', 'Type 2', 'Prediabetes'] as const;
export type DiabetesType = (typeof DIABETES_TYPES)[number];

/**
 * Reads a stored diabetes type, including the label older app versions saved ('Pre-Diabetic', DECISIONS.md D25).
 * Returns '' when nothing usable is stored. scripts/migrate-diabetes-type.cjs rewrites the old label in Firestore.
 */
export function normalizeDiabetesType(value: unknown): DiabetesType | '' {
  const text = String(value ?? '').trim();
  if (/^pre-?diabet(ic|es)$/i.test(text)) return 'Prediabetes';
  return (DIABETES_TYPES as readonly string[]).includes(text) ? (text as DiabetesType) : '';
}
export const LANGUAGE_PREFERENCES = ['English', 'Filipino'] as const;

export const ENUM_LABELS = {
  bookingStatus: {
    pending: { en: 'Pending', fil: 'Naghihintay' },
    confirmed: { en: 'Confirmed', fil: 'Kumpirmado' },
    completed: { en: 'Completed', fil: 'Tapos na' },
    declined: { en: 'Declined', fil: 'Tinanggihan' },
    cancelled: { en: 'Cancelled', fil: 'Kinansela' },
  } satisfies Labels<BookingStatus>,
  paymentStatus: {
    unpaid: { en: 'Unpaid', fil: 'Hindi pa bayad' },
    paid: { en: 'Paid', fil: 'Bayad na' },
    onsite: { en: 'Pay on-site', fil: 'Bayad sa klinika' },
    refunded: { en: 'Refunded (demo)', fil: 'Ibinalik ang bayad (demo)' },
  } satisfies Labels<PaymentStatus>,
  mealContext: {
    before_meal: { en: 'Before Meal', fil: 'Bago kumain' },
    after_meal: { en: 'After Meal', fil: 'Pagkatapos kumain' },
  } satisfies Labels<MealContext>,
  interpretation: {
    low: { en: 'Low', fil: 'Mababa' },
    normal: { en: 'Normal', fil: 'Normal' },
    high: { en: 'High', fil: 'Mataas' },
    critical: { en: 'Critical', fil: 'Kritikal' },
  } satisfies Labels<Interpretation>,
  subscriptionStatus: {
    trial: { en: 'Trial', fil: 'Pagsubok' },
    active: { en: 'Active', fil: 'Aktibo' },
    expired: { en: 'Expired', fil: 'Nag-expire' },
    cancelled: { en: 'Cancelled', fil: 'Kinansela' },
  } satisfies Labels<SubscriptionStatus>,
  consultationStatus: {
    not_started: { en: 'Not started', fil: 'Hindi pa nagsisimula' },
    active: { en: 'In progress', fil: 'Nagpapatuloy' },
    ended: { en: 'Ended', fil: 'Tapos na' },
  } satisfies Labels<ConsultationStatus>,
  userRole: {
    patient: { en: 'Patient', fil: 'Pasyente' },
    doctor: { en: 'Doctor', fil: 'Doktor' },
  } satisfies Labels<UserRole>,
  availabilityMode: {
    always: { en: 'Round the clock', fil: 'Buong araw at gabi' },
    custom: { en: 'Custom hours', fil: 'Sariling oras' },
  } satisfies Labels<AvailabilityMode>,
  healthRating: {
    suitable: { en: 'Suitable', fil: 'Angkop' },
    caution: { en: 'Caution', fil: 'Mag-ingat' },
    unsuitable: { en: 'Unsuitable', fil: 'Hindi angkop' },
  } satisfies Labels<(typeof HEALTH_RATINGS)[number]>,
  suggestionType: {
    chat: { en: 'Chat', fil: 'Chat' },
    meal: { en: 'Meal', fil: 'Pagkain' },
    exercise: { en: 'Exercise', fil: 'Ehersisyo' },
    risk: { en: 'Risk', fil: 'Panganib' },
  } satisfies Labels<(typeof SUGGESTION_TYPES)[number]>,
  foodStatus: {
    active: { en: 'Active', fil: 'Aktibo' },
    hidden: { en: 'Hidden', fil: 'Nakatago' },
  } satisfies Labels<(typeof FOOD_STATUSES)[number]>,
  adminRole: {
    super_admin: { en: 'Super Admin', fil: 'Super Admin' },
    admin: { en: 'Admin', fil: 'Admin' },
  } satisfies Labels<(typeof ADMIN_ROLES)[number]>,
  verificationStatus: {
    pending: { en: 'Pending', fil: 'Naghihintay' },
    approved: { en: 'Approved', fil: 'Aprubado' },
    rejected: { en: 'Rejected', fil: 'Tinanggihan' },
  } satisfies Labels<(typeof VERIFICATION_STATUSES)[number]>,
  accountType: {
    self: { en: 'Adult account', fil: 'Sariling account' },
    minor: { en: "Child's account", fil: 'Account ng bata' },
  } satisfies Labels<(typeof ACCOUNT_TYPES)[number]>,
  guardianRelationship: {
    parent: { en: 'Parent', fil: 'Magulang' },
    legal_guardian: { en: 'Legal Guardian', fil: 'Legal na Tagapag-alaga' },
    other: { en: 'Other', fil: 'Iba pa' },
  } satisfies Labels<(typeof GUARDIAN_RELATIONSHIPS)[number]>,
} as const;

/** Display label for a stored code. Falls back to the raw code so an unexpected value is visible, not blank. */
export function enumLabel<G extends keyof typeof ENUM_LABELS>(
  group: G,
  code: string,
  language: Language = 'en',
): string {
  const labels = ENUM_LABELS[group] as Record<string, Record<Language, string>>;
  return labels[code]?.[language] ?? code;
}

/** A booking the patient and doctor can still open in chat: confirmed, or completed (to read the summary). */
export function isChatAvailable(status: string) {
  return status === 'confirmed' || status === 'completed';
}
