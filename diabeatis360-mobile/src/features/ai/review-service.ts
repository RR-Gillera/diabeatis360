import { collection, onSnapshot, query, Timestamp, where } from 'firebase/firestore';

import { db } from '@/firebase';

import type { ExerciseSuggestion, MealSuggestion, SuggestionKind } from './types';

// The doctors' review queue of AI meal and exercise suggestions (DECISIONS.md D67, panel revision). The server writes
// each new suggestion here as "pending"; any verified doctor can read the queue (firestore.rules), and the decision is
// sent through the server (lib/ai.ts reviewAiSuggestion), never written from the app. A review holds only what a
// doctor needs to judge the advice, never the patient's name.

export type ReviewPatient = {
  diabetesType: string;
  allergies: string[];
  disliked: string[];
  diet: string;
  activityLevel: string;
  latestReading: { mgdl: number; context: 'before_meal' | 'after_meal'; interpretation: string } | null;
};

export type PendingReview = {
  id: string;
  kind: SuggestionKind;
  meals: MealSuggestion[];
  exercises: ExerciseSuggestion[];
  patient: ReviewPatient;
  createdAt: Date | null;
};

const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);

function parse(id: string, data: Record<string, unknown>): PendingReview | null {
  try {
    const kind: SuggestionKind = data.suggestion_type === 'exercise' ? 'exercise' : 'meal';
    const items = JSON.parse(String(data.items || '[]'));
    if (!Array.isArray(items)) return null;
    const patient = (data.patient ?? {}) as Record<string, unknown>;
    const reading = patient.latest_reading as Record<string, unknown> | null | undefined;
    return {
      id,
      kind,
      meals: kind === 'meal' ? (items as MealSuggestion[]) : [],
      exercises: kind === 'exercise' ? (items as ExerciseSuggestion[]) : [],
      patient: {
        diabetesType: String(patient.diabetes_type ?? ''),
        allergies: list(patient.allergies),
        disliked: list(patient.disliked),
        diet: String(patient.diet ?? ''),
        activityLevel: String(patient.activity_level ?? ''),
        latestReading: reading
          ? { mgdl: Number(reading.mgdl), context: reading.context === 'after_meal' ? 'after_meal' : 'before_meal', interpretation: String(reading.interpretation ?? '') }
          : null,
      },
      createdAt: (data.created_at as Timestamp | undefined)?.toDate?.() ?? null,
    };
  } catch {
    return null;
  }
}

/** Suggestions waiting for a doctor, oldest first so patients waiting longest are seen first. One equality filter. */
export function subscribeToPendingReviews(onChange: (reviews: PendingReview[]) => void, onError: (error: Error) => void) {
  return onSnapshot(
    query(collection(db, 'AI_Suggestion_Reviews'), where('status', '==', 'pending')),
    (snapshot) => {
      const reviews = snapshot.docs
        .map((document) => parse(document.id, document.data()))
        .filter((value): value is PendingReview => value !== null)
        .sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0));
      onChange(reviews);
    },
    (error) => onError(error),
  );
}
