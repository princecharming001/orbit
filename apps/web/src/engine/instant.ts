import { lateNotice } from './lateNotice';

/**
 * The one way an action in Orbit looks instant. The screen changes on the press (`apply`), the real call goes on
 * behind (`run`), and only a true failure is said: the change is put back and a plain notice tells the student, on
 * whatever page they are on by then (lateNotice).
 *
 * What `apply` changes must outlive the page: a row in the browser's database, or a `liveValue` below. State inside a
 * component is gone when the student leaves, and the undo would then have nothing to put back.
 */
export interface InstantAction<T> {
  /**
   * What the press is about ("roles:save:42"). A second press with the same key while the first is still on its way is
   * ignored, on any page; another key runs beside it.
   */
  key: string;
  /** The change on screen, made at once. Returns the way back, when there is one. */
  apply?: () => Undo | undefined | void | Promise<Undo | undefined | void>;
  /** The real call. It fails by throwing, or by answering with something `refused` finds words for. */
  run: () => Promise<T>;
  /** Why an answer that did not throw is still a no; undefined when it is a yes. */
  refused?: (answer: T) => string | undefined;
  /** After a yes: bring the screen in line with what the server says now. Its own trouble is not a failed action. */
  settle?: (answer: T) => void | Promise<void>;
  /** What did not happen, as a sentence ("Your note was not saved."). The reason follows it. */
  failed: string;
  /** The notice carries Retry: only for a call that is safe to make twice. */
  retry?: boolean;
  /** Says the failure another way than the notice (a line on the card itself). */
  onFail?: (reason: string) => void;
}

export type Undo = () => void | Promise<void>;

export type InstantResult = 'done' | 'failed' | 'ignored';

export const GENERIC_FAILURE = 'That did not work. Try again.';

/** A failure in words fit for the screen: the error's own when it is short enough to be a sentence. */
export function whyFailed(e: unknown, fallback = GENERIC_FAILURE): string {
  const m = e instanceof Error ? e.message : '';
  return m && m.length < 160 ? m : fallback;
}

/** The actions on their way right now. */
export const instantKeys = liveValue<ReadonlySet<string>>(new Set());
const running = new Set<string>();
const mark = () => instantKeys.set(new Set(running));

/** True while this action's real call is on its way. */
export function isRunning(key: string): boolean {
  return running.has(key);
}

/**
 * Do it now on screen, for real behind. Resolves when the real call has ended, so a page never awaits it before it
 * shows the change; the engine and the tests may.
 */
export async function instant<T>(a: InstantAction<T>): Promise<InstantResult> {
  if (running.has(a.key)) return 'ignored';
  running.add(a.key);
  mark();
  let undo: Undo | undefined;
  let reason: string | undefined;
  try {
    // called before the first await: a change made in memory is on screen in the same frame as the press
    const applied = a.apply?.();
    undo = (isPromise(applied) ? await applied : applied) || undefined;
    const answer = await a.run();
    reason = a.refused?.(answer);
    if (reason === undefined) {
      try {
        await a.settle?.(answer);
      } catch {
        // it went through; the next pull brings the rest
      }
      return 'done';
    }
  } catch (e) {
    reason = whyFailed(e);
  } finally {
    running.delete(a.key);
    mark();
  }
  // a way back that breaks must not hide that the action failed
  await Promise.resolve()
    .then(() => undo?.())
    .catch(() => undefined);
  if (a.onFail) a.onFail(reason);
  else
    lateNotice({
      text: `${a.failed} ${reason}`.trim(),
      tone: 'bad',
      ...(a.retry ? { action: { label: 'Retry', run: () => void instant(a) } } : {}),
    });
  return 'failed';
}

const isPromise = (x: unknown): x is Promise<Undo | undefined | void> =>
  !!x && typeof (x as { then?: unknown }).then === 'function';

/** A value kept outside the pages, so what the student changed is still changed when they come back. */
export interface LiveValue<T> {
  get: () => T;
  set: (next: T | ((was: T) => T)) => void;
  subscribe: (fn: () => void) => () => void;
}

export function liveValue<T>(initial: T): LiveValue<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      const now = typeof next === 'function' ? (next as (was: T) => T)(value) : next;
      if (Object.is(now, value)) return;
      value = now;
      for (const fn of listeners) fn();
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/** At most `n` of the tasks handed to it run at once; the rest wait their turn, in order. */
export function limiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    // a place that comes free is handed straight to the next in line, so a newcomer cannot slip in between
    if (active >= n) await new Promise<void>((go) => waiting.push(go));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** AI drafts written side by side when several are asked for at once, whichever page asks. */
export const DRAFTS_AT_ONCE = 4;

// ---- settings: the last press wins ----------------------------------------------------------------------------------

interface Saving {
  /** what the server holds, as far as this browser knows: what is shown again when the last save fails */
  saved: unknown;
  next?: LatestSave<unknown>;
}
const saving = new Map<string, Saving>();

export interface LatestSave<V> {
  /** what is being set ("friends:share:42") */
  key: string;
  value: V;
  /** what it was before the press, shown again when nothing could be saved */
  was: V;
  /** Puts a value on screen: called at once with the new one, and with the last saved one after a failure. */
  show: (v: V) => void | Promise<unknown>;
  /** The real save. Answers why it was refused, or nothing when it went through; throwing is a refusal too. */
  save: (v: V) => Promise<string | undefined>;
  failed: string;
}

/**
 * A choice that is saved as it is made, where the student may change their mind while the last save is still on its
 * way. Every press shows at once. The saves go one after another, never side by side, so an earlier one can not land
 * on top of a later one, and presses in between are skipped: only the newest is sent. Resolves true when what is on
 * screen is what was saved.
 */
export async function saveLatest<V>(a: LatestSave<V>): Promise<boolean> {
  await a.show(a.value);
  const open = saving.get(a.key);
  if (open) {
    open.next = a as LatestSave<unknown>;
    return true;
  }
  const mine: Saving = { saved: a.was };
  saving.set(a.key, mine);
  let cur = a as LatestSave<unknown>;
  for (;;) {
    let reason: string | undefined;
    try {
      reason = await cur.save(cur.value);
    } catch (e) {
      reason = whyFailed(e);
    }
    if (reason === undefined) mine.saved = cur.value;
    if (mine.next) {
      cur = mine.next;
      mine.next = undefined;
      continue;
    }
    saving.delete(a.key);
    if (reason === undefined) return true;
    const last = cur;
    const back = mine.saved;
    await Promise.resolve(last.show(back)).catch(() => undefined);
    lateNotice({
      text: `${last.failed} ${reason}`.trim(),
      tone: 'bad',
      action: { label: 'Retry', run: () => void saveLatest({ ...last, was: back }) },
    });
    return false;
  }
}
