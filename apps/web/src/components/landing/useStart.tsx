import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../../db/schema';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { savedProfiles } from '../../engine/savedProfiles';
import { startGoogleSignIn } from '../../integrations/orbitApi';
import { loadApp } from '../../pages/lazyPages';
import { onboardingPath } from '../../pages/onboardingPath';
import { useSession } from '../../state/session';
import { useAccount } from '../../state/useAccount';
import { isOffline } from '../../state/useOnline';
import { Button, Modal, Spinner, useToast } from '../../ui';
import { isStaleChunk, reloadOnce } from '../ErrorBoundary';

// Nothing setup or the app itself need is downloaded with this page (a visitor who only reads it never pays
// for the engine): each is fetched by `import()` the first time it is wanted, and on a good connection a little
// ahead of that (`warm`, below)
const loadAccountEngine = () => import('../../engine/account');

/** Fetch the code setup will ask for, so pressing the button finds it already here. Safe to call often. */
export function warm(): void {
  void loadApp().catch(() => undefined);
  void loadAccountEngine().catch(() => undefined);
}

export type Start = ReturnType<typeof useStart>;

/**
 * Who is looking at a public page and what its buttons do for them: start, carry on, open Orbit or log in. `notices` is
 * what those presses can put on the screen, for the page to draw.
 */
export function useStart() {
  const nav = useNavigate();
  const account = useAccount();
  const { loading, userId, setUserId } = useSession();
  // The stored profile for the current session (null when there is none). Until it is known the page shows no
  // buttons: a click in that window would start a second profile over a real one. The answer carries the id it
  // was read for, because a live query keeps returning its previous answer (the "no user" read made while the session
  // was loading) for a render after its key changes.
  const stored = useLiveQuery<{ for: string | undefined; user: User | null }>(
    async () => ({ for: userId, user: userId ? ((await db.users.get(userId)) ?? null) : null }),
    [userId],
  );
  // the profiles saved in this browser (after a Log out there is one, and "Get started" must not quietly make a second)
  const saved = useLiveQuery(() => savedProfiles(DEMO_USER_ID), []);
  const resolving = loading || !stored || stored.for !== userId || saved === undefined;
  const user = resolving ? undefined : (stored?.user ?? undefined);
  const [askingNew, setAskingNew] = useState(false);
  const [busy, setBusy] = useState<string | undefined>();
  const toast = useToast();
  // A visitor who stays on the page (not one who leaves within seconds) on a connection that is not slow or metered has
  // the code behind the buttons downloaded in the background, once the browser is idle, so setup opens
  // quickly; otherwise it waits for a press (or the pointer arriving on a button).
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (c?.saveData || (c?.effectiveType && c.effectiveType !== '4g')) return;
    const w = window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    const t = setTimeout(
      () => (w.requestIdleCallback ? w.requestIdleCallback(warm, { timeout: 4000 }) : warm()),
      6000,
    );
    return () => clearTimeout(t);
  }, []);
  /**
   * Run a press's first step, the download of the engine. If it cannot be had (no connection, or a deploy replaced the
   * file since this page opened) the pill clears at once and the student is told, never left on "Creating your space": a
   * deploy loads the new page once.
   */
  const withEngine = async <T,>(load: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await load();
    } catch (e) {
      setBusy(undefined);
      if (isStaleChunk(e) && reloadOnce()) return undefined;
      toast.push({
        text: isOffline()
          ? "You're offline. Try again when you're back online."
          : "That didn't load. Check your connection and try again.",
        tone: 'bad',
      });
      return undefined;
    }
  };
  const onboarded = !!(userId && user?.onboardingCompletedAt);
  const midSetup = !!(userId && user && !user.onboardingCompletedAt);
  const isDemo = user?.id === DEMO_USER_ID;
  const start = async (opts: { fresh?: boolean } = {}) => {
    if (resolving) return;
    // the demo holds nothing of the student's: their own setup replaces it
    if (isDemo) {
      setBusy('Clearing the demo…');
      const engine = await withEngine(loadAccountEngine);
      if (!engine) return;
      const u = await engine.leaveDemoForOwnSetup();
      await setUserId(u.id);
      nav(onboardingPath(2), { replace: true });
      return;
    }
    // An existing user continues where they are; only a first visit creates a new local profile.
    if (onboarded) return nav('/');
    if (midSetup && user) return nav(onboardingPath(user.onboardingStep));
    // Logged out of a profile saved in this browser: say so before a second, empty one is made
    if (!opts.fresh && !account.mode && !userId && saved?.length) return setAskingNew(true);
    setAskingNew(false);
    setBusy('Creating your space…');
    const engine = await withEngine(loadAccountEngine);
    if (!engine) return;
    const u = await engine.createLocalUser();
    await setUserId(u.id);
    nav(onboardingPath(2), { replace: true });
  };
  const startLabel = isDemo
    ? 'Get started'
    : onboarded
      ? 'Open Orbit'
      : midSetup
        ? 'Continue setup'
        : 'Get started';
  // Log in is offered to everyone who is not in an account or a profile of their own (the demo is neither)
  const logInAction =
    account.mode && !account.signedIn
      ? () => startGoogleSignIn()
      : !account.mode && (!userId || isDemo)
        ? () => nav('/login')
        : undefined;
  const notices = (
    <>
      {busy && (
        // whichever button was pressed, the progress shows where the student is looking
        <div
          className="fixed bottom-6 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-50 flex items-center justify-center gap-2 rounded-full bg-ink text-white px-4 py-2.5 text-[13px] shadow-[0_8px_30px_rgba(0,0,0,0.18)]"
          role="status"
          data-testid="landing-progress"
        >
          <Spinner className="border-white/30 border-t-white" /> {busy}
        </div>
      )}
      {/* after Log out: the profile saved in this browser is the one way back; a new, empty one is a choice */}
      <Modal open={askingNew} onClose={() => setAskingNew(false)} title="You already have a profile here">
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="landing-saved-ask">
          <p>
            {saved?.[0]?.fullName || 'Your profile'} is saved in this browser, with everything in it. Log in
            to pick up where you left off, or start a new, empty profile.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="primary" onClick={() => nav('/login')} data-testid="landing-saved-login">
              Log in
            </Button>
            <Button
              onClick={() => void start({ fresh: true })}
              disabled={!!busy}
              data-testid="landing-saved-new"
            >
              Start a new profile
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
  return {
    resolving,
    busy: !!busy,
    user,
    onboarded,
    midSetup,
    isDemo,
    start,
    startLabel,
    logInAction,
    notices,
  };
}
