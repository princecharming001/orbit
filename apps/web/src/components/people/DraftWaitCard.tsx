/**
 * A message the student started and has not sent, as a card on the person's page. When it is the follow-up kept for
 * after a LinkedIn request, the card shows where it stands as three steps (request sent, they accept, your message
 * goes) with one short sentence under them, and the words as a quote. Any other unsent draft keeps one plain line.
 * A click anywhere on the card opens the draft in the composer; Discard is a quiet link on hover or focus.
 */
import {
  acceptedLine,
  afterAcceptApproved,
  afterAcceptEdited,
  afterAcceptState,
  type OutboundMessage,
  type Person,
} from '@orbit/core';
import { Check, ChevronDown } from 'lucide-react';
import { cx } from '../../ui';

type StepState = 'done' | 'now' | 'next';

/** The three steps for a kept follow-up, and the one sentence that says what happens next. */
export function keptSteps(
  d: OutboundMessage,
  person: Pick<Person, 'firstName' | 'linkedinConnectedOn'>,
  /** they were taken off the pipeline (core `offPipeline`): nothing goes to them on its own */
  off = false,
): { steps: { label: string; state: StepState }[]; caption: string; tone: 'calm' | 'tap' } | undefined {
  const state = afterAcceptState(d, person);
  if (!state) return undefined;
  const first = person.firstName?.trim() || 'They';
  if (state === 'accepted')
    return {
      steps: [
        { label: 'Request sent', state: 'done' },
        { label: `${first} accepted`, state: 'done' },
        { label: 'Your message', state: 'now' },
      ],
      caption: `${acceptedLine(person.firstName)}. Your message is ready.`,
      tone: 'tap',
    };
  const approved = !off && afterAcceptApproved(d);
  const edited = !off && afterAcceptEdited(d);
  return {
    steps: [
      { label: 'Request sent', state: 'done' },
      { label: `${first} accepts`, state: 'now' },
      { label: approved ? 'Goes on its own' : 'You send it', state: 'next' },
    ],
    caption: approved
      ? `Goes on its own about 5 minutes after ${first} accepts.`
      : edited
        ? `Edited, so you send it once ${first} accepts.`
        : off
          ? `Off your pipeline, so you send it once ${first} accepts.`
          : `Waits until ${first} accepts.`,
    tone: approved ? 'calm' : 'tap',
  };
}

function Dot({ state }: { state: StepState }) {
  if (state === 'done')
    return (
      <span
        className="grid h-[15px] w-[15px] shrink-0 place-items-center rounded-full bg-ink text-canvas"
        aria-hidden
      >
        <Check size={9} strokeWidth={3} />
      </span>
    );
  if (state === 'now')
    return (
      <span
        className="relative grid h-[15px] w-[15px] shrink-0 place-items-center rounded-full border border-ink"
        aria-hidden
      >
        <span className="h-[5px] w-[5px] rounded-full bg-ink motion-safe:animate-pulse" />
      </span>
    );
  return <span className="h-[15px] w-[15px] shrink-0 rounded-full border border-line" aria-hidden />;
}

export function DraftWaitCard({
  draft,
  person,
  plainLine,
  off,
  onOpen,
  onDiscard,
  openLabel,
}: {
  draft: OutboundMessage;
  person: Pick<Person, 'firstName' | 'linkedinConnectedOn'>;
  /** the one line for a draft that is not a kept follow-up ("Message you started 3 days ago, not sent yet.") */
  plainLine: string;
  onOpen: () => void;
  onDiscard: () => void;
  openLabel: string;
  /** they were taken off the pipeline: a kept follow-up waits for a tap */
  off?: boolean;
}) {
  const kept = keptSteps(draft, person, off);
  const words = (draft.bodyFinal ?? draft.bodyDraft).replace(/\s+/g, ' ').trim();
  return (
    <div
      className="group relative rounded-[var(--radius-card)] border border-line transition-colors hover:bg-canvas-2/60"
      data-testid="person-started-draft"
    >
      <button
        type="button"
        className="absolute inset-0 w-full cursor-pointer rounded-[var(--radius-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
        aria-expanded={false}
        aria-label={openLabel}
        onClick={onOpen}
        data-testid="person-continue-draft"
      />
      <div className="px-3.5 pb-3 pt-3">
        <div className="flex items-center gap-2">
          {kept ? (
            <ol
              className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px]"
              data-testid="person-wait-steps"
            >
              {kept.steps.map((s, i) => (
                <li key={s.label} className="flex min-w-0 items-center gap-1.5">
                  {i > 0 && (
                    <span
                      className={cx('h-px w-3 shrink-0 sm:w-5', s.state === 'next' ? 'bg-line' : 'bg-ink/40')}
                      aria-hidden
                    />
                  )}
                  <Dot state={s.state} />
                  <span
                    className={cx(
                      'truncate',
                      s.state === 'next'
                        ? 'text-ink-3'
                        : s.state === 'now'
                          ? 'font-medium text-ink'
                          : 'text-ink-2',
                      // on a phone only the step that matters keeps its words; the sentence under says the rest
                      s.state !== 'now' && 'max-sm:hidden',
                    )}
                  >
                    {s.label}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <span className="min-w-0 flex-1 text-[13px] text-ink-2 sm:truncate max-sm:line-clamp-2">
              {plainLine}
            </span>
          )}
          <button
            type="button"
            className="relative shrink-0 rounded px-1 text-[12px] text-ink-3 underline-offset-2 opacity-0 transition-opacity hover:text-ink hover:underline focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 group-hover:opacity-100 pointer-coarse:opacity-100"
            onClick={onDiscard}
            data-testid="person-discard-draft"
          >
            Discard draft
          </button>
          <ChevronDown size={15} aria-hidden className="shrink-0 text-ink-3" />
        </div>
        {kept && (
          <p
            className={cx('mt-2 text-[12.5px]', kept.tone === 'tap' ? 'text-ink' : 'text-ink-3')}
            data-testid="person-wait-caption"
          >
            {kept.caption}
          </p>
        )}
        {/* the words as a quote: the clamp sits on the text, so no half line shows under it */}
        <blockquote className="mt-2.5 rounded-[10px] bg-canvas-2 px-3 py-2 text-[13px] leading-relaxed text-ink-2">
          <span className="line-clamp-2">{words}</span>
        </blockquote>
      </div>
    </div>
  );
}
