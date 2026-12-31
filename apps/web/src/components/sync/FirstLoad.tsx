/**
 * The first load: a new student's Orbit is covered until everything they connected is in. A dot for every person, the
 * minutes left in the middle, what LinkedIn and Gmail have brought under it, and Orbi in the corner saying how they
 * will hear it is done. When it is, the cover lifts and Orbit is there.
 *
 * It never locks anyone out: a source that needs signing in to again says so with the way to do it, a wait that is
 * long (state/firstLoad.ts `mayGoIn`) comes with a way in, and with no answer from the server it steps aside.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { db } from '../../db/schema';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { connectLinkedInLive, linkedInProgress } from '../../engine/linkedinLive';
import { pullNow, refreshSyncStatus, subscribeSyncStatus, syncStatusNow } from '../../engine/serverSync';
import { callApi, isAccountMode, type SyncStatus } from '../../integrations/orbitApi';
import { everyWhileVisible } from '../../lib/visibleClock';
import {
  firstLoadDue,
  keepMark,
  mayGoIn,
  minutesLeft,
  nextMark,
  orbiLine,
  readMark,
  setCovering,
  setNearlyDone,
  waitingOn,
} from '../../state/firstLoad';
import { kickReadiness, refreshReadiness, useReadiness, watchReadiness } from '../../state/readiness';
import { useSession } from '../../state/session';
import { walkSeenKey } from '../firstSteps';
import { GmailIcon, LinkedInIcon } from '../landing/AppIcons';
import { Body } from '../mascot/Body';
import type { Mood } from '../mascot/Face';
import { heldBack as walkHeldBack } from '../tour/automated';
import { drawPeople } from './peopleDots';
import './first-load.css';

/** the import is asked after this often while someone is watching it */
const ASK_MS = 15_000;
/** the minutes are looked at again this often */
const TICK_MS = 5_000;
/** no answer about the import after this long: the page is theirs */
const NO_ANSWER_MS = 8_000;
/** what the server has is brought into this browser before the cover lifts, for up to this long */
const LAST_PULL_MS = 15_000;
/** "Orbit is ready" is left up this long, then the cover fades */
const READY_MS = 1700;
const FADE_MS = 900;
/** the walkthrough opens as the cover lifts: the cover waits for it to be put together, for up to this long */
const WALK_MS = 8000;

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Until Orbi's walkthrough is ready to open behind the cover; at once when it is not coming. */
async function walkReady(userId: string): Promise<void> {
  if (walkHeldBack() || (await db.kv.get(walkSeenKey(userId)).catch(() => undefined))) return;
  const end = Date.now() + WALK_MS;
  while (Date.now() < end && !document.querySelector('.walk-host[data-ready]')) await wait(150);
}

/** In a browser driven by tests it comes up only when the test asks, like everything else that opens by itself. */
const heldBack = () =>
  (globalThis as { __ORBIT_FIRST_LOAD__?: unknown }).__ORBIT_FIRST_LOAD__ !== 'on' &&
  (navigator.webdriver || import.meta.env.MODE === 'test');

export function FirstLoad() {
  const { user } = useSession();
  // looked at when the app opens and when who is signed in changes, not on every draw
  const [over, setOver] = useState<string>();
  if (!user || user.id === DEMO_USER_ID || !isAccountMode() || over === user.id) return null;
  if (heldBack() || !firstLoadDue(user)) return null;
  return <Cover key={user.id} userId={user.id} onOver={() => setOver(user.id)} />;
}

function Cover({ userId, onOver }: { userId: string; onOver: () => void }) {
  const { user } = useSession();
  const nav = useNavigate();
  const { pathname } = useLocation();
  const view = useReadiness();
  const began = useRef(!!readMark(userId));
  const [mark, setMark] = useState(() => readMark(userId) ?? { at: Date.now() });
  const [sync, setSync] = useState<SyncStatus | undefined>(syncStatusNow);
  const [phase, setPhase] = useState<'wait' | 'ready' | 'leaving'>('wait');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [, tick] = useState(0);

  useEffect(() => watchReadiness(), []);
  useEffect(() => subscribeSyncStatus(setSync), []);
  // where the import stands, and how many people and emails are in
  useEffect(
    () =>
      everyWhileVisible(() => {
        void refreshReadiness().catch(() => undefined);
        void refreshSyncStatus().catch(() => undefined);
      }, ASK_MS),
    [],
  );
  useEffect(() => everyWhileVisible(() => tick((n) => n + 1), TICK_MS), []);

  const here = useLiveQuery(() => db.people.where('userId').equals(userId).count(), [userId]) ?? 0;
  const people = Math.max(here, sync?.counts.people ?? 0);
  const talked = sync?.counts.threads ?? 0;
  const google = sync?.integrations.filter((i) => i.provider === 'google') ?? [];
  const mostMail = useRef(0);
  mostMail.current = Math.max(
    mostMail.current,
    google.reduce((n, g) => n + (g.backfill?.done ?? 0), 0),
  );

  // a sign-in started and never finished is nobody on their way, unless it is going on right now
  const signingIn = ['signin', 'finishing'].includes(linkedInProgress()?.phase ?? '');
  const neverConnected =
    !signingIn && sync?.integrations.find((i) => i.provider === 'linkedin')?.status === 'connecting';
  const r = view && waitingOn(view.readiness, neverConnected);
  const state = r?.state;

  const finish = useCallback(
    (done: 'ready' | 'left') => {
      keepMark(userId, { ...(readMark(userId) ?? { at: Date.now() }), done });
    },
    [userId],
  );
  const goIn = () => {
    finish('left');
    setPhase('leaving');
  };

  // where it stands, looked at again on every answer and every few seconds
  const now = Date.now();
  const next = r && state !== 'ready' && state !== 'nothing' ? nextMark(mark, r, people, now) : mark;
  const latest = useRef(next);
  latest.current = next;
  useEffect(() => {
    if (!r || phase !== 'wait') return;
    // nothing connected: nothing to wait for
    if (state === 'nothing') {
      finish('left');
      onOver();
      return;
    }
    if (state !== 'ready') {
      began.current = true;
      setMark(latest.current);
      keepMark(userId, latest.current);
      return;
    }
    // all in before this browser ever waited (another device did): straight to the page
    if (!began.current) {
      finish('ready');
      onOver();
      return;
    }
    let live = true;
    // what the server has comes into this browser first, so the page under the cover is whole when it lifts
    void Promise.race([pullNow(userId).catch(() => undefined), wait(LAST_PULL_MS)]).then(() => {
      if (!live) return;
      finish('ready');
      setPhase('ready');
    });
    return () => {
      live = false;
    };
  }, [r === undefined, state, view, phase, userId, finish, onOver]);

  useEffect(() => {
    if (phase === 'wait') return;
    let live = true;
    void (phase === 'ready' ? Promise.all([wait(READY_MS), walkReady(userId)]) : wait(FADE_MS)).then(() => {
      if (live) phase === 'ready' ? setPhase('leaving') : onOver();
    });
    return () => {
      live = false;
    };
  }, [phase, onOver, userId]);

  // the server cannot say: the page is theirs for now, and the cover is back on the next opening if there is still a wait
  const answered = !!r;
  useEffect(() => {
    if (answered) return;
    const t = setTimeout(onOver, NO_ANSWER_MS);
    return () => clearTimeout(t);
  }, [answered, onOver]);

  // signing in again happens in Settings: the cover is out of the way there and back after
  const away = pathname.startsWith('/settings');
  const wasAway = useRef(away);
  useEffect(() => {
    if (wasAway.current && !away) void kickReadiness().catch(() => undefined);
    wasAway.current = away;
  }, [away]);

  // before the first answer it shows only to someone who was already waiting
  const up = !away && (answered ? state !== 'nothing' : began.current);
  const covering = up && phase !== 'leaving';
  useEffect(() => {
    if (!covering) return;
    const page = document.getElementById('root');
    page?.toggleAttribute('inert', true);
    setCovering(true);
    return () => {
      page?.toggleAttribute('inert', false);
      setCovering(false);
    };
  }, [covering]);

  const almost =
    covering && !!r && (state === 'ready' || (state !== 'problem' && minutesLeft(next, now) <= 1));
  useEffect(() => {
    if (almost) setNearlyDone(true);
  }, [almost]);
  useEffect(() => () => setNearlyDone(false), []);

  const canvas = useRef<HTMLCanvasElement>(null);
  const dots = useRef({ people, talked });
  dots.current = { people, talked };
  useEffect(() => {
    if (!up || !canvas.current) return;
    return drawPeople(canvas.current, () => dots.current, reduced());
  }, [up]);

  if (!up) return null;

  const broken =
    state === 'problem' && phase === 'wait' ? r?.steps.find((s) => s.state === 'problem') : undefined;
  const linkedinBroken = !!broken?.key.startsWith('linkedin');
  const fix = async () => {
    if (!broken || !user) return;
    setProblem(undefined);
    if (!linkedinBroken && !broken.retry) return nav('/settings/integrations');
    setBusy(true);
    try {
      if (linkedinBroken) {
        const done = await connectLinkedInLive(user);
        if (!done.ok) setProblem(done.message);
      } else {
        const done = await callApi('/google/sync', { mode: 'backfill' });
        if (!done.ok) setProblem('That did not go through. Try again in a minute.');
      }
    } catch {
      setProblem('That did not go through. Try again in a minute.');
    } finally {
      await kickReadiness().catch(() => undefined);
      setBusy(false);
    }
  };

  const min = minutesLeft(next, now);
  const ready = phase !== 'wait' && state === 'ready';
  const sources = r?.steps ?? [];
  const has = (source: string) => sources.some((s) => s.key.startsWith(source));
  const mood: Mood = ready ? 'excited' : broken ? 'ask' : 'cheerful';
  return createPortal(
    <div
      className="first-load"
      // gone as far as anything that opens by itself is concerned, the moment it starts to lift
      {...(covering ? { role: 'dialog', 'aria-modal': true, 'aria-label': 'Orbit is loading' } : {})}
      data-testid="first-load"
      data-phase={phase}
      data-state={state}
    >
      <div className="fl-middle">
        <div className="fl-dots">
          <canvas ref={canvas} aria-hidden data-people={people} />
          <div className="fl-words" role="status">
            {broken ? (
              <>
                <span className="fl-icon">{linkedinBroken ? <LinkedInIcon /> : <GmailIcon />}</span>
                <p className="fl-say">
                  {broken.retry
                    ? 'Gmail stopped partway'
                    : `${linkedinBroken ? 'LinkedIn' : 'Gmail'} needs you to sign in`}
                </p>
              </>
            ) : ready ? (
              <p className="fl-min">
                <small>Orbit is</small>ready
              </p>
            ) : (
              <p className="fl-min" data-testid="first-load-min">
                {min} min
              </p>
            )}
          </div>
        </div>
        {broken ? (
          <button
            type="button"
            className="fl-do"
            disabled={busy}
            onClick={() => void fix()}
            data-testid="first-load-fix"
          >
            {broken.retry ? 'Try again' : `Sign in to ${linkedinBroken ? 'LinkedIn' : 'Gmail'}`}
          </button>
        ) : (
          <div className="fl-counts">
            {has('linkedin') && (
              <span>
                <LinkedInIcon />
                {count(people, 'person', 'people')}
              </span>
            )}
            {has('email') && (
              <span>
                <GmailIcon />
                {count(mostMail.current, 'email', 'emails')}
              </span>
            )}
          </div>
        )}
        {problem && (
          <p className="fl-problem" role="alert">
            {problem}
          </p>
        )}
        {phase === 'wait' && r && mayGoIn(next, r, people, now) && (
          <button type="button" className="fl-do" data-quiet onClick={goIn} data-testid="first-load-in">
            Open Orbit now
          </button>
        )}
      </div>
      <div className="fl-orbi">
        {phase === 'wait' && answered && !broken && (
          <p className="mascot-glass mascot-say" data-side="left" data-testid="first-load-orbi">
            <span className="words">{orbiLine(view?.notify)}</span>
          </p>
        )}
        <Body ref={null} mood={mood} id="first-load-bot" />
      </div>
    </div>,
    document.body,
  );
}
