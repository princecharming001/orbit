import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { answersAPress, isFreeStudent } from '../engine/tier';
import { onMembershipRequired } from '../integrations/membershipRequired';

/** Where the pay step is (pages/onboardingSteps.ts stepAddress(STEP.pay)). */
export const PAY_STEP_PATH = '/onboarding/pay';

/** What the pay step is told by a refusal that opened it: the page it came from, and whether a press asked. */
export interface RefusedFrom {
  refusedAt: string;
  pressed: boolean;
}

/**
 * A paid feature the server refused for want of a membership (402) sends the student to the pay step. Not from
 * setup, which has its own steps, not from Settings, where exporting or deleting the account must stay in reach, and not
 * from the pages that connect an app, which come back after paying: there the refusal is only said, in the place that
 * asked. A student on the free tier is sent only by a refusal that answers a press (engine/tier.ts): what a page asks
 * by itself is refused without a word.
 */
export function MembershipRedirect() {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const where = useRef(pathname);
  const pressedAt = useRef<number>(undefined);
  // a press that moved to another page was for the page: what that page asks as it opens is not an answer to it
  if (where.current !== pathname) pressedAt.current = undefined;
  where.current = pathname;
  useEffect(() => {
    const press = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Enter') return;
      pressedAt.current = Date.now();
    };
    document.addEventListener('click', press, true);
    document.addEventListener('keydown', press, true);
    return () => {
      document.removeEventListener('click', press, true);
      document.removeEventListener('keydown', press, true);
    };
  }, []);
  useEffect(
    () =>
      onMembershipRequired((route) => {
        const p = where.current;
        if (/^\/(onboarding|settings|connect|extension)(\/|$)/.test(p)) return;
        const pressed = answersAPress({ route, path: p, pressedAt: pressedAt.current });
        if (isFreeStudent() && !pressed) return;
        nav(PAY_STEP_PATH, { state: { refusedAt: p, pressed } satisfies RefusedFrom });
      }),
    [nav],
  );
  return null;
}
