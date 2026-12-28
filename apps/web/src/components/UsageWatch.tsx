import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { afterOpen } from '../lib/afterOpen';
import {
  markTold,
  pageOf,
  setUsageOn,
  setWho,
  track,
  usageAvailable,
  usageOn,
  wasTold,
} from '../lib/analytics';
import { useSession } from '../state/session';
import { useAccount } from '../state/useAccount';
import { useToast } from '../ui';
import { useFirstStepsDone } from './firstSteps';

export const USAGE_NOTICE = 'Orbit now counts which features get used. Never what you write, or who to.';

let opened = false;

/**
 * Tells the usage count (lib/analytics.ts) who is here and which page is open, and says once, in the app, that Orbit
 * counts (the privacy policy promises it before the change applies). Draws nothing, and does nothing in a build
 * without a PostHog key.
 */
export function UsageWatch() {
  const { loading, userId, user } = useSession();
  const account = useAccount();
  const { pathname } = useLocation();
  const toast = useToast();
  const on = usageAvailable();
  const accountId = account.signedIn ? account.user?.id : undefined;
  const mine = !!userId && userId === accountId;
  // signed in with nobody on screen yet: the sign-in is finishing
  const kind =
    loading || (!userId && accountId) ? undefined : !userId ? 'visitor' : mine ? 'account' : 'none';
  useEffect(() => {
    if (!on) return;
    setWho(kind === 'account' ? { kind, id: userId! } : kind ? { kind } : undefined);
    if (kind === 'account' && !opened) {
      opened = true;
      track('app_opened');
    }
  }, [on, kind, userId]);
  useEffect(() => {
    if (!on || !kind) return;
    // the front door is the landing page for someone who is not signed in, and the chat for a student
    const page = kind === 'visitor' && pathname === '/' ? '/welcome' : pageOf(pathname);
    if (page) track('$pageview', { page });
  }, [on, kind, pathname]);
  // said after Orbi's walkthrough and its questions, never over them
  const firstDone = useFirstStepsDone();
  const tell =
    on && kind === 'account' && !!user?.onboardingCompletedAt && firstDone && usageOn() && !wasTold(userId!);
  // said once for each student, whatever the page draws since
  useEffect(() => {
    if (!tell || !userId) return;
    return afterOpen(() => {
      markTold(userId);
      toast.push({
        text: USAGE_NOTICE,
        sticky: true,
        ttl: 30_000,
        about: 'usage',
        action: { label: 'Turn off', onClick: () => setUsageOn(false) },
      });
    });
  }, [tell, userId]);
  return null;
}
