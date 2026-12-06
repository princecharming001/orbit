/**
 * A warm-up's progress as a thin segmented bar: one segment per step, with a small node where each step falls, the
 * connection request last. Done steps are filled, the next step has a ring, later steps are light. A step left out
 * on the way reads as passed once a later step is done or next, so the bar is full up to where the warm-up stands,
 * with no grey gap; the line up to the next step is filled too. Hovering or focusing a node names the step with its
 * day ("Viewed Sean's profile · Mon", "Connection request · Tue"); a click or a tap on it opens the plan (`onOpen`).
 * `plain` draws the bar alone, with nothing to press: the face of a pipeline card.
 *
 * Used wherever a warm-up's progress shows: the pipeline card, the person page's warm-up card and the plan's header.
 */
import {
  type CoffeeChat,
  WARMUP_STEP_NOTE_WORDS,
  type WarmUpAction,
  type WarmUpStepNote,
  warmUpCommentState,
  warmUpSendStep,
} from '@orbit/core';
import { Fragment } from 'react';
import { cx } from '../ui';
import { Tooltip } from '../ui/Tooltip';

export type ProgressState = 'done' | 'next' | 'later' | 'skipped';

export interface ProgressStep {
  key: string;
  state: ProgressState;
  /** the words of its tooltip and its name */
  text: string;
}

/** Why a step was skipped, in a few words after "Skipped: ". */
const SKIP_WORDS: Record<WarmUpStepNote, string> = {
  post_gone: 'the post is gone',
  failed: 'LinkedIn did not take it',
  unconfirmed: 'LinkedIn did not confirm it',
  already_reacted: 'you had already reacted',
  stopped: 'the warm-up stopped',
  no_profile: 'no LinkedIn profile found',
  not_approved: 'the comment had no OK',
  left_out: 'you left the comment out',
  sent_no_note: 'the request went with no note',
  request_unconfirmed: 'LinkedIn did not confirm the request',
  request_refused: 'LinkedIn did not take the request',
  already_requested: 'a request was already waiting',
  moved_limit: 'moved to stay under the daily limit',
  message_ready: 'your message is in Drafts',
  sent_sooner: 'you sent the request sooner',
};

const noteOf = (words: string | undefined): WarmUpStepNote | undefined =>
  (Object.entries(WARMUP_STEP_NOTE_WORDS) as [WarmUpStepNote, string][]).find(([, w]) => w === words)?.[0];

/** "Mon", or "today" for a step still to come today, in the student's time zone. */
function dayWord(iso: string, now: Date, tz?: string, upcoming = false): string {
  const key = (d: Date) => {
    try {
      return d.toLocaleDateString('en-CA', { timeZone: tz || undefined });
    } catch {
      return d.toLocaleDateString('en-CA');
    }
  };
  const d = new Date(iso);
  if (upcoming && key(d) <= key(now)) return 'today';
  try {
    return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: tz || undefined });
  } catch {
    return d.toLocaleDateString('en-US', { weekday: 'short' });
  }
}

function stepText(a: WarmUpAction, whose: string, waiting: boolean, day: string): string {
  if (a.skippedAt && !a.doneAt) {
    const note = noteOf(a.autoNote);
    return `Left out: ${note ? SKIP_WORDS[note] : 'you skipped it'}`;
  }
  const done = !!a.doneAt;
  switch (a.kind) {
    case 'view_profile':
      return `${done ? 'Viewed' : 'View'} ${whose} profile · ${day}`;
    case 'react_post':
      return `${done ? 'Liked' : 'Like'} their post · ${day}`;
    case 'comment_post':
      return done
        ? `Commented on that post · ${day}`
        : `Comment on that post · ${waiting ? 'waiting for your OK' : day}`;
    case 'connect':
      return done ? `Connection request sent · ${day}` : `Connection request · ${day}`;
    case 'message':
      return done ? `Your message sent · ${day}` : `Your message · ${day}`;
    default:
      return `${done ? 'Followed' : 'Follow'} them · ${day}`;
  }
}

/**
 * The bar's steps for a chat's warm-up, in order, with the words each node says: the whole way from the profile view
 * to the first message, so every step there is and will be has its node. A like or a comment the plan has none of
 * (nothing recent to act on) is still a node, skipped and saying why; with the chat, the student's first message is
 * the last node.
 */
export function warmUpProgressSteps(o: {
  plan: NonNullable<CoffeeChat['warmUp']>;
  firstName: string;
  now?: Date;
  tz?: string;
  /** the chat the warm-up is for: its first message becomes the last node */
  chat?: Pick<CoffeeChat, 'firstOutreachAt'>;
  /** already connected on LinkedIn: the last node is the message alone, not a request and a message */
  connected?: boolean;
}): ProgressStep[] {
  const now = o.now ?? new Date();
  const first = o.firstName.trim() || 'their';
  const whose = first === 'their' ? 'their' : /s$/i.test(first) ? `${first}'` : `${first}'s`;
  const waiting = warmUpCommentState(o.plan).state === 'waiting';
  let nextSeen = false;
  const out: ProgressStep[] = o.plan.actions.map((a) => {
    const open = !a.doneAt && !a.skippedAt;
    const state: ProgressState = a.doneAt ? 'done' : a.skippedAt ? 'skipped' : nextSeen ? 'later' : 'next';
    if (open) nextSeen = true;
    const day = dayWord(a.doneAt ?? a.dueAt, now, o.tz, open);
    return { key: a.id, state, text: stepText(a, whose, waiting && a.kind === 'comment_post', day) };
  });
  // the plan ends with its own last step, the connection request (or the message): nothing is added after it
  if (warmUpSendStep(o.plan)) return out;
  // below: a plan from before the request was the last step
  // Orbit's plan for someone who posted nothing lately is the view alone: the like and the comment still have their
  // nodes, saying why they are skipped
  if (o.plan.auto && !o.plan.actions.some((a) => a.kind === 'react_post' || a.kind === 'comment_post'))
    out.push(
      { key: 'no_post_like', state: 'skipped', text: 'Skipped: no recent post to like' },
      { key: 'no_post_comment', state: 'skipped', text: 'Skipped: no recent post to comment on' },
    );
  if (o.chat) {
    const what = o.connected ? 'first message' : 'connection request and first message';
    const sent = o.chat.firstOutreachAt;
    const ready = o.plan.auto?.status === 'done' || Date.parse(o.plan.readyAt) <= now.getTime();
    out.push(
      sent
        ? { key: 'message', state: 'done', text: `Sent your ${what} · ${dayWord(sent, now, o.tz)}` }
        : {
            key: 'message',
            state: nextSeen ? 'later' : 'next',
            text: ready
              ? `Your ${what} · ready for you to send`
              : `Then your ${what} · ${dayWord(o.plan.readyAt, now, o.tz, true)}`,
          },
    );
  }
  return out;
}

/**
 * Which steps the bar draws filled: the done ones, and a skipped one that the warm-up has gone past (a later step is
 * done or next). A skipped step still to come stays light; its words still say it was skipped.
 */
export function filledSteps(steps: ProgressStep[]): boolean[] {
  let reached = -1;
  steps.forEach((s, i) => {
    if (s.state === 'done' || s.state === 'next') reached = i;
  });
  return steps.map((s, i) => s.state === 'done' || (s.state === 'skipped' && i < reached));
}

export function WarmUpProgress({
  steps,
  auto,
  onOpen,
  plain,
  className,
}: {
  steps: ProgressStep[];
  /** Orbit runs it: done steps in the accent colour (by hand: in grey) */
  auto: boolean;
  /** a click or tap on a node: the plan */
  onOpen?: () => void;
  /** the bar alone, slim, with nothing to press or hover: a card's face */
  plain?: boolean;
  className?: string;
}) {
  if (!steps.length) return null;
  const filled = filledSteps(steps);
  const done = filled.filter(Boolean).length;
  if (plain)
    return (
      <div
        className={cx('flex items-center gap-[3px] h-[3px]', className)}
        role="img"
        aria-label={`Warm-up steps, ${done} of ${steps.length} done`}
        data-testid="warmup-bar"
      >
        {steps.map((s, i) => (
          <span
            key={s.key}
            className={cx(
              'h-[3px] flex-1 rounded-full',
              filled[i]
                ? auto
                  ? 'bg-accent'
                  : 'bg-ink-3'
                : s.state === 'next'
                  ? 'bg-accent/35'
                  : 'bg-line-2',
            )}
            data-testid="warmup-bar-segment"
            data-state={s.state}
            data-filled={filled[i] || undefined}
          />
        ))}
      </div>
    );
  return (
    <div
      className={cx('relative z-20 flex items-center h-[7px]', className)}
      role="group"
      aria-label={`Warm-up steps, ${done} of ${steps.length} done`}
      data-testid="warmup-bar"
    >
      {steps.map((s, i) => (
        <Fragment key={s.key}>
          <span
            className={cx(
              'h-[3px] min-w-[6px] flex-1 rounded-full mr-[3px]',
              // the line up to the next step is filled once the step before it is: the bar reads "you are here"
              filled[i] || (s.state === 'next' && i > 0 && filled[i - 1])
                ? auto
                  ? 'bg-accent'
                  : 'bg-ink-3'
                : 'bg-line-2',
            )}
            aria-hidden
            data-testid="warmup-bar-segment"
            data-state={s.state}
            data-filled={filled[i] || (s.state === 'next' && i > 0 && filled[i - 1]) || undefined}
          />
          <Tooltip text={s.text} className="inline-flex shrink-0 -my-[8.5px] -ml-[8.5px] -mr-[5.5px]">
            <button
              type="button"
              // the dot is 7px; the target around it is 24px, for a pointer, a finger and a focus ring
              className="group/node grid size-6 place-items-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              aria-label={s.text}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onOpen?.();
              }}
              data-testid="warmup-bar-node"
              data-state={s.state}
              data-filled={filled[i] || undefined}
            >
              <span
                className={cx(
                  'block size-[7px] rounded-full transition-transform group-hover/node:scale-125 group-focus-visible/node:scale-125',
                  filled[i]
                    ? auto
                      ? 'bg-accent'
                      : 'bg-ink-3'
                    : s.state === 'next'
                      ? 'bg-canvas border-[1.5px] border-accent'
                      : s.state === 'skipped'
                        ? 'bg-line'
                        : 'bg-canvas border border-line',
                )}
                aria-hidden
              />
            </button>
          </Tooltip>
        </Fragment>
      ))}
    </div>
  );
}
