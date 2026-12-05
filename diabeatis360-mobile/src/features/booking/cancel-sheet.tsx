import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { KeyboardSafeView } from '@/components/ui/keyboard-safe';
import { ModalBackdrop } from '@/components/ui/modal-backdrop';
import { Brand } from '@/constants/theme';
import { homeColors } from '@/features/home/home-ui';
import { useT } from '@/i18n/language-context';
import type { MessageKey } from '@/i18n/translate';

import { cancelChoicesFor, cancelReasonKey, cancelReasonText, CANCEL_REASON_LIMIT, type CancelledBy, type CancelReasonChoice } from './cancel-rules';

/**
 * "Cancel this booking?" for the patient and "Cancel this appointment?" for the doctor (DECISIONS.md D66). One tap on a
 * reason, or "Other" with a typed one; Confirm stays disabled until there is a reason. `paid` adds the refund line.
 * The screen does the cancelling (onConfirm gets the reason text to save) and passes `working` / `error` back.
 */
export function CancelSheet({ visible, by, paid, working, error, onConfirm, onClose }: {
  visible: boolean;
  by: CancelledBy;
  paid: boolean;
  working: boolean;
  error: string;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [choice, setChoice] = useState<CancelReasonChoice | null>(null);
  const [typed, setTyped] = useState('');
  // A fresh start each time it opens (onShow), so a half-chosen reason from earlier is not sent by mistake.
  const reset = () => { setChoice(null); setTyped(''); };

  const reason = cancelReasonText(choice, typed);
  const confirm = () => { if (reason && !working) onConfirm(reason); };

  return (
    <Modal visible={visible} transparent animationType="fade" onShow={reset} onRequestClose={onClose}>
      <KeyboardSafeView style={styles.overlay}>
        <ModalBackdrop onClose={onClose} />
        <View style={styles.dialog}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <Text style={styles.title}>{t(`cancel.title.${by}` as MessageKey)}</Text>
            <Text style={styles.text}>{t(`cancel.text.${by}` as MessageKey)}</Text>
            {paid ? <Text style={styles.refund}>{t(`cancel.refund.${by}` as MessageKey)}</Text> : null}

            <View accessibilityRole="radiogroup" style={styles.choices}>
              {cancelChoicesFor(by).map((key) => {
                const selected = choice === key;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => setChoice(key)}
                    style={[styles.choice, selected && styles.choiceSelected]}>
                    <View style={[styles.dot, selected && styles.dotSelected]}>{selected ? <View style={styles.dotInner} /> : null}</View>
                    <Text style={styles.choiceText}>{t(`cancel.reason.${key}` as MessageKey)}</Text>
                  </Pressable>
                );
              })}
            </View>
            {choice === 'other' ? (
              <TextInput
                accessibilityLabel={t('cancel.otherPlaceholder')}
                value={typed}
                onChangeText={setTyped}
                placeholder={t('cancel.otherPlaceholder')}
                placeholderTextColor="#94A3B8"
                style={styles.input}
                multiline
                maxLength={CANCEL_REASON_LIMIT}
                autoFocus
              />
            ) : null}

            {!reason ? <Text style={styles.hint}>{t('cancel.needReason')}</Text> : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}

            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !reason || working }}
              disabled={!reason || working}
              onPress={confirm}
              style={[styles.confirm, (!reason || working) && styles.disabled]}>
              <Text style={styles.confirmText}>{working ? t('cancel.working') : t('cancel.confirm')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={onClose} style={styles.keep}>
              <Text style={styles.keepText}>{t('cancel.keep')}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

/**
 * On a cancelled booking: who cancelled ("Cancelled by you / the doctor / the patient"), the reason, and the refund line
 * when the payment was refunded. A reason picked from the list is shown in the reader's language (it is saved in English);
 * a typed reason is shown as typed. Bookings cancelled before D66 have no reason or canceller and show nothing.
 */
export function CancelledInfo({ viewer, cancelledBy, reason, refunded }: {
  viewer: CancelledBy; cancelledBy: CancelledBy | null; reason: string; refunded: boolean;
}) {
  const { t } = useT();
  if (!cancelledBy) return null;
  const key = cancelReasonKey(reason);
  const shown = key ? t(`cancel.reason.${key}` as MessageKey) : reason;
  const title: MessageKey = cancelledBy === viewer ? 'appt.cancelledByYou' : cancelledBy === 'doctor' ? 'appt.cancelledByDoctor' : 'appt.cancelledByPatient';
  return (
    <View style={styles.cancelled}>
      <Text style={styles.cancelledLabel}>{t(title)}</Text>
      {shown ? <Text style={styles.cancelledText}>{shown}</Text> : null}
      {refunded ? <Text style={styles.cancelledRefund}>{t('appt.refundNote')}</Text> : null}
    </View>
  );
}

/** The red outline button that opens the sheet, used on both the patient's and the doctor's booking screens. */
export function CancelButton({ by, onPress }: { by: CancelledBy; onPress: () => void }) {
  const { t } = useT();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.openButton}>
      <Text style={styles.openButtonText}>{t(`cancel.button.${by}` as MessageKey)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  overlay: { alignItems: 'center', backgroundColor: 'rgba(15, 23, 42, 0.45)', flex: 1, justifyContent: 'center', padding: 24 },
  dialog: { backgroundColor: '#FFF', borderRadius: 32, maxHeight: '90%', maxWidth: 380, width: '100%' },
  content: { gap: 12, padding: 24 },
  title: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 20, textAlign: 'center' },
  text: { color: homeColors.textMuted, fontFamily: Brand.font.regular, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  refund: { backgroundColor: '#E9F6ED', borderRadius: 14, color: '#166534', fontFamily: Brand.font.medium, fontSize: 13, lineHeight: 19, padding: 12 },
  choices: { gap: 8 },
  choice: { alignItems: 'center', borderColor: homeColors.border, borderRadius: 14, borderWidth: 1, flexDirection: 'row', gap: 12, minHeight: 48, paddingHorizontal: 14, paddingVertical: 10 },
  choiceSelected: { backgroundColor: '#FEF2F2', borderColor: '#EF4444' },
  dot: { alignItems: 'center', borderColor: '#CBD5E1', borderRadius: 10, borderWidth: 2, height: 20, justifyContent: 'center', width: 20 },
  dotSelected: { borderColor: '#EF4444' },
  dotInner: { backgroundColor: '#EF4444', borderRadius: 5, height: 10, width: 10 },
  choiceText: { color: '#0F172A', flex: 1, fontFamily: Brand.font.medium, fontSize: 14 },
  input: { backgroundColor: '#F8FAFC', borderColor: homeColors.border, borderRadius: 14, borderWidth: 1, color: '#0F172A', fontFamily: Brand.font.regular, fontSize: 14, minHeight: 80, padding: 14, textAlignVertical: 'top' },
  hint: { color: homeColors.textFaint, fontFamily: Brand.font.regular, fontSize: 12, textAlign: 'center' },
  error: { color: '#B91C1C', fontFamily: Brand.font.medium, fontSize: 13, textAlign: 'center' },
  confirm: { alignItems: 'center', backgroundColor: '#B91C1C', borderRadius: 999, justifyContent: 'center', marginTop: 4, minHeight: 52 },
  confirmText: { color: '#FFF', fontFamily: Brand.font.extraBold, fontSize: 16 },
  disabled: { opacity: 0.5 },
  keep: { alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  keepText: { color: '#0F172A', fontFamily: Brand.font.bold, fontSize: 15 },
  cancelled: { alignSelf: 'stretch', backgroundColor: '#FBE6E9', borderRadius: 14, gap: 4, marginTop: 16, padding: 12 },
  cancelledLabel: { color: '#D9364F', fontFamily: Brand.font.extraBold, fontSize: 10, letterSpacing: 0.4 },
  cancelledText: { color: '#0F172A', fontFamily: Brand.font.regular, fontSize: 14, lineHeight: 20 },
  cancelledRefund: { color: '#166534', fontFamily: Brand.font.medium, fontSize: 12, lineHeight: 18, marginTop: 4 },
  openButton: { alignItems: 'center', borderColor: '#EF4444', borderRadius: 12, borderWidth: 1.5, justifyContent: 'center', marginTop: 12, minHeight: 50 },
  openButtonText: { color: '#D9364F', fontFamily: Brand.font.extraBold, fontSize: 15 },
});
