// My Scanned Products (DECISIONS.md D69). The AI server saves every scan it shows in Nutrition_Scans
// (functions/lib/handlers.js analyzeLabel): the product name and rating at the top of the document, the rest under
// `analysis`. This file turns such a document back into the shape the scan result screen already shows
// (features/scanner/scan-result.tsx), so a saved scan looks exactly like it did after scanning.
// No Firebase or React, so plain Node tests it (saved-scan.test.mjs).
import type { LabelAlternative, LabelAnalysis } from '@/features/ai/types';
import { clockTime, shortDay, type Language } from '@/i18n/translate';

type Readable = Extract<LabelAnalysis, { readable: true }>;

export type SavedScan = { id: string; scannedAt: Date | null; analysis: Readable };

const RATINGS = ['suitable', 'caution', 'unsuitable'] as const;

const text = (value: unknown) => (typeof value === 'string' ? value : '');
/** A nutrient: a number, or null when the scanner did not read it (D65). Never turned into 0. */
const nutrient = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const texts = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const alternatives = (value: unknown): LabelAlternative[] => (Array.isArray(value) ? value : [])
  .map((item) => ({ instead_of: text(item?.instead_of), try: text(item?.try) }))
  .filter((item) => item.instead_of && item.try);

/** The scan saved as document `id`. Scans saved before D65 may hold 0 where a value was not read; they are shown as saved. */
export function toSavedScan(id: string, data: Record<string, unknown>): SavedScan {
  const analysis = (data.analysis ?? {}) as Record<string, unknown>;
  const rating = RATINGS.find((value) => value === data.health_rating) ?? 'caution';
  const scannedAt = data.scanned_at as { toDate?: () => Date } | null | undefined;
  return {
    id,
    scannedAt: typeof scannedAt?.toDate === 'function' ? scannedAt.toDate() : null,
    analysis: {
      readable: true,
      scan_id: id,
      product_name: text(data.product_name) || 'Unknown product',
      brand: text(analysis.brand),
      serving_size: text(analysis.serving_size),
      calories: nutrient(analysis.calories),
      carbs_g: nutrient(analysis.carbs_g),
      sugar_g: nutrient(analysis.sugar_g),
      fiber_g: nutrient(analysis.fiber_g),
      protein_g: nutrient(analysis.protein_g),
      sodium_mg: nutrient(analysis.sodium_mg),
      health_rating: rating,
      insight: text(analysis.insight),
      allergen_warnings: texts(analysis.allergen_warnings),
      alternatives: alternatives(analysis.alternatives),
      ingredients_text: text(analysis.ingredients_text),
      remaining: null,
    },
  };
}

/** "Dec 7, 2026 · 3:14 PM" ("Dis 7, 2026 · 3:14 PM" in Filipino): when a scan was made, on its card and its page. */
export function scanDateText(date: Date, language: Language): string {
  return `${shortDay(date, language)}, ${date.getFullYear()} · ${clockTime(date)}`;
}

/** Newest scan first. The query has one `where` and no `orderBy` (mobile CLAUDE.md), so the app sorts. */
export function newestFirst(scans: SavedScan[]): SavedScan[] {
  return [...scans].sort((a, b) => (b.scannedAt?.getTime() ?? 0) - (a.scannedAt?.getTime() ?? 0));
}
