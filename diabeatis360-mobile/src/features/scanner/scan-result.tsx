import { StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { SymbolView } from 'expo-symbols';

import { AiDisclaimer } from '@/components/ui/ai-disclaimer';
import { AppText } from '@/components/ui/app-text';
import { Card } from '@/components/ui/card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { StatusPill } from '@/components/ui/status-pill';
import { DAILY_CALORIE_REFERENCE, HIGH_SUGAR_PER_SERVING_G } from '@/constants/nutrition';
import { Brand } from '@/constants/theme';
import { useT } from '@/i18n/language-context';
import type { Language } from '@/i18n/translate';
import { foodLabel } from '@/constants/food-words';

import type { LabelAnalysis } from '@/features/ai/types';

type Readable = Extract<LabelAnalysis, { readable: true }>;

/** The colour of each rating pill; also used on My Scanned Products (app/scan-history.tsx). */
export const RATING_TONES = { suitable: 'success', caution: 'warning', unsuitable: 'danger' } as const;

// A nutrient the label does not show, or the scanner could not read, is null (D65). It shows as a dash, never as 0:
// "0 g carbohydrate" would be a wrong answer a person with diabetes might act on.
const NOT_READ = '—';

function Nutrient({ label, value, unit, flag }: { label: string; value: number | null; unit: string; flag?: boolean }) {
  return (
    <Card style={styles.tile}>
      <View style={styles.tileTop}>
        <AppText style={styles.tileLabel}>{label}</AppText>
        {flag ? <SymbolView name={{ ios: 'exclamationmark.triangle.fill', android: 'warning', web: 'warning' }} size={13} tintColor={Brand.colors.danger} /> : null}
      </View>
      <AppText weight="extraBold" style={[styles.tileValue, flag && { color: Brand.colors.danger }]}>
        {value ?? NOT_READ}
        {value === null ? null : <AppText style={styles.tileUnit}>{` ${unit}`}</AppText>}
      </AppText>
    </Card>
  );
}

/** Calories as a share of the daily reference; null (empty ring, a dash) when calories were not read. */
function DailyRing({ percent }: { percent: number | null }) {
  const { t } = useT();
  const radius = 22;
  const circumference = 2 * Math.PI * radius;
  const shown = Math.min(100, Math.max(0, percent ?? 0));
  return (
    <Card style={[styles.tile, styles.ringTile]}>
      <View>
        <Svg width={56} height={56} viewBox="0 0 56 56">
          <Circle cx={28} cy={28} r={radius} stroke={Brand.colors.neutralTint} strokeWidth={5} fill="none" />
          <Circle
            cx={28} cy={28} r={radius} stroke={Brand.colors.primary} strokeWidth={5} fill="none" strokeLinecap="round"
            strokeDasharray={`${(shown / 100) * circumference} ${circumference}`} transform="rotate(-90 28 28)"
          />
        </Svg>
        <View style={styles.ringLabel}><AppText weight="bold" style={styles.ringText}>{percent === null ? NOT_READ : `${Math.round(percent)}%`}</AppText></View>
      </View>
      <AppText style={styles.tileLabel}>{t('scan.dailyTarget')}</AppText>
    </Card>
  );
}

/**
 * The server writes each allergy warning in English ("Contains nuts", functions/lib/prompts.js). The card says the
 * whole sentence in the person's language, so only the allergen is taken from it: a listed food is translated as on
 * the Health Profile ("shrimp" -> "hipon", constants/food-words.ts), and one the person typed is shown as typed.
 */
function allergenName(warning: string, language: Language) {
  const allergen = warning.replace(/^Contains\s+/i, '');
  return language === 'English' ? allergen : foodLabel(allergen, language).toLowerCase();
}

/** The analysis of one scanned label (Figma 195:2908). */
export function ScanResult({ analysis, onAlternatives, onScanAgain }: {
  analysis: Readable; onAlternatives: () => void; onScanAgain: () => void;
}) {
  const { t, label, language } = useT();
  const percent = analysis.calories === null ? null : (analysis.calories / DAILY_CALORIE_REFERENCE) * 100;
  const nutrients = [analysis.calories, analysis.carbs_g, analysis.sugar_g, analysis.fiber_g, analysis.protein_g, analysis.sodium_mg];
  const someNotRead = nutrients.some((value) => value === null);
  return (
    <View>
      <Card style={styles.product}>
        <View style={styles.productTop}>
          <AppText weight="bold" style={styles.small}>{t('scan.product')}</AppText>
          <StatusPill label={label('healthRating', analysis.health_rating).toUpperCase()} tone={RATING_TONES[analysis.health_rating]} />
        </View>
        <AppText weight="extraBold" style={styles.name}>{analysis.product_name}</AppText>
        {analysis.brand ? <AppText style={styles.brand}>{analysis.brand}</AppText> : null}
        <View style={styles.kcalRow}>
          <AppText weight="extraBold" style={styles.kcal}>{analysis.calories ?? NOT_READ}</AppText>
          {analysis.calories === null ? null : <AppText style={styles.kcalUnit}> kcal</AppText>}
          <AppText style={styles.serving}>{analysis.serving_size ? t('scan.perServingSize', { size: analysis.serving_size }) : t('scan.perServing')}</AppText>
        </View>
      </Card>

      {analysis.allergen_warnings.length ? (
        <View style={styles.allergen}>
          <SymbolView name={{ ios: 'exclamationmark.triangle.fill', android: 'warning', web: 'warning' }} size={18} tintColor={Brand.colors.danger} />
          <View style={styles.allergenCopy}>
            <AppText weight="bold" style={styles.allergenTitle}>{t('scan.allergyTitle')}</AppText>
            {analysis.allergen_warnings.map((warning) => <AppText key={warning} style={styles.allergenText}>{t('scan.allergyLine', { allergen: allergenName(warning, language) })}</AppText>)}
          </View>
        </View>
      ) : null}

      <View style={styles.grid}>
        <Nutrient label={t('scan.totalCarbs')} value={analysis.carbs_g} unit="g" />
        <Nutrient label={t('meal.sugar')} value={analysis.sugar_g} unit="g" flag={(analysis.sugar_g ?? 0) >= HIGH_SUGAR_PER_SERVING_G} />
        <Nutrient label={t('meal.fiber')} value={analysis.fiber_g} unit="g" />
        <Nutrient label={t('meal.protein')} value={analysis.protein_g} unit="g" />
        <Nutrient label={t('scan.sodium')} value={analysis.sodium_mg} unit="mg" />
        <DailyRing percent={percent} />
      </View>
      {someNotRead ? <AppText style={styles.notRead}>{t('scan.notRead')}</AppText> : null}

      {analysis.insight ? (
        <Card style={styles.insight}>
          <View style={styles.insightHead}>
            <View style={styles.insightIcon}>
              <SymbolView name={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }} size={16} tintColor={Brand.colors.primary} />
            </View>
            <AppText weight="bold" style={styles.insightTitle}>{t('scan.aiInsight')}</AppText>
          </View>
          <AppText style={styles.insightText}>{analysis.insight}</AppText>
        </Card>
      ) : null}

      {analysis.alternatives.length ? <PrimaryButton title={t('scan.viewAlternatives')} onPress={onAlternatives} style={styles.button} /> : null}
      <PrimaryButton title={t('scan.another')} variant="outline" onPress={onScanAgain} style={styles.button} />
      <AiDisclaimer />
    </View>
  );
}

const styles = StyleSheet.create({
  product: { gap: 4 },
  productTop: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  small: { color: Brand.colors.textMuted, fontSize: 12, letterSpacing: 0.6 },
  name: { fontSize: 26, lineHeight: 32, marginTop: 8 },
  brand: { color: Brand.colors.textMuted, fontSize: 14 },
  kcalRow: { alignItems: 'baseline', flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 },
  kcal: { fontSize: 48, lineHeight: 54 },
  kcalUnit: { color: Brand.colors.textMuted, fontSize: 20 },
  serving: { color: Brand.colors.textFaint, flexGrow: 1, fontSize: 13, textAlign: 'right' },
  allergen: { alignItems: 'flex-start', backgroundColor: Brand.colors.dangerTint, borderRadius: 20, flexDirection: 'row', gap: 12, marginTop: 16, padding: 16 },
  allergenCopy: { flex: 1, gap: 2 },
  allergenTitle: { color: Brand.colors.danger, fontSize: 15 },
  allergenText: { fontSize: 14, lineHeight: 20 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 16 },
  tile: { flexBasis: '47%', flexGrow: 1, gap: 6, padding: 16 },
  tileTop: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  tileLabel: { color: Brand.colors.textMuted, fontSize: 12 },
  tileValue: { fontSize: 24 },
  tileUnit: { color: Brand.colors.textMuted, fontSize: 14 },
  notRead: { color: Brand.colors.textMuted, fontSize: 13, lineHeight: 19, marginTop: 10 },
  ringTile: { alignItems: 'center', justifyContent: 'center' },
  ringLabel: { alignItems: 'center', bottom: 0, justifyContent: 'center', left: 0, position: 'absolute', right: 0, top: 0 },
  ringText: { fontSize: 12 },
  insight: { gap: 10, marginTop: 16 },
  insightHead: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  insightIcon: { alignItems: 'center', backgroundColor: Brand.colors.primaryTint, borderRadius: 12, height: 36, justifyContent: 'center', width: 36 },
  insightTitle: { fontSize: 15 },
  insightText: { color: Brand.colors.textMuted, fontSize: 15, lineHeight: 23 },
  button: { marginTop: 16 },
});
