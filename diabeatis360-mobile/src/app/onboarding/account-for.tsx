import { useState } from 'react';
import { useRouter } from 'expo-router';

import { AuthButton } from '@/features/auth/auth-ui';
import { saveOnboardingValue } from '@/features/auth/onboarding';
import { useAuth } from '@/features/auth/auth-context';
import { SETUP_PROGRESS, SetupNeedAnswer, SetupOption, SetupScreen } from '@/features/auth/setup-kit';
import type { AccountType } from '@/constants/enums';
import { useT } from '@/i18n/language-context';

// "For me" / "For my child" (DECISIONS.md D16, UT-005): shown only on the patient path, right after
// Choose Your Profile Type. There is no Figma frame for this screen (see docs/FIGMA_MAP.md), so it is built
// with the same setup kit as the screens around it. Nothing is chosen in advance (D40).
export default function AccountForScreen() {
  const router = useRouter();
  const { email, uid } = useAuth();
  const { t } = useT();
  const [accountType, setAccountType] = useState<AccountType | null>(null);
  const [saving, setSaving] = useState(false);

  const finish = async () => {
    if (!email || saving || !accountType) return;
    // "For my child" used to check here that Cloud Storage existed, because the guardian's ID photo went there. The photo
    // is now saved in Firestore (DECISIONS.md D61), which works on the free Spark plan, so there is nothing to check.
    setSaving(true);
    try {
      await saveOnboardingValue(email, 'accountType', accountType, uid);
      // A guardian account collects the guardian's details first; the child's own health profile (starting
      // with birthdate) follows either way.
      router.push(accountType === 'minor' ? '/onboarding/guardian' : '/onboarding/date-of-birth');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SetupScreen
      section={t('setup.section.personal')}
      percent={SETUP_PROGRESS.accountFor}
      title={t('setup.accountFor.title')}
      subtitle={t('setup.accountFor.subtitle')}
      onBack={router.canGoBack() ? () => router.back() : undefined}
      footer={<>
        {!accountType ? <SetupNeedAnswer>{t('setup.chooseOne')}</SetupNeedAnswer> : null}
        <AuthButton title={t('common.next')} icon="arrow" onPress={finish} disabled={saving || !accountType} />
      </>}
    >
      <SetupOption
        icon={{ ios: 'person.fill', android: 'person' }}
        title={t('setup.accountFor.self')}
        detail={t('setup.accountFor.selfDetail')}
        selected={accountType === 'self'}
        onPress={() => setAccountType('self')}
      />
      <SetupOption
        icon={{ ios: 'figure.and.child.holdinghands', android: 'family_restroom' }}
        title={t('setup.accountFor.minor')}
        detail={t('setup.accountFor.minorDetail')}
        selected={accountType === 'minor'}
        onPress={() => setAccountType('minor')}
      />
    </SetupScreen>
  );
}

