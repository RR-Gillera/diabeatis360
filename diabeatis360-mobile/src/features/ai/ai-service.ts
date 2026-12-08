import { collection, doc, onSnapshot, query, Timestamp, where } from 'firebase/firestore';

import { db } from '@/firebase';

import type { ReviewStatus, SavedSuggestion, SuggestionKind } from './types';

// Reads back what the Cloud Function saved in AI_Suggestions (the rules let a user read only their own). The screens
// show the newest saved suggestion and only call the AI again when the person asks for new ones, so opening a screen
// never uses up one of the Free plan's daily generations.
// Since D67 a doctor reviews every meal and exercise suggestion first: until then the patient's copy holds no
// suggestions, only its review status, and a rejected one never does.

const REVIEW_STATUSES: ReviewStatus[] = ['pending', 'approved', 'rejected'];

function parse<T>(id: string, data: Record<string, unknown>): SavedSuggestion<T> | null {
  try {
    const status = REVIEW_STATUSES.includes(data.review_status as ReviewStatus) ? (data.review_status as ReviewStatus) : 'legacy';
    const items = JSON.parse(String(data.response || '[]')) as T[];
    if (!Array.isArray(items)) return null;
    return {
      id,
      kind: data.suggestion_type === 'exercise' ? 'exercise' : 'meal',
      // Only approved (or pre-review) suggestions are ever shown, even if a copy somehow held items.
      items: status === 'approved' || status === 'legacy' ? items : [],
      generatedAt: (data.generated_at as Timestamp | undefined)?.toDate?.() ?? null,
      review: {
        status,
        reviewerName: String(data.reviewer_name ?? ''),
        note: String(data.review_note ?? ''),
        reviewedAt: (data.reviewed_at as Timestamp | undefined)?.toDate?.() ?? null,
      },
    };
  } catch {
    return null;
  }
}

/**
 * For one kind: the newest suggestion request in any state (to say "waiting for review" or "not approved"), and the
 * newest one the patient may actually see (approved, or saved before reviews existed). One equality filter and a
 * client-side sort: no composite index.
 */
export function subscribeToLatestSuggestion<T>(
  userId: string,
  kind: SuggestionKind,
  onChange: (value: { latest: SavedSuggestion<T> | null; viewable: SavedSuggestion<T> | null }) => void,
  onError: (error: Error) => void,
) {
  return onSnapshot(
    query(collection(db, 'AI_Suggestions'), where('user_id', '==', userId)),
    (snapshot) => {
      const all = snapshot.docs
        .filter((document) => document.data().suggestion_type === kind)
        .map((document) => parse<T>(document.id, document.data()))
        .filter((value): value is SavedSuggestion<T> => value !== null)
        .sort((a, b) => (b.generatedAt?.getTime() ?? 0) - (a.generatedAt?.getTime() ?? 0));
      onChange({
        latest: all[0] ?? null,
        viewable: all.find((item) => (item.review.status === 'approved' || item.review.status === 'legacy') && item.items.length > 0) ?? null,
      });
    },
    (error) => onError(error),
  );
}

/** One saved suggestion by id, for the details screens. */
export function subscribeToSuggestion<T>(
  suggestionId: string,
  onChange: (suggestion: SavedSuggestion<T> | null) => void,
  onError: (error: Error) => void,
) {
  return onSnapshot(
    doc(db, 'AI_Suggestions', suggestionId),
    (snapshot) => onChange(snapshot.exists() ? parse<T>(snapshot.id, snapshot.data()) : null),
    (error) => onError(error),
  );
}
