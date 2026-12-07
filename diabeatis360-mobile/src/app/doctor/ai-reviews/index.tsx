import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { Brand } from '@/constants/theme';
import { useAuth } from '@/features/auth/auth-context';
import { subscribeToReviewQueue, type ReviewRequest } from '@/features/doctor/ai-review-service';
import { DoctorHeader, doctorStyles, EmptyState } from '@/features/doctor/doctor-ui';
import { homeColors } from '@/features/home/home-ui';
import { shortTime } from '@/features/notifications/notification-display';
import { useSafeBack } from '@/hooks/use-safe-back';
import { useT } from '@/i18n/language-context';

// "AI suggestions to review" (DECISIONS.md D67): every meal and exercise suggestion the doctor's booked patients asked
// for and cannot see yet, the one waiting longest first. Opened from the dashboard card. A page, not a tab: back button,
// no tab bar (D55). No Figma frame exists for it; it follows the My Patients list.
export default function AiReviewsScreen() {
  const router = useRouter();
  const goBack = useSafeBack('/doctor');
  const { uid } = useAuth();
  const { t, language } = useT();
  const [requests, setRequests] = useState<ReviewRequest[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!uid) return;
    return subscribeToReviewQueue(uid, setRequests, () => setFailed(true));
  }, [uid]);

  return (
    <View style={doctorStyles.screen}>
      <DoctorHeader title={t('doctor.aiReview.title')} subtitle={t('doctor.aiReview.subtitle')} onBack={() => goBack()} />
      <ScrollView contentContainerStyle={doctorStyles.scroll}>
        {failed ? <Text style={doctorStyles.error}>{t('doctor.aiReview.loadFailed')}</Text> : null}
        {requests !== null && requests.length === 0 ? (
          <EmptyState icon="checkmark.seal.fill" iconAndroid="verified" title={t('doctor.aiReview.none')} detail={t('doctor.aiReview.noneText')} />
        ) : (requests ?? []).map((request) => (
          <Pressable
            key={request.id}
            accessibilityRole="button"
            style={[doctorStyles.card, styles.card]}
            onPress={() => router.push({ pathname: '/doctor/ai-reviews/[id]', params: { id: request.id } } as never)}>
            <View style={styles.icon}>
              <SymbolView
                name={request.kind === 'meal'
                  ? { ios: 'fork.knife', android: 'restaurant', web: 'restaurant' }
                  : { ios: 'figure.walk', android: 'directions_walk', web: 'directions_walk' }}
                size={20}
                tintColor={homeColors.green}
              />
            </View>
            <View style={styles.copy}>
              <Text style={styles.name}>{request.patientName || t('doctor.aiReview.patient')}</Text>
              <Text style={styles.meta}>{`${t(request.kind === 'meal' ? 'doctor.aiReview.meal' : 'doctor.aiReview.exercise')} · ${shortTime(request.generatedAt, new Date(), language)}`}</Text>
            </View>
            <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={16} tintColor={homeColors.textFaint} />
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignItems: 'center', flexDirection: 'row', gap: 14, marginBottom: 16 },
  icon: { alignItems: 'center', backgroundColor: homeColors.greenTint, borderRadius: 16, height: 48, justifyContent: 'center', width: 48 },
  copy: { flex: 1 },
  name: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 16 },
  meta: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 12, marginTop: 3 },
});
