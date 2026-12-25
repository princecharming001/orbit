/**
 * A clock that ticks only while the page is visible. A "2 min ago", a countdown or a rotating word is redrawn for
 * someone looking: in a background tab the timer is stopped, and it ticks once the moment the tab is shown again, so
 * what is on screen is right at first sight. One place for this, so no part of a page rolls its own.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

/** Call `tick` every `everyMs` while the page is visible, and at once when it becomes visible again. Returns stop. */
export function everyWhileVisible(tick: () => void, everyMs: number): () => void {
  if (typeof document === 'undefined') {
    const t = setInterval(tick, everyMs);
    return () => clearInterval(t);
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };
  const seen = () => {
    if (document.hidden) return stop();
    if (timer !== undefined) return;
    // back on screen: catch up now, then keep time
    tick();
    timer = setInterval(tick, everyMs);
  };
  if (!document.hidden) timer = setInterval(tick, everyMs);
  document.addEventListener('visibilitychange', seen);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', seen);
  };
}

/** `everyWhileVisible` for a component; `on` false runs nothing (no countdown on screen). */
export function useEveryWhileVisible(tick: () => void, everyMs: number, on = true): void {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (!on) return;
    return everyWhileVisible(() => latest.current(), everyMs);
  }, [everyMs, on]);
}

/** The time now, in milliseconds, kept up every `everyMs` while the page is visible. */
export function useNow(everyMs: number, on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEveryWhileVisible(() => setNow(Date.now()), everyMs, on);
  return now;
}

/** `useNow` as a Date; the same Date until the next tick, so it can be a dependency. */
export function useNowDate(everyMs: number, on = true): Date {
  const now = useNow(everyMs, on);
  return useMemo(() => new Date(now), [now]);
}
