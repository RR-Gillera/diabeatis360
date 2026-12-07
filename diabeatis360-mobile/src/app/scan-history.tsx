import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { AppText } from '@/components/ui/app-text';
import { Card } from '@/components/ui/card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { StatusPill } from '@/components/ui/status-pill';
import { Brand } from '@/constants/theme';
import { useAuth } from '@/features/auth/auth-context';
import { ProfileTop } from '@/features/profile/profile-ui';
import { scanDateText, type SavedScan } from '@/features/scanner/saved-scan';
import { subscribeToMyScans } from '@/features/scanner/scan-history-service';
import { RATING_TONES } from '@/features/scanner/scan-result';
import { useSafeBack } from '@/hooks/use-safe-back';
import { useT } from '@/i18n/language-context';

// A value the scanner did not read (D65).
const NOT_READ = '—';

// My Scanned Products (DECISIONS.md D69; no Figma frame yet). Every label the person scanned, newest first. Each scan
// was already saved by the AI server when it was shown, so this page only reads: no AI call, nothing counted. Opened
// from Profile, the scanner's camera and the "out of free scans" screen.
export default function ScanHistoryScreen() {
  const router = useRouter();
  const goBack = useSafeBack('/profile');
  const { uid } = useAuth();
  const { t, label, language } = useT();
  const [scans, setScans] = useState<SavedScan[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!uid) return;
    return subscribeToMyScans(
      uid,
      (list) => { setScans(list); setFailed(false); },
      () => setFailed(true),
    );
  }, [uid]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.scroll}>
      <ProfileTop title={t('scanHistory.title')} subtitle={t('scanHistory.subtitle')} onBack={goBack} />

      {failed ? <AppText accessibilityLiveRegion="polite" style={styles.message}>{t('scanHistory.loadFailed')}</AppText> : null}
      {!failed && scans === null ? <ActivityIndicator color={Brand.colors.primary} style={styles.loading} /> : null}

      {scans?.length === 0 ? (
        <Card style={styles.empty}>
          <View style={styles.emptyIcon}>
            <SymbolView name={{ ios: 'doc.text.viewfinder', android: 'document_scanner', web: 'document_scanner' }} size={28} tintColor={Brand.colors.primary} />
          </View>
          <AppText weight="extraBold" style={styles.emptyTitle}>{t('scanHistory.emptyTitle')}</AppText>
          <AppText style={styles.emptyText}>{t('scanHistory.emptyText')}</AppText>
          <PrimaryButton title={t('scanHistory.scanLabel')} onPress={() => router.push('/scanner')} style={styles.emptyButton} />
        </Card>
      ) : null}

      {(scans ?? []).map(({ id, scannedAt, analysis }) => {
        const date = scannedAt ? scanDateText(scannedAt, language) : '';
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={[analysis.product_name, date].filter(Boolean).join(', ')}
            onPress={() => router.push({ pathname: '/scan-details', params: { id } } as never)}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Card style={styles.row}>
              <View style={styles.rowTop}>
                <View style={styles.rowName}>
                  <AppText weight="bold" style={styles.name} numberOfLines={2}>{analysis.product_name}</AppText>
                  {analysis.brand ? <AppText style={styles.brand} numberOfLines={1}>{analysis.brand}</AppText> : null}
                </View>
                <StatusPill label={label('healthRating', analysis.health_rating).toUpperCase()} tone={RATING_TONES[analysis.health_rating]} />
              </View>
              <View style={styles.rowBottom}>
                <AppText weight="bold" style={styles.numbers}>
                  {`${analysis.calories ?? NOT_READ} kcal · ${t('scanHistory.carbs', { grams: analysis.carbs_g ?? NOT_READ })}`}
                </AppText>
                <AppText style={styles.date}>{date}</AppText>
              </View>
            </Card>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: Brand.colors.background, flex: 1 },
  scroll: { gap: 14, padding: Brand.sizes.screenPadding, paddingBottom: 48 },
  loading: { marginTop: 40 },
  message: { color: Brand.colors.textMuted, fontSize: 15, lineHeight: 22, marginTop: 24, textAlign: 'center' },
  empty: { alignItems: 'center', gap: 10, marginTop: 8, padding: 24 },
  emptyIcon: { alignItems: 'center', backgroundColor: Brand.colors.primaryTint, borderRadius: 32, height: 64, justifyContent: 'center', width: 64 },
  emptyTitle: { fontSize: 18, textAlign: 'center' },
  emptyText: { color: Brand.colors.textMuted, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  emptyButton: { alignSelf: 'stretch', marginTop: 8 },
  pressed: { opacity: 0.7 },
  row: { gap: 12, padding: 18 },
  rowTop: { alignItems: 'flex-start', flexDirection: 'row', gap: 12, justifyContent: 'space-between' },
  rowName: { flex: 1, gap: 2 },
  name: { fontSize: 17, lineHeight: 23 },
  brand: { color: Brand.colors.textMuted, fontSize: 13 },
  rowBottom: { alignItems: 'baseline', flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
  numbers: { fontSize: 15 },
  date: { color: Brand.colors.textFaint, fontSize: 12 },
});
