/**
 * The way back to the morning brief: a small glass island floating at the bottom of the page's column, with a ring
 * for how far the student got, "Morning brief", what is left, the faces of who wrote back, and Resume. On Home with a
 * conversation open it rises above the message box, so it never covers where the student types (V-10).
 * `MorningBrief` says when it is wanted and what it does; this draws it.
 *
 * - `link`: the brief was put away, or is due and was not opened because Orbit was opened on another page. Home only.
 * - `back`: a button in the deck led to another page. On that page only: "Back to your morning brief", with an X.
 */
import type { Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { X } from 'lucide-react';
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { db } from '../db/schema';
import { Avatar } from '../ui';
import { perFrame } from '../ui/perFrame';

export interface MorningLine {
  kind: 'link' | 'back';
  onClick: () => void;
  /** only the way back has one: put the brief away until tomorrow */
  onClose?: () => void;
  /** the steps with something in them (the ELO, medals, replies, people): "4 things, about 2 minutes" */
  steps?: number;
  /** the student has stepped past the first card: the steps count what is left */
  started?: boolean;
  /** every step with something in it, done or not: the ring fills as `steps` falls toward zero */
  total?: number;
  /** the people who wrote back and still wait on an answer: their faces and names lead the line */
  replyIds?: string[];
}

let current: MorningLine | null = null;
const listeners = new Set<() => void>();

/** The brief says what the line is (or that there is none). */
export function publishMorningLine(line: MorningLine | null): void {
  current = line;
  for (const l of listeners) l();
}

export function useMorningLine(): MorningLine | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => null,
  );
}

/** What is still waiting, said after the words: "7 left", nothing at zero. */
export function leftWords(n: number): string {
  return n > 0 ? `${n} left` : '';
}

/** "4 things, about 2 minutes" */
export function stepsWords(steps: number): string {
  if (steps <= 0) return 'About a minute';
  const mins = Math.max(1, Math.round(steps * 0.6));
  return `${steps} ${steps === 1 ? 'thing' : 'things'}, about ${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
}

/** Frosted glass: the island itself, and the Resume pill on it (no black on the page behind the brief). */
const GLASS =
  'bg-white/55 backdrop-blur-[18px] backdrop-saturate-[1.8] border border-white/80 shadow-[0_10px_30px_rgba(15,30,20,0.12),inset_0_1px_0_rgba(255,255,255,0.95),inset_0_-1px_0_rgba(0,0,0,0.05)]';
const GLASS_BUTTON =
  'bg-[linear-gradient(180deg,rgba(255,255,255,0.9),rgba(255,255,255,0.55))] border border-white/90 shadow-[0_2px_8px_rgba(0,0,0,0.08),inset_0_1px_0_#fff] text-accent font-semibold';

/** How far through the brief: a thin green ring on a pale track. */
function Ring({ done }: { done: number }) {
  const size = 26;
  const w = 3;
  const r = (size - w) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(15,61,46,0.12)" strokeWidth={w} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="#2f7d5b"
        strokeWidth={w}
        strokeLinecap="round"
        strokeDasharray={`${c * Math.max(0.04, Math.min(1, done))} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        className="transition-[stroke-dasharray] duration-500"
      />
    </svg>
  );
}

/**
 * How high the island floats: a little off the bottom, and always above what sits at the bottom of the screen: the
 * phone's tab bar, Home's one-line note, and, with a conversation open, the message box.
 */
const UNDER = ['[data-testid="tab-bar"]', '[data-testid="disclaimer"]', '[data-testid="composer"]'];
function useLift(anchor: RefObject<HTMLElement | null>, on: boolean): number {
  const [lift, setLift] = useState(24);
  useEffect(() => {
    if (!on) return;
    const read = () => {
      const col = anchor.current?.parentElement;
      if (!col) return;
      const bottom = col.getBoundingClientRect().bottom;
      // on an empty Home the message box is in the middle of the page, never at the bottom
      const empty = !!document.querySelector('[data-testid="chat-home"]');
      let next = 24;
      for (const sel of UNDER) {
        if (empty && sel.includes('composer')) continue;
        const el = document.querySelector<HTMLElement>(sel);
        const r = el?.getBoundingClientRect();
        if (!r || !r.height || r.top > bottom) continue;
        next = Math.max(next, Math.round(bottom - r.top + 12));
      }
      setLift((x) => (x === next ? x : next));
    };
    // measured when something it stands on changes, never on a clock: the parts at the bottom resizing (the message
    // box grows as the student types), one of them coming or going, the window
    const later = perFrame(read);
    const col = anchor.current?.parentElement;
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => later());
    let looked = false;
    let watched: (Element | null)[] = [];
    const look = () => {
      const found = [...UNDER, '[data-testid="chat-home"]'].map((sel) => document.querySelector(sel));
      const same = looked && found.every((el, i) => el === watched[i]);
      if (same) return;
      looked = true;
      sizes?.disconnect();
      if (col) sizes?.observe(col);
      for (const el of found) if (el) sizes?.observe(el);
      watched = found;
      read();
    };
    look();
    let soon: ReturnType<typeof setTimeout> | undefined;
    const parts =
      typeof MutationObserver === 'undefined'
        ? undefined
        : new MutationObserver(() => {
            soon ??= setTimeout(() => {
              soon = undefined;
              look();
            }, 150);
          });
    parts?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', later);
    return () => {
      if (soon) clearTimeout(soon);
      later.cancel();
      sizes?.disconnect();
      parts?.disconnect();
      window.removeEventListener('resize', later);
    };
  }, [anchor, on]);
  return lift;
}

export function MorningDock() {
  const line = useMorningLine();
  const ids = line?.replyIds ?? [];
  const people = useLiveQuery(async () => (ids.length ? db.people.bulkGet(ids) : []), [ids.join()]);
  const ref = useRef<HTMLDivElement>(null);
  const lift = useLift(ref, !!line);
  if (!line) return <div ref={ref} hidden />;
  const back = line.kind === 'back';
  // started and put away: the island says what is left, not that it is new
  const resume = back || !!line.started;
  const wrote = (people ?? []).filter((p): p is Person => !!p).slice(0, 3);
  const steps = line.steps ?? 0;
  const total = Math.max(steps, line.total ?? steps);
  const done = total ? (total - steps) / total : 0;
  return (
    <div
      ref={ref}
      className="absolute left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-24px)] transition-[bottom] duration-300"
      style={{ bottom: `calc(${lift}px + env(safe-area-inset-bottom, 0px))` }}
      data-testid="morning-pill"
      data-kind={line.kind}
    >
      <div className={`fade-up flex items-center gap-1 rounded-full py-[7px] pl-[9px] pr-2 ${GLASS}`}>
        <button
          type="button"
          onClick={line.onClick}
          className="group min-w-0 rounded-full inline-flex items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="morning-resume"
          title={resume ? 'Open the morning brief where you left it' : 'Open the morning brief'}
        >
          <Ring done={done} />
          <span className="min-w-0 inline-flex items-baseline gap-2 whitespace-nowrap">
            <span
              className="text-[13.5px] font-semibold text-ink truncate"
              data-testid="morning-resume-title"
            >
              {back ? 'Back to your morning brief' : 'Morning brief'}
            </span>
            {!back && steps > 0 && (
              <span className="text-[13px] text-ink-3 tabular">
                {resume ? `${steps} left` : `${steps} ${steps === 1 ? 'thing' : 'things'}`}
              </span>
            )}
          </span>
          {wrote.length > 0 && (
            <span className="hidden sm:flex shrink-0" aria-hidden>
              {wrote.map((p, k) => (
                <span
                  key={p.id}
                  className="flex rounded-full ring-2 ring-white"
                  style={{ marginLeft: k ? -7 : 0 }}
                >
                  <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={24} />
                </span>
              ))}
            </span>
          )}
          <span
            className={`shrink-0 inline-flex items-center h-[30px] px-[13px] rounded-full text-[12.5px] transition-transform group-hover:-translate-y-px ${GLASS_BUTTON}`}
          >
            {resume ? 'Resume' : 'Open'}
          </span>
        </button>
        {line.onClose && (
          <button
            type="button"
            onClick={line.onClose}
            aria-label="Put the morning brief away until tomorrow"
            title="Put it away until tomorrow"
            className="h-8 w-8 shrink-0 rounded-full inline-flex items-center justify-center text-ink-3 hover:text-ink hover:bg-white/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            data-testid="morning-pill-close"
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
