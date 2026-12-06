import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { AppText } from '@/components/ui/app-text';
import { PrimaryButton } from '@/components/ui/primary-button';
import { Brand } from '@/constants/theme';
import { useAuth } from '@/features/auth/auth-context';
import { subscribeToGuardianVerification, type GuardianVerification } from '@/features/auth/guardian-service';
import { useT } from '@/i18n/language-context';
import { resetTo } from '@/lib/navigation';

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <AppText style={styles.rowLabel}>{label}</AppText>
      <AppText weight="bold" style={styles.rowValue}>{value || '—'}</AppText>
    </View>
  );
}

/**
 * A child's account stops here after the guardian's details are sent (DECISIONS.md D64, amends D16 point 3): the rest of
 * setup (the child's birthdate, condition, allergies, activity, diet) opens only after an admin approves the guardian.
 * The screen listens to Guardian_Verifications/{uid}, so it changes on its own when the admin decides:
 *  - pending: "Waiting for approval" with what was sent, and Sign out;
 *  - rejected: the admin's reason and a Resubmit button (the same guardian screen, in resubmit mode);
 *  - approved: Continue, to the next setup step.
 * firestore.rules also refuses `onboarding_completed` on a child's account until approval, so the wait cannot be skipped.
 * No Figma frame exists for this screen (docs/FIGMA_MAP.md); built to match the doctor's "Verification in progress".
 */
export default function GuardianPendingScreen() {
  const router = useRouter();
  const { uid, displayName, signOut } = useAuth();
  const { t, label } = useT();
  // undefined = still loading, null = nothing was submitted.
  const [verification, setVerification] = useState<GuardianVerification | null | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (!uid) return;
    return subscribeToGuardianVerification(uid, (value) => { setLoadFailed(false); setVerification(value); }, () => setLoadFailed(true));
  }, [uid]);

  // Nothing sent yet (for example, opened from an old link): the guardian form comes first.
  useEffect(() => {
    if (verification === null) router.replace('/onboarding/guardian');
  }, [verification, router]);

  const leave = () => { signOut(); resetTo(router, '/login'); };

  if (!verification) {
    return (
      <View style={[styles.screen, styles.center]}>
        {loadFailed ? <AppText style={styles.body}>{t('setup.guardianPending.loadFailed')}</AppText> : <ActivityIndicator color={Brand.colors.primary} />}
      </View>
    );
  }

  const { status } = verification;
  const icon = status === 'approved'
    ? { ios: 'checkmark.seal.fill', android: 'verified', web: 'verified' } as const
    : status === 'rejected'
      ? { ios: 'exclamationmark.triangle.fill', android: 'warning', web: 'warning' } as const
      : { ios: 'hourglass', android: 'hourglass_top', web: 'hourglass_top' } as const;
  const tint = status === 'approved' ? Brand.colors.primary : status === 'rejected' ? '#EF4444' : '#F59E0B';

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={[styles.icon, status === 'rejected' && styles.iconRejected, status === 'approved' && styles.iconApproved]}>
          <SymbolView name={icon} size={44} tintColor={tint} />
        </View>
        <AppText accessibilityRole="header" weight="extraBold" style={styles.title}>
          {t(status === 'approved' ? 'setup.guardianPending.approvedTitle' : status === 'rejected' ? 'setup.guardianPending.rejectedTitle' : 'setup.guardianPending.title')}
        </AppText>

        {status === 'rejected' ? (
          <View style={styles.reason}>
            <AppText weight="bold" style={styles.reasonLabel}>{t('setup.guardianPending.reason')}</AppText>
            <AppText weight="bold" style={styles.reasonText}>{verification.rejectionReason || '—'}</AppText>
            <AppText style={styles.reasonHint}>{t('setup.guardianPending.fix')}</AppText>
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <AppText style={styles.cardTitle}>{t('setup.guardianPending.submitted')}</AppText>
              <Row label={t('setup.guardianPending.child')} value={displayName ?? ''} />
              <Row label={t('setup.guardianPending.guardian')} value={verification.guardianFullName} />
              <Row label={t('setup.guardianPending.relationship')} value={label('guardianRelationship', verification.relationship)} />
            </View>
            <AppText style={styles.body}>{t(status === 'approved' ? 'setup.guardianPending.approvedBody' : 'setup.guardianPending.body')}</AppText>
          </>
        )}
      </ScrollView>
      <View style={styles.footer}>
        {status === 'approved' ? <PrimaryButton title={t('common.continue')} onPress={() => router.push('/onboarding/date-of-birth')} /> : null}
        {status === 'rejected' ? (
          <PrimaryButton title={t('setup.guardianPending.resubmit')} onPress={() => router.push({ pathname: '/onboarding/guardian', params: { mode: 'resubmit' } })} />
        ) : null}
        {status !== 'approved' ? (
          <Pressable accessibilityRole="button" onPress={leave} hitSlop={8}><AppText weight="bold" style={styles.signOut}>{t('setup.guardianPending.signOut')}</AppText></Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: Brand.colors.background, flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', padding: Brand.sizes.screenPadding },
  scroll: { alignItems: 'center', flexGrow: 1, gap: 16, justifyContent: 'center', padding: Brand.sizes.screenPadding, paddingTop: 80 },
  icon: { alignItems: 'center', backgroundColor: '#FEEFD9', borderRadius: 56, height: 112, justifyContent: 'center', width: 112 },
  iconRejected: { backgroundColor: '#FDE2E2' },
  iconApproved: { backgroundColor: 'rgba(220,242,169,0.6)' },
  title: { fontSize: 26, textAlign: 'center' },
  card: { alignSelf: 'stretch', backgroundColor: '#FFFFFF', borderRadius: 28, gap: 12, padding: 18, shadowColor: '#000', shadowOffset: { height: 2, width: 0 }, shadowOpacity: 0.06, shadowRadius: 8 },
  cardTitle: { color: Brand.colors.textMuted, fontSize: 14 },
  row: { flexDirection: 'row', gap: 12, justifyContent: 'space-between' },
  rowLabel: { color: Brand.colors.textMuted, fontSize: 14 },
  rowValue: { flexShrink: 1, fontSize: 14, textAlign: 'right' },
  body: { color: Brand.colors.textMuted, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  reason: { alignSelf: 'stretch', backgroundColor: '#FDECEC', borderColor: '#F87171', borderRadius: 24, borderWidth: 1, gap: 4, padding: 18 },
  reasonLabel: { color: '#EF4444', fontSize: 12, letterSpacing: 0.6 },
  reasonText: { fontSize: 17 },
  reasonHint: { color: Brand.colors.textMuted, fontSize: 13, lineHeight: 19 },
  footer: { alignItems: 'stretch', gap: 18, paddingBottom: 36, paddingHorizontal: Brand.sizes.screenPadding },
  signOut: { color: Brand.colors.primary, fontSize: 16, textAlign: 'center' },
});
