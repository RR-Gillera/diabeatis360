// Shapes returned by the Cloud Functions in /functions (see functions/lib/prompts.js for how they are produced and
// cleaned). The Figma frames they feed: Meal Details 195:1011, Exercise Details 195:1599, scanner result 195:2908,
// Healthier Alternatives 195:2960.

/** One Food_Database food in a meal and how many servings of it (D68). */
export type MealFood = { food_id: string; name: string; serving: string; servings: number };

export type MealSuggestion = {
  name: string;
  tagline: string;
  // Since D68 the server adds these up from Food_Database (USDA values), never the AI. null = a food in the meal has no
  // value for it, shown as "—" (like D65). Suggestions made before D68 hold the AI's own numbers.
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fiber_g: number | null;
  sugar_g: number | null;
  insight: string;
  ingredients: string[];
  /** The database foods the meal is made of (D68). Missing on suggestions made before it. */
  foods?: MealFood[];
  seasonings?: string[];
  /** Which bundled sample photo to show (features/ai/meal-photos.ts, D60). Missing on suggestions made before it, and
   * null when no photo fits or the photo shows something the person avoids. */
  photo?: string | null;
};

export type ExerciseSuggestion = {
  name: string;
  tagline: string;
  description: string;
  duration_minutes: number;
  intensity: 'light' | 'moderate';
  benefits: string[];
  caution: string;
};

export type SuggestionKind = 'meal' | 'exercise';

export type RecommendationResult<T> = {
  /** True when a critical reading stopped the suggestions (no AI call was made). */
  blocked: boolean;
  reason?: 'critical';
  message?: string;
  suggestion_id?: string;
  /** D67: true when the suggestions were made and now wait for the doctor's review; `items` is then empty. */
  pending?: boolean;
  items: T[];
  /** Free-plan generations left today, or null for Premium. */
  remaining: number | null;
};

export type LabelAlternative = { instead_of: string; try: string };

/** Why the server refused a scan (D69): Gemini could not read the label, the calories or carbohydrates were not read,
 * or the numbers contradict each other. Missing when the server is older than D69. */
export type RetakeReason = 'unreadable' | 'missing' | 'inconsistent';

export type LabelAnalysis =
  | { readable: false; message: string; reason?: RetakeReason; remaining: number | null }
  | {
      readable: true;
      scan_id: string;
      product_name: string;
      brand: string;
      serving_size: string;
      // Per serving. null = not on the label or could not be read (D65); scans before D65 have 0 instead.
      calories: number | null;
      carbs_g: number | null;
      sugar_g: number | null;
      fiber_g: number | null;
      protein_g: number | null;
      sodium_mg: number | null;
      health_rating: 'suitable' | 'caution' | 'unsuitable';
      insight: string;
      allergen_warnings: string[];
      alternatives: LabelAlternative[];
      ingredients_text: string;
      remaining: number | null;
    };

/**
 * Where a meal or exercise request stands (D67). 'approved' = a doctor checked it; 'rejected' = a doctor did not approve
 * it (the patient sees only the reason); 'pending' = waiting for the doctor. Suggestions made before D67 have no review
 * and count as 'approved' (they were shown at once, as the app worked then).
 */
export type ReviewStatus = 'pending' | 'approved' | 'rejected';

/** A suggestion set saved by the function in AI_Suggestions, read back so details screens need no new AI call. */
export type SavedSuggestion<T> = {
  id: string;
  kind: SuggestionKind;
  /** Empty until a doctor approves it (D67). */
  items: T[];
  generatedAt: Date | null;
  status: ReviewStatus;
  /** "Dr. Ana Reyes"; '' for suggestions made before D67. */
  reviewerName: string;
  reviewedAt: Date | null;
  /** The doctor's note: optional with an approval, the reason with a rejection. */
  doctorNote: string;
};

// ---- AI Diabetes Risk Prediction (DECISIONS.md D51) -----------------------------------------------------------
// What functions/lib/handlers.js predictRisk returns. The level comes from the fixed rule in functions/lib/risk.js;
// Gemini only writes the advice.
export type RiskLevel = 'low' | 'moderate' | 'high';
export type RiskFactorKey = 'in_range' | 'dangerous' | 'average' | 'trend' | 'activity';
export type RiskFactor = {
  key: RiskFactorKey;
  status: string;
  points: number;
  value: { percent?: number | null; critical?: number; low?: number; mgdl?: number; limit?: number; context?: string; level?: string };
};
export type RiskAssessment = {
  enough: true;
  level: RiskLevel;
  score: number;
  max_score: number;
  factors: RiskFactor[];
  readings_used: number;
  window_days: number;
  diabetes_type: string;
};
export type RiskAdvice = { summary: string; prevention: string[]; correction: string[]; maintenance: string[] };
export type RiskResult =
  | { status: 'ok'; cached: boolean; assessed_at: string; assessment: RiskAssessment; advice: RiskAdvice }
  | { status: 'not_enough'; readings_recent: number; needed: number }
  | { status: 'critical'; message: string; assessment: RiskAssessment | null };
