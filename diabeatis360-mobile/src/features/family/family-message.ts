// The family alert text (DECISIONS.md D45, amended 2026-12-02: sent from the patient's own phone). No imports, so plain
// Node tests it (family-message.test.mjs).

/** At most this many family alerts a day per patient, so a run of critical readings does not flood the family. */
export const FAMILY_ALERTS_PER_DAY = 3;

const MANILA_MS = 8 * 60 * 60 * 1000;

/** "3:42 PM" in Philippine time (UTC+8, no daylight saving), whatever time zone the phone is set to. */
export function manilaClock(date: Date): string {
  const manila = new Date(date.getTime() + MANILA_MS);
  const hour = manila.getUTCHours();
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(manila.getUTCMinutes()).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The Philippine calendar day as "2026-12-02", for the daily limit. */
export function manilaDayKey(date: Date): string {
  return new Date(date.getTime() + MANILA_MS).toISOString().slice(0, 10);
}

/**
 * The patient's first name for the text: letters, ' and - only, at most 12 characters. The name is typed by the patient,
 * so this keeps a link or a long sentence out of a text that goes to their family, and keeps it within one SMS. No dots,
 * because phones turn "something.com" into a tappable link ("Ma." for Maria becomes "Ma").
 */
export function firstName(fullName: string | null | undefined): string {
  const first = String(fullName ?? '').trim().split(/\s+/)[0] ?? '';
  return first.replace(/[^\p{L}'-]/gu, '').slice(0, 12);
}

/**
 * The text itself, in the patient's language. Plain ASCII on purpose: one curly quote or dash would switch the SMS to a
 * 70-character encoding and split it into several texts. It names the danger and what to do, and nothing else.
 */
export function familyMessage({ name, readingMgdl, low, at, language }: {
  name: string;
  readingMgdl: number;
  low: boolean;
  at: Date;
  language: string;
}): string {
  const time = manilaClock(at);
  if (language === 'Filipino') {
    const who = name ? `ni ${name}` : 'ng kapamilya mo';
    return `Diabeatis360: Kritikal na ${low ? 'mababa' : 'mataas'} ang blood sugar ${who} (${readingMgdl} mg/dL) noong ${time}. Pakitingnan siya ngayon. Kung hindi siya sumasagot, tumawag sa 911.`;
  }
  const who = name ? `${name}'s` : "Your family member's";
  return `Diabeatis360: ${who} blood sugar is critically ${low ? 'low' : 'high'} (${readingMgdl} mg/dL) at ${time}. Please check on them now. If they can't respond, call 911.`;
}
