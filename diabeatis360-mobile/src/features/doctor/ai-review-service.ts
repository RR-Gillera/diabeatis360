import { collection, doc, getDoc, onSnapshot, query, Timestamp, where, type Unsubscribe } from 'firebase/firestore';

import { db } from '@/firebase';
import type { ExerciseSuggestion, MealSuggestion, ReviewStatus, SuggestionKind } from '@/features/ai/types';

// The doctor's side of the AI review (DECISIONS.md D67). A doctor reviews the meal and exercise suggestions of the
// patients who shared their profile with them by booking (Care_Links, D22): the same patients whose readings they may
// already see, and the only ones the rules let them read. The decision itself goes through the server (lib/ai.ts
// reviewSuggestion), because a rejection gives the patient back their daily use, which only the server may count.

export type ReviewRequest = {
  id: string;
  patientId: string;
  patientName: string;
  kind: SuggestionKind;
  generatedAt: Date | null;
};

export type ReviewDetail = {
  id: string;
  patientId: string;
  kind: SuggestionKind;
  status: ReviewStatus;
  generatedAt: Date | null;
  /** The suggestions: from the draft while waiting (or after a rejection), from the suggestion once approved. */
  meals: MealSuggestion[];
  exercises: ExerciseSuggestion[];
  reviewerName: string;
  doctorNote: string;
};

const dateOf = (value: unknown) => (value as Timestamp | undefined)?.toDate?.() ?? null;

/**
 * Every suggestion waiting for this doctor, oldest first (the one waiting longest on top). One listener on the doctor's
 * Care_Links, and one per linked patient on that patient's AI_Suggestions: single-equality queries the rules can check
 * (the query names the patient, like the readings) and that need no composite index. A doctor has few patients.
 */
export function subscribeToReviewQueue(
  providerId: string,
  onChange: (requests: ReviewRequest[]) => void,
  onError: (error: Error) => void,
) {
  const perPatient = new Map<string, { stop: Unsubscribe; requests: ReviewRequest[] }>();
  const names = new Map<string, string>();
  const publish = () => onChange([...perPatient.values()].flatMap((entry) => entry.requests)
    .sort((a, b) => (a.generatedAt?.getTime() ?? 0) - (b.generatedAt?.getTime() ?? 0)));

  const watchPatient = (patientId: string) => {
    const stop = onSnapshot(
      query(collection(db, 'AI_Suggestions'), where('user_id', '==', patientId)),
      (snapshot) => {
        const entry = perPatient.get(patientId);
        if (!entry) return;
        entry.requests = snapshot.docs
          .map((document) => ({ id: document.id, data: document.data({ serverTimestamps: 'estimate' }) }))
          .filter(({ data }) => data.review_status === 'pending' && (data.suggestion_type === 'meal' || data.suggestion_type === 'exercise'))
          .map(({ id, data }) => ({
            id,
            patientId,
            patientName: names.get(patientId) ?? '',
            kind: data.suggestion_type as SuggestionKind,
            generatedAt: dateOf(data.generated_at),
          }));
        publish();
      },
      // A share removed while listening (the patient stopped sharing) ends that patient's listener; the rest go on.
      () => { perPatient.get(patientId)?.stop(); perPatient.delete(patientId); publish(); },
    );
    perPatient.set(patientId, { stop, requests: [] });
    // The name for the list. Readable for the same reason as the suggestions (Care_Links).
    void getDoc(doc(db, 'Users', patientId)).then((snapshot) => {
      names.set(patientId, String(snapshot.data()?.full_name ?? ''));
      const entry = perPatient.get(patientId);
      if (entry) { entry.requests = entry.requests.map((request) => ({ ...request, patientName: names.get(patientId) ?? '' })); publish(); }
    }).catch(() => {});
  };

  const stopLinks = onSnapshot(
    query(collection(db, 'Care_Links'), where('provider_id', '==', providerId)),
    (snapshot) => {
      const linked = new Set(snapshot.docs.map((document) => String(document.data().patient_id ?? '')).filter(Boolean));
      for (const patientId of linked) if (!perPatient.has(patientId)) watchPatient(patientId);
      for (const [patientId, entry] of perPatient) {
        if (!linked.has(patientId)) { entry.stop(); perPatient.delete(patientId); }
      }
      publish();
    },
    (error) => onError(error),
  );

  return () => {
    stopLinks();
    for (const entry of perPatient.values()) entry.stop();
    perPatient.clear();
  };
}

function parseItems(response: unknown): unknown[] {
  try {
    const parsed = JSON.parse(String(response ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * One suggestion for the review screen: the request (AI_Suggestions) and, while it waits, the suggestions themselves
 * (AI_Suggestion_Drafts, which the patient cannot read). After an approval the draft is gone and `response` holds them.
 */
export function subscribeToReviewDetail(
  suggestionId: string,
  onChange: (detail: ReviewDetail | null) => void,
  onError: (error: Error) => void,
) {
  let request: Record<string, unknown> | null | undefined;
  let draft: Record<string, unknown> | null | undefined;
  const publish = () => {
    if (request === undefined || draft === undefined) return; // wait for both first answers
    if (!request || (request.suggestion_type !== 'meal' && request.suggestion_type !== 'exercise')) { onChange(null); return; }
    const kind = request.suggestion_type as SuggestionKind;
    const status: ReviewStatus = request.review_status === 'pending' || request.review_status === 'rejected' ? request.review_status : 'approved';
    const items = parseItems(draft?.response ?? request.response);
    onChange({
      id: suggestionId,
      patientId: String(request.user_id ?? ''),
      kind,
      status,
      generatedAt: dateOf(request.generated_at),
      meals: kind === 'meal' ? (items as MealSuggestion[]) : [],
      exercises: kind === 'exercise' ? (items as ExerciseSuggestion[]) : [],
      reviewerName: String(request.reviewer_name ?? ''),
      doctorNote: String(request.doctor_note ?? ''),
    });
  };
  const stopRequest = onSnapshot(doc(db, 'AI_Suggestions', suggestionId), (snapshot) => {
    request = snapshot.exists() ? snapshot.data() : null;
    publish();
  }, (error) => onError(error));
  const stopDraft = onSnapshot(doc(db, 'AI_Suggestion_Drafts', suggestionId), (snapshot) => {
    draft = snapshot.exists() ? snapshot.data() : null;
    publish();
  }, () => { draft = null; publish(); });
  return () => { stopRequest(); stopDraft(); };
}
