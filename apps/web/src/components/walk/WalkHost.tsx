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
import { db, WALK_DB } from '../../db/schema';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { useFeature } from '../../engine/features';
import { useSession } from '../../state/session';
import { WALK_FRAME, WALK_FRAME_STAYS, type WalkSays } from '../../walkFrame';
import { heldBack } from '../tour/automated';
import { onStartTour } from '../tour/startTour';
import './walk-host.css';

const seenKey = (userId: string) => `tour:${userId}`;
/** how long it may take to open before there is a way out of waiting for it */
const SLOW_MS = 8000;

/** Whether this student has already been through it or put it away. */
export async function walkSeen(userId: string): Promise<boolean> {
  return !!(await db.kv.get(seenKey(userId)).catch(() => undefined));
}

/** Nothing is open over the page and nothing is being written: it may come up by itself. */
function free(): boolean {
  if (document.hidden || document.querySelector('[role="dialog"]')) return false;
  const on = document.activeElement as HTMLInputElement | null;
  return !(on?.matches('input, textarea') && on.value) && !(on?.isContentEditable && on.textContent);
}

/** `quiet`: opened by itself, so it is built out of sight and comes up when it is ready to be used. */
type Up = { is: 'asked' | 'quiet' | 'open' | 'leaving'; ready: boolean };

export function WalkHost() {
  const { user } = useSession();
  const stays = useFeature('mascot', user?.id);
  const [up, setUp] = useState<Up>();
  const [slow, setSlow] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const before = useRef<Element | null>(null);
  const userId = user?.id;
  const shown = up && up.is !== 'quiet';

  useEffect(() => onStartTour(() => setUp((was) => ({ is: 'asked', ready: !!was?.ready }))), []);

  // the first time: once setup is done and the page has settled, and never over another card (the morning summary)
  const setUpDone = !!user?.onboardingCompletedAt;
  const open = !!up;
  useEffect(() => {
    if (!userId || !setUpDone || userId === DEMO_USER_ID || open || heldBack()) return;
    let stop = false;
    const check = async () => {
      if (stop || !free()) return;
      const seen = await walkSeen(userId);
      if (stop) return;
      stop = true;
      if (!seen) setUp({ is: 'quiet', ready: false });
    };
    const first = setTimeout(() => void check(), 1800);
    const again = setInterval(() => void check(), 4000);
    return () => {
      stop = true;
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
    },
    [userId],
  );

  useEffect(() => {
    if (!open) return;
    const hear = (e: MessageEvent<Partial<WalkSays> | null>) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow) return;
      const says = e.data?.orbitWalk;
      if (says === 'ready') setUp((was) => was && { ...was, ready: true });
      else if (says === 'done' || says === 'skipped') leave(says);
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [open, leave]);

  // built out of sight: it comes up when it is ready and the student is not in the middle of something
  const waiting = up?.is === 'quiet' && up.ready;
  useEffect(() => {
    if (!waiting) return;
    const come = () => free() && setUp((was) => was && { ...was, is: 'open' });
    come();
    const again = setInterval(come, 1000);
    return () => clearInterval(again);
  }, [waiting]);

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
    const gone = setTimeout(() => {
      setUp(undefined);
      // the made-up student goes with it, once the frame has let go of them
      setTimeout(() => {
        try {
          indexedDB.deleteDatabase(WALK_DB);
        } catch {}
      }, 500);
    }, 260);
    return () => clearTimeout(gone);
  }, [leaving]);

  if (!up) return null;
  return createPortal(
    <div
      className="walk-host"
      data-testid="walk-host"
      data-is={up.is}
      data-ready={up.ready || undefined}
      aria-hidden={!shown || undefined}
      inert={!shown}
    >
      <iframe
        ref={frame}
        name={stays ? WALK_FRAME_STAYS : WALK_FRAME}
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
