// What the meal and exercise screens show, worked out from the saved AI_Suggestions documents (DECISIONS.md D67). No
// Firebase or React imports, so plain Node can test it (review-state.test.mjs).
//
// A request goes: 'pending' (waiting for the patient's doctor; the patient cannot read the suggestions yet) ->
// 'approved' (the suggestions are copied into `response`) or 'rejected' (only the doctor's reason is shown). Suggestions
// made before D67 have no review_status: they were shown at once, as the app worked then, so they count as approved.
import type { ReviewStatus, SavedSuggestion, SuggestionKind } from './types';

type TimestampLike = { toDate?: () => Date } | null | undefined;
const dateOf = (value: unknown) => (value as TimestampLike)?.toDate?.() ?? null;

const statusOf = (value: unknown): ReviewStatus => (value === 'pending' || value === 'rejected' ? value : 'approved');

/** One AI_Suggestions document as the app uses it, or null when it is not a meal or exercise suggestion or is unreadable. */
export function parseSuggestion<T>(id: string, data: Record<string, unknown>): SavedSuggestion<T> | null {
  if (data.suggestion_type !== 'meal' && data.suggestion_type !== 'exercise') return null;
  const status = statusOf(data.review_status);
  let items: T[] = [];
  // Only an approved suggestion carries its items; a waiting or rejected one has none (the rules keep them in the draft).
  if (status === 'approved') {
    try {
      const parsed = JSON.parse(String(data.response ?? '[]'));
      if (!Array.isArray(parsed)) return null;
      items = parsed as T[];
    } catch {
      return null;
    }
  }
  return {
    id,
    kind: data.suggestion_type,
    items,
    generatedAt: dateOf(data.generated_at),
    status,
    reviewerName: String(data.reviewer_name ?? ''),
    reviewedAt: dateOf(data.reviewed_at),
    doctorNote: String(data.doctor_note ?? ''),
  };
}

export type SuggestionState<T> = {
  /** The newest approved set with suggestions in it: the cards the patient sees. */
  shown: SavedSuggestion<T> | null;
  /** The newest request of this kind, whatever its status: drives "waiting for your doctor" and "not approved" notes. */
  latest: SavedSuggestion<T> | null;
};

/** How long a waiting request blocks a new one; the server uses the same day (functions/lib/handlers.js PENDING_BLOCKS_FOR_MS). */
export const PENDING_BLOCKS_FOR_MS = 24 * 60 * 60 * 1000;

/** True while the newest request still waits for the doctor and still blocks a new one. `now` is passed in to keep this pure. */
export function isWaiting<T>(latest: SavedSuggestion<T> | null, now: number): boolean {
  if (latest?.status !== 'pending') return false;
  return !latest.generatedAt || now - latest.generatedAt.getTime() < PENDING_BLOCKS_FOR_MS;
}

const newestFirst = <T>(a: SavedSuggestion<T>, b: SavedSuggestion<T>) => (b.generatedAt?.getTime() ?? 0) - (a.generatedAt?.getTime() ?? 0);

/** From all of one person's saved suggestions, what the screen for `kind` shows. */
export function suggestionState<T>(all: SavedSuggestion<T>[], kind: SuggestionKind): SuggestionState<T> {
  const mine = all.filter((entry) => entry.kind === kind).sort(newestFirst);
  return {
    shown: mine.find((entry) => entry.status === 'approved' && entry.items.length > 0) ?? null,
    latest: mine[0] ?? null,
  };
}
