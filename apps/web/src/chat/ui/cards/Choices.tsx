/**
 * Tap-to-answer bubbles. In a chat turn the model's own suggestions are drawn by the turn, in one row with the steps
 * its cards offer (Suggestions.tsx); this is the same row for a card drawn on its own, and for a question a card asks.
 *
 * They stand on the student's own side, one under another, as the words they would say. A tap sends the option's
 * message as the student's next turn. They wait while a turn runs; once the student has sent anything later they are
 * gone (what was tapped is the message that follows), so there is never a dead button in the thread.
 */
import { createContext, useContext, useRef } from 'react';
import type { ChoiceOption } from '../../types';
import type { CardActions } from './ResultCard';

export interface ChoicesState {
  /** a turn is running */
  running: boolean;
  /** the text of the first message the student sent after this assistant turn, if any */
  laterUserText?: string;
  /** the student's message this assistant turn answers (a question back finishes it on the pick) */
  askText?: string;
  /** the first question back in this turn: a second one about the same ask is not shown again */
  firstClarify?: string;
}

/** One suggestion: the model's own choices and a card's steps under a turn look the same, as a reply not yet sent. */
export const CHOICE_PILL =
  'rounded-[20px] border border-[#cfccc6] bg-canvas min-h-11 px-4 py-2 text-[15px] leading-snug text-ink text-left transition-colors hover:bg-ink hover:border-ink hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50 disabled:pointer-events-none max-w-full';
/** The suggestions of one turn or card: on the student's side, one under another. */
export const CHOICE_STACK = 'flex flex-col items-end gap-2';

/** Provided by the thread for each assistant turn; the default is a live, idle thread. */
export const ChoicesContext = createContext<ChoicesState>({ running: false });

export function Choices({
  options,
  actions,
}: {
  options: ChoiceOption[];
  actions: Pick<CardActions, 'send'>;
}) {
  const { running, laterUserText } = useContext(ChoicesContext);
  // a second tap before the thread reports "running" must not send twice
  const sent = useRef(false);
  if (!options.length) return null;
  if (laterUserText !== undefined) return null;
  return (
    <div
      className={`my-2 ${CHOICE_STACK}`}
      role="group"
      aria-label="Suggested replies"
      data-testid="result-choices"
      data-state="open"
    >
      {options.map((o) => (
        <button
          key={o.label}
          type="button"
          className={CHOICE_PILL}
          disabled={running}
          data-testid="choice-pill"
          onClick={() => {
            if (sent.current || running) return;
            sent.current = true;
            void Promise.resolve(actions.send(o.message)).finally(() => {
              sent.current = false;
            });
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
