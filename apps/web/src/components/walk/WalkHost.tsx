/**
 * Opens the guided walkthrough over the student's own page: once by itself after setup, and again whenever they ask
 * (the account menu, search, Get started). It is a frame of Orbit's own with a made-up student in it (walkFrame.ts), so
 * the page underneath, who is signed in and what is still coming in all stay as they are.
 *
 * Finished or put away is remembered per student in this browser (kv `tour:<userId>`, the same mark the tour before it
 * left), so it never comes back by itself.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { db } from '../../db/schema';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { useFeature } from '../../engine/features';
import { isCovering, nearlyDone, onNearlyDone } from '../../state/firstLoad';
import { useSession } from '../../state/session';
import { useToast } from '../../ui';
import { type WalkSays, walkDbName, walkDbNumber, walkFrameName } from '../../walkFrame';
import { walkSeenKey } from '../firstSteps';
import { askGoals } from '../mascot/openMascot';
import { heldBack } from '../tour/automated';
import { onStartTour } from '../tour/startTour';
import './walk-host.css';

const seenKey = walkSeenKey;
/** how long it may take to open before there is a way out of waiting for it */
const SLOW_MS = 8000;
/** how long one nobody asked for may take, out of sight */
const GIVE_UP_MS = 90_000;

const DAY = 86_400_000;
const drop = (name: string) => {
  try {
    indexedDB.deleteDatabase(name);
  } catch {
    // a browser that refuses this keeps a made-up student nobody sees
  }
};
/** One left behind by a tab that was closed in the middle. A day old, so never one another tab is playing. */
async function clearOld(): Promise<void> {
  const all = await indexedDB.databases?.().catch(() => []);
  for (const { name } of all ?? []) {
    const n = walkDbNumber(name);
    if (name && n && Date.now() - n > DAY) drop(name);
  }
}

/** Whether this student has already been through it or put it away. */
export async function walkSeen(userId: string): Promise<boolean> {
  return !!(await db.kv.get(seenKey(userId)).catch(() => undefined));
}

/** Nothing is open over the page and nothing is being written: it may come up by itself. */
function free(): boolean {
  if (document.hidden || isCovering() || document.querySelector('[role="dialog"]')) return false;
  const on = document.activeElement as HTMLInputElement | null;
  return !(on?.matches('input, textarea') && on.value) && !(on?.isContentEditable && on.textContent);
}

/** `quiet`: opened by itself, so it is built out of sight and comes up when it is ready to be used. */
type Up = { n: number; is: 'asked' | 'quiet' | 'open' | 'leaving'; ready: boolean };

export function WalkHost() {
  const { user } = useSession();
  const stays = useFeature('mascot', user?.id);
  const [up, setUp] = useState<Up>();
  const now = useRef(up);
  now.current = up;
  const [slow, setSlow] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const before = useRef<Element | null>(null);
  const userId = user?.id;
  const toast = useToast();
  /** it did not come up by itself once: not tried again until the page is opened anew */
  const gaveUp = useRef(false);
  const shown = up && up.is !== 'quiet';

  useEffect(
    () =>
      onStartTour(() =>
        setUp((was) =>
          was && was.is !== 'leaving'
            ? { ...was, is: was.is === 'quiet' ? 'asked' : was.is }
            : { n: Date.now(), is: 'asked', ready: false },
        ),
      ),
    [],
  );

  // someone else's page now, or nobody's
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when who is signed in changes
  useEffect(() => () => setUp(undefined), [userId]);

  // the first time: once setup is done and the page has settled, and never over another card (the morning summary)
  const setUpDone = !!user?.onboardingCompletedAt;
  const open = !!up;
  useEffect(() => {
    if (!userId || !setUpDone || userId === DEMO_USER_ID || open || gaveUp.current || heldBack()) return;
    let stop = false;
    const check = async () => {
      // the first load's cover is about to lift: it is put together behind it, and opens once the cover is gone
      if (stop || !(nearlyDone() || free())) return;
      const seen = await walkSeen(userId);
      if (stop) return;
      stop = true;
      if (!seen) setUp({ n: Date.now(), is: 'quiet', ready: false });
    };
    const first = setTimeout(() => void check(), 1800);
    const again = setInterval(() => void check(), 4000);
    const offNear = onNearlyDone(() => void check());
    return () => {
      stop = true;
      offNear();
      clearTimeout(first);
      clearInterval(again);
    };
  }, [userId, setUpDone, open]);

  const leave = useCallback(
    (how: 'done' | 'skipped') => {
      setUp((was) => was && { ...was, is: 'leaving' });
      if (userId)
        void db.kv
          .put({ key: seenKey(userId), value: { how, at: new Date().toISOString() } })
          .catch(() => undefined);
      // done or put away, Orbi asks its few questions once the page is theirs again: nothing else opens by itself
      // before them (firstSteps.ts)
      setTimeout(askGoals, 900);
    },
    [userId],
  );

  // it could not be put together: the student has their page back, and is told if they had asked for it
  const fail = useCallback(() => {
    gaveUp.current = true;
    if (now.current?.is === 'quiet') return setUp(undefined);
    setUp((was) => was && { ...was, is: 'leaving' });
    toast.push({ text: "The walkthrough didn't open. Try again in a moment.", tone: 'bad' });
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    const hear = (e: MessageEvent<Partial<WalkSays> | null>) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow) return;
      const says = e.data?.orbitWalk;
      if (says === 'ready') setUp((was) => was && { ...was, ready: true });
      else if (says === 'done' || says === 'skipped') leave(says);
      else if (says === 'failed') fail();
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [open, leave, fail]);

  // built out of sight: it comes up when it is ready and the student is not in the middle of something
  const waiting = up?.is === 'quiet' && up.ready;
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const come = async () => {
      if (stop || !free()) return;
      // it may have been seen in another tab since
      const seen = !!userId && (await walkSeen(userId));
      if (stop) return;
      setUp((was) => (was?.is === 'quiet' ? (seen ? undefined : { ...was, is: 'open' }) : was));
    };
    void come();
    const again = setInterval(() => void come(), nearlyDone() ? 150 : 1000);
    return () => {
      stop = true;
      clearInterval(again);
    };
  }, [waiting, userId]);

  // built out of sight and never done: not left running
  const stuck = up?.is === 'quiet' && !up.ready;
  useEffect(() => {
    if (!stuck) return;
    const late = setTimeout(fail, GIVE_UP_MS);
    return () => clearTimeout(late);
  }, [stuck, fail]);

  // asked for and slow to come: a way out of waiting
  const opening = up?.is === 'asked' && !up.ready;
  useEffect(() => {
    if (!opening) return setSlow(false);
    const late = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(late);
  }, [opening]);

  // the page underneath is out of reach while it is up, for the keyboard and a screen reader too
  const over = !!shown && up.is !== 'leaving';
  useEffect(() => {
    if (!over) return;
    before.current = document.activeElement;
    const page = document.getElementById('root');
    page?.toggleAttribute('inert', true);
    return () => {
      page?.toggleAttribute('inert', false);
      if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true });
    };
  }, [over]);
  const ready = !!up?.ready;
  useEffect(() => {
    if (over && ready) frame.current?.focus();
  }, [over, ready]);

  const leaving = up?.is === 'leaving';
  useEffect(() => {
    if (!leaving) return;
    const gone = setTimeout(() => setUp(undefined), 260);
    return () => clearTimeout(gone);
  }, [leaving]);

  // the made-up student goes with the frame, once it has let go of them
  const n = up?.n;
  useEffect(() => {
    if (!n) return;
    void clearOld();
    return () => void setTimeout(() => drop(walkDbName(n)), 500);
  }, [n]);

  if (!up) return null;
  return createPortal(
    <div
      className="walk-host"
      data-testid="walk-host"
      data-is={up.is}
      data-ready={up.ready || undefined}
      // what else opens by itself (the week's review, the rating ask) waits while a dialog is up
      {...(shown
        ? { role: 'dialog', 'aria-modal': true, 'aria-label': 'A walk through Orbit' }
        : { 'aria-hidden': true })}
      inert={!shown}
    >
      <iframe
        key={up.n}
        ref={frame}
        name={walkFrameName(up.n, stays)}
        src={import.meta.env.BASE_URL}
        title="A walk through Orbit"
        data-testid="walk-frame"
      />
      {slow && opening && (
        <button type="button" onClick={() => leave('skipped')} data-testid="walk-host-skip">
          Not now
        </button>
      )}
    </div>,
    document.body,
  );
}
