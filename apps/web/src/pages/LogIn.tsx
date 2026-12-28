/**
 * Log in. With Orbit accounts, Continue with Google. Without them (Orbit keeps everything in this browser), the
 * profiles saved here, each one click to pick up where it was: setup resumes on its step, a finished one opens Orbit.
 * Nobody saved here: one calm line and one way on (start fresh), so nobody makes a second profile by accident.
 */
import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Laptop } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Logo } from '../components/Logo';
// the small files, not engine/account or engine/demo: those load the whole brief engine, which Log in never uses
import { DEMO_USER_ID } from '../engine/demoUser';
import { isBrowserOnly } from '../engine/ownProfile';
import { savedProfiles } from '../engine/savedProfiles';
import { isAccountMode, startGoogleSignIn } from '../integrations/orbitApi';
import { useSession } from '../state/session';
import { useAccount } from '../state/useAccount';
import { Avatar, Button, cx, Spinner, StateCard } from '../ui';
import { onboardingPath } from './onboardingPath';

export function LogInPage() {
  const { loading, userId, setUserId } = useSession();
  const nav = useNavigate();
  const account = isAccountMode();
  const { signedIn } = useAccount();
  // with accounts, a profile that never signed in is not a way in: signing in with Google is
  const profiles = useLiveQuery(
    async () => (await savedProfiles(DEMO_USER_ID)).filter((u) => !account || !isBrowserOnly(u.id)),
    [account],
  );
  const [opening, setOpening] = useState<string>();
  const none = !account && !loading && profiles?.length === 0;
  // already in: Log in has nothing to do. The demo is nobody's own, so it does not count as being in, and neither does
  // a profile whose Orbit session is over: this is where it signs in again
  if (!loading && userId && userId !== DEMO_USER_ID && (!account || signedIn))
    return <Navigate to="/" replace />;
  const open = async (u: User) => {
    setOpening(u.id);
    await setUserId(u.id);
    nav(u.onboardingCompletedAt ? '/' : onboardingPath(Math.max(2, u.onboardingStep)));
  };
  return (
    <div className="min-h-full bg-page text-ink">
      <div className="max-w-[440px] mx-auto px-5 pt-12 pb-16 fade-up" data-testid="login">
        <Link to="/" className="inline-flex items-center gap-2 text-ink">
          <Logo size={22} />
          <span className="font-medium tracking-[-0.01em] text-[16px]">Orbit</span>
        </Link>
        <h1 className="mt-10 text-[28px] leading-tight font-medium tracking-[-0.02em]">Log in to Orbit</h1>
        {account && (
          <>
            <p className="mt-2 text-[14.5px] text-ink-2">Use the Google account you signed up with.</p>
            <Button size="lg" variant="dark" className="mt-6 w-full" onClick={() => startGoogleSignIn()}>
              Continue with Google
            </Button>
          </>
        )}
        {profiles === undefined || loading ? (
          <div className="mt-8">
            <Spinner />
          </div>
        ) : profiles.length > 0 ? (
          <div className="mt-8">
            {account && <p className="text-[14px] text-ink-2">Or open a profile saved in this browser.</p>}
            <ul className={cx('space-y-2', account && 'mt-3')} data-testid="login-profiles">
              {profiles.map((u) => (
                <li key={u.id}>
                  <button
                    type="button"
                    onClick={() => void open(u)}
                    disabled={!!opening}
                    className="w-full flex items-center gap-3 rounded-[14px] border border-line bg-canvas px-3.5 py-3 text-left hover:border-ink/25 hover:shadow-[var(--shadow-card)] transition-[box-shadow,border-color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-60"
                    data-testid="login-profile"
                  >
                    {/* the initials are decoration: a screen reader would read "QP Quinn Park" for one person */}
                    <span aria-hidden="true" className="inline-flex shrink-0">
                      <Avatar name={u.fullName || u.email} src={u.avatarUrl} id={u.id} size={36} />
                    </span>
                    <span className="min-w-0 flex-1">
                      {/* a long name ends in an ellipsis and is whole on hover */}
                      <span className="block font-medium truncate" title={u.fullName || u.email}>
                        {u.fullName || u.email}
                      </span>
                      <span className="block text-[12.5px] text-ink-3 truncate">
                        {[u.school, u.onboardingCompletedAt ? undefined : 'setup not finished']
                          .filter(Boolean)
                          .join(' · ') || u.email}
                      </span>
                    </span>
                    <span className="text-[13px] text-ink-2 shrink-0">
                      {opening === u.id ? <Spinner /> : 'Continue'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          none && (
            <StateCard
              size="inline"
              icon={Laptop}
              className="mt-8"
              title="No profile is saved in this browser"
              body="Orbit keeps your network in the browser you set it up in. Open Orbit there, or start fresh here."
              action={{ label: 'Start fresh', to: '/welcome', look: 'primary', testId: 'login-start' }}
              testId="login-none"
            />
          )
        )}
        {/* with nobody saved here, Start fresh is the one way on */}
        {!none && (
          <p className="mt-8 text-[13.5px] text-ink-3">
            New to Orbit?{' '}
            <Link to="/welcome" className="text-ink underline underline-offset-4">
              Get started
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
