import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { KeyboardSafeScroll } from '@/components/ui/keyboard-safe';
import { Brand } from '@/constants/theme';
import { subscribeToPendingReviews, type PendingReview } from '@/features/ai/review-service';
import { DoctorHeader, doctorStyles, EmptyState } from '@/features/doctor/doctor-ui';
import { homeColors } from '@/features/home/home-ui';
import { useSafeBack } from '@/hooks/use-safe-back';
import { AiError, reviewAiSuggestion } from '@/lib/ai';
import { aiErrorText } from '@/lib/ai-error-text';
import { useT } from '@/i18n/language-context';
import { clockTime, shortDay } from '@/i18n/translate';

// "Review AI suggestions" (DECISIONS.md D67, panel revision): AI meal and exercise suggestions wait here until a verified
// doctor approves them; only then can the patient see them. The doctor sees what is needed to judge the advice
// (diabetes type, allergies, diet, activity, latest reading) and never the patient's name. Approve, or reject with a
// reason the patient will read. The first doctor to decide wins; the list updates live for everyone else.
// No Figma frame yet; it follows the other doctor screens.
const NOTE_MAX = 300;

export default function DoctorAiReviewsScreen() {
  const goBack = useSafeBack('/doctor');
  const { t, label, language } = useT();
  const [reviews, setReviews] = useState<PendingReview[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => subscribeToPendingReviews((value) => { setReviews(value); setFailed(false); }, () => setFailed(true)), []);

  return (
    <View style={doctorStyles.screen}>
      <DoctorHeader title={t('doctor.aiReview.title')} subtitle={t('doctor.aiReview.subtitle')} onBack={() => goBack()} />
      <KeyboardSafeScroll contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {failed ? <Text style={doctorStyles.error}>{t('doctor.aiReview.loadFailed')}</Text> : null}
        {!reviews && !failed ? <ActivityIndicator color={homeColors.green} style={styles.loader} /> : null}
        {reviews && reviews.length === 0 ? (
          <EmptyState icon="checkmark.seal.fill" iconAndroid="verified" title={t('doctor.aiReview.emptyTitle')} detail={t('doctor.aiReview.emptyText')} />
        ) : null}
        {reviews?.map((review) => (
          <ReviewCard key={review.id} review={review} language={language} t={t} label={label} />
        ))}
      </KeyboardSafeScroll>
    </View>
  );
}

function ReviewCard({ review, language, t, label }: {
  review: PendingReview;
  language: ReturnType<typeof useT>['language'];
  t: ReturnType<typeof useT>['t'];
  label: ReturnType<typeof useT>['label'];
}) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState('');
  const { patient } = review;

  const decide = async (decision: 'approve' | 'reject') => {
    if (busy) return;
    if (decision === 'reject' && note.trim().length < 3) { setError(t('doctor.aiReview.reasonNeeded')); return; }
    setBusy(decision);
    setError('');
    try {
      await reviewAiSuggestion(review.id, decision, decision === 'reject' ? note.trim() : '');
      // The card disappears by itself: the queue only lists pending suggestions.
    } catch (value) {
      setError(value instanceof AiError ? aiErrorText(value, language) : t('doctor.aiReview.failed'));
      setBusy(null);
    }
  };

  const facts = [
    [t('doctor.aiReview.type'), patient.diabetesType || t('doctor.aiReview.notStated')],
    [t('doctor.aiReview.allergies'), patient.allergies.length ? patient.allergies.join(', ') : t('doctor.aiReview.none')],
    [t('doctor.aiReview.avoids'), patient.disliked.length ? patient.disliked.join(', ') : t('doctor.aiReview.none')],
    [t('doctor.aiReview.diet'), patient.diet || t('doctor.aiReview.notStated')],
    [t('doctor.aiReview.activity'), patient.activityLevel || t('doctor.aiReview.notStated')],
    [t('doctor.aiReview.latest'), patient.latestReading
      ? `${patient.latestReading.mgdl} mg/dL · ${label('mealContext', patient.latestReading.context)}`
      : t('doctor.aiReview.noReading')],
  ];

  return (
    <View style={[doctorStyles.card, styles.card]}>
      <View style={styles.cardTop}>
        <View style={styles.kindIcon}>
          <SymbolView
            name={review.kind === 'meal'
              ? { ios: 'fork.knife', android: 'restaurant', web: 'restaurant' }
              : { ios: 'figure.walk', android: 'directions_walk', web: 'directions_walk' }}
            size={18}
            tintColor={homeColors.green}
          />
        </View>
        <View style={styles.flex}>
          <Text style={styles.kind}>{review.kind === 'meal' ? t('doctor.aiReview.meals') : t('doctor.aiReview.exercises')}</Text>
          {review.createdAt ? <Text style={styles.when}>{`${shortDay(review.createdAt, language)} · ${clockTime(review.createdAt)}`}</Text> : null}
        </View>
      </View>

      <View style={styles.facts}>
        <Text style={styles.factsTitle}>{t('doctor.aiReview.patient')}</Text>
        {facts.map(([name, value]) => (
          <View key={name} style={styles.factRow}>
            <Text style={styles.factName}>{name}</Text>
            <Text style={styles.factValue}>{value}</Text>
          </View>
        ))}
      </View>

      {review.meals.map((meal, index) => (
        <View key={`m${index}`} style={styles.item}>
          <Text style={styles.itemTitle}>{meal.name}</Text>
          <Text style={styles.itemText}>{meal.tagline}</Text>
          <Text style={styles.itemMeta}>
            {t('doctor.aiReview.mealMeta', { calories: meal.calories, carbs: meal.carbs_g, sugar: meal.sugar_g, fiber: meal.fiber_g })}
          </Text>
          {meal.ingredients?.length ? <Text style={styles.itemMeta}>{meal.ingredients.join(', ')}</Text> : null}
        </View>
      ))}
      {review.exercises.map((exercise, index) => (
        <View key={`e${index}`} style={styles.item}>
          <Text style={styles.itemTitle}>{exercise.name}</Text>
          <Text style={styles.itemText}>{exercise.description || exercise.tagline}</Text>
          <Text style={styles.itemMeta}>
            {t('doctor.aiReview.exerciseMeta', { minutes: exercise.duration_minutes, intensity: exercise.intensity })}
          </Text>
          {exercise.caution ? <Text style={styles.itemMeta}>{t('doctor.aiReview.caution', { text: exercise.caution })}</Text> : null}
        </View>
      ))}

      {rejecting ? (
        <TextInput
          value={note}
          onChangeText={(value) => { setNote(value); setError(''); }}
          placeholder={t('doctor.aiReview.reasonPlaceholder')}
          accessibilityLabel={t('doctor.aiReview.reasonPlaceholder')}
          placeholderTextColor="#A7B8CD"
          maxLength={NOTE_MAX}
          multiline
          style={styles.note}
        />
      ) : null}
      {error ? <Text style={doctorStyles.error}>{error}</Text> : null}

      <View style={styles.actions}>
        {rejecting ? (
          <>
            <Pressable accessibilityRole="button" style={[styles.button, styles.secondary]} onPress={() => { setRejecting(false); setNote(''); setError(''); }} disabled={busy !== null}>
              <Text style={styles.secondaryText}>{t('common.cancel')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[styles.button, styles.reject]} onPress={() => decide('reject')} disabled={busy !== null}>
              <Text style={styles.primaryText}>{busy === 'reject' ? t('common.saving') : t('doctor.aiReview.sendRejection')}</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Pressable accessibilityRole="button" style={[styles.button, styles.secondary]} onPress={() => setRejecting(true)} disabled={busy !== null}>
              <Text style={styles.rejectText}>{t('doctor.aiReview.reject')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[styles.button, styles.approve]} onPress={() => decide('approve')} disabled={busy !== null}>
              <Text style={styles.primaryText}>{busy === 'approve' ? t('common.saving') : t('doctor.aiReview.approve')}</Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { gap: 16, padding: 24, paddingBottom: 48 },
  loader: { marginTop: 32 },
  card: { gap: 14 },
  cardTop: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  kindIcon: { alignItems: 'center', backgroundColor: homeColors.greenTint, borderRadius: 14, height: 40, justifyContent: 'center', width: 40 },
  flex: { flex: 1 },
  kind: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 16 },
  when: { color: homeColors.textFaint, fontFamily: Brand.font.medium, fontSize: 12, marginTop: 2 },
  facts: { backgroundColor: '#F8FAFC', borderRadius: 14, gap: 6, padding: 14 },
  factsTitle: { color: homeColors.textMuted, fontFamily: Brand.font.bold, fontSize: 12, marginBottom: 2 },
  factRow: { flexDirection: 'row', gap: 12 },
  factName: { color: homeColors.textMuted, fontFamily: Brand.font.medium, fontSize: 13, width: 104 },
  factValue: { color: '#0F172A', flex: 1, fontFamily: Brand.font.bold, fontSize: 13 },
  item: { borderLeftColor: homeColors.green, borderLeftWidth: 3, gap: 2, paddingLeft: 12 },
  itemTitle: { color: '#0F172A', fontFamily: Brand.font.bold, fontSize: 15 },
  itemText: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 14, lineHeight: 20 },
  itemMeta: { color: homeColors.textFaint, fontFamily: Brand.font.medium, fontSize: 12, lineHeight: 18 },
  note: { backgroundColor: '#F5F7F9', borderColor: '#E2E8F0', borderRadius: 12, borderWidth: 1, color: '#0F172A', fontFamily: Brand.font.regular, fontSize: 15, minHeight: 72, padding: 12, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', gap: 10 },
  button: { alignItems: 'center', borderRadius: 14, flex: 1, justifyContent: 'center', minHeight: 48 },
  approve: { backgroundColor: Brand.colors.primary },
  reject: { backgroundColor: Brand.colors.danger },
  secondary: { backgroundColor: '#F1F5F9' },
  primaryText: { color: '#FFFFFF', fontFamily: Brand.font.extraBold, fontSize: 15 },
  secondaryText: { color: '#0F172A', fontFamily: Brand.font.bold, fontSize: 15 },
  rejectText: { color: Brand.colors.danger, fontFamily: Brand.font.bold, fontSize: 15 },
});
