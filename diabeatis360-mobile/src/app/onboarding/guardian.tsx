import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardSafeScroll } from '@/components/ui/keyboard-safe';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';

import { authColors, authStyles, AuthButton } from '@/features/auth/auth-ui';
import { useAuth } from '@/features/auth/auth-context';
import { saveOnboardingValue } from '@/features/auth/onboarding';
import { type CapturedPhoto, submitGuardianVerification, subscribeToGuardianVerification } from '@/features/auth/guardian-service';
import { GUARDIAN_RELATIONSHIPS, type GuardianRelationship } from '@/constants/enums';
import { useSafeBack } from '@/hooks/use-safe-back';
import { useT } from '@/i18n/language-context';
import { Brand } from '@/constants/theme';

/**
 * The guardian's details for a pediatric account (DECISIONS.md D16, UT-005): reached from
 * "For my child" during onboarding, or from Profile to resubmit after a rejection.
 * No Figma frame exists for this screen (docs/FIGMA_MAP.md); built to match the onboarding screens around it.
 */
export default function GuardianScreen() {
  const router = useRouter();
  const goBack = useSafeBack('/profile');
  const { uid, email, displayName, updateDisplayName } = useAuth();
  const { t, label, language } = useT();
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const isResubmit = mode === 'resubmit';

  // The child's own name (QA PAT-011): this account belongs to the child, so Users.full_name holds the child's name,
  // not the guardian's (the guardian's name is kept in Guardian_Verifications). A new account starts empty, because the
  // name typed at sign-up is usually the parent's; a resubmission starts from the name already saved.
  const [childName, setChildName] = useState(isResubmit ? (displayName ?? '') : '');
  const [name, setName] = useState('');
  // Nothing is chosen in advance (D40); a resubmission starts from the relationship sent before.
  const [relationship, setRelationship] = useState<GuardianRelationship | null>(null);
  // The camera's picture of the ID: shown as a preview here, shrunk and saved only when the form is submitted.
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null);
  const [showCamera, setShowCamera] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);

  // Resubmitting after a rejection: prefill what the guardian entered before, so they only need to fix
  // whatever the admin flagged (usually just the photo).
  useEffect(() => {
    if (!isResubmit || !uid) return;
    return subscribeToGuardianVerification(uid, (verification) => {
      if (!verification) return;
      setName((current) => current || verification.guardianFullName);
      setRelationship(verification.relationship);
    }, () => {});
  }, [isResubmit, uid]);

  const openCamera = async () => {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) return;
    }
    setShowCamera(true);
  };

  const capture = async () => {
    const picture = await cameraRef.current?.takePictureAsync({ quality: 0.6 });
    if (!picture?.uri) return;
    setPhoto({ uri: picture.uri, width: picture.width, height: picture.height });
    setShowCamera(false);
  };

  const submit = async () => {
    if (!uid || !childName.trim() || !name.trim() || !photo || !relationship || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      // Reached from "For my child" (or from Profile to resubmit); this is where account_type is guaranteed to end up
      // 'minor' (DECISIONS.md D16). The birthdate step no longer links here (D41).
      if (email) await saveOnboardingValue(email, 'accountType', 'minor', uid);
      await submitGuardianVerification(uid, name, relationship, photo);
      if (childName.trim() !== (displayName ?? '').trim()) await updateDisplayName(childName);
      if (isResubmit) {
        goBack();
      } else {
        // Setup stops here until an admin approves the guardian (D64). replace, so Back does not reopen the sent form.
        router.replace('/onboarding/guardian-pending');
      }
    } catch (value) {
      // The service words its errors in English; in Filipino the same cases are said in Filipino (D33).
      const message = value instanceof Error ? value.message : '';
      setError(language === 'English' && message ? message : t('setup.guardian.failed'));
    } finally {
      setSubmitting(false);
    }
  };

  if (showCamera) {
    return (
      <View style={styles.camera}>
        <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="back" />
        <View style={styles.cameraFrame} pointerEvents="none">
          <View style={styles.idFrame} />
          <Text style={styles.cameraHint}>{t('setup.guardian.cameraHint')}</Text>
        </View>
        <View style={styles.cameraBar}>
          <Pressable accessibilityRole="button" style={styles.cameraCancel} onPress={() => setShowCamera(false)}><Text style={styles.cameraCancelText}>{t('common.cancel')}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('scan.shutter')} style={styles.shutter} onPress={capture}><View style={styles.shutterInner} /></Pressable>
          <View style={styles.cameraCancel} />
        </View>
      </View>
    );
  }

  return (
    <KeyboardSafeScroll style={authStyles.screen} contentContainerStyle={styles.screen}>
      {isResubmit ? null : <>
        <View style={styles.progress}><Text style={styles.progressLabel}>{t('setup.guardian.progress')}</Text><Text style={styles.step}>{t('common.percentComplete', { percent: 35 })}</Text></View>
        <View style={styles.track}><View style={styles.fill} /></View>
      </>}
      <Text accessibilityRole="button" style={styles.back} onPress={() => goBack()}>{`‹  ${t('common.back')}`}</Text>
      <Text accessibilityRole="header" style={styles.title}>{isResubmit ? t('setup.guardian.resubmitTitle') : t('setup.guardian.title')}</Text>
      <Text style={styles.subtitle}>{isResubmit ? t('setup.guardian.resubmitText') : t('setup.guardian.text')}</Text>

      <Text style={styles.label}>{t('setup.guardian.childName')}</Text>
      <TextInput accessibilityLabel={t('setup.guardian.childName')} value={childName} onChangeText={setChildName} placeholder={t('setup.guardian.childNamePlaceholder')} placeholderTextColor="#A7B8CD" style={styles.input} />

      <Text style={styles.label}>{t('setup.guardian.name')}</Text>
      <TextInput accessibilityLabel={t('setup.guardian.name')} value={name} onChangeText={setName} placeholder={t('setup.guardian.namePlaceholder')} placeholderTextColor="#A7B8CD" style={styles.input} />

      <Text style={styles.label}>{t('setup.guardian.relationship')}</Text>
      <View style={styles.chipRow}>
        {GUARDIAN_RELATIONSHIPS.map((code) => (
          <Pressable key={code} accessibilityRole="radio" accessibilityState={{ checked: relationship === code }} onPress={() => setRelationship(code)} style={[styles.chip, relationship === code && styles.chipActive]}>
            <Text style={[styles.chipText, relationship === code && styles.chipTextActive]}>{label('guardianRelationship', code)}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>{t('setup.guardian.photo')}</Text>
      <Text style={styles.idHint}>{t('setup.guardian.photoHint')}</Text>
      {photo ? (
        <Pressable onPress={openCamera} style={styles.photoPreviewWrap}>
          <Image source={{ uri: photo.uri }} style={styles.photoPreview} resizeMode="cover" />
          <Text style={styles.retake}>{t('scan.retake')}</Text>
        </Pressable>
      ) : (
        <Pressable onPress={openCamera} style={styles.photoButton}>
          <Text style={styles.photoButtonText}>{t('setup.guardian.takePhoto')}</Text>
        </Pressable>
      )}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.bottom}>
        {submitting ? <ActivityIndicator color={authColors.green} /> : (
          <AuthButton title={isResubmit ? t('setup.guardian.resubmit') : t('common.continue')} onPress={submit} disabled={!childName.trim() || !name.trim() || !photo || !relationship} />
        )}
      </View>
    </KeyboardSafeScroll>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 24 },
  progress: { flexDirection: 'row', justifyContent: 'space-between' },
  progressLabel: { color: authColors.green, fontSize: 11, fontFamily: Brand.font.extraBold, letterSpacing: 1 },
  step: { color: '#91A4BF', fontSize: 11, fontFamily: Brand.font.bold },
  track: { backgroundColor: '#DDE5EF', borderRadius: 4, height: 6, marginTop: 10 },
  fill: { backgroundColor: authColors.green, borderRadius: 4, height: '100%', width: '35%' },
  back: { color: '#91A4BF', fontFamily: Brand.font.regular, fontSize: 15, marginTop: 20 },
  title: { color: authColors.navy, fontSize: 27, fontFamily: Brand.font.extraBold, lineHeight: 34, marginTop: 18 },
  subtitle: { color: authColors.muted, fontFamily: Brand.font.regular, fontSize: 15, lineHeight: 22, marginTop: 12 },
  label: { color: authColors.muted, fontSize: 11, fontFamily: Brand.font.extraBold, letterSpacing: 0.6, marginTop: 24 },
  input: { backgroundColor: '#FFF', borderColor: authColors.border, borderRadius: 14, borderWidth: 1, color: authColors.navy, fontFamily: Brand.font.regular, fontSize: 16, marginTop: 8, minHeight: 56, paddingHorizontal: 16 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  chip: { backgroundColor: '#FFF', borderColor: authColors.border, borderRadius: 20, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 10 },
  chipActive: { backgroundColor: authColors.green, borderColor: authColors.green },
  chipText: { color: authColors.muted, fontSize: 13, fontFamily: Brand.font.bold },
  chipTextActive: { color: '#FFF' },
  idHint: { color: '#91A4BF', fontFamily: Brand.font.regular, fontSize: 12, lineHeight: 18, marginTop: 6 },
  photoButton: { alignItems: 'center', backgroundColor: '#FFF', borderColor: authColors.border, borderRadius: 14, borderStyle: 'dashed', borderWidth: 2, justifyContent: 'center', marginTop: 12, minHeight: 100 },
  photoButtonText: { color: authColors.green, fontSize: 15, fontFamily: Brand.font.extraBold },
  photoPreviewWrap: { alignItems: 'center', marginTop: 12 },
  photoPreview: { backgroundColor: '#EEE', borderRadius: 14, height: 140, width: '100%' },
  retake: { color: authColors.green, fontSize: 13, fontFamily: Brand.font.extraBold, marginTop: 8 },
  error: { color: '#D9364F', fontFamily: Brand.font.regular, fontSize: 13, marginTop: 16 },
  bottom: { marginTop: 32, paddingBottom: 12 },
  camera: { backgroundColor: '#000', flex: 1 },
  cameraFrame: { alignItems: 'center', bottom: 0, justifyContent: 'center', left: 0, position: 'absolute', right: 0, top: 0 },
  // An ID card is about 1.6 times as wide as it is tall; the frame shows where to hold it (QA F-NO-FRAME).
  idFrame: { aspectRatio: 1.6, borderColor: 'rgba(255,255,255,0.9)', borderRadius: 16, borderStyle: 'dashed', borderWidth: 2, marginBottom: 16, width: '82%' },
  cameraHint: { backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 10, color: '#FFF', fontFamily: Brand.font.regular, fontSize: 13, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 8 },
  cameraBar: { alignItems: 'center', bottom: 0, flexDirection: 'row', justifyContent: 'space-between', paddingBottom: 44, paddingHorizontal: 32, position: 'absolute', right: 0, left: 0 },
  cameraCancel: { minWidth: 70 },
  cameraCancelText: { color: '#FFF', fontSize: 15, fontFamily: Brand.font.bold },
  shutter: { alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.3)', borderRadius: 36, height: 72, justifyContent: 'center', width: 72 },
  shutterInner: { backgroundColor: '#FFF', borderRadius: 26, height: 52, width: 52 },
});
