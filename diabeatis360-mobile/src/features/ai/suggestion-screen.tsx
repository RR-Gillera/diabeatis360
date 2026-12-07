import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { AiDisclaimer } from '@/components/ui/ai-disclaimer';
import { AppText } from '@/components/ui/app-text';
import { Card } from '@/components/ui/card';
import { LimitReached } from '@/components/ui/limit-reached';
import { PrimaryButton } from '@/components/ui/primary-button';
import { FREE_LIMITS, PREMIUM_FAIR_USE } from '@/constants/plans';
import { Brand } from '@/constants/theme';
import { useAuth } from '@/features/auth/auth-context';
import { CriticalNotice } from '@/features/glucose/critical-notice';
import { subscribeToGlucoseHistory } from '@/features/glucose/glucose-service';
import type { GlucoseLogEntry } from '@/features/glucose/types';
import { canUseFeature } from '@/features/subscription/subscription-service';
import { useSafeBack } from '@/hooks/use-safe-back';
import { AiError } from '@/lib/ai';
import { aiErrorText } from '@/lib/ai-error-text';
import { useT } from '@/i18n/language-context';
import { clockTime, shortDay } from '@/i18n/translate';

import { subscribeToSuggestionState } from './ai-service';
import { isWaiting } from './review-state';
import type { RecommendationResult, SavedSuggestion, SuggestionKind } from './types';

type Props<T> = {
  kind: SuggestionKind;
  title: string;
  subtitle: string;
  /** Calls the Cloud Function (lib/ai.ts). Only runs when the person taps Generate. */
  request: () => Promise<RecommendationResult<T>>;
  /** What each card shows. */
  card: (item: T) => { title: string; text: string };
  buttonLabel: string;
  detailsPath: string;
  icon: { ios: string; android: string; web: string };
};

/**
 * Shared screen for AI meal and exercise suggestions (Figma 195:923 and 195:1390). It shows the newest saved
 * suggestion, so opening the screen costs nothing; the Free plan's 2 daily generations are only used when the
 * person asks for new ones. The server, not this screen, enforces the limit and the critical-reading block.
 *
 * D67: new suggestions go to the patient's doctor first. While one waits, the screen says so (and the button is hidden:
 * the server refuses a second request of the same kind for a day). A rejected request shows the doctor's reason. The
 * cards are always the newest set a doctor approved, with the doctor's name and note. No Figma frame has these notes.
 */
export function SuggestionScreen<T>({ kind, title, subtitle, request, card, buttonLabel, detailsPath, icon }: Props<T>) {
  const router = useRouter();
  const goBack = useSafeBack('/user-home');
  const { uid } = useAuth();
  const { t, language } = useT();
  const [saved, setSaved] = useState<SavedSuggestion<T> | null>(null);
  // The newest request of this kind (D67): waiting for the doctor, rejected, or the approved one that is shown.
  const [latest, setLatest] = useState<SavedSuggestion<T> | null>(null);
  // D67: the newest request still waiting for the doctor (worked out when the data arrives, not during render).
  const [waiting, setWaiting] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [reading, setReading] = useState<GlucoseLogEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AiError | null>(null);
  const [notice, setNotice] = useState('');
  const [usage, setUsage] = useState<{ premium: boolean; left: number; limit: number } | null>(null);
  // The Free plan's daily limit is used up (Figma P-15). Known from the count before anyone taps, or from the server's
  // answer when they do.
  const [freeLimit, setFreeLimit] = useState<number | null>(null);

  useEffect(() => {
    if (!uid) return;
    return subscribeToSuggestionState<T>(uid, kind, (state) => { setSaved(state.shown); setLatest(state.latest); setWaiting(isWaiting(state.latest, Date.now())); setLoaded(true); }, () => setLoaded(true));
  }, [uid, kind]);

  useEffect(() => {
    if (!uid) return;
    return subscribeToGlucoseHistory(uid, (entries) => setReading(entries[0] ?? null), () => {});
  }, [uid]);

  // Free-plan usage line. Re-read whenever `usageTick` changes (after a generation), never synchronously in the effect.
  const [usageTick, setUsageTick] = useState(0);
  const refreshUsage = () => setUsageTick((count) => count + 1);
  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    canUseFeature(uid, 'ai')
      .then((value) => {
        if (cancelled) return;
        // Kept as numbers; the sentence is built when drawing, so it follows the person's language.
        setUsage({ premium: value.premium, left: Math.max(0, (value.limit ?? 0) - value.used), limit: value.limit ?? 0 });
        setFreeLimit(!value.premium && !value.allowed ? value.limit : null);
      })
      .catch(() => { if (!cancelled) setUsage(null); });
    return () => { cancelled = true; };
  }, [uid, usageTick]);

  const generate = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      const result = await request();
      if (result.blocked) setNotice(result.message ?? '');
    } catch (value) {
      setError(value instanceof AiError ? value : new AiError('unknown', t('ai.error.unknown')));
    } finally {
      setBusy(false);
      refreshUsage();
    }
  };

  const critical = reading?.interpretation === 'critical';
  const rejected = latest?.status === 'rejected' ? latest : null;
  // Only the Free plan's limit offers Premium; Premium's fair-use ceiling and the system-wide cap do not (D20).
  const limitReached = freeLimit !== null || (error?.code === 'limit');
  const limitCount = freeLimit ?? FREE_LIMITS.ai;

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('common.back')} style={styles.backButton} onPress={() => goBack()} hitSlop={8}>
            <SymbolView name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }} size={16} tintColor={Brand.colors.primary} />
          </Pressable>
          <AppText weight="extraBold" style={styles.title}>{title}</AppText>
        </View>
        <AppText style={styles.subtitle}>{subtitle}</AppText>

        {critical ? <CriticalNotice readingMgdl={reading?.readingMgdl ?? null} /> : null}
        {notice && !critical ? <View style={styles.pad}><AppText style={styles.notice}>{notice}</AppText></View> : null}

        {!critical && limitReached ? (
          <View style={styles.pad}>
            <LimitReached
              icon={{ ios: 'sparkle', android: 'auto_awesome', web: 'auto_awesome' }}
              title={t('ai.limit.title', { count: limitCount })}
              text={t('ai.limit.text', { limit: PREMIUM_FAIR_USE.ai })}
              footer={t('ai.limit.footer')}
              onUpgrade={() => router.push('/subscription')}
              onFooter={() => goBack()}
            />
          </View>
        ) : null}

        {!critical && waiting && latest ? (
          <View style={styles.pad}>
            <View style={styles.review}>
              <SymbolView name={{ ios: 'stethoscope', android: 'medical_services', web: 'medical_services' }} size={20} tintColor={Brand.colors.primary} />
              <View style={styles.reviewCopy}>
                <AppText weight="bold" style={styles.reviewTitle}>{t('ai.review.waitingTitle')}</AppText>
                <AppText style={styles.reviewText}>
                  {latest.generatedAt
                    ? t('ai.review.waitingText', { date: shortDay(latest.generatedAt, language), time: clockTime(latest.generatedAt) })
                    : t('ai.review.waitingTextNow')}
                </AppText>
              </View>
            </View>
          </View>
        ) : null}

        {!critical && rejected && !busy ? (
          <View style={styles.pad}>
            <View style={[styles.review, styles.reviewRejected]}>
              <SymbolView name={{ ios: 'xmark.circle.fill', android: 'cancel', web: 'cancel' }} size={20} tintColor={Brand.colors.danger} />
              <View style={styles.reviewCopy}>
                <AppText weight="bold" style={styles.reviewTitle}>{t('ai.review.rejectedTitle', { doctor: rejected.reviewerName || t('ai.review.yourDoctor') })}</AppText>
                {rejected.doctorNote ? <AppText style={styles.reviewText}>{`"${rejected.doctorNote}"`}</AppText> : null}
                <AppText style={styles.reviewFoot}>{t('ai.review.rejectedFoot')}</AppText>
              </View>
            </View>
          </View>
        ) : null}

        {!critical && !limitReached && !waiting ? (
          <View style={styles.pad}>
            <PrimaryButton title={saved ? t('ai.generateNew') : t('ai.generate')} onPress={generate} loading={busy} />
            {usage ? <AppText style={styles.usage}>{usage.premium ? t('ai.usage.premium', { limit: PREMIUM_FAIR_USE.ai }) : t('ai.usage.free', { left: usage.left, limit: usage.limit })}</AppText> : null}
            {error?.code === 'feature-unavailable' ? (
              <AppText style={styles.unavailable}>{aiErrorText(error, language)}</AppText>
            ) : error ? (
              <View style={styles.errorBox}>
                <AppText style={styles.errorText}>{aiErrorText(error, language)}</AppText>
                {error.code === 'limit' ? (
                  <PrimaryButton title={t('ai.upgrade')} variant="outline" onPress={() => router.push('/subscription')} style={styles.upgrade} />
                ) : error.code === 'allergies-missing' ? (
                  <PrimaryButton title={t('ai.addAllergies')} variant="outline" onPress={() => router.push('/health-profile/edit')} style={styles.upgrade} />
                ) : error.code === 'no-doctor' ? (
                  <PrimaryButton title={t('ai.review.findDoctor')} variant="outline" onPress={() => router.push('/booking/find-doctor')} style={styles.upgrade} />
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {!loaded ? <ActivityIndicator color={Brand.colors.primary} style={styles.loader} /> : null}

        {busy && !critical ? (
          // Figma P-14: placeholder cards while Gemini works (it can take several seconds).
          <View style={styles.pad}>
            <View style={styles.preparing}>
              <SymbolView name={{ ios: 'sparkle', android: 'auto_awesome', web: 'auto_awesome' }} size={18} tintColor={Brand.colors.primary} />
              <AppText weight="bold" style={styles.preparingText}>{t('ai.preparing')}</AppText>
            </View>
            {[0, 1, 2].map((row) => (
              <Card key={row} style={styles.skeleton}>
                <View style={styles.cardTop}>
                  <View style={[styles.bone, styles.boneIcon]} />
                  <View style={styles.copy}>
                    <View style={[styles.bone, styles.boneTitle]} />
                    <View style={[styles.bone, styles.boneShort]} />
                  </View>
                </View>
                <View style={[styles.bone, styles.boneLine]} />
                <View style={[styles.bone, styles.boneLineShort]} />
              </Card>
            ))}
          </View>
        ) : null}

        {loaded && !saved && !latest && !critical && !busy && !limitReached ? (
          <AppText style={styles.empty}>{t('ai.empty')}</AppText>
        ) : null}

        {!critical && saved && !busy ? (
          <>
            {saved.generatedAt ? (
              <AppText style={styles.when}>
                {t('ai.generatedAt', { date: shortDay(saved.generatedAt, language), time: clockTime(saved.generatedAt) })}
              </AppText>
            ) : null}
            {/* D67: who checked these, and their note. Suggestions from before the review have no doctor's name. */}
            {saved.reviewerName ? (
              <View style={[styles.pad, styles.checkedRow]}>
                <SymbolView name={{ ios: 'checkmark.seal.fill', android: 'verified', web: 'verified' }} size={16} tintColor={Brand.colors.primary} />
                <AppText weight="bold" style={styles.checked}>{t('ai.review.checkedBy', { doctor: saved.reviewerName })}</AppText>
              </View>
            ) : null}
            {saved.doctorNote ? <AppText style={styles.doctorNote}>{t('ai.review.note', { note: saved.doctorNote })}</AppText> : null}
            {saved.items.map((item, index) => {
              const { title: name, text } = card(item);
              return (
                <Card key={`${saved.id}-${index}`} style={styles.card}>
                  <View style={styles.cardTop}>
                    <View style={styles.iconWrap}>
                      <SymbolView name={icon as never} size={20} tintColor={Brand.colors.primary} />
                    </View>
                    <View style={styles.copy}>
                      <AppText weight="bold" style={styles.cardTitle}>{name}</AppText>
                      <AppText style={styles.cardText}>{text}</AppText>
                    </View>
                  </View>
                  <PrimaryButton
                    title={buttonLabel}
                    onPress={() => router.push({ pathname: detailsPath, params: { id: saved.id, index: String(index) } } as never)}
                    style={styles.viewButton}
                  />
                </Card>
              );
            })}
          </>
        ) : null}

        <View style={styles.pad}><AiDisclaimer /></View>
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
  subtitle: { color: Brand.colors.textMuted, fontSize: 16, lineHeight: 24, paddingBottom: 16, paddingHorizontal: Brand.sizes.screenPadding },
  notice: { backgroundColor: Brand.colors.warningTint, borderRadius: 16, color: Brand.colors.text, fontSize: 14, lineHeight: 21, marginBottom: 12, overflow: 'hidden', padding: 16 },
  unavailable: { backgroundColor: Brand.colors.warningTint, borderRadius: 16, color: Brand.colors.text, fontSize: 14, lineHeight: 21, marginTop: 12, overflow: 'hidden', padding: 16 },
  usage: { color: Brand.colors.textMuted, fontSize: 13, marginTop: 10, textAlign: 'center' },
  errorBox: { backgroundColor: Brand.colors.dangerTint, borderRadius: 16, gap: 12, marginTop: 12, padding: 16 },
  errorText: { color: Brand.colors.danger, fontSize: 14, lineHeight: 21 },
  upgrade: { height: 48 },
  loader: { marginTop: 24 },
  empty: { color: Brand.colors.textMuted, fontSize: 15, lineHeight: 22, marginTop: 24, paddingHorizontal: Brand.sizes.screenPadding, textAlign: 'center' },
  when: { color: Brand.colors.textFaint, fontSize: 12, marginBottom: 4, marginTop: 20, paddingHorizontal: Brand.sizes.screenPadding },
  review: { alignItems: 'flex-start', backgroundColor: Brand.colors.primaryTint, borderRadius: 16, flexDirection: 'row', gap: 12, marginTop: 4, marginBottom: 12, padding: 16 },
  reviewRejected: { backgroundColor: Brand.colors.dangerTint },
  reviewCopy: { flex: 1, gap: 4 },
  reviewTitle: { fontSize: 15 },
  reviewText: { color: Brand.colors.text, fontSize: 14, lineHeight: 21 },
  reviewFoot: { color: Brand.colors.textMuted, fontSize: 13, lineHeight: 19 },
  checkedRow: { alignItems: 'center', flexDirection: 'row', gap: 6, marginTop: 4 },
  checked: { color: Brand.colors.primary, fontSize: 13 },
  doctorNote: { color: Brand.colors.textMuted, fontSize: 14, fontStyle: 'italic', lineHeight: 21, marginTop: 6, paddingHorizontal: Brand.sizes.screenPadding },
  card: { gap: 20, marginHorizontal: Brand.sizes.screenPadding, marginTop: 16 },
  cardTop: { flexDirection: 'row', gap: 16 },
  iconWrap: { alignItems: 'center', backgroundColor: Brand.colors.primaryTint, borderRadius: 16, height: 48, justifyContent: 'center', width: 48 },
  copy: { flex: 1, gap: 4 },
  cardTitle: { fontSize: 18 },
  cardText: { color: Brand.colors.textMuted, fontSize: 14, lineHeight: 22 },
  viewButton: { height: 48 },
  preparing: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'center', marginTop: 20 },
  preparingText: { color: Brand.colors.primary, fontSize: 15 },
  skeleton: { gap: 14, marginTop: 16 },
  bone: { backgroundColor: '#E5E7EB', borderRadius: 8 },
  boneIcon: { borderRadius: 14, height: 44, width: 44 },
  boneTitle: { height: 12, width: '70%' },
  boneShort: { height: 10, marginTop: 8, width: '45%' },
  boneLine: { height: 10, width: '100%' },
  boneLineShort: { height: 10, width: '70%' },
});
