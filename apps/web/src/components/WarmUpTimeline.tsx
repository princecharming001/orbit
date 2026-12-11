/**
 * What is queued up for one person's warm-up, as a short vertical timeline: each step with where it stands and its
 * date and time ("Viewed profile / Today, Dec 7 · 9:45 am", "Connection request / Tomorrow, Dec 8 · 10 am"), the
 * words of the connection note and of the follow-up in full under their steps, and two buttons at the foot. The same timeline everywhere a warm-up is
 * shown: opened in place on a pipeline card, on the person's page, and in the plan dialog.
 *
 * A warm-up Orbit runs needs nothing from the student. The note sits under the connection request and the follow-up
 * under its step; both are the student's to change until the request goes: click the words, type, and they save when
 * the field is left (the save is the approval of the new words). Two buttons: "Send request now" leaves the warm-up
 * steps out, "Stop warm-up" ends the run. A by-hand plan (the local copy, or LinkedIn not connected) lists the steps as the student's, with a link
 * to do each on LinkedIn, and says how Orbit would run it.
 */
import {
  autoDayLabel,
  autoRunLine,
  type CoffeeChat,
  LINKEDIN_NOTE_TARGET,
  type Person,
  type User,
  type WarmUpAction,
  type WarmUpPlan,
  wallKey,
  warmUpCommentState,
  warmUpProgress,
  warmUpSendStep,
  warmUpStopWords,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { approveAfterAccept } from '../engine/afterAccept';
import { markWarmUpAction } from '../engine/brief';
import { discardDraft, restoreDraft } from '../engine/drafts';
import { CONNECT_LINE } from '../engine/warmupOneClick';
import {
  followUpAfterRequest,
  sendWarmUpRequestNow,
  setWarmUpWords,
  skipWarmUpToRequest,
} from '../engine/warmupSend';
import { cx, useToast } from '../ui';
import { useStartWarmUp } from './StartWarmUp';
import { useStopWarmUp } from './WarmUpCard';
import { WarmUpCommentOk } from './WarmUpComment';

// ---- times ----------------------------------------------------------------------------------------------------------

function fmt(d: Date, o: Intl.DateTimeFormatOptions, tz?: string): string {
  try {
    return d.toLocaleString('en-US', { ...o, timeZone: tz || undefined });
  } catch {
    return d.toLocaleString('en-US', o);
  }
}

/** "10:12 am", in the student's time zone. */
export function clockAt(d: Date, tz?: string): string {
  return fmt(d, { hour: 'numeric', minute: '2-digit' }, tz).replace(/\s/g, ' ').toLowerCase();
}

/** A planned time to the quarter hour, since Orbit picks the minute: "10 am", "2:45 pm". */
export function clockAbout(d: Date, tz?: string): string {
  const q = new Date(Math.round(d.getTime() / 900_000) * 900_000);
  return clockAt(q, tz).replace(':00', '');
}

/** The day a step is planned for: "today", "tomorrow", "Tue". */
function dayWord(iso: string, now: Date, tz?: string): string {
  const day = autoDayLabel(iso, now, tz);
  if (day === 'Today' || day === 'Tomorrow') return day.toLowerCase();
  return fmt(new Date(iso), { weekday: 'short' }, tz);
}

/**
 * A step's date and time, always both: "Today, Dec 7 · 9:45 am", "Tomorrow, Dec 8 · 4:45 pm", "Thu, Dec 10 · 10 am".
 * A step that ran says its minute; a planned one to the quarter hour, since Orbit picks the minute. `time: false`
 * leaves the clock out (a step the student does by hand has a day, not an hour).
 */
export function stepWhen(
  iso: string,
  now: Date,
  tz?: string,
  o: { ran?: boolean; time?: boolean } = {},
): string {
  const d = new Date(iso);
  const diff = Math.round(
    (Date.parse(`${wallKey(d, tz)}T00:00:00Z`) - Date.parse(`${wallKey(now, tz)}T00:00:00Z`)) / 86_400_000,
  );
  const word =
    diff === 0
      ? 'Today'
      : diff === 1
        ? 'Tomorrow'
        : diff === -1
          ? 'Yesterday'
          : fmt(d, { weekday: 'short' }, tz);
  const date = `${word}, ${fmt(d, { month: 'short', day: 'numeric' }, tz)}`;
  if (o.time === false) return date;
  return `${date} · ${o.ran ? clockAt(d, tz) : clockAbout(d, tz)}`;
}

// ---- the rows -------------------------------------------------------------------------------------------------------

export type PlanStatus = 'done' | 'now' | 'later' | 'skipped';

export interface PlanRow {
  key: string;
  kind: WarmUpAction['kind'] | 'follow_up';
  /** who does the step: Orbit from the student's LinkedIn, or the student by hand */
  who: 'orbit' | 'you';
  status: PlanStatus;
  /** "Viewed profile", "Connection request" */
  text: string;
  /** "Today, Dec 7 · 9:45 am", "Tomorrow, Dec 8 · 10 am", "A few minutes after Bach accepts" */
  when?: string;
  /** a line under the step: why it was left out */
  note?: string;
  /** the post the like went on: its first words, as a link */
  post?: { excerpt?: string; url?: string };
  /** a step that is the student's to do: where to do it on LinkedIn */
  url?: string;
  /** the action a by-hand step marks done */
  actionId?: string;
}

export interface FollowUpKept {
  id: string;
  text: string;
  sendAt?: string;
  sent?: boolean;
}

const STEP_WORDS: Record<WarmUpAction['kind'], { done: string; orbit: string; you: string }> = {
  view_profile: { done: 'Viewed profile', orbit: 'View profile', you: 'Look at their profile' },
  react_post: { done: 'Liked a post', orbit: 'Like a post', you: 'React to one recent post' },
  comment_post: {
    done: 'Commented on a post',
    orbit: 'Comment on a post',
    you: 'Comment on a post, if one is worth it',
  },
  follow: { done: 'Followed them', orbit: 'Follow them', you: 'Follow them' },
  connect: { done: 'Request sent', orbit: 'Connection request', you: 'Send the connection request' },
  message: { done: 'Your message', orbit: 'Your message', you: 'Send your message' },
};

/**
 * The timeline's rows: one per step, and for a warm-up that ends with a request, the follow-up after the accept. A
 * step Orbit ran or runs carries its time; a step left to the student (by hand, or handed back when Orbit stopped)
 * carries its day and a link to LinkedIn.
 */
export function warmUpPlanRows(o: {
  chat: Pick<CoffeeChat, 'stage' | 'warmUp' | 'connectionRequestedAt'>;
  person: Pick<Person, 'firstName' | 'displayName' | 'linkedinConnectedOn'>;
  now: Date;
  tz?: string;
  /** the follow-up kept for after the accept, once the request has gone */
  followUp?: FollowUpKept;
}): PlanRow[] {
  const plan = o.chat.warmUp;
  if (!plan) return [];
  const auto = plan.auto;
  const first = o.person.firstName?.trim() || o.person.displayName.split(' ')[0] || 'they';
  const today = wallKey(o.now, o.tz);
  let nextSeen = false;
  const rows: PlanRow[] = plan.actions.map((a) => {
    const closed = !!a.doneAt || !!a.skippedAt;
    const who: PlanRow['who'] = auto && (auto.status === 'running' || closed) ? 'orbit' : 'you';
    const due = wallKey(new Date(a.dueAt), o.tz) <= today;
    const status: PlanStatus = a.doneAt
      ? 'done'
      : a.skippedAt
        ? 'skipped'
        : !nextSeen && (who === 'orbit' || due)
          ? 'now'
          : 'later';
    if (!closed) nextSeen = true;
    const words = STEP_WORDS[a.kind];
    const row: PlanRow = {
      key: a.id,
      kind: a.kind,
      who,
      status,
      text: a.doneAt ? words.done : who === 'orbit' ? words.orbit : words.you,
    };
    if (a.doneAt) row.when = stepWhen(a.doneAt, o.now, o.tz, { ran: true });
    else if (a.skippedAt) row.note = a.autoNote ?? (auto ? 'Left out.' : 'You skipped this step.');
    else if (who === 'orbit') row.when = stepWhen(a.dueAt, o.now, o.tz);
    else row.when = stepWhen(a.dueAt, o.now, o.tz, { time: false });
    if (a.kind === 'react_post' && !a.skippedAt) {
      if (auto?.postExcerpt || auto?.postUrl) row.post = { excerpt: auto.postExcerpt, url: auto.postUrl };
      else if (a.doneAt && a.note) row.post = { excerpt: a.note };
    }
    if (who === 'you' && !closed) {
      row.url = a.url;
      row.actionId = a.id;
    }
    return row;
  });
  // the follow-up: only after a request, never after a message the student sends themselves
  const send = warmUpSendStep(plan);
  if (send?.kind === 'connect' && !send.skippedAt) {
    const kept = o.followUp;
    const planned = auto?.status === 'running' ? auto.followUp : undefined;
    const accepted = !!o.person.linkedinConnectedOn;
    if (kept || planned || auto?.status === 'running' || (!auto && !send.doneAt))
      rows.push({
        key: 'follow_up',
        kind: 'follow_up',
        who: 'orbit',
        status: kept?.sent ? 'done' : send.doneAt && accepted ? 'now' : 'later',
        text: kept?.sent ? 'Follow-up sent' : 'Follow-up',
        when: kept?.sent
          ? kept.sendAt
            ? stepWhen(kept.sendAt, o.now, o.tz, { ran: true })
            : undefined
          : kept?.sendAt && accepted
            ? stepWhen(kept.sendAt, o.now, o.tz)
            : `A few minutes after ${first} accept${first === 'they' ? '' : 's'}`,
      });
  }
  return rows;
}

// ---- the one line ---------------------------------------------------------------------------------------------------

/**
 * Where a by-hand warm-up stands, in one short line: whose turn it is and when the request goes.
 *
 *   Your turn · day 1 of 2          a step is due today
 *   Your turn · send the request    the last step is due
 *   Day 1 of 2 · request tomorrow   nothing to do until then
 */
export function byHandLine(plan: WarmUpPlan, now: Date, tz?: string): string {
  const p = warmUpProgress(plan, now, tz);
  const send = p.sendStep;
  if (p.sent) return send?.kind === 'message' ? 'Message sent' : 'Request sent';
  const what = send?.kind === 'message' ? 'message' : 'request';
  if (p.ready) return `Your turn · send the ${what}`;
  const first = plan.actions[0];
  const from = wallKey(new Date(first ? (first.doneAt ?? first.dueAt) : plan.startedAt), tz);
  const day = wallKey(now, tz) > from ? 2 : 1;
  const next = p.nextAction;
  if (next && next !== send && wallKey(new Date(next.dueAt), tz) <= wallKey(now, tz))
    return `Your turn · day ${day} of 2`;
  return send ? `Day ${day} of 2 · ${what} ${dayWord(send.dueAt, now, tz)}` : `Day ${day} of 2`;
}

/**
 * Where a warm-up stands, in one short line: the same words on the pipeline card, the person's page and the plan.
 *
 *   Day 1 of 2 · request goes tomorrow about 10 am        Orbit is warming up someone active on LinkedIn
 *   Not active on LinkedIn lately · request goes today    no warm-up stages for them
 *   Request sent · waiting for Bach to accept
 *   Bach accepted · follow-up goes about 3:45 pm
 *   Your turn · day 1 of 2                                a by-hand plan
 */
export function warmUpStatusLine(o: {
  chat: Pick<CoffeeChat, 'stage' | 'warmUp' | 'connectionRequestedAt'>;
  person: Pick<Person, 'firstName' | 'linkedinConnectedOn'>;
  now: Date;
  tz?: string;
  followUp?: FollowUpKept | null;
}): string {
  const plan = o.chat.warmUp;
  if (!plan) return '';
  const first = o.person.firstName?.trim() || 'them';
  const Name = first === 'them' ? 'They' : first;
  const send = warmUpSendStep(plan);
  const requestOut = (send?.kind === 'connect' && !!send.doneAt) || !!o.chat.connectionRequestedAt;
  if (requestOut) {
    // the chat has moved on (they answered, a call is set): the warm-up is simply over
    if (!['identified', 'warming', 'outreach_sent'].includes(o.chat.stage)) return 'Warm-up done';
    if (o.followUp?.sent) return `${Name} accepted · follow-up sent`;
    if (o.person.linkedinConnectedOn)
      return o.followUp?.sendAt
        ? `${Name} accepted · follow-up goes about ${clockAt(new Date(o.followUp.sendAt), o.tz)}`
        : `${Name} accepted`;
    return `Request sent · waiting for ${first} to accept`;
  }
  const auto = plan.auto;
  if (auto && auto.status !== 'stopped')
    return autoRunLine(plan, o.now, o.tz, (d) => clockAbout(d, o.tz), o.person.firstName);
  if (o.chat.stage !== 'warming') return auto ? 'Warm-up stopped' : 'Warm-up';
  return byHandLine(plan, o.now, o.tz);
}

// ---- words the student can change ------------------------------------------------------------------------------------

/**
 * A few lines of the student's words, shown in full. Click (or Enter) to change them; they save when the field is
 * left. Escape puts back what was there. `max` counts the characters as they type.
 */
function EditableWords({
  label,
  value,
  empty,
  hint,
  max,
  onSave,
  testId,
}: {
  label: string;
  value: string;
  /** what the place says when there are no words */
  empty: string;
  hint?: string;
  max?: number;
  /** unset: the words can no longer be changed */
  onSave?: (text: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  testId: string;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const [saving, setSaving] = useState(false);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!editing) setText(value);
  }, [value, editing]);
  const save = async () => {
    setEditing(false);
    if (cancelled.current) {
      cancelled.current = false;
      setText(value);
      return;
    }
    const next = text.trim();
    if (!onSave || next === value.trim()) return;
    if (max && next.length > max) {
      toast.push({ text: `Keep it under ${max} characters.`, tone: 'bad' });
      setText(value);
      return;
    }
    setSaving(true);
    const r = await onSave(next).catch(() => ({
      ok: false as const,
      message: 'Could not save it. Try again.',
    }));
    setSaving(false);
    if (!r.ok) {
      toast.push({ text: r.message, tone: 'bad' });
      setText(value);
    }
  };
  const over = !!max && text.trim().length > max;
  return (
    <div data-testid={testId}>
      <div className="flex items-baseline justify-end gap-2 text-[11.5px] text-ink-3">
        <span className="sr-only">{label}</span>
        {editing && max ? (
          <span className={cx('tabular', over && 'text-bad')} data-testid={`${testId}-count`}>
            {text.trim().length}/{max}
          </span>
        ) : saving ? (
          <span>Saving</span>
        ) : null}
      </div>
      {editing ? (
        <textarea
          // biome-ignore lint/a11y/noAutofocus: the field opens because the student asked to edit these words
          autoFocus
          value={text}
          rows={Math.min(8, Math.max(2, Math.ceil(text.length / 34)))}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            // Escape leaves the field and keeps the old words; it does not close the card around it
            e.stopPropagation();
            cancelled.current = true;
            e.currentTarget.blur();
          }}
          aria-label={label}
          className="mt-0.5 block w-full resize-none rounded-md border border-line bg-canvas px-2 py-1.5 text-[12.5px] leading-snug text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
          data-testid={`${testId}-input`}
        />
      ) : onSave ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="mt-0.5 block w-full min-h-9 max-sm:min-h-11 pointer-coarse:min-h-11 rounded-md border border-transparent bg-canvas-2 px-2 py-1.5 text-left text-[12.5px] leading-snug text-ink whitespace-pre-wrap break-words hover:border-line focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label={`${label}. Edit`}
          title="Click to edit"
          data-testid={`${testId}-text`}
        >
          {value.trim() ? value : <span className="text-ink-3">{empty}</span>}
        </button>
      ) : (
        <p
          className="mt-0.5 rounded-md bg-canvas-2 px-2 py-1.5 text-[12.5px] leading-snug text-ink-2 whitespace-pre-wrap break-words"
          data-testid={`${testId}-text`}
        >
          {value.trim() ? value : <span className="text-ink-3">{empty}</span>}
        </p>
      )}
      {hint && <p className="mt-1 text-[11.5px] text-ink-3">{hint}</p>}
    </div>
  );
}

// ---- the timeline ---------------------------------------------------------------------------------------------------

/** A quiet text action: underlined, a full touch target on a phone. `quietBare` sits inside a line of text. */
const quietBare =
  'relative inline-flex h-8 items-center rounded-md text-[12.5px] text-ink-2 underline underline-offset-2 decoration-line hover:text-ink hover:decoration-ink-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:h-11 pointer-coarse:h-11 disabled:opacity-50';
const buttonBase =
  'inline-flex h-9 items-center justify-center rounded-lg px-3.5 text-[13px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:h-11 pointer-coarse:h-11 disabled:opacity-50';
/** the one thing the card is for: send the request now */
const primaryButton = `${buttonBase} bg-accent text-[#fdfcfc] shadow-[var(--shadow-pill)] hover:bg-accent-2`;
/** the other way out: end the warm-up */
const secondaryButton = `${buttonBase} border border-line bg-canvas text-ink-2 hover:bg-canvas-2 hover:text-ink`;

function Dot({ status }: { status: PlanStatus }) {
  return (
    <span
      className={cx(
        'relative z-[1] mt-[3px] block size-[9px] shrink-0 rounded-full',
        status === 'done'
          ? 'bg-accent'
          : status === 'now'
            ? 'border-[1.5px] border-accent bg-canvas'
            : status === 'skipped'
              ? 'bg-line'
              : 'border-[1.5px] border-ink-3/40 bg-canvas',
      )}
      aria-hidden
    />
  );
}

export function WarmUpTimeline({
  user,
  person,
  chat,
  now = new Date(),
  canAuto,
  onNavigate,
  className,
}: {
  user: User;
  person: Person;
  chat: CoffeeChat;
  now?: Date;
  /** Orbit can run warm-ups for this student (an Orbit account with their LinkedIn connected) */
  canAuto: boolean;
  /** called when a link leaves for another page (the dialog closes itself) */
  onNavigate?: () => void;
  className?: string;
}) {
  const toast = useToast();
  const { stop, stopping } = useStopWarmUp(user);
  const { start, busy } = useStartWarmUp();
  const [sending, setSending] = useState(false);
  const plan = chat.warmUp;
  const send = plan ? warmUpSendStep(plan) : undefined;
  const requestOut = !!send?.doneAt || !!chat.connectionRequestedAt;
  const kept = useLiveQuery(
    async () => (requestOut ? ((await followUpAfterRequest(person.id)) ?? null) : null),
    [person.id, requestOut],
  );
  if (!plan) return null;
  const auto = plan.auto;
  const first = person.firstName || 'them';
  const running = auto?.status === 'running';
  const warming = chat.stage === 'warming';
  const rows = warmUpPlanRows({ chat, person, now, tz: user.timezone, followUp: kept ?? undefined });
  const open = plan.actions.some((a) => !a.doneAt && !a.skippedAt);
  const byHand = warming && open && !requestOut && (!auto || auto.status === 'stopped');
  const canEdit = running && send?.kind === 'connect' && !send.doneAt && !send.skippedAt;
  const showWords = send?.kind === 'connect' && (!!auto || requestOut) && !send.skippedAt;
  const waiting = requestOut && !person.linkedinConnectedOn && !kept?.sent;
  const canStop = running || byHand;
  /** the kept follow-up is dropped (it is the student's own draft: the same as deleting it in Drafts), with Undo */
  const cancelFollowUp = async (draftId: string) => {
    if (!(await discardDraft(draftId))) return;
    toast.push({
      text: `Follow-up to ${first} cancelled.`,
      action: { label: 'Undo', onClick: () => void restoreDraft(draftId) },
    });
  };
  // answered at once: the line says it is on its way the moment it is pressed, and a refusal is told when it comes
  const sendNow = async () => {
    if (sending) return;
    setSending(true);
    try {
      if (running) {
        toast.push({ text: `Orbit sends ${first} the request in the next few minutes.`, tone: 'good' });
        const r = await sendWarmUpRequestNow(user, chat.id);
        if (!r.ok) toast.push({ text: r.message, tone: 'bad' });
      } else await skipWarmUpToRequest(user.id, chat.id);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className={cx('text-[12.5px] text-ink-2', className)} data-testid="warmup-timeline">
      {auto?.status === 'stopped' && (
        <p className="mb-2 text-ink-2" data-testid="warmup-stopped-line">
          {warmUpStopWords(auto.stopReason, first)}
        </p>
      )}
      <ol className="relative space-y-2.5" data-testid="warmup-plan-steps">
        {/* the line the dots sit on */}
        <span className="absolute left-[4px] top-2 bottom-2 w-px bg-line" aria-hidden />
        {rows.map((r) => (
          <li
            key={r.key}
            className="relative flex gap-2.5"
            data-testid={`warmup-plan-step-${r.kind}`}
            data-status={r.status}
            data-who={r.who}
          >
            <Dot status={r.status} />
            <div className="min-w-0 flex-1 leading-snug">
              <span
                className={cx(r.status === 'skipped' ? 'text-ink-3' : 'text-ink')}
                data-testid="warmup-plan-step-text"
              >
                {r.text}
              </span>
              {r.when && (
                <span className="block text-[12px] text-ink-3" data-testid="warmup-plan-when">
                  {r.when}
                </span>
              )}
              {r.post &&
                (r.post.url ? (
                  <a
                    href={r.post.url}
                    target="_blank"
                    rel="noreferrer"
                    className="relative block truncate text-ink-3 underline underline-offset-2 decoration-line hover:text-ink"
                    title="Open the post on LinkedIn"
                    data-testid="warmup-plan-post"
                  >
                    {r.post.excerpt ? `"${r.post.excerpt}"` : 'The post'}
                  </a>
                ) : (
                  r.post.excerpt && (
                    <span className="block truncate text-ink-3" data-testid="warmup-plan-post">
                      "{r.post.excerpt}"
                    </span>
                  )
                ))}
              {r.note && <span className="block text-ink-3">{r.note}</span>}
              {r.url && r.status === 'now' && (
                <span className="mt-0.5 flex flex-wrap items-center gap-x-3">
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noreferrer"
                    className={quietBare}
                    data-testid="warmup-step-open"
                  >
                    Open on LinkedIn
                  </a>
                  {r.kind !== 'connect' && r.kind !== 'message' && r.actionId && (
                    <button
                      type="button"
                      className={quietBare}
                      onClick={() => void markWarmUpAction(user.id, chat.id, r.actionId!, true)}
                      data-testid="warmup-step-done"
                    >
                      Done
                    </button>
                  )}
                </span>
              )}
              {/* the words belong to their step: the note to the request, the follow-up to the follow-up */}
              {showWords && r.kind === 'connect' && (
                <div className="mt-1.5" data-testid="warmup-words">
                  <EditableWords
                    label={requestOut ? 'Note sent with the request' : 'Note with the request'}
                    value={auto?.note ?? ''}
                    empty={canEdit ? 'Add a note (optional)' : 'No note'}
                    max={LINKEDIN_NOTE_TARGET}
                    onSave={canEdit ? (text) => setWarmUpWords(user, chat.id, { note: text }) : undefined}
                    testId="warmup-note"
                  />
                </div>
              )}
              {showWords && r.kind === 'follow_up' && (
                <div className="mt-1.5">
                  {requestOut ? (
                    kept && (
                      <>
                        <EditableWords
                          label={kept.sent ? 'Follow-up sent' : `Follow-up after ${first} accepts`}
                          value={kept.text}
                          empty="No follow-up"
                          onSave={
                            waiting
                              ? async (text) => {
                                  const r = await approveAfterAccept(user, kept.id, text);
                                  return r.ok ? r : { ok: false as const, message: r.error };
                                }
                              : undefined
                          }
                          testId="warmup-follow-up"
                        />
                        {waiting && (
                          <button
                            type="button"
                            onClick={() => void cancelFollowUp(kept.id)}
                            className="mt-1 inline-flex h-8 items-center gap-1 rounded-md px-1.5 text-[12.5px] text-ink-3 hover:bg-canvas-2 hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:h-11 pointer-coarse:h-11"
                            data-testid="warmup-follow-up-cancel"
                          >
                            <X size={13} aria-hidden />
                            Cancel follow-up
                          </button>
                        )}
                      </>
                    )
                  ) : (
                    <EditableWords
                      label={`Follow-up after ${first} accepts`}
                      value={auto?.followUp ?? ''}
                      empty={canEdit ? 'Add a follow-up' : 'No follow-up'}
                      onSave={
                        canEdit ? (text) => setWarmUpWords(user, chat.id, { followUp: text }) : undefined
                      }
                      testId="warmup-follow-up"
                    />
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>

      {/* a run from before: the comment Orbit drafted still waits for the student's OK of its words */}
      {warmUpCommentState(plan).state === 'waiting' && (
        <div className="mt-3 rounded-lg bg-canvas-2 px-3 py-2" data-testid="warmup-plan-comment">
          <WarmUpCommentOk user={user} chat={chat} now={now} />
        </div>
      )}

      {byHand &&
        (canAuto ? (
          <p
            className="mt-3 flex flex-wrap items-center gap-x-1.5 text-ink-3"
            data-testid="warmup-run-it-line"
          >
            <span>Orbit can run this for you.</span>
            <button
              type="button"
              className={cx(quietBare, 'text-accent decoration-accent/40')}
              disabled={busy === person.id}
              onClick={() => void start(person.id, chat.source)}
              data-testid="warmup-run-it"
            >
              Run it
            </button>
          </p>
        ) : (
          <p
            className="mt-3 flex flex-wrap items-center gap-x-1.5 text-ink-3"
            data-testid="warmup-connect-line"
          >
            <span>{CONNECT_LINE}</span>
            <Link
              to="/settings/integrations"
              onClick={onNavigate}
              className={cx(quietBare, 'text-accent decoration-accent/40')}
              data-testid="warmup-connect"
            >
              Connect
            </Link>
          </p>
        ))}

      <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="warmup-actions">
        {warming && !requestOut && send?.kind === 'connect' && (canEdit || byHand) && (
          <button
            type="button"
            className={primaryButton}
            onClick={() => void sendNow()}
            data-testid="warmup-send-now"
          >
            Send request now
          </button>
        )}
        {canStop && (
          <button
            type="button"
            className={secondaryButton}
            disabled={stopping === chat.id}
            onClick={() => stop(chat, first)}
            data-testid="warmup-plan-stop"
          >
            Stop warm-up
          </button>
        )}
      </div>
    </div>
  );
}
