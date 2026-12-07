import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';

import { db } from '@/firebase';

import { parseSuggestion, suggestionState, type SuggestionState } from './review-state';
import type { SavedSuggestion, SuggestionKind } from './types';

// Reads back what the server saved in AI_Suggestions (the rules let a user read only their own; their doctors too, D67).
// The screens show the newest APPROVED suggestion and only call the AI again when the person asks for new ones, so opening
// a screen never uses up one of the Free plan's daily generations. Since D67 a new request waits for the patient's doctor
// before its suggestions can be read (review-state.ts works out what to show).

/** The newest approved suggestion of one kind, and the newest request of that kind. One equality filter: no composite index. */
export function subscribeToSuggestionState<T>(
  userId: string,
  kind: SuggestionKind,
  onChange: (state: SuggestionState<T>) => void,
  onError: (error: Error) => void,
) {
  return onSnapshot(
    query(collection(db, 'AI_Suggestions'), where('user_id', '==', userId)),
    (snapshot) => {
      const all = snapshot.docs
        // 'estimate': a request just saved shows its time at once instead of waiting for the server's clock.
        .map((document) => parseSuggestion<T>(document.id, document.data({ serverTimestamps: 'estimate' })))
        .filter((value): value is SavedSuggestion<T> => value !== null);
      onChange(suggestionState(all, kind));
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
    (snapshot) => onChange(snapshot.exists() ? parseSuggestion<T>(snapshot.id, snapshot.data()) : null),
    (error) => onError(error),
  );
}
