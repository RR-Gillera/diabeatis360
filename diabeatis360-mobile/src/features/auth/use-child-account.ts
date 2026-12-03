import { useEffect, useState } from 'react';

import { useAuth } from './auth-context';
import { accountTypeOf } from './onboarding';

// On a "For my child" account the parent fills in setup, but every answer after the guardian screen is about the CHILD
// (D16): the birthdate, condition, allergies, activity and diet are saved on the child's own Users document. So those
// screens say "the child" instead of "you" on a child's account.
//
// The answer is remembered for the rest of the session, so the screens after the first one show the right words at once
// instead of switching from "you" to "the child" while it loads.
let remembered: { key: string; isChild: boolean } | null = null;

/** True on a "For my child" account. False on an account "for me", and while it is still loading the first time. */
export function useIsChildAccount(): boolean {
  const { email, uid } = useAuth();
  const key = uid ?? email ?? '';
  const [isChild, setIsChild] = useState(remembered?.key === key ? remembered.isChild : false);

  useEffect(() => {
    if (!email) return;
    let cancelled = false;
    accountTypeOf(email, uid).then((type) => {
      remembered = { key, isChild: type === 'minor' };
      if (!cancelled) setIsChild(type === 'minor');
    });
    return () => { cancelled = true; };
  }, [email, uid, key]);

  return isChild;
}
