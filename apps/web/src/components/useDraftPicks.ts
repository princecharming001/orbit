import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** What a row needs to be picked and starred. */
export interface RowPick {
  picked: boolean;
  /** picking is on: every row shows its circle */
  picking: boolean;
  /** Shift picks everything from the last row pressed to this one */
  toggle: (e?: { shiftKey: boolean }) => void;
  starred: boolean;
  /** nothing to star yet (its message is still being written) */
  star?: () => void;
}

export interface DraftPicks {
  /** the picked rows that are still on the page, in the order listed */
  ids: string[];
  picking: boolean;
  start: () => void;
  clear: () => void;
  toggle: (id: string, e?: { shiftKey: boolean }) => void;
  /** every one of these picked, or none */
  set: (ids: string[], on: boolean) => void;
  has: (id: string) => boolean;
}

/**
 * Messages just sent together: they leave the list on the press, while the real sends finish one after the other
 * behind it. Kept outside the page, so leaving Drafts and coming back does not show them as drafts meanwhile.
 */
let going: ReadonlySet<string> = new Set();
const heard = new Set<() => void>();
export function setGoing(ids: string[], on: boolean): void {
  const next = new Set(going);
  for (const id of ids)
    if (on) next.add(id);
    else next.delete(id);
  going = next;
  for (const tell of heard) tell();
}
const listen = (tell: () => void) => {
  heard.add(tell);
  return () => void heard.delete(tell);
};
export const useGoing = (): ReadonlySet<string> => useSyncExternalStore(listen, () => going);

/**
 * The rows picked in Drafts. `order` is every row that can be picked, as listed: one that leaves the page (sent,
 * deleted, a day that ended) leaves the picks with it. Escape lets go of them.
 */
export function useDraftPicks(order: string[]): DraftPicks {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [on, setOn] = useState(false);
  const last = useRef<string | undefined>(undefined);
  const ids = order.filter((id) => picked.has(id));
  const picking = on || ids.length > 0;
  const clear = () => {
    setPicked(new Set());
    setOn(false);
    last.current = undefined;
  };
  const toggle = (id: string, e?: { shiftKey: boolean }) => {
    const next = new Set(ids);
    const adding = !next.has(id);
    const from = e?.shiftKey && last.current ? order.indexOf(last.current) : -1;
    const to = order.indexOf(id);
    if (from >= 0 && to >= 0)
      for (const x of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(x);
    else if (adding) next.add(id);
    else next.delete(id);
    last.current = id;
    setPicked(next);
  };
  const set = (some: string[], pick: boolean) => {
    const next = new Set(ids);
    for (const id of some)
      if (pick) next.add(id);
      else next.delete(id);
    setPicked(next);
  };
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('textarea, select, [contenteditable="true"], input:not([type="checkbox"])')) return;
      if (document.querySelector('[role="dialog"]')) return;
      clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking]);
  return { ids, picking, start: () => setOn(true), clear, toggle, set, has: (id) => picked.has(id) };
}
