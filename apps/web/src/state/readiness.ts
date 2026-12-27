/**
 * Plan 40: one place that knows where the first import stands, for the sidebar chip, the chat's banner and the last
 * setup screen. Account mode only (local mode reads nothing in the background).
 *
 * It asks orbit-notify while anything is still coming in and the tab is visible: every 6 seconds while the answer keeps
 * changing, backing off (12, 24, 48, then every 60 seconds) while it stays the same, and back to 6 seconds when it
 * moves, the tab comes back into view or the student clicks or types (audit S4: one stalled import was polled every 6
 * seconds all day). It stops asking once there is nothing left to wait for: Orbit is ready, nothing is connected, or
 * something needs the student (an import that stopped, a source to sign in to again); then it asks again when the tab
 * comes back into view or the student acts (`kickReadiness`). It falls back to the /sync/status the app already polls
 * when orbit-notify does not answer.
 * When readiness turns `ready` in front of the student (it was not ready earlier in this visit), listeners hear it
 * once, so the app can say "Orbit is ready" at that moment and not on every load after.
 */
import type { Readiness } from '@orbit/core';
import { useEffect, useState } from 'react';
import { type NotifyStatus, notifyStatus, readinessFromSync } from '../engine/notify';
import { subscribeSyncStatus, syncStatusNow } from '../engine/serverSync';
import { isAccountMode, isSignedIn } from '../integrations/orbitApi';
import { track } from '../lib/analytics';

export interface ReadinessView {
  readiness: Readiness;
  /** the server's answer, with the contact row; undefined when it came from /sync/status */
  notify?: NotifyStatus;
}

/** the first wait while the import runs, and the wait again after anything moved */
export const WHILE_SYNCING_MS = 6_000;
/** the longest wait while the import runs and nothing moves */
export const SLOWEST_MS = 60_000;
/** once nothing is left to wait for, a tab coming back into view asks again at most this often */
export const WHEN_READY_MS = 5 * 60_000;

/** The states with nothing left to wait for: no timer runs in them. */
const SETTLED: ReadonlySet<string> = new Set(['ready', 'nothing', 'problem']);
export const isSettled = (v: ReadinessView | undefined) => !!v && SETTLED.has(v.readiness.state);

/** The next wait: back to the first after a change, else doubled up to the slowest. */
export function nextWait(previous: number, changed: boolean): number {
  return changed ? WHILE_SYNCING_MS : Math.min(SLOWEST_MS, Math.max(WHILE_SYNCING_MS, previous * 2));
}

let view: ReadinessView | undefined;
let sawNotReady = false;
const listeners = new Set<(v: ReadinessView | undefined) => void>();
const readyListeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let running = 0;
let lastServer = 0;
let lastAsked = 0;
let wait = WHILE_SYNCING_MS;
/** whether the last set() changed what is shown */
let moved = false;

function set(next: ReadinessView | undefined): void {
  const was = view?.readiness.state;
  moved = false;
  if (JSON.stringify(next) === JSON.stringify(view)) return;
  moved = true;
  view = next;
  const now = next?.readiness.state;
  if (now && now !== 'ready' && now !== 'nothing') sawNotReady = true;
  for (const l of listeners) l(view);
  if (now === 'ready' && was !== 'ready' && sawNotReady) {
    track('import_finished');
    for (const l of readyListeners) l();
  }
}

export function readinessNow(): ReadinessView | undefined {
  return view;
}

/** Ask now: the server first, else what /sync/status says. */
export async function refreshReadiness(): Promise<ReadinessView | undefined> {
  if (!isAccountMode() || !isSignedIn()) {
    set(undefined);
    return undefined;
  }
  lastAsked = Date.now();
  moved = false;
  const s = await notifyStatus().catch(() => undefined);
  if (s) {
    lastServer = Date.now();
    set({ readiness: s.readiness, notify: s });
  } else {
    const fromSync = readinessFromSync(syncStatusNow());
    // a server answer from a moment ago stays: a missed poll is not news
    if (fromSync && Date.now() - lastServer > 3 * WHILE_SYNCING_MS) set({ readiness: fromSync });
  }
  return view;
}

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  // nothing left to wait for: no timer until the tab comes back into view or the student acts
  if (!running || isSettled(view)) return;
  timer = setTimeout(async () => {
    timer = undefined;
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      await refreshReadiness();
      wait = nextWait(wait, moved);
    }
    schedule();
  }, wait);
}

/** Ask now and watch closely again: the student just did something (tried an import again, came back to the tab). */
export async function kickReadiness(): Promise<ReadinessView | undefined> {
  wait = WHILE_SYNCING_MS;
  const v = await refreshReadiness();
  schedule();
  return v;
}

/**
 * How soon a tab coming back into view may ask again: every few minutes once ready (nothing changes by itself), soon
 * when something needs the student (they may have just fixed it in another tab), and not twice for one return (focus
 * and visibilitychange both fire).
 */
function backThrottleMs(v: ReadinessView | undefined): number {
  const state = v?.readiness.state;
  return state === 'ready' || state === 'nothing' ? WHEN_READY_MS : state === 'problem' ? 10_000 : 2_000;
}

/**
 * The student is using the page (a click, a key): a backed-off wait starts over from the first, without asking at
 * once, so what they are looking at moves again within a few seconds.
 */
function onActivity(): void {
  if (!timer || isSettled(view) || wait <= WHILE_SYNCING_MS) return;
  wait = WHILE_SYNCING_MS;
  schedule();
}

/** A tab coming back into view: ask again and start the fast waits over. */
function onBack(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (Date.now() - lastAsked < backThrottleMs(view)) return;
  void kickReadiness();
}

/** Start watching (the app shell does this once); the returned function stops it. */
export function watchReadiness(): () => void {
  running++;
  wait = WHILE_SYNCING_MS;
  void refreshReadiness().then(schedule);
  const offSync = subscribeSyncStatus((s) => {
    // without a server answer, the sync status is the next best thing
    if (!view?.notify) {
      const r = readinessFromSync(s);
      if (r) set({ readiness: r });
    }
  });
  // one listener per watch, so one watch stopping leaves the other's in place
  const back = () => onBack();
  const active = () => onActivity();
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  document.addEventListener('pointerdown', active, { passive: true });
  document.addEventListener('keydown', active, { passive: true });
  return () => {
    running = Math.max(0, running - 1);
    offSync();
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
    document.removeEventListener('pointerdown', active);
    document.removeEventListener('keydown', active);
    if (!running && timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}

export function useReadiness(): ReadinessView | undefined {
  const [v, setV] = useState(readinessNow);
  useEffect(() => {
    listeners.add(setV);
    setV(readinessNow());
    return () => {
      listeners.delete(setV);
    };
  }, []);
  return v;
}

/** Called once when Orbit becomes ready in front of the student. */
export function onBecameReady(fn: () => void): () => void {
  readyListeners.add(fn);
  return () => {
    readyListeners.delete(fn);
  };
}

/** Test hook. */
export function resetReadinessForTests(next?: ReadinessView): void {
  view = undefined;
  sawNotReady = false;
  lastServer = 0;
  lastAsked = 0;
  wait = WHILE_SYNCING_MS;
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (next) set(next);
}

/** Test hook: set what the watch would have heard. */
export function setReadinessForTests(next: ReadinessView | undefined): void {
  set(next);
}
