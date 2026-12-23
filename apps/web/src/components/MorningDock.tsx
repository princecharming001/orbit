/**
 * The way back to the morning brief, as one slim line in the page's own column, under the header and above the page,
 * like the offline and demo lines. It takes a row of its own, so it never sits on top of a button, a bottom action bar
 * or the chat's message box (V-10). `MorningBrief` says when it is wanted and what it does; this draws it.
 *
 * - `link`: the brief was put away, or is due and was not opened because Orbit was opened on another page. Home only.
 * - `back`: a button in the deck led to another page. On that page only: "Back to your morning brief".
 *
 * When people wrote back, their faces and names lead it ("Caleb, Hannah and Marcus wrote back · finish your morning
 * brief"). The strip and its Resume pill are frosted glass, so nothing black sits on the page behind the brief.
 */
import type { Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { db } from '../db/schema';
import { Avatar } from '../ui';

export interface MorningLine {
  kind: 'link' | 'back';
  onClick: () => void;
  /** only the way back has one: put the brief away until tomorrow */
  onClose?: () => void;
  /** the steps with something in them (the ELO, medals, replies, people): "4 things, about 2 minutes" */
  steps?: number;
  /** the student has stepped past the first card: the steps count what is left */
  started?: boolean;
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

function useMorningLine(): MorningLine | null {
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

/** Frosted glass: the strip itself, and the Resume pill on it (no black on the page behind the brief). */
const GLASS =
  'bg-white/55 backdrop-blur-[18px] backdrop-saturate-[1.8] border border-white/80 shadow-[0_10px_30px_rgba(15,30,20,0.12),inset_0_1px_0_rgba(255,255,255,0.95),inset_0_-1px_0_rgba(0,0,0,0.05)]';
const GLASS_BUTTON =
  'bg-[linear-gradient(180deg,rgba(255,255,255,0.9),rgba(255,255,255,0.55))] border border-white/90 shadow-[0_2px_8px_rgba(0,0,0,0.08),inset_0_1px_0_#fff] text-accent font-semibold';

/** "Caleb", "Caleb and Hannah", "Caleb, Hannah and Marcus" */
const names = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

export function MorningDock() {
  const line = useMorningLine();
  const ids = line?.replyIds ?? [];
  const people = useLiveQuery(async () => (ids.length ? db.people.bulkGet(ids) : []), [ids.join()]);
  if (!line) return null;
  const back = line.kind === 'back';
  // started and put away: the line says what is left, not that it is new
  const resume = back || !!line.started;
  const wrote = (people ?? []).filter((p): p is Person => !!p).slice(0, 3);
  const what = back
    ? 'back to your morning brief'
    : resume
      ? 'finish your morning brief'
      : 'your morning brief is ready';
  return (
    <div className="shrink-0 px-3 md:px-6 pt-2.5 pb-1" data-testid="morning-pill" data-kind={line.kind}>
      <div className={`fade-up flex items-center gap-1 rounded-[16px] pl-3 pr-1.5 ${GLASS}`}>
        <button
          type="button"
          onClick={line.onClick}
          className="group min-w-0 flex-1 py-2 rounded-[12px] inline-flex items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="morning-resume"
          title={resume ? 'Open the morning brief where you left it' : 'Open the morning brief'}
        >
          {wrote.length > 0 && (
            <span className="flex shrink-0" aria-hidden>
              {wrote.map((p, k) => (
                <span
                  key={p.id}
                  className="rounded-full ring-2 ring-white"
                  style={{ marginLeft: k ? -8 : 0 }}
                >
                  <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={26} />
                </span>
              ))}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[13.5px]">
            {wrote.length > 0 ? (
              <span data-testid="morning-resume-title">
                <span className="font-medium text-ink">{names(wrote.map((p) => p.firstName))}</span>
                <span className="text-ink-2"> wrote back</span>
                <span className="text-ink-3"> · {what}</span>
              </span>
            ) : (
              <>
                <span className="font-medium text-ink" data-testid="morning-resume-title">
                  {what.replace(/^./, (c) => c.toUpperCase())}
                </span>
                {!back && (
                  <span className="text-ink-3">
                    {' · '}
                    {resume
                      ? stepsWords(line.steps ?? 0).replace(/^(\d+ \w+),/, '$1 left,')
                      : stepsWords(line.steps ?? 0)}
                  </span>
                )}
              </>
            )}
          </span>
          <span
            className={`shrink-0 inline-flex items-center h-8 px-4 rounded-full text-[12.5px] transition-transform group-hover:-translate-y-px ${GLASS_BUTTON}`}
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
            className="h-9 w-9 shrink-0 rounded-full inline-flex items-center justify-center text-ink-3 hover:text-ink hover:bg-white/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            data-testid="morning-pill-close"
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
