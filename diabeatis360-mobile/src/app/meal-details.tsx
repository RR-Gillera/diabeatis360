import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { AiDisclaimer } from '@/components/ui/ai-disclaimer';
import { AppText } from '@/components/ui/app-text';
import { Card } from '@/components/ui/card';
import { Brand } from '@/constants/theme';
import { subscribeToSuggestion } from '@/features/ai/ai-service';
import { mealPhoto } from '@/features/ai/meal-photos';
import type { MealSuggestion, SavedSuggestion } from '@/features/ai/types';
import { useSafeBack } from '@/hooks/use-safe-back';
import { useT } from '@/i18n/language-context';

// null = a food in the meal has no value for this nutrient (D68): "—", never a guessed or quietly low number (as D65).
function Tile({ label, value, unit, accent, wide }: { label: string; value: number | null; unit: string; accent?: boolean; wide?: boolean }) {
  return (
    <Card style={[styles.tile, wide && styles.tileWide]}>
      <AppText weight="bold" style={styles.tileLabel}>{label.toUpperCase()}</AppText>
      <AppText weight="extraBold" style={[styles.tileValue, accent && { color: Brand.colors.primary }]}>{value === null || value === undefined ? '—' : `${value} ${unit}`}</AppText>
    </Card>
  );
}

// Meal Details (Figma 195:1011). Everything shown was generated together with the suggestion, so this screen makes no
// new AI call. The photo is one of the sample photos shipped with the app, the one the server picked as the closest dish
// (D60); a suggestion without one (made before D60, or none fits) keeps the icon. The "Add to Meal Log" button is left
// out: no meal log module in Table 24.
export default function MealDetailsScreen() {
  const { t } = useT();
  const goBack = useSafeBack('/meal-suggestions');
  const { id, index } = useLocalSearchParams<{ id?: string; index?: string }>();
  const [saved, setSaved] = useState<SavedSuggestion<MealSuggestion> | null | undefined>(undefined);

  useEffect(() => {
    if (!id) return;
    return subscribeToSuggestion<MealSuggestion>(id, setSaved, () => setSaved(null));
  }, [id]);

  const meal = saved?.items[Number(index ?? 0)];
  const photo = mealPhoto(meal?.photo);

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('common.back')} style={styles.backButton} onPress={() => goBack()} hitSlop={8}>
            <SymbolView name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }} size={16} tintColor={Brand.colors.primary} />
          </Pressable>
          <AppText weight="extraBold" accessibilityRole="header" style={styles.title}>{t('meal.detailsTitle')}</AppText>
        </View>

        {saved === undefined ? <ActivityIndicator color={Brand.colors.primary} style={styles.loader} /> : null}
        {saved !== undefined && !meal ? <AppText style={styles.empty}>{t('meal.gone')}</AppText> : null}

        {meal ? (
          <>
            {photo ? (
              <View style={styles.pad}>
                <Image source={photo.source} style={styles.photo} contentFit="cover" accessibilityLabel={t('meal.photoLabel')} />
                <AppText style={styles.photoNote}>{`${t('meal.photoNote')} ${t('meal.photoCredit', { credit: photo.credit })}`}</AppText>
              </View>
            ) : (
              <View style={styles.hero}>
                <SymbolView name={{ ios: 'fork.knife', android: 'restaurant', web: 'restaurant' }} size={44} tintColor={Brand.colors.primary} />
              </View>
            )}
            <View style={styles.pad}>
              <AppText weight="extraBold" style={styles.name}>{meal.name}</AppText>
              <AppText style={styles.tagline}>{meal.tagline}</AppText>

              <AppText weight="bold" style={styles.section}>{t('meal.nutrition')}</AppText>
              <View style={styles.grid}>
                <Tile label={t('meal.calories')} value={meal.calories} unit="kcal" accent />
                <Tile label={t('meal.protein')} value={meal.protein_g} unit="g" accent />
                <Tile label={t('meal.carbs')} value={meal.carbs_g} unit="g" />
                <Tile label={t('meal.fiber')} value={meal.fiber_g} unit="g" />
                <Tile label={t('meal.sugar')} value={meal.sugar_g} unit="g" wide />
              </View>
              {/* D68: say where the numbers come from (suggestions made before D68 have no food list and no note). */}
              {meal.foods?.length ? <AppText style={styles.source}>{t('meal.nutritionSource')}</AppText> : null}

              {meal.insight ? (
                <View style={styles.insight}>
                  <View style={styles.insightIcon}>
                    <SymbolView name={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }} size={18} tintColor={Brand.colors.primary} />
                  </View>
                  <View style={styles.insightCopy}>
                    <AppText weight="bold" style={styles.insightTitle}>{t('meal.insight')}</AppText>
                    <AppText style={styles.insightText}>{meal.insight}</AppText>
                  </View>
                </View>
              ) : null}

              {meal.ingredients.length ? (
                <>
                  <AppText weight="bold" style={styles.section}>{t('meal.ingredients')}</AppText>
                  <Card style={styles.ingredients}>
                    {meal.ingredients.map((ingredient, position) => (
                      <View key={`${ingredient}-${position}`} style={[styles.ingredient, position > 0 && styles.ingredientBorder]}>
                        <SymbolView name={{ ios: 'circle.fill', android: 'circle', web: 'circle' }} size={8} tintColor={Brand.colors.textFaint} />
                        <AppText style={styles.ingredientText}>{ingredient}</AppText>
                      </View>
                    ))}
                  </Card>
                </>
              ) : null}

              <AiDisclaimer />
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: Brand.colors.background, flex: 1 },
  scroll: { paddingBottom: 48 },
  pad: { paddingHorizontal: Brand.sizes.screenPadding },
  header: { alignItems: 'center', flexDirection: 'row', gap: 16, paddingBottom: 16, paddingHorizontal: Brand.sizes.screenPadding, paddingTop: 12 },
  backButton: { alignItems: 'center', backgroundColor: Brand.colors.card, borderRadius: 20, height: 40, justifyContent: 'center', width: 40 },
  title: { fontSize: 24 },
  loader: { marginTop: 32 },
  empty: { color: Brand.colors.textMuted, fontSize: 15, lineHeight: 22, paddingHorizontal: Brand.sizes.screenPadding, textAlign: 'center' },
  hero: { alignItems: 'center', backgroundColor: Brand.colors.primaryTint, borderRadius: Brand.radius.card, height: 180, justifyContent: 'center', marginHorizontal: Brand.sizes.screenPadding },
  photo: { backgroundColor: Brand.colors.primaryTint, borderRadius: Brand.radius.card, height: 220, width: '100%' },
  photoNote: { color: Brand.colors.textFaint, fontSize: 11, lineHeight: 16, marginTop: 6 },
  name: { fontSize: 26, marginTop: 20 },
  tagline: { color: Brand.colors.textMuted, fontSize: 16, lineHeight: 24, marginTop: 4 },
  section: { fontSize: 18, marginBottom: 12, marginTop: 24 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: { flexBasis: '47%', flexGrow: 1, gap: 6, padding: 16 },
  tileWide: { flexBasis: '100%' },
  tileLabel: { color: Brand.colors.textMuted, fontSize: 11, letterSpacing: 0.6 },
  tileValue: { fontSize: 20 },
  source: { color: Brand.colors.textFaint, fontSize: 12, lineHeight: 17, marginTop: 10 },
  insight: { backgroundColor: Brand.colors.primaryTint, borderRadius: 24, flexDirection: 'row', gap: 12, marginTop: 24, padding: 16 },
  insightIcon: { alignItems: 'center', backgroundColor: Brand.colors.card, borderRadius: 12, height: 40, justifyContent: 'center', width: 40 },
  insightCopy: { flex: 1, gap: 2 },
  insightTitle: { fontSize: 14 },
  insightText: { color: Brand.colors.textMuted, fontSize: 14, lineHeight: 21 },
  ingredients: { padding: 0 },
  ingredient: { alignItems: 'center', flexDirection: 'row', gap: 14, paddingHorizontal: 20, paddingVertical: 16 },
  ingredientBorder: { borderTopColor: Brand.colors.neutralTint, borderTopWidth: 1 },
  ingredientText: { fontSize: 15 },
});
