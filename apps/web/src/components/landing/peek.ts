import type { PeekResponse } from '@orbit/core';
import { useEffect, useState } from 'react';
import { orbitApiBase } from '../../integrations/orbitApi';

/**
 * What the landing page's search box shows as a visitor types. A build with a server asks it who Orbit's students know
 * (POST /peek: jobs and companies, never names); with no server, before any student has let their network be searched,
 * or when the server cannot answer, the page's own made-up network answers and the panel says it is a sample.
 */
export const PEEK_ROWS = 5;
/** long enough to skip the letters in the middle of a word, short enough not to be felt */
const PAUSE = 90;
const TIMEOUT = 4000;
const TEXT_MAX = 80;

export interface PeekView extends PeekResponse {
  sample: boolean;
}

const kept = new Map<string, PeekView>();
/** the server said no student has turned the search on: this visit does not ask again */
let off = false;
/** for tests */
export function resetPeek(): void {
  kept.clear();
  off = false;
}

async function live(q: string, signal: AbortSignal): Promise<PeekResponse | undefined> {
  const base = orbitApiBase();
  if (!base || off) return undefined;
  try {
    const res = await fetch(`${base}/peek`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
    });
    const r = res.ok ? ((await res.json()) as Partial<PeekResponse>) : undefined;
    if (r?.on === false) off = true;
    return r?.on && Array.isArray(r.people) ? (r as PeekResponse) : undefined;
  } catch {
    return undefined;
  }
}

/** Wakes the server and learns whether it has a network to search, while the visitor is still reaching for the keys. */
export function warmPeek(): void {
  void import('./peekSample').catch(() => undefined);
  void live('', new AbortController().signal);
}

async function answer(q: string, signal: AbortSignal): Promise<PeekView | undefined> {
  const real = await live(q, signal);
  if (signal.aborted) return undefined;
  if (real) return { ...real, people: real.people.slice(0, PEEK_ROWS), sample: false };
  const { peekSample } = await import('./peekSample');
  return { ...peekSample(q), sample: true };
}

/** The answer to what is in the box. While a new one is on its way the last one stays, so the list never blinks. */
export function usePeek(text: string): PeekView | undefined {
  const [view, setView] = useState<PeekView>();
  const q = text.slice(0, TEXT_MAX).replace(/^\s+/, '');
  useEffect(() => {
    if (!q.trim()) return setView(undefined);
    const key = q.toLowerCase();
    const had = kept.get(key);
    if (had) return setView(had);
    const ctrl = new AbortController();
    const wait = setTimeout(
      () =>
        void answer(q, ctrl.signal)
          .then((v) => {
            if (!v || ctrl.signal.aborted) return;
            // a sample shown because the server was busy is not the answer to keep
            if (!v.sample || off || !orbitApiBase()) kept.set(key, v);
            setView(v);
          })
          .catch(() => undefined),
      orbitApiBase() && !off ? PAUSE : 0,
    );
    return () => {
      clearTimeout(wait);
      ctrl.abort();
    };
  }, [q]);
  return q.trim() ? view : undefined;
}
