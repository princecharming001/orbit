/**
 * Whether this browser can reach the network, for the whole app.
 *
 * Two signals. The browser's own (`navigator.onLine` and its `online` / `offline` events) is the main one: when it
 * says offline there is no connection at all. It can also say online on wifi that goes nowhere, so the API client
 * reports its network failures here; after a few in a row Orbit checks whether its own site still answers, and only
 * when that fails too does it count as offline (a server that is down is not the student's connection). While it
 * counts as offline for that reason the site is checked again every few seconds, and any request that gets through
 * ends it.
 */
import { useSyncExternalStore } from 'react';
import { isKept } from '../keepFiles';

const FAILURES_BEFORE_CHECK = 2;
const RECHECK_MS = 8_000;
const PROBE_TIMEOUT_MS = 5_000;
/** between two looks at whether the network carries something yet, just after the connection came back */
const SETTLE_MS = 300;

const browserSays = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);

let browserOnline = browserSays();
/** offline by evidence: requests fail and Orbit's own site does not answer either */
let unreachable = false;
let failures = 0;
let probing: Promise<void> | undefined;
let recheck: ReturnType<typeof setTimeout> | undefined;
let watching = false;
/** when the connection last came back (the browser said so, or Orbit's own site answered again) */
let backAt = 0;
/** waiting for the network to carry something after it came back; every download in that time waits for the same one */
let settling: Promise<void> | undefined;
let probe: () => Promise<boolean> = defaultProbe;
const listeners = new Set<() => void>();

function set(next: { browserOnline?: boolean; unreachable?: boolean }): void {
  const before = isOnline();
  if (next.browserOnline !== undefined) browserOnline = next.browserOnline;
  if (next.unreachable !== undefined) unreachable = next.unreachable;
  if (isOnline() !== before) {
    if (!before) {
      backAt = Date.now();
      settling = undefined;
    }
    for (const l of [...listeners]) l();
  }
}

/** Orbit's own site, asked for a tiny file past every cache: an answer of any kind means there is a connection. */
async function defaultProbe(): Promise<boolean> {
  if (typeof fetch === 'undefined' || typeof location === 'undefined') return true;
  // unit tests have no site to ask; the ones about this pass their own check (resetOnlineForTests)
  if (import.meta.env.MODE === 'test') return true;
  try {
    const base = (import.meta.env.BASE_URL as string | undefined) ?? '/';
    await fetch(`${base}favicon.svg?online=${Date.now()}`, {
      method: 'HEAD',
      cache: 'no-store',
      signal:
        typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
          ? AbortSignal.timeout(PROBE_TIMEOUT_MS)
          : undefined,
    });
    return true;
  } catch {
    return false;
  }
}

function stopRecheck(): void {
  if (recheck) clearTimeout(recheck);
  recheck = undefined;
}

function check(): Promise<void> {
  probing ??= probe()
    .catch(() => false)
    .then((reached) => {
      probing = undefined;
      stopRecheck();
      if (!watching) return;
      if (reached) {
        failures = 0;
        set({ unreachable: false });
        return;
      }
      set({ unreachable: true });
      // look again soon, for as long as it stays this way
      recheck = setTimeout(() => void check(), RECHECK_MS);
    });
  return probing;
}

function onBrowserOnline(): void {
  failures = 0;
  stopRecheck();
  set({ browserOnline: true, unreachable: false });
}

function onBrowserOffline(): void {
  set({ browserOnline: false });
}

/** Listen to the browser. Safe to call more than once; the hook and the sync loop both do. */
export function watchOnline(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  browserOnline = browserSays();
  window.addEventListener('online', onBrowserOnline);
  window.addEventListener('offline', onBrowserOffline);
}

export function isOnline(): boolean {
  return browserOnline && !unreachable;
}

/**
 * The connection came back a moment ago. The browser says "online" before the network carries anything, so a file
 * asked for in these first seconds can fail once and work on the next try: that is the network settling, not a
 * deploy that replaced the file.
 */
export function justReconnected(withinMs = 10_000): boolean {
  return backAt > 0 && Date.now() - backAt < withinMs;
}

/**
 * No connection right now, read at this moment rather than from the last event: the browser says it is offline, or
 * Orbit's own site stopped answering. For decisions made once (load a page's code now, reload now); the screen reads
 * `useOnline`.
 */
export function isOffline(): boolean {
  return !browserSays() || unreachable;
}

/** Calls `fn` once there is a connection again, at once when there is one now. Returns a cancel. */
export function onceOnline(fn: () => void): () => void {
  if (typeof window === 'undefined' || !isOffline()) {
    fn();
    return () => undefined;
  }
  let done = false;
  const check = () => {
    if (done || isOffline()) return;
    cancel();
    fn();
  };
  const off = subscribeOnline(check);
  window.addEventListener('online', check);
  const cancel = () => {
    done = true;
    off();
    window.removeEventListener('online', check);
  };
  return cancel;
}

/**
 * Resolves once the network carries something again: in the first seconds back online Orbit's own site is asked until
 * it answers. At once at any other time.
 */
function carrying(): Promise<void> {
  // the browser says online and its event is still on the way: the connection came back just now
  if (watching && !browserOnline && browserSays()) onBrowserOnline();
  if (!justReconnected()) return Promise.resolve();
  settling ??= (async () => {
    while (justReconnected() && !isOffline()) {
      if (await probe().catch(() => false)) return;
      await new Promise((r) => setTimeout(r, SETTLE_MS));
    }
  })();
  return settling;
}

/**
 * A download that needs the network, such as a page's code the first time the page is opened. With no connection it
 * is not started: it waits for the connection, and for the connection to carry something, and starts then. The
 * browser remembers a failed download of a page's code for as long as the tab is open, so one tried too early could
 * not succeed later without a reload; waiting is what lets the page open by itself when the student is back online.
 * `part` names the file it is in: one kept on this device is opened at once.
 */
export function whenOnline<T>(load: () => Promise<T>, part?: string): () => Promise<T> {
  const wait = async (): Promise<T> => {
    do {
      await new Promise<void>((resolve) => onceOnline(resolve));
      await carrying();
    } while (isOffline());
    return load();
  };
  return () => {
    if (!isOffline() && !justReconnected() && (browserOnline || !watching)) return load();
    return part ? isKept(part).then((kept) => (kept ? load() : wait())) : wait();
  };
}

/** Called on every change between online and offline. Returns an unsubscribe. */
export function subscribeOnline(listener: () => void): () => void {
  watchOnline();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A request could not reach its server (no answer at all, not a refusal). The API client calls this. */
export function noteNetworkFailure(): void {
  // only once something on screen is watching: a page that never shows the state never checks
  if (!watching || !browserOnline) return;
  failures++;
  if (failures >= FAILURES_BEFORE_CHECK && !unreachable) void check();
}

/** A request got an answer of any kind. */
export function noteNetworkSuccess(): void {
  failures = 0;
  if (!unreachable) return;
  stopRecheck();
  set({ unreachable: false });
  // something got through: nothing has to wait and see
  settling = Promise.resolve();
}

/** True while the browser has a connection. Every page reads the same value. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, isOnline, () => true);
}

/** Tests: forget everything, and optionally swap the check of Orbit's own site. */
export function resetOnlineForTests(opts: { probe?: () => Promise<boolean> } = {}): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', onBrowserOnline);
    window.removeEventListener('offline', onBrowserOffline);
  }
  watching = false;
  browserOnline = browserSays();
  unreachable = false;
  failures = 0;
  probing = undefined;
  backAt = 0;
  settling = undefined;
  stopRecheck();
  probe = opts.probe ?? defaultProbe;
  listeners.clear();
}
