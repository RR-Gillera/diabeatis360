import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { ModalBackdrop } from '@/components/ui/modal-backdrop';
import { Brand } from '@/constants/theme';
import { homeColors } from '@/features/home/home-ui';
import { shortTime } from '@/features/notifications/notification-display';
import { useT } from '@/i18n/language-context';

/** What the pop-up shows: the announcement's whole text and when it was sent. */
export type AnnouncementToRead = { message: string; sentAt: Date | null };

/**
 * An admin announcement ("Title: message", joined by the admin panel's services/announcements.js) can be thousands of
 * characters long. The Notifications list shows only its first 500 (announcementPreview in notification-display.ts),
 * so tapping it opens this pop-up with the full text. The text scrolls inside the card when it is taller than the screen.
 * Used by both the patient's and the doctor's Notifications screens. `announcement` null = closed.
 */
export function AnnouncementModal({ announcement, onClose }: { announcement: AnnouncementToRead | null; onClose: () => void }) {
  const { t, language } = useT();
  return (
    <Modal visible={announcement !== null} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <ModalBackdrop onClose={onClose} />
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.icon}>
              <SymbolView name={{ ios: 'megaphone.fill', android: 'campaign', web: 'campaign' }} size={20} tintColor="#64748B" />
            </View>
            <View style={styles.headerText}>
              <Text accessibilityRole="header" style={styles.title}>{t('notif.kind.announcement')}</Text>
              {announcement ? <Text style={styles.when}>{shortTime(announcement.sentAt, new Date(), language)}</Text> : null}
            </View>
          </View>
          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            <Text selectable style={styles.message}>{announcement?.message}</Text>
          </ScrollView>
          <Pressable accessibilityRole="button" style={styles.button} onPress={onClose}>
            <Text style={styles.buttonText}>{t('common.close')}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { alignItems: 'center', backgroundColor: 'rgba(15, 23, 42, 0.45)', flex: 1, justifyContent: 'center', padding: 24 },
  // maxHeight keeps a very long announcement inside the screen; the ScrollView below takes the space that is left.
  card: { backgroundColor: '#FFFFFF', borderRadius: 32, gap: 16, maxHeight: '80%', maxWidth: 420, padding: 24, width: '100%' },
  header: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  icon: { alignItems: 'center', backgroundColor: '#EEF1F5', borderRadius: 14, height: 44, justifyContent: 'center', width: 44 },
  headerText: { flex: 1, gap: 2 },
  title: { color: '#0F172A', fontFamily: Brand.font.extraBold, fontSize: 18 },
  when: { color: homeColors.textFaint, fontFamily: Brand.font.regular, fontSize: 12 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { paddingBottom: 4 },
  message: { color: '#334155', fontFamily: Brand.font.regular, fontSize: 15, lineHeight: 23 },
  button: { alignItems: 'center', backgroundColor: homeColors.green, borderRadius: 16, justifyContent: 'center', minHeight: 52 },
  buttonText: { color: '#FFFFFF', fontFamily: Brand.font.extraBold, fontSize: 16 },
});
