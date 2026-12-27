import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { onMembershipRequired } from '../integrations/membershipRequired';

/** Where the pay step is (pages/onboardingSteps.ts stepAddress(STEP.pay)). */
export const PAY_STEP_PATH = '/onboarding/pay';

/**
 * A paid feature the server refused for want of a membership (402) sends the student to the pay step. Not from
 * setup, which has its own steps, not from Settings, where exporting or deleting the account must stay in reach, and not
 * from the pages that connect an app, which come back after paying: there the refusal is only said, in the place that
 * asked.
 */
export function MembershipRedirect() {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const where = useRef(pathname);
  where.current = pathname;
  useEffect(
    () =>
      onMembershipRequired(() => {
        const p = where.current;
        if (/^\/(onboarding|settings|connect)(\/|$)/.test(p)) return;
        nav(PAY_STEP_PATH);
      }),
    [nav],
  );
  return null;
}
