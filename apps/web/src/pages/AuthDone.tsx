import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { ObHeader, ObPrimary, ObQuiet } from '../components/onboarding/OnboardingLayout';
import { adoptAccountUser } from '../engine/accountMode';
import { installOutboxHooks } from '../engine/serverSync';
import { completeSignIn, isAccountMode, startGoogleSignIn, takeReturnPage } from '../integrations/orbitApi';
import { takeAfterSetup } from '../lib/afterSetup';
import { markTold, track } from '../lib/analytics';
import { useSession } from '../state/session';
import { Spinner } from '../ui';
import { onboardingPath } from './onboardingPath';

/**
 * Where Google sign-in comes back (plan 16 §12.3): orbit-api redirects to /auth/done#code=… (or #error=…). The code is
 * traded for an Orbit session at once and the fragment is wiped from the address bar, then setup carries on. Errors
 * are said in plain words, with a way to try again: Orbit has no way in without an account.
 */
export function AuthDone() {
  const nav = useNavigate();
  const { setUserId } = useSession();
  const [error, setError] = useState<string>();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const hash = window.location.hash;
    // the one-time code never stays in the address bar or the history
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    void (async () => {
      if (!isAccountMode()) {
        nav('/', { replace: true });
        return;
      }
      const r = await completeSignIn(hash);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      // from here the student's own changes are queued for the server (main.tsx leaves this to the moment sign-in ends)
      installOutboxHooks();
      const user = await adoptAccountUser(r.user);
      // someone setting up now joins under the policy as it stands; anyone from before is told in the app first
      const newAccount = !user.onboardingCompletedAt;
      if (newAccount) markTold(user.id);
      await setUserId(user.id);
      track('signed_in', { new_account: newAccount });
      // signed in from a page that asked for it (an app being connected): back there first. A friend's invite opened
      // signed out opens now for someone set up before; someone new gets it at the end of setup
      const set = user.onboardingCompletedAt;
      nav(takeReturnPage() ?? (set ? (takeAfterSetup() ?? '/') : onboardingPath(user.onboardingStep)), {
        replace: true,
      });
    })();
  }, [nav, setUserId]);

  return (
    <div className="min-h-dvh bg-[#fcfcfd] flex flex-col items-center px-4 pt-[12vh]" data-testid="auth-done">
      <div className="w-full max-w-[440px] fade-up">
        <div className="mb-6 flex justify-center">
          <Logo size={40} />
        </div>
        {error ? (
          <div data-testid="auth-error">
            <ObHeader title="Sign-in didn't finish" subtitle={error} />
            <div className="space-y-3">
              <ObPrimary onClick={() => startGoogleSignIn()} data-testid="auth-retry">
                Try Google again
              </ObPrimary>
              <ObQuiet onClick={() => nav('/welcome', { replace: true })} data-testid="auth-home">
                Back to the home page
              </ObQuiet>
            </div>
          </div>
        ) : (
          <div className="text-center" role="status">
            <Spinner />
            <p className="mt-3 text-[15px] text-ink-2">Signing you in…</p>
          </div>
        )}
      </div>
    </div>
  );
}
