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
import { Sun, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { waitingCount } from '../engine/waiting';
import { useSession } from '../state/session';

export interface MorningLine {
  kind: 'link' | 'back';
  onClick: () => void;
  /** only the way back has one: put the brief away until tomorrow */
  onClose?: () => void;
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

export function MorningDock() {
  const line = useMorningLine();
  const { userId } = useSession();
  const waiting = useLiveQuery(async () => (userId ? waitingCount(userId) : 0), [userId]) ?? 0;
  if (!line) return null;
  const back = line.kind === 'back';
  const left = leftWords(waiting);
  return (
    <div
      className="shrink-0 flex items-center gap-1 border-b border-line-2 bg-canvas px-3 md:px-6"
      data-testid="morning-pill"
      data-kind={line.kind}
    >
      <button
        type="button"
        onClick={line.onClick}
        className="h-11 md:h-9 min-w-0 flex-1 rounded-md inline-flex items-center gap-2 text-left text-[13px] text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        data-testid="morning-resume"
        title={back ? 'Open the morning brief where you left it' : 'Open the morning brief'}
      >
        <Sun size={14} className="shrink-0 text-warn" aria-hidden />
        <span className={back ? 'font-medium' : 'underline decoration-line underline-offset-4'}>
          {back ? 'Back to your morning brief' : 'Morning brief'}
        </span>
        {left && <span className="shrink-0 text-ink-3 tabular">{left}</span>}
      </button>
      {line.onClose && (
        <button
          type="button"
          onClick={line.onClose}
          aria-label="Put the morning brief away until tomorrow"
          title="Put it away until tomorrow"
          className="h-11 w-11 md:h-9 md:w-9 shrink-0 rounded-md inline-flex items-center justify-center text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="morning-pill-close"
        >
          <X size={14} aria-hidden />
        </button>
      )}
    </div>
  );
}
