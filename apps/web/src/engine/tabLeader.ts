/**
 * Orbit open in several tabs: one of them does the background work, the others listen.
 *
 * Every tab used to run all of it for itself: the status poll, the live channel, the photo and logo queues, the reply
 * and notes checks. Two visible tabs asked the server twice and could both act on the same row. Now the work belongs
 * to one tab, the leader: a visible tab that holds a Web Lock. A tab asks for the lock while it is visible and gives
 * it up when it is hidden, so the tab being looked at leads, and when the leader closes or is hidden the browser hands
 * the lock to the next visible tab that asked. With every tab hidden nobody leads, as nothing ran in a hidden tab
 * before either. What the leader learns reaches the others through IndexedDB (the rows) and a BroadcastChannel (the
 * status); a tab that wants a look at the server asks the leader over the same channel.
 *
 * A browser without Web Locks or BroadcastChannel has no leader: every tab works for itself, as before.
 *
 * Not here, because a hidden tab must still do them and each is safe on its own: sending what is queued (the engine
 * claims each message in one transaction) and pushing the outbox (one tab at a time, under a lock of its own).
 */
const LOCK = 'orbit-background-tab';
const CHANNEL = 'orbit-background-tab';

type State = 'unknown' | 'leader' | 'follower';

export type TabMessage =
  /** the status the server just gave a tab, for every other tab */
  | { t: 'status'; status: unknown }
  /** a tab that does not lead wants the server looked at now */
  | { t: 'poll' }
  /** a tab that does not lead did something whose result the server works out */
  | { t: 'news' };

interface Env {
  locks: LockManager;
  doc: Document;
  channel: BroadcastChannel;
}

let env: Env | undefined | null;
let state: State = 'unknown';
let release: (() => void) | undefined;
let asking: AbortController | undefined;
let settled: Promise<void> = Promise.resolve();
const changeListeners = new Set<() => void>();
const messageListeners = new Set<(m: TabMessage) => void>();

function find(): Env | undefined {
  if (env !== undefined) return env ?? undefined;
  const locks = (typeof navigator !== 'undefined' ? navigator.locks : undefined) as LockManager | undefined;
  if (!locks?.request || typeof BroadcastChannel === 'undefined' || typeof document === 'undefined') {
    env = null;
    return undefined;
  }
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(CHANNEL);
  } catch {
    env = null;
    return undefined;
  }
  channel.onmessage = (e) => {
    const m = e.data as TabMessage | undefined;
    if (m && typeof m === 'object' && typeof m.t === 'string') for (const fn of messageListeners) fn(m);
  };
  env = { locks, doc: document, channel };
  env.doc.addEventListener('visibilitychange', seek);
  seek();
  return env;
}

function set(next: State): void {
  if (state === next) return;
  state = next;
  for (const fn of [...changeListeners]) fn();
}

/** Lead until this tab is hidden: the lock is held for as long as the returned promise is pending. */
function hold(ask: AbortController): Promise<void> {
  if (ask.signal.aborted || asking !== ask) return Promise.resolve();
  asking = undefined;
  return new Promise<void>((resolve) => {
    release = resolve;
    set('leader');
  });
}

/** Visible: ask for the lead. Hidden: give it up and stop asking. */
function seek(): void {
  const e = env;
  if (!e) return;
  if (e.doc.hidden) {
    asking?.abort();
    asking = undefined;
    release?.();
    release = undefined;
    set('follower');
    return;
  }
  if (release || asking) return;
  const ask = new AbortController();
  asking = ask;
  // free right now? Then this tab leads at once. Taken: it follows, and waits in line for when the leader goes.
  let know: () => void = () => undefined;
  settled = new Promise<void>((resolve) => {
    know = resolve;
  });
  e.locks
    .request(LOCK, { ifAvailable: true }, (lock) => {
      try {
        if (lock) return hold(ask);
        if (asking !== ask) return;
        set('follower');
        void e.locks.request(LOCK, { signal: ask.signal }, () => hold(ask)).catch(() => undefined);
      } finally {
        // the lead itself lasts until the tab is hidden: what is waited for is only knowing which this tab is
        know();
      }
    })
    .catch(() => know());
}

/** This tab does the background work now. Always true in a browser that cannot choose a leader. */
export function isLeader(): boolean {
  return !find() || state === 'leader';
}

/** Resolves with whether this tab leads, once it knows (at once where no leader is chosen). */
export async function leaderKnown(): Promise<boolean> {
  if (!find()) return true;
  await settled;
  return state === 'leader';
}

/** Whether some tab, this one or another, leads right now. */
export async function someTabLeads(): Promise<boolean> {
  const e = find();
  if (!e) return true;
  if (state === 'leader') return true;
  try {
    const q = await e.locks.query();
    return !!q.held?.some((l) => l.name === LOCK);
  } catch {
    return false;
  }
}

/** Hear when this tab starts or stops leading. Returns the call that stops listening. */
export function onLeaderChange(fn: () => void): () => void {
  find();
  changeListeners.add(fn);
  return () => {
    changeListeners.delete(fn);
  };
}

/** Say something to the other tabs of this browser. Nothing where there is no channel. */
export function tellTabs(m: TabMessage): void {
  try {
    find()?.channel.postMessage(m);
  } catch {
    // a status that cannot be copied is only not shared
  }
}

/** Hear what the other tabs say. Returns the call that stops listening. */
export function onTabMessage(fn: (m: TabMessage) => void): () => void {
  find();
  messageListeners.add(fn);
  return () => {
    messageListeners.delete(fn);
  };
}

/** Run `fn` in this tab only when no other tab is running it: a second lock by name, for work a hidden tab does too. */
export function oneTabAtATime<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (typeof navigator !== 'undefined' ? navigator.locks : undefined) as LockManager | undefined;
  if (locks?.request) return locks.request(name, fn) as Promise<T>;
  return fn();
}

/** Test hook: forget what was found, so a test can put its own locks and document in place. */
export function resetTabLeaderForTests(): void {
  if (env) {
    env.doc.removeEventListener('visibilitychange', seek);
    env.channel.close();
  }
  asking?.abort();
  release?.();
  env = undefined;
  state = 'unknown';
  release = undefined;
  asking = undefined;
  settled = Promise.resolve();
  changeListeners.clear();
  messageListeners.clear();
}
