/**
 * How fast Orbit answers, measured in the student's own browser as they use it (docs/plan/47-speed.md): each press to
 * the next picture on screen, each page change, each time the screen froze and what did it, each opening, and each
 * call to a server.
 *
 * Only times and counts are kept: how many, how many were quick, and a rough spread (`STEPS`). Never a name, an
 * address of a person, a search or a word of a message; a page is written down by its kind ("person"), a server call
 * by its route. The numbers stay in this browser (localStorage, two weeks) and go nowhere.
 *
 * The browser does the measuring (PerformanceObserver), so this costs a press next to nothing. The numbers are written
 * when the browser is idle or the tab is hidden, never while something is being drawn.
 */
import { idle } from './afterOpen';
import { onPageChange } from './pageChange';

/** The upper end of each step, in milliseconds; a time past the last one goes in one more. */
export const STEPS = [16, 25, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2500, 4000, 7000, 15000];
const QUICK_MS = 100;
const KEEP_DAYS = 14;
const MAX_NAMES = 60;
const STORE = 'orbit.speed';
const WRITE_EVERY_MS = 20_000;
/** a page still not drawn after this long is written down as this long */
const PAGE_MAX_MS = 15_000;

/** One journey on one day: how many, how many under 100 ms, the slowest, and how many fell in each step. */
export type Tally = { n: number; quick: number; max: number; steps: number[] };
export type Day = Record<string, Tally>;
type Store = Record<string, Day>;

/** What was measured since the last write. */
let fresh: Day = {};
let queued = false;

function add(day: Day, name: string, ms: number, times = 1): void {
  if (!Number.isFinite(ms) || ms < 0 || times < 1) return;
  if (!day[name] && Object.keys(day).length >= MAX_NAMES) return;
  const t = (day[name] ??= { n: 0, quick: 0, max: 0, steps: [] });
  t.n += times;
  if (ms < QUICK_MS) t.quick += times;
  t.max = Math.max(t.max, Math.round(ms));
  const at = STEPS.findIndex((s) => ms <= s);
  const step = at < 0 ? STEPS.length : at;
  while (t.steps.length <= step) t.steps.push(0);
  t.steps[step]! += times;
}

function join(into: Day, from: Day): void {
  for (const [name, t] of Object.entries(from)) {
    if (!into[name] && Object.keys(into).length >= MAX_NAMES) continue;
    const have = (into[name] ??= { n: 0, quick: 0, max: 0, steps: [] });
    have.n += t.n;
    have.quick += t.quick;
    have.max = Math.max(have.max, t.max);
    t.steps.forEach((c, i) => {
      have.steps[i] = (have.steps[i] ?? 0) + c;
    });
    for (let i = 0; i < have.steps.length; i++) have.steps[i] ??= 0;
  }
}

/** The time that `share` of them were at or under, read off the steps: a round number, not an exact one. */
export function within(t: Tally, share: number): number {
  const wanted = Math.ceil(t.n * share);
  let seen = 0;
  for (let i = 0; i < t.steps.length; i++) {
    seen += t.steps[i] ?? 0;
    if (seen >= wanted) return Math.min(STEPS[i] ?? t.max, t.max);
  }
  return t.max;
}

const dayOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function read(): Store {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Store;
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};
  }
}

/** Write down one time, by the name of its journey. */
export function measured(name: string, ms: number): void {
  add(fresh, name, ms);
  if (queued) return;
  queued = true;
  setTimeout(() => idle(writeSpeed), WRITE_EVERY_MS);
}

/** Add what was measured to what is kept: read again first, since another tab writes here too. */
export function writeSpeed(now = new Date()): void {
  queued = false;
  countQuickPresses();
  if (!Object.keys(fresh).length) return;
  const mine = fresh;
  fresh = {};
  try {
    const store = read();
    join((store[dayOf(now)] ??= {}), mine);
    for (const old of Object.keys(store).sort().slice(0, -KEEP_DAYS)) delete store[old];
    localStorage.setItem(STORE, JSON.stringify(store));
  } catch {
    // no room, or storage is switched off: these numbers are let go
  }
}

/** The journeys of the last `days` days together, today's included, slowest kinds of use first. */
export function speedNumbers(days = 7, now = new Date()): Day {
  writeSpeed(now);
  const from = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1));
  const all: Day = {};
  for (const [day, tallies] of Object.entries(read())) if (day >= from) join(all, tallies);
  return all;
}

/** A page by its kind, never by who or what is on it. */
export function pageKind(path: string): string {
  const [, first = '', id] = path.split('/');
  if (!first) return 'home';
  if (first === 'people') return id ? 'person' : 'people';
  if (first === 'companies') return 'company';
  return /^(inbox|chats|map|discover|friends|roles|comments|settings|notes|send|onboarding|login|welcome)$/.test(
    first,
  )
    ? first
    : 'other';
}

/** A server call by its route, without anything that could name someone; undefined for what is not a call. */
export function callName(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (typeof location !== 'undefined' && u.origin === location.origin) return undefined;
  if (!u.pathname.includes('/functions/v1/')) return `call ${u.hostname}`;
  const parts = u.pathname.split('/functions/v1/')[1]!.split('/').filter(Boolean);
  // two words of the route at most, and only words: an id or a code is left off
  const words = parts.slice(1, 3).filter((p) => /^[a-z][a-z-]{1,24}$/.test(p));
  return `call ${parts[0]?.replace(/^orbit-/, '') ?? 'server'}${words.length ? ` ${words.join('/')}` : ''}`;
}

type EventTiming = PerformanceEntry & { interactionId?: number };
type LongFrame = PerformanceEntry & {
  scripts?: { duration: number; invokerType?: string; sourceURL?: string }[];
};

/** Which of the app's files kept the screen, and on what: "Discover, event-listener". */
function culprit(e: LongFrame): string {
  const worst = [...(e.scripts ?? [])].sort((a, b) => b.duration - a.duration)[0];
  if (!worst) return 'freeze drawing';
  const file = /([^/]+?)(-[\w-]{8})?\.(?:js|tsx?)(?:\?|$)/.exec(worst.sourceURL ?? '')?.[1];
  return `freeze ${file ?? 'other'}${worst.invokerType ? `, ${worst.invokerType}` : ''}`;
}

function observe(type: string, each: (e: PerformanceEntry) => void, more: object = {}): boolean {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes(type))
    return false;
  try {
    new PerformanceObserver((list) => list.getEntries().forEach(each)).observe({
      type,
      buffered: true,
      ...more,
    } as PerformanceObserverInit);
    return true;
  } catch {
    return false;
  }
}

// ---- presses ---------------------------------------------------------------------------------------------------------

/** the last press, for the page change that follows it */
let pressedAt = 0;
/** presses heard since the last write, and the ones the browser timed (it reports only those over 16 ms) */
let heard = 0;
const timed = new Map<number, number>();

/** What the browser did not report was drawn within a frame. */
function countQuickPresses(): void {
  for (const ms of timed.values()) add(fresh, 'press', ms);
  if (heard > timed.size) add(fresh, 'press', STEPS[0]!, heard - timed.size);
  heard = 0;
  timed.clear();
}

function watchPresses(): void {
  const reported = observe(
    'event',
    (e) => {
      const { interactionId, duration } = e as EventTiming;
      if (interactionId) timed.set(interactionId, Math.max(duration, timed.get(interactionId) ?? 0));
    },
    { durationThreshold: 16 },
  );
  const on = (e: Event) => {
    if (e instanceof KeyboardEvent && e.repeat) return;
    pressedAt = e.timeStamp;
    if (reported) {
      heard++;
      return;
    }
    // a browser without event timing: from the press to just after the next picture
    requestAnimationFrame(() => {
      const c = new MessageChannel();
      c.port1.onmessage = () => {
        measured('press', performance.now() - e.timeStamp);
        c.port1.close();
      };
      c.port2.postMessage(0);
    });
  };
  addEventListener('click', on, { capture: true, passive: true });
  addEventListener('keydown', on, { capture: true, passive: true });
}

// ---- pages -----------------------------------------------------------------------------------------------------------

/** From the press (or the move, when there was none) to the page itself, past its grey outline. */
function timePage(path: string): void {
  const now = performance.now();
  const from = pressedAt && now - pressedAt < 1000 ? pressedAt : now;
  const name = `page ${pageKind(path)}`;
  const look = () => {
    const ms = performance.now() - from;
    if (document.hidden) return;
    if (ms < PAGE_MAX_MS && document.querySelector('[data-testid="page-loading"]'))
      return void requestAnimationFrame(look);
    measured(name, ms);
  };
  requestAnimationFrame(() => requestAnimationFrame(look));
}

let started = false;

/** Start measuring. Called once, after the first page is up; the browser hands over what happened before. */
export function startSpeed(): void {
  if (started) return;
  started = true;
  watchPresses();
  onPageChange(timePage);
  observe('mark', (e) => {
    if (e.name.startsWith('orbit:')) measured(`open, ${e.name.slice('orbit:'.length)}`, e.startTime);
  });
  if (!observe('long-animation-frame', (e) => measured(culprit(e as LongFrame), e.duration)))
    observe('longtask', (e) => measured('freeze', e.duration));
  observe('resource', (e) => {
    const { initiatorType } = e as PerformanceResourceTiming;
    if (initiatorType !== 'fetch' && initiatorType !== 'xmlhttprequest') return;
    const name = callName(e.name);
    if (name) measured(name, e.duration);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) writeSpeed();
  });
}

/** Test hook. */
export function resetSpeedForTests(): void {
  fresh = {};
  queued = false;
  heard = 0;
  timed.clear();
}
