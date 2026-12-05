import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ModalBackdrop } from '@/components/ui/modal-backdrop';
import { KeyboardSafeView } from '@/components/ui/keyboard-safe';
import { SymbolView } from 'expo-symbols';

import { Brand } from '@/constants/theme';
import { bookingReference } from '@/features/booking/booking-reference';
import { cancelBooking, DECLINE_REASON_LIMIT, subscribeToBooking, updateBookingStatus } from '@/features/booking/booking-service';
import { canCancel } from '@/features/booking/cancel-rules';
import { CancelButton, CancelledInfo, CancelSheet } from '@/features/booking/cancel-sheet';
import { formatApptDate, formatApptTime, formatFee } from '@/features/booking/booking-ui';
import type { AppointmentHistoryEntry } from '@/features/booking/types';
import { subscribeToPatientProfile } from '@/features/doctor/doctor-service';
import { subscribeToGlucoseHistory } from '@/features/glucose/glucose-service';
import { ageFrom } from '@/features/doctor/doctor-stats';
import { ChildAccountBadge, DoctorHeader, doctorStyles, StatusPill } from '@/features/doctor/doctor-ui';
import type { PatientProfile } from '@/features/doctor/types';
import { homeColors } from '@/features/home/home-ui';
import { useSafeBack } from '@/hooks/use-safe-back';
import { useT } from '@/i18n/language-context';
import { Avatar } from '@/features/photos/avatar';

// Request Details (doctor Figma frames "Request Details" and "if declined (modal)", DECISIONS D24): who is asking, when, and
// Accept / Decline. The patient's profile is readable because booking shared it with this doctor (Care_Links, D22). The
// patient's own words ("concern") come from the booking, and a decline can carry a reason the patient sees (D24).
// "Medical Records" opens the patient's health profile and readings. The frame's "3 documents attached" would be uploaded
// files, which need Storage (Blaze, D18), so the card counts the blood sugar readings shared with this doctor instead.
export default function RequestDetailsScreen() {
  const router = useRouter();
  const goBack = useSafeBack('/doctor/appointments');
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { t, label, language } = useT();
  const [booking, setBooking] = useState<AppointmentHistoryEntry | null | undefined>(undefined);
  const [patient, setPatient] = useState<PatientProfile | null>(null);
  const [confirmDecline, setConfirmDecline] = useState(false);
  const [reason, setReason] = useState('');
  const [working, setWorking] = useState<'accept' | 'decline' | null>(null);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [readingCount, setReadingCount] = useState<number | null>(null);
  // D66: the doctor can cancel an accepted booking (with a reason) until the consultation starts.
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  useEffect(() => {
    if (!id) return;
    return subscribeToBooking(id, setBooking, () => { setLoadFailed(true); setBooking(null); });
  }, [id]);
  const patientId = booking?.patientId;
  useEffect(() => {
    if (!patientId) return;
    return subscribeToPatientProfile(patientId, setPatient, () => {});
  }, [patientId]);
  useEffect(() => {
    if (!patientId) return;
    return subscribeToGlucoseHistory(patientId, (entries) => setReadingCount(entries.length), () => setReadingCount(null));
  }, [patientId]);

  const decide = async (status: 'confirmed' | 'declined') => {
    if (!id || working) return;
    setWorking(status === 'confirmed' ? 'accept' : 'decline'); setError('');
    try {
      await updateBookingStatus(id, status, status === 'declined' ? reason : '');
      setConfirmDecline(false);
      // Back to the Appointments list this request was opened from, instead of a second copy of it.
      router.dismissTo('/doctor/appointments');
    } catch {
      setError(t('doctor.request.saveFailed'));
    } finally {
      setWorking(null);
    }
  };

  const cancel = async (cancelReason: string) => {
    if (!id || cancelling) return;
    setCancelling(true); setCancelError('');
    try {
      await cancelBooking(id, 'doctor', cancelReason);
      setCancelOpen(false); // this screen follows the booking live, so it now shows "Cancelled by you" and the reason
    } catch {
      setCancelError(t('cancel.failed'));
    } finally {
      setCancelling(false);
    }
  };

  const [openedAt] = useState(() => new Date());
  const age = ageFrom(patient?.birthdate ?? null, openedAt);
  const name = booking?.patientName || patient?.fullName || t('summary.patient');

  return (
    <View style={doctorStyles.screen}>
      <DoctorHeader title={t('doctor.request.title')} onBack={() => goBack()} />
      <ScrollView contentContainerStyle={styles.scroll}>
        {booking === undefined ? <ActivityIndicator color={homeColors.green} /> : null}
        {booking === null ? <Text style={doctorStyles.error}>{loadFailed ? t('appt.loadFailed') : t('doctor.request.gone')}</Text> : null}
        {booking ? (
          <>
            <View style={[doctorStyles.card, styles.card]}>
              <View style={styles.avatarRing}><Avatar uid={patientId} name={name} style={styles.avatar} textStyle={styles.avatarText} /></View>
              <Text style={styles.name}>{name}</Text>
              <Text style={styles.age}>{age !== null ? t('doctor.request.age', { age }) : t('doctor.request.noAge')}</Text>
              {/* QA DOC-013: the doctor knows before accepting that a parent or guardian runs this child's account (D16). */}
              {patient?.isMinor ? <ChildAccountBadge align="center" guardianName={patient.guardianName} guardianRelationship={patient.guardianRelationship} /> : null}
              <View style={styles.divider} />
              <View style={styles.grid}>
                <View style={styles.cell}><Text style={styles.label}>{t('appt.date')}</Text><Text style={styles.value}>{booking.scheduledAt ? formatApptDate(booking.scheduledAt, language) : '—'}</Text></View>
                <View style={styles.cell}><Text style={styles.label}>{t('appt.time')}</Text><Text style={styles.value}>{booking.scheduledAt ? formatApptTime(booking.scheduledAt) : '—'}</Text></View>
                <View style={styles.cell}><Text style={styles.label}>{t('doctor.request.type')}</Text><Text style={[styles.value, styles.green]}>{t('doctor.request.online')}</Text></View>
                <View style={styles.cell}><Text style={styles.label}>{t('doctors.fee')}</Text><Text style={styles.value}>{formatFee(booking.fee)}</Text></View>
              </View>
              {/* The same short Booking ID the patient's receipt shows, so the two can be matched (features/booking/booking-reference.ts). */}
              <View style={styles.statusRow}>
                <StatusPill status={booking.status as never} />
                {id ? <Text style={styles.reference} selectable>{t('appt.bookingId', { id: bookingReference(id) })}</Text> : null}
              </View>
            </View>

            <View style={[doctorStyles.card, styles.concernCard]}>
              <Text style={styles.concernTitle}>{t('doctor.request.concern')}</Text>
              {booking.concern ? (
                <View style={styles.concernBox}><Text style={styles.concernText}>&ldquo;{booking.concern}&rdquo;</Text></View>
              ) : (
                <Text style={styles.concernNone}>{t('doctor.request.noConcern')}</Text>
              )}
            </View>

            <Pressable accessibilityRole="button" style={[doctorStyles.card, styles.link]} onPress={() => router.push({ pathname: '/doctor/patient/[id]', params: { id: booking.patientId } })}>
              <View style={styles.linkIcon}><SymbolView name={{ ios: 'doc.badge.plus', android: 'note_add', web: 'note_add' }} size={18} tintColor="#3B82F6" /></View>
              <View style={styles.linkCopy}>
                <Text style={styles.linkTitle}>{t('doctor.request.records')}</Text>
                <Text style={styles.linkText}>
                  {readingCount === null ? ' ' : readingCount === 0 ? t('doctor.request.recordsNone') : readingCount === 1 ? t('doctor.request.recordsOne') : t('doctor.request.recordsMany', { count: readingCount })}
                </Text>
              </View>
              <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={16} tintColor={homeColors.textFaint} />
            </Pressable>

            {error ? <Text style={doctorStyles.error}>{error}</Text> : null}

            {booking.status === 'pending' ? (
              <>
                <Pressable accessibilityRole="button" style={[styles.accept, working !== null && styles.disabled]} disabled={working !== null} onPress={() => decide('confirmed')}>
                  <Text style={styles.acceptText}>{working === 'accept' ? t('doctor.request.accepting') : t('doctor.request.accept')}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={styles.decline} disabled={working !== null} onPress={() => setConfirmDecline(true)}>
                  <Text style={styles.declineText}>{t('doctor.request.decline')}</Text>
                </Pressable>
              </>
            ) : (
              <>
                {booking.status === 'cancelled' ? (
                  <CancelledInfo viewer="doctor" cancelledBy={booking.cancelledBy} reason={booking.cancelReason} refunded={booking.paymentStatus === 'refunded'} />
                ) : null}
                <Text style={styles.decided}>{t('doctor.request.already', { status: booking.status === 'confirmed' ? t('doctor.req.tab.accepted').toLowerCase() : label('bookingStatus', booking.status).toLowerCase() })}</Text>
                {canCancel(booking, 'doctor') ? <CancelButton by="doctor" onPress={() => { setCancelError(''); setCancelOpen(true); }} /> : null}
              </>
            )}
          </>
        ) : null}
      </ScrollView>

      <Modal visible={confirmDecline} transparent animationType="fade" onRequestClose={() => setConfirmDecline(false)}>
        <KeyboardSafeView style={styles.overlay}>
          <ModalBackdrop onClose={() => setConfirmDecline(false)} />
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>{t('doctor.request.decline')}</Text>
            <Text style={styles.dialogText}>{t('doctor.request.declineConfirm')}</Text>
            <TextInput
              accessibilityLabel={t('doctor.request.reasonLabel')}
              value={reason}
              onChangeText={setReason}
              placeholder={t('doctor.request.reasonPlaceholder')}
              placeholderTextColor="#94A3B8"
              style={styles.reason}
              multiline
              maxLength={DECLINE_REASON_LIMIT}
            />
            <Text style={styles.reasonHint}>{t('doctor.request.reasonHint')}</Text>
            <Pressable accessibilityRole="button" style={[styles.dialogConfirm, working !== null && styles.disabled]} disabled={working !== null} onPress={() => decide('declined')}>
              <Text style={styles.dialogConfirmText}>{working === 'decline' ? t('doctor.request.declining') : t('doctor.request.confirm')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={styles.dialogCancel} onPress={() => setConfirmDecline(false)}>
              <Text style={styles.dialogCancelText}>{t('doctor.request.keep')}</Text>
            </Pressable>
          </View>
        </KeyboardSafeView>
      </Modal>

      <CancelSheet
        visible={cancelOpen}
        by="doctor"
        paid={booking?.paymentStatus === 'paid'}
        working={cancelling}
        error={cancelError}
        onConfirm={cancel}
        onClose={() => setCancelOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { gap: 16, padding: 24, paddingBottom: 60 },
  card: { alignItems: 'center', gap: 6 },
  // The frame's photo sits in a soft green ring; the app shows initials (there is no photo field).
  avatarRing: { borderColor: 'rgba(98, 156, 44, 0.18)', borderRadius: 30, borderWidth: 4, padding: 0 },
  avatar: { alignItems: 'center', backgroundColor: 'rgba(220, 242, 169, 0.9)', borderRadius: 26, height: 88, justifyContent: 'center', width: 88 },
  avatarText: { color: homeColors.green, fontFamily: Brand.font.extraBold, fontSize: 30 },
  name: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 24, marginTop: 8 },
  age: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 14 },
  divider: { alignSelf: 'stretch', backgroundColor: homeColors.border, height: 1, marginVertical: 12 },
  grid: { alignSelf: 'stretch', flexDirection: 'row', flexWrap: 'wrap', rowGap: 16 },
  cell: { gap: 4, width: '50%' },
  label: { color: homeColors.textFaint, fontFamily: Brand.font.bold, fontSize: 11, letterSpacing: 0.6 },
  value: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 17 },
  green: { color: homeColors.green },
  statusRow: { alignItems: 'center', alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 },
  reference: { color: homeColors.textMuted, fontFamily: Brand.font.medium, fontSize: 12 },
  concernCard: { gap: 12 },
  concernTitle: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 13, letterSpacing: 0.6 },
  concernBox: { backgroundColor: '#F5F7F9', borderRadius: 14, padding: 14 },
  concernText: { color: '#475569', fontFamily: Brand.font.regular, fontSize: 15, fontStyle: 'italic', lineHeight: 22 },
  concernNone: { color: homeColors.textFaint, fontFamily: Brand.font.regular, fontSize: 14 },
  reason: { alignSelf: 'stretch', backgroundColor: '#F8FAFC', borderColor: homeColors.border, borderRadius: 14, borderWidth: 1, color: '#0F172A', fontFamily: Brand.font.regular, fontSize: 14, minHeight: 90, padding: 14, textAlignVertical: 'top' },
  reasonHint: { alignSelf: 'stretch', color: homeColors.textFaint, fontFamily: Brand.font.regular, fontSize: 12 },
  link: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  linkIcon: { alignItems: 'center', backgroundColor: homeColors.blueTint, borderRadius: 12, height: 40, justifyContent: 'center', width: 40 },
  linkCopy: { flex: 1 },
  linkTitle: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 15 },
  linkText: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 12, marginTop: 2 },
  accept: { alignItems: 'center', backgroundColor: homeColors.green, borderRadius: 999, justifyContent: 'center', minHeight: 56 },
  acceptText: { color: '#FFF', fontFamily: Brand.font.extraBold, fontSize: 16 },
  decline: { alignItems: 'center', backgroundColor: '#FFF', borderColor: homeColors.border, borderRadius: 999, borderWidth: 1, justifyContent: 'center', minHeight: 56 },
  declineText: { color: '#EF4444', fontFamily: Brand.font.extraBold, fontSize: 16 },
  disabled: { opacity: 0.6 },
  decided: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 14, textAlign: 'center' },
  overlay: { alignItems: 'center', backgroundColor: 'rgba(15, 23, 42, 0.45)', flex: 1, justifyContent: 'center', padding: 32 },
  dialog: { alignItems: 'center', backgroundColor: '#FFF', borderRadius: 32, gap: 12, maxWidth: 360, padding: 24, width: '100%' },
  dialogTitle: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 20 },
  dialogText: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  dialogConfirm: { alignItems: 'center', alignSelf: 'stretch', backgroundColor: '#B91C1C', borderRadius: 999, justifyContent: 'center', marginTop: 6, minHeight: 52 },
  dialogConfirmText: { color: '#FFF', fontFamily: Brand.font.extraBold, fontSize: 16 },
  dialogCancel: { alignItems: 'center', alignSelf: 'stretch', justifyContent: 'center', minHeight: 44 },
  dialogCancelText: { color: '#0F172A', fontFamily: Brand.font.bold, fontSize: 15 },
});
