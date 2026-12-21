/**
 * The way back to the morning brief, as one slim line in the page's own column, under the header and above the page,
 * like the offline and demo lines. It takes a row of its own, so it never sits on top of a button, a bottom action bar
 * or the chat's message box (V-10). `MorningBrief` says when it is wanted and what it does; this draws it.
 *
 * - `link`: the brief was put away, or is due and was not opened because Orbit was opened on another page. Home only.
 * - `back`: a button in the deck led to another page. On that page only: "Back to your morning brief".
 *
 * The number is the Drafts badge's own (what waits on the student, counted live), so it falls the moment a card is
 * dismissed anywhere, and never differs from the badge (V-20).
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronRight, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { waitingCount } from '../engine/waiting';
import { useSession } from '../state/session';

export interface MorningLine {
  kind: 'link' | 'back';
  onClick: () => void;
  /** only the way back has one: put the brief away until tomorrow */
  onClose?: () => void;
  /** the steps with something in them (the ELO, medals, replies, people): "4 things, about 2 minutes" */
  steps?: number;
  /** the student has stepped past the first card: the steps count what is left */
  started?: boolean;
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

/** A small sun rising over a line: its rays turn slowly and it glows, so the line reads as "your morning". */
function Sunrise() {
  return (
    <span
      className="relative shrink-0 w-9 h-9 rounded-full bg-[#fdf1dc] inline-flex items-center justify-center mb-glow"
      aria-hidden
    >
      <svg viewBox="0 0 36 36" width={36} height={36} className="absolute inset-0">
        <g className="mb-rays" style={{ transformOrigin: '18px 18px' }}>
          {Array.from({ length: 8 }, (_, k) => (
            <line
              key={k}
              x1="18"
              y1="5.5"
              x2="18"
              y2="8"
              stroke="#e8a03c"
              strokeWidth="1.6"
              strokeLinecap="round"
              transform={`rotate(${k * 45} 18 18)`}
            />
          ))}
        </g>
        <circle cx="18" cy="18" r="6" fill="#e8a03c" />
      </svg>
    </span>
  );
}

/** "4 things, about 2 minutes" */
export function stepsWords(steps: number): string {
  if (steps <= 0) return 'About a minute';
  const mins = Math.max(1, Math.round(steps * 0.6));
  return `${steps} ${steps === 1 ? 'thing' : 'things'}, about ${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
}

export function MorningDock() {
  const line = useMorningLine();
  const { userId } = useSession();
  const waiting = useLiveQuery(async () => (userId ? waitingCount(userId) : 0), [userId]) ?? 0;
  if (!line) return null;
  const back = line.kind === 'back';
  // started and put away: the line says what is left, not that it is new
  const resume = back || !!line.started;
  const left = leftWords(waiting);
  return (
    <div className="shrink-0 px-3 md:px-6 pt-2.5 pb-1" data-testid="morning-pill" data-kind={line.kind}>
      <div className="fade-up flex items-center gap-1 rounded-[16px] border border-[#f1dfc0] bg-[linear-gradient(100deg,#fff8ec_0%,#fdfcfb_70%)] pl-2 pr-1">
        <button
          type="button"
          onClick={line.onClick}
          className="group min-w-0 flex-1 py-2 rounded-[12px] inline-flex items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="morning-resume"
          title={resume ? 'Open the morning brief where you left it' : 'Open the morning brief'}
        >
          <Sunrise />
          <span className="min-w-0 flex-1">
            <span
              className="block text-[13.5px] font-medium text-ink truncate"
              data-testid="morning-resume-title"
            >
              {back
                ? 'Back to your morning brief'
                : resume
                  ? 'Finish your morning brief'
                  : 'Your morning brief is ready'}
            </span>
            <span className="block text-[12px] text-ink-3 truncate">
              {back
                ? 'Pick up where you left off'
                : resume
                  ? `${stepsWords(line.steps ?? 0).replace(/^(\d+ \w+),/, '$1 left,')}`
                  : stepsWords(line.steps ?? 0)}
              {left && <span className="tabular"> · {left} in Drafts</span>}
            </span>
          </span>
          <span className="shrink-0 inline-flex items-center gap-0.5 h-8 px-3 rounded-full bg-ink text-[#fdfcfc] text-[12.5px] font-medium transition-transform group-hover:translate-x-0.5">
            {resume ? 'Resume' : 'Open'} <ChevronRight size={14} aria-hidden />
          </span>
        </button>
        {line.onClose && (
          <button
            type="button"
            onClick={line.onClose}
            aria-label="Put the morning brief away until tomorrow"
            title="Put it away until tomorrow"
            className="h-9 w-9 shrink-0 rounded-full inline-flex items-center justify-center text-ink-3 hover:text-ink hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            data-testid="morning-pill-close"
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
