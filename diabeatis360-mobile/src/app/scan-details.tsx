import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { AppText } from '@/components/ui/app-text';
import { RoundBackButton } from '@/components/ui/round-back-button';
import { Brand } from '@/constants/theme';
import { scanDateText, type SavedScan } from '@/features/scanner/saved-scan';
import { getMyScan } from '@/features/scanner/scan-history-service';
import { ScanResult } from '@/features/scanner/scan-result';
import { useSafeBack } from '@/hooks/use-safe-back';
import { useT } from '@/i18n/language-context';

// One saved scan, opened from My Scanned Products (DECISIONS.md D69). It uses the same ScanResult as the scanner
// (Figma 195:2908), so it looks exactly as it did after scanning, plus when it was scanned. No new AI call.
export default function ScanDetailsScreen() {
  const router = useRouter();
  const goBack = useSafeBack('/scan-history');
  const { t, language } = useT();
  const { id } = useLocalSearchParams<{ id?: string }>();
  // undefined while loading; null when the scan does not exist or is not this person's.
  const [scan, setScan] = useState<SavedScan | null | undefined>(undefined);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getMyScan(id)
      .then((value) => { if (!cancelled) setScan(value); })
      .catch(() => { if (!cancelled) setScan(null); });
    return () => { cancelled = true; };
  }, [id]);

  const notFound = !id || scan === null;

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <RoundBackButton onPress={() => goBack()} />
        <AppText accessibilityRole="header" weight="extraBold" style={styles.title}>{t('scan.resultTitle')}</AppText>
      </View>

      {notFound ? <AppText style={styles.message}>{t('scanHistory.notFound')}</AppText> : null}
      {!notFound && scan === undefined ? <ActivityIndicator color={Brand.colors.primary} style={styles.loading} /> : null}

      {scan ? (
        <ScrollView contentContainerStyle={styles.scroll}>
          {scan.scannedAt ? <AppText style={styles.date}>{t('scanHistory.scannedAt', { date: scanDateText(scan.scannedAt, language) })}</AppText> : null}
          <ScanResult
            analysis={scan.analysis}
            onAlternatives={() => router.push({ pathname: '/healthier-alternatives', params: { id: scan.id } } as never)}
            onScanAgain={() => router.push('/scanner')}
          />
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: Brand.colors.background, flex: 1 },
  header: { alignItems: 'center', flexDirection: 'row', gap: 16, paddingBottom: 12, paddingHorizontal: Brand.sizes.screenPadding, paddingTop: 12 },
  title: { fontSize: 22 },
  loading: { marginTop: 40 },
  message: { color: Brand.colors.textMuted, fontSize: 15, lineHeight: 22, marginTop: 40, paddingHorizontal: Brand.sizes.screenPadding, textAlign: 'center' },
  scroll: { paddingBottom: 60, paddingHorizontal: Brand.sizes.screenPadding },
  date: { color: Brand.colors.textMuted, fontSize: 13, marginBottom: 12 },
});
