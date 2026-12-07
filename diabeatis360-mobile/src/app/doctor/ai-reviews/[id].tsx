import { useEffect, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

import { KeyboardSafeScroll } from '@/components/ui/keyboard-safe';
import { PrimaryButton } from '@/components/ui/primary-button';
import { Brand } from '@/constants/theme';
import type { ExerciseSuggestion, MealSuggestion } from '@/features/ai/types';
import { subscribeToReviewDetail, type ReviewDetail } from '@/features/doctor/ai-review-service';
import { subscribeToPatientProfile } from '@/features/doctor/doctor-service';
import { DoctorHeader, doctorStyles } from '@/features/doctor/doctor-ui';
import type { PatientProfile } from '@/features/doctor/types';
import { subscribeToGlucoseHistory } from '@/features/glucose/glucose-service';
import type { GlucoseLogEntry } from '@/features/glucose/types';
import { homeColors } from '@/features/home/home-ui';
import { useSafeBack } from '@/hooks/use-safe-back';
import { AiError, reviewSuggestion } from '@/lib/ai';
import { aiErrorText } from '@/lib/ai-error-text';
import { useT } from '@/i18n/language-context';
import { clockTime, shortDay } from '@/i18n/translate';

const NOTE_LIMIT = 500; // the server's limit (functions/lib/review.js)

// Review one AI suggestion (DECISIONS.md D67). The doctor sees what the AI suggested next to what it was based on: the
// patient's diabetes type, allergies, ingredients they do not eat and latest reading. Approve (an optional note for the
// patient) or Reject (a reason is required; it is shown to the patient and their daily use is given back). The server
// decides; this screen only asks. No Figma frame exists for it.
export default function AiReviewDetailScreen() {
  const goBack = useSafeBack('/doctor/ai-reviews');
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { t, language } = useT();
  const [detail, setDetail] = useState<ReviewDetail | null | undefined>(undefined);
  const [patient, setPatient] = useState<PatientProfile | null>(null);
  const [reading, setReading] = useState<GlucoseLogEntry | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id) return;
    return subscribeToReviewDetail(id, setDetail, () => setDetail(null));
  }, [id]);
  const patientId = detail?.patientId;
  useEffect(() => {
    if (!patientId) return;
    const stopProfile = subscribeToPatientProfile(patientId, setPatient, () => {});
    const stopReadings = subscribeToGlucoseHistory(patientId, (entries) => setReading(entries[0] ?? null), () => {});
    return () => { stopProfile(); stopReadings(); };
  }, [patientId]);

  const decide = async (decision: 'approve' | 'reject') => {
    if (!detail || busy) return;
    if (decision === 'reject' && !note.trim()) { setError(t('doctor.aiReview.reasonNeeded')); return; }
    setBusy(decision);
    setError('');
    try {
      await reviewSuggestion(detail.id, decision, note.trim());
      setNote('');
    } catch (value) {
      setError(value instanceof AiError ? aiErrorText(value, language) : t('ai.error.unknown'));
    } finally {
      setBusy(null);
    }
  };

  const none = t('doctor.aiReview.none.value');
  return (
    <View style={doctorStyles.screen}>
      <DoctorHeader title={t('doctor.aiReview.detailTitle')} subtitle={patient?.fullName} onBack={() => goBack()} />
      <KeyboardSafeScroll contentContainerStyle={doctorStyles.scroll}>
        {detail === undefined ? <ActivityIndicator color={homeColors.green} /> : null}
        {detail === null ? <Text style={doctorStyles.error}>{t('doctor.aiReview.gone')}</Text> : null}

        {detail ? (
          <>
            {/* What the AI was told about the patient, so the doctor can check the suggestions against it. */}
            <View style={[doctorStyles.card, styles.gap]}>
              <Text style={doctorStyles.sectionTitle}>{t('doctor.aiReview.basedOn')}</Text>
              <Field label={t('doctor.patient.diabetesType')} value={patient?.diabetesType || none} />
              <Field label={t('doctor.patient.allergies')} value={patient?.allergies || none} />
              <Field label={t('doctor.patient.disliked')} value={patient?.dislikedIngredients || none} />
              <Field
                label={t('doctor.aiReview.latestReading')}
                value={reading
                  ? `${reading.readingMgdl} mg/dL · ${t(`doctor.aiReview.class.${reading.interpretation}`)}${reading.loggedAt ? ` · ${shortDay(reading.loggedAt, language)}, ${clockTime(reading.loggedAt)}` : ''}`
                  : none}
              />
            </View>

            <Text style={[doctorStyles.sectionTitle, styles.section]}>
              {t(detail.kind === 'meal' ? 'doctor.aiReview.mealsTitle' : 'doctor.aiReview.exercisesTitle')}
            </Text>
            <Text style={styles.aiNote}>{t('doctor.aiReview.aiNote')}</Text>
            {detail.meals.map((meal, index) => <MealCard key={`m${index}`} meal={meal} />)}
            {detail.exercises.map((exercise, index) => <ExerciseCard key={`e${index}`} exercise={exercise} />)}
            {detail.status === 'approved' && !detail.meals.length && !detail.exercises.length ? <Text style={styles.muted}>{t('doctor.aiReview.noItems')}</Text> : null}

            {detail.status === 'pending' ? (
              <View style={[doctorStyles.card, styles.gap, styles.section]}>
                <Text style={doctorStyles.label}>{t('doctor.aiReview.noteLabel')}</Text>
                <TextInput
                  accessibilityLabel={t('doctor.aiReview.noteLabel')}
                  value={note}
                  onChangeText={(value) => { setNote(value.slice(0, NOTE_LIMIT)); setError(''); }}
                  placeholder={t('doctor.aiReview.notePlaceholder')}
                  placeholderTextColor="#8796AD"
                  multiline
                  style={styles.input}
                />
                <Text style={styles.count}>{`${note.length}/${NOTE_LIMIT}`}</Text>
                {error ? <Text style={doctorStyles.error}>{error}</Text> : null}
                <PrimaryButton title={t('doctor.aiReview.approve')} onPress={() => decide('approve')} loading={busy === 'approve'} disabled={busy !== null} />
                <PrimaryButton title={t('doctor.aiReview.reject')} variant="outline" onPress={() => decide('reject')} loading={busy === 'reject'} disabled={busy !== null} />
              </View>
            ) : (
              <View style={[doctorStyles.card, styles.gap, styles.section, detail.status === 'rejected' ? styles.rejected : styles.approved]}>
                <Text style={styles.decided}>
                  {t(detail.status === 'approved' ? 'doctor.aiReview.approvedBy' : 'doctor.aiReview.rejectedBy', { doctor: detail.reviewerName || t('doctor.aiReview.aDoctor') })}
                </Text>
                {detail.doctorNote ? <Text style={styles.muted}>{`"${detail.doctorNote}"`}</Text> : null}
              </View>
            )}
          </>
        ) : null}
      </KeyboardSafeScroll>
    </View>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <View>
      <Text style={doctorStyles.label}>{label}</Text>
      <Text style={doctorStyles.value}>{value}</Text>
    </View>
  );
}

/** A grams or kcal value, or "—" when the food list has no value (D68). */
const amount = (value: number | null | undefined, unit: string) => (value === null || value === undefined ? '—' : `${value} ${unit}`);

function MealCard({ meal }: { meal: MealSuggestion }) {
  const { t } = useT();
  return (
    <View style={[doctorStyles.card, styles.gap, styles.item]}>
      <Text style={styles.itemTitle}>{meal.name}</Text>
      {meal.tagline ? <Text style={styles.muted}>{meal.tagline}</Text> : null}
      <Text style={styles.numbers}>
        {`${amount(meal.calories, 'kcal')} · ${t('meal.carbs')} ${amount(meal.carbs_g, 'g')} · ${t('meal.protein')} ${amount(meal.protein_g, 'g')} · ${t('meal.fiber')} ${amount(meal.fiber_g, 'g')} · ${t('meal.sugar')} ${amount(meal.sugar_g, 'g')}`}
      </Text>
      {meal.ingredients.map((ingredient, index) => <Text key={`${ingredient}-${index}`} style={styles.bullet}>{`•  ${ingredient}`}</Text>)}
      {meal.insight ? <Text style={styles.muted}>{meal.insight}</Text> : null}
    </View>
  );
}

function ExerciseCard({ exercise }: { exercise: ExerciseSuggestion }) {
  const { t } = useT();
  return (
    <View style={[doctorStyles.card, styles.gap, styles.item]}>
      <Text style={styles.itemTitle}>{exercise.name}</Text>
      <Text style={styles.numbers}>{t('doctor.aiReview.exerciseMeta', { minutes: exercise.duration_minutes, intensity: t(exercise.intensity === 'moderate' ? 'doctor.aiReview.moderate' : 'doctor.aiReview.light') })}</Text>
      {exercise.description ? <Text style={styles.muted}>{exercise.description}</Text> : null}
      {exercise.benefits.map((benefit, index) => <Text key={`${benefit}-${index}`} style={styles.bullet}>{`•  ${benefit}`}</Text>)}
      {exercise.caution ? <Text style={styles.caution}>{t('doctor.aiReview.caution', { text: exercise.caution })}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  section: { marginTop: 24 },
  item: { marginTop: 14 },
  aiNote: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 13, lineHeight: 19, marginTop: 6 },
  itemTitle: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 16 },
  numbers: { color: homeColors.green, fontFamily: Brand.font.bold, fontSize: 13, lineHeight: 19 },
  bullet: { color: '#0F172A', fontFamily: Brand.font.regular, fontSize: 14, lineHeight: 20 },
  muted: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 14, lineHeight: 21 },
  caution: { color: '#B45309', fontFamily: Brand.font.medium, fontSize: 13, lineHeight: 19 },
  input: { borderColor: '#E2E8F0', borderRadius: 12, borderWidth: 1, color: '#0F172A', fontFamily: Brand.font.regular, fontSize: 15, minHeight: 96, padding: 12, textAlignVertical: 'top' },
  count: { alignSelf: 'flex-end', color: homeColors.textFaint, fontFamily: Brand.font.regular, fontSize: 12 },
  decided: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 15 },
  approved: { backgroundColor: '#F6FBF1' },
  rejected: { backgroundColor: '#FBE6E9' },
});
