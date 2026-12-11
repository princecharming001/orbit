/**
 * Drafts to send, written out in full where the student is (the Drafts panel, a draft written inside a routes
 * card): who it goes to and how, the subject for a new email, the whole message in a box that grows with it, and Send.
 * "Send all 3 now" sends each one at once, one after another, with no spacing and no schedule.
 *
 * Every send is the student's own click, and goes through send_draft's confirmation and approval like a draft card's
 * own Send (CardActions.sendDraft), so the daily limits, cooldowns and the LinkedIn rules hold the same. The drafts
 * already live in Drafts: one not sent simply stays there, with the edits made here.
 */
import type { OutboundMessage } from '@orbit/core';
import { MESSAGE_KIND_LABELS, PACING_ENABLED } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ChevronDown, X } from 'lucide-react';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { InPanel } from '../../../components/BackLink';
import { KeptFollowUpBox } from '../../../components/ConnectComposer';
import { OutboxStatus } from '../../../components/DraftEditor';
import { previewText } from '../../../components/previewText';
import { DraftScheduledLine, ScheduleButton, useCanSchedule } from '../../../components/ScheduleSend';
import { useFitHeight } from '../../../components/useFitHeight';
import { db } from '../../../db/schema';
import { followUpFacts } from '../../../engine/afterAccept';
import { batchCanSend } from '../../../engine/batch';
import { discardDraft, restoreDraft, setDraftText } from '../../../engine/drafts';
import { whenWords } from '../../../engine/pickTime';
import { isScheduled } from '../../../engine/queue';
import { scheduleAt, scheduleOne } from '../../../engine/scheduledSends';
import { connectionNoteFor, draftEnvelope, withoutNote } from '../../../engine/send';
import { useSession } from '../../../state/session';
import { Avatar, Button, ChannelMark, cx, SendVia, useToast } from '../../../ui';
import type { CardActions } from './ResultCard';
import { SendAll } from './SendAll';

/** The statuses a draft can still be sent from. */
const OPEN = new Set(['draft', 'failed', 'cancelled']);

export interface DraftText {
  body: string;
  subject: string;
}

/** What happened when Send was pressed: still going, or the reason it did not go. */
export interface SendState {
  state: 'sending' | 'failed';
  error?: string;
}

/** The text a draft opens with: what the student last saved, without the note an intro ask carries apart. */
export function textOf(d: OutboundMessage): DraftText {
  return { body: withoutNote(d.bodyFinal ?? d.bodyDraft, d.forwardNote), subject: d.subject ?? '' };
}

/**
 * What the draft still asks for, said once: a resume is missing only while none is attached (CA-21: Lena's card said
 * "Still needs: resume" with her resume on the message).
 */
export function stillNeeds(d: Pick<OutboundMessage, 'needsInput' | 'attachments'>): string[] {
  return (d.needsInput ?? []).filter((n) => !(n === 'resume' && d.attachments?.length));
}

/** The message's first line worth reading: past the greeting ("Hi Lena,"), cut to fit one row. */
export function firstLineOf(body: string, max = 120): string {
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const greeting = /^(hi|hey|hello|dear|good (morning|afternoon|evening))\b[^.?]*[,!]?$/i;
  const line = lines.find((l) => !greeting.test(l)) ?? lines[0] ?? '';
  return previewText(line, max);
}

/** An email carries a subject (a reply goes out under its thread's, whatever is passed). */
const hasSubject = (d: OutboundMessage) => d.channel === 'gmail';

/** The drafts as stored now, in the order given (a sent or removed one keeps its place). */
function useLiveDrafts(ids: string[]): OutboundMessage[] | undefined {
  const key = ids.join(',');
  return useLiveQuery(
    async () => (await db.outbound.bulkGet(ids)).filter((d): d is OutboundMessage => !!d),
    [key],
  );
}

/** A box that grows with its text, so the whole message reads without scrolling inside it. */
function GrowingText({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const id = useId();
  // as tall as the message, and again when the box changes width, so the sign-off is never cut off
  useFitHeight(id, [value]);
  return (
    <textarea
      id={id}
      aria-label={label}
      value={value}
      disabled={disabled}
      rows={3}
      onChange={(e) => onChange(e.target.value)}
      className="block w-full resize-none overflow-hidden rounded-[6px] border border-line bg-canvas px-3 py-2 text-[13.5px] leading-[1.55] text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-60"
      data-testid="send-list-body"
    />
  );
}

/** Edits are kept as they are typed, so a draft left unsent is in Drafts as the student last wrote it. */
function useSaveEdits(draft: OutboundMessage | undefined, text: DraftText | undefined) {
  const latest = useRef({ draft, text });
  latest.current = { draft, text };
  useEffect(() => {
    if (!draft || !text || draft.status !== 'draft') return;
    const t = setTimeout(() => void setDraftText(draft.id, { body: text.body, subject: text.subject }), 400);
    return () => clearTimeout(t);
  }, [draft, text]);
  useEffect(
    () => () => {
      const { draft: d, text: t } = latest.current;
      if (d?.status === 'draft' && t) void setDraftText(d.id, { body: t.body, subject: t.subject });
    },
    [],
  );
}

/**
 * One draft, written out: the person (their name opens their profile) and how it goes, the subject for a new email,
 * the message, and Send. Once it went, the status in its place.
 */
export function DraftItem({
  draft,
  text,
  onText,
  send,
  onSend,
  onRemove,
  locked,
  primary,
  folded,
  onToggle,
}: {
  draft: OutboundMessage;
  text: DraftText;
  onText: (t: DraftText) => void;
  send?: SendState;
  onSend: () => void;
  /** a quiet remove: the draft is dropped (and can be brought back) */
  onRemove?: () => void;
  /** another send is going: the editor waits */
  locked?: boolean;
  /** Send is the one thing to do here (a single draft), so it is the main button */
  primary?: boolean;
  /**
   * In a list of several: the row shows who and the first line, and opens in place to read, change and send. Left
   * out, the draft is always written out.
   */
  folded?: boolean;
  onToggle?: () => void;
}) {
  const person = useLiveQuery(() => db.people.get(draft.personId), [draft.personId]);
  // how it goes out, as the editor works it out: a reply in its thread keeps the thread's subject
  const envelope = useLiveQuery(
    async () => (draft.channel === 'gmail' ? draftEnvelope(draft) : undefined),
    [draft.id, draft.channel, draft.externalThreadId],
  );
  // a LinkedIn message to someone who is not a connection yet goes with the request, as a note: said, in two words
  const asNote = useLiveQuery(
    async () => (draft.channel === 'linkedin' && person ? connectionNoteFor(draft, person) : false),
    [draft.id, draft.channel, person?.id, person?.linkedinConnectedOn],
  );
  useSaveEdits(draft, text);
  const { user } = useSession();
  const toast = useToast();
  const canSchedule = useCanSchedule(draft);
  const name = person?.displayName ?? draft.toEmail ?? 'Someone';
  const sending = send?.state === 'sending';
  // pressed: the row reads as sent at once (the editor folds away), while the send finishes behind
  const open = OPEN.has(draft.status) && draft.status !== 'cancelled' && !sending;
  // where it goes is the mark beside the name and on Send; the line says what kind of message it is
  const how = [asNote ? 'Connection note' : undefined, MESSAGE_KIND_LABELS[draft.kind]]
    .filter(Boolean)
    .join(' · ');
  const sendLabel =
    draft.channel === 'linkedin'
      ? asNote
        ? 'Send request'
        : 'Send on LinkedIn'
      : draft.channel === 'gmail'
        ? 'Send email'
        : 'Send';
  return (
    <li className="py-3 first:pt-0 last:pb-0 min-w-0" data-testid="send-list-item" data-status={draft.status}>
      <div className="flex items-center gap-2.5 min-w-0">
        <Link to={`/people/${draft.personId}`} tabIndex={-1} aria-hidden className="shrink-0">
          <Avatar name={name} src={person?.photoUrl} id={draft.personId} size={28} />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <Link
              to={`/people/${draft.personId}`}
              className="min-w-0 truncate font-medium text-[14px] leading-tight hover:underline underline-offset-2"
              data-testid="send-list-to"
            >
              {name}
            </Link>
            <ChannelMark channel={draft.channel} size={13} />
          </div>
          <div className="truncate text-[12px] text-ink-3" data-testid="send-list-how">
            {how}
            {draft.channel === 'gmail' && draft.toEmail ? ` · ${draft.toEmail}` : ''}
          </div>
        </div>
        {open && onToggle && !sending && (
          <button
            type="button"
            onClick={onToggle}
            className="shrink-0 inline-flex h-7 w-7 max-sm:h-11 max-sm:w-11 items-center justify-center rounded-[6px] text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            aria-label={folded ? `Open the draft to ${name}` : `Fold the draft to ${name}`}
            aria-expanded={!folded}
            data-testid="send-list-toggle"
          >
            <ChevronDown
              size={15}
              aria-hidden
              className={cx('transition-transform', !folded && 'rotate-180')}
            />
          </button>
        )}
        {open && onRemove && !sending && (
          <button
            type="button"
            onClick={onRemove}
            className="shrink-0 -mr-1 inline-flex h-7 w-7 max-sm:h-11 max-sm:w-11 items-center justify-center rounded-[6px] text-ink-3 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            aria-label={`Remove the draft to ${name}`}
            title="Remove"
            data-testid="send-list-remove"
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
      {open && folded ? (
        <button
          type="button"
          onClick={onToggle}
          className="mt-1 block w-full min-w-0 rounded-[6px] pl-[38px] text-left text-[13px] text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="send-list-open"
        >
          <span className="block truncate">
            {envelope && !envelope.threaded && text.subject ? (
              <span className="font-medium text-ink">{text.subject} · </span>
            ) : null}
            {firstLineOf(text.body)}
          </span>
          {stillNeeds(draft).length ? (
            <span className="mt-0.5 block text-[12.5px] text-warn">
              Still needs: {stillNeeds(draft).join(', ')}
            </span>
          ) : null}
          {send?.state === 'failed' && send.error ? (
            <span className="mt-0.5 block text-[12.5px] text-bad">Not sent. {send.error}</span>
          ) : null}
        </button>
      ) : open ? (
        <div className="mt-2 space-y-2">
          {envelope?.threaded && envelope.subject && (
            <p className="truncate text-[12.5px] text-ink-3" data-testid="send-list-thread">
              In the thread: {envelope.subject}
            </p>
          )}
          {envelope && !envelope.threaded && (
            <input
              type="text"
              aria-label="Subject"
              placeholder="Subject"
              value={text.subject}
              disabled={sending || locked}
              onChange={(e) => onText({ ...text, subject: e.target.value })}
              className="block w-full h-9 rounded-[6px] border border-line bg-canvas px-3 text-[13.5px] text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-60"
              data-testid="send-list-subject"
            />
          )}
          <GrowingText
            value={text.body}
            label={`Message to ${name}`}
            disabled={sending || locked}
            onChange={(body) => onText({ ...text, body })}
          />
          {asNote && person && (
            // a connection request: the follow-up for when they accept, as in the connect composer
            <KeptFollowUpBox
              draftId={draft.id}
              personId={person.id}
              first={person.firstName || name.split(/\s+/)[0] || name}
              company={person.currentOrganizationRaw}
              extras={{ note: text.body, ...followUpFacts(person) }}
              disabled={sending || locked}
              testId="send-list-follow-up"
            />
          )}
          {stillNeeds(draft).length ? (
            <p className="text-[12.5px] text-warn" data-testid="send-list-needs">
              Still needs: {stillNeeds(draft).join(', ')}
            </p>
          ) : null}
          <div className="flex items-start gap-3">
            <p
              className="min-w-0 flex-1 text-[12.5px] text-bad"
              data-testid="send-list-error"
              aria-live="polite"
            >
              {send?.state === 'failed' && send.error ? `Not sent. ${send.error}` : ''}
            </p>
            <Button
              size="sm"
              variant={primary ? 'primary' : 'secondary'}
              onClick={onSend}
              loading={sending}
              disabled={locked || !text.body.trim()}
              // a thumb's size on a phone: the small button was about 58 by 32 (CH-28)
              className="max-sm:min-h-11 max-sm:min-w-20 max-sm:px-5"
              data-testid="send-list-send"
            >
              {!sending && <SendVia channel={draft.channel} />}
              {sendLabel}
            </Button>
            {canSchedule && user && (
              <ScheduleButton
                disabled={locked || sending || !text.body.trim()}
                onPick={async (at) => {
                  const r = await scheduleOne(
                    user,
                    draft.id,
                    text.body,
                    hasSubject(draft) ? text.subject || undefined : undefined,
                    at,
                  );
                  if (!r.ok) return r.error;
                  toast.push({ text: `Scheduled for ${whenWords(at)}.`, tone: 'good' });
                  return undefined;
                }}
                testId="send-list-schedule"
              />
            )}
          </div>
        </div>
      ) : (
        <SentLine draft={draft} pressed={sending} asNote={!!asNote} />
      )}
    </li>
  );
}

/** The row of a draft the student removed: said once, in its place, with Undo right there. */
function RemovedRow({ draft, onUndo }: { draft: OutboundMessage; onUndo: () => void }) {
  const person = useLiveQuery(() => db.people.get(draft.personId), [draft.personId]);
  const name = person?.displayName ?? draft.toEmail ?? 'someone';
  return (
    <li className="py-3 first:pt-0 last:pb-0 text-[13px] text-ink-3" data-testid="send-list-removed">
      Removed the draft to{' '}
      <Link to={`/people/${draft.personId}`} className="hover:underline underline-offset-2">
        {name}
      </Link>
      .{' '}
      <button
        type="button"
        className="underline underline-offset-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-[4px]"
        onClick={onUndo}
        data-testid="send-list-undo"
      >
        Undo
      </button>
    </li>
  );
}

/**
 * What happened to a draft once Send was pressed: sent (the moment it is pressed, while the send finishes behind), on
 * its way inside the undo window (with Undo), or waiting to be sent by hand. Never "Sending".
 */
function SentLine({
  draft,
  pressed,
  asNote,
}: {
  draft: OutboundMessage;
  /** Send was pressed here and the send is still on its way */
  pressed?: boolean;
  /** a connection request: "Request sent" */
  asNote?: boolean;
}) {
  if (draft.status === 'cancelled') return <p className="mt-1.5 text-[12.5px] text-ink-3">Discarded</p>;
  // waiting for a time the student picked: the line says when, with Change and Cancel
  if (isScheduled(draft)) return <DraftScheduledLine draft={draft} className="mt-1.5" />;
  if (
    (pressed && draft.status !== 'queued') ||
    draft.status === 'sent' ||
    draft.status === 'sending' ||
    draft.status === 'approved'
  )
    return (
      <p
        className="mt-1.5 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-good"
        data-testid="send-list-sent"
      >
        <Check size={13} strokeWidth={3} aria-hidden />
        {asNote ? 'Request sent' : 'Sent'}
      </p>
    );
  return (
    <div className="mt-1.5" data-testid="send-list-status">
      <OutboxStatus draft={draft} compact />
    </div>
  );
}

/** Sends drafts through the card's own send, one at a time, and keeps what happened to each. */
export function useDraftSender(origin: string, actions: CardActions) {
  const [states, setStates] = useState<Record<string, SendState>>({});
  const [busy, setBusy] = useState(false);
  const set = (id: string, s: SendState | undefined) =>
    setStates((cur) => {
      const next = { ...cur };
      if (s) next[id] = s;
      else delete next[id];
      return next;
    });
  /** one draft: resolves true when it went (or is on its way) */
  const sendOne = async (draft: OutboundMessage, text: DraftText): Promise<boolean> => {
    if (!actions.sendDraft) {
      set(draft.id, { state: 'failed', error: 'Open it in Drafts to send it.' });
      return false;
    }
    set(draft.id, { state: 'sending' });
    try {
      const error = await actions.sendDraft(origin, draft.id, {
        body: text.body,
        ...(hasSubject(draft) ? { subject: text.subject || undefined } : {}),
      });
      set(draft.id, error ? { state: 'failed', error } : undefined);
      return !error;
    } catch (e) {
      set(draft.id, { state: 'failed', error: e instanceof Error ? e.message : 'That did not go through.' });
      return false;
    }
  };
  const run = async <T,>(fn: () => Promise<T>): Promise<T> => {
    setBusy(true);
    try {
      return await fn();
    } finally {
      setBusy(false);
    }
  };
  /** rows a Send all press is about to send: each reads as sent at once, before its own turn comes */
  const pressed = (ids: string[]) =>
    setStates((cur) => ({
      ...cur,
      ...Object.fromEntries(ids.map((id) => [id, { state: 'sending' as const }])),
    }));
  return { states, busy, sendOne, run, pressed };
}

/** From this many drafts on, a list in the thread shows each as one row that opens in place (two still read in full). */
export const FOLD_FROM = 3;

/**
 * The drafts create_drafts wrote, each to read and change in place with its own Send, and one "Send all N now" that
 * sends each through its own approval, one after another, on that press (each row says Sent at once). The clock beside it
 * schedules every email for one time the student picks, all together. With pacing on (PACING_ENABLED in core,
 * docs/pacing.md) "Send all" plans the emails at Send to many's pace for one Schedule press instead (SendAll.tsx).
 * Nothing moves to another page; what is not sent stays in Drafts.
 */

export function SendList({
  ids,
  origin,
  actions,
  sendAll: askedAll,
}: {
  ids: string[];
  /** the run that wrote them, which the sends name */
  origin: string;
  actions: CardActions;
  /** the student asked to send them all: the confirm (with pacing on, the plan) opens at once, waiting on the press */
  sendAll?: boolean;
}) {
  const drafts = useLiveDrafts(ids);
  const { user } = useSession();
  // the side panel is the place to read them all: there they stay written out
  const inPanel = useContext(InPanel);
  const [texts, setTexts] = useState<Record<string, DraftText>>({});
  const [removed, setRemoved] = useState<string[]>([]);
  const [done, setDone] = useState<{ sent: number; failed: number; byHand: number }>();
  // "Send all" asks once before it sends several messages with one press (CA-21); asked in words, it is open at once
  const [confirming, setConfirming] = useState(!PACING_ENABLED && !!askedAll);
  // the clock beside Send all: how many emails it scheduled, for when, and how many stayed (LinkedIn)
  const [planned, setPlanned] = useState<{ at: Date; ok: number; stayed: number }>();
  const toast = useToast();
  // the rows the student opened (a long list starts folded)
  const [unfolded, setUnfolded] = useState<string[]>([]);
  // emails can be planned and sent from Orbit (Gmail's send permission, an account's server, or the demo): "Send all"
  // schedules them at Send to many's pace. Without it, the old way stays: each one, now, through its own approval
  const [canSchedule, setCanSchedule] = useState<boolean>();
  useEffect(() => {
    if (!user || !PACING_ENABLED) return;
    let live = true;
    void batchCanSend(user)
      .then((ok) => live && setCanSchedule(ok))
      .catch(() => live && setCanSchedule(false));
    return () => {
      live = false;
    };
  }, [user?.id]);
  const sender = useDraftSender(origin, actions);
  const emailsCanSchedule = useCanSchedule(drafts?.find((d) => d.channel === 'gmail' && OPEN.has(d.status)));
  if (!drafts) return null;
  const fold = !inPanel && drafts.length >= FOLD_FROM;
  const flush = async () => {
    for (const d of drafts) {
      const t = texts[d.id];
      if (t && d.status === 'draft') await setDraftText(d.id, { body: t.body, subject: t.subject });
    }
  };
  const textFor = (d: OutboundMessage) => texts[d.id] ?? textOf(d);
  const shown = drafts.filter((d) => !removed.includes(d.id));
  const sendable = shown.filter((d) => d.status === 'draft' || d.status === 'failed');
  const sendAll = () => {
    setConfirming(false);
    return sender.run(async () => {
      let sent = 0;
      let failed = 0;
      let byHand = 0;
      // one after another, at once: no spacing, no schedule. A limit that stops one says so on that draft.
      // every row reads as sent the moment Yes is pressed; the sends then go one after another behind
      sender.pressed(sendable.map((d) => d.id));
      for (const d of sendable) {
        if (!(await sender.sendOne(d, textFor(d)))) failed++;
        // a send Orbit could not make itself opened the mail app (or LinkedIn) for the student to send it there
        else if ((await db.outbound.get(d.id))?.status === 'handed_off') byHand++;
        else sent++;
      }
      setDone({ sent, failed, byHand });
    });
  };
  const emailsToSchedule = sendable.filter((d) => d.channel === 'gmail');
  // one time for every email listed, sent together then; a LinkedIn draft stays a draft (it goes on a tap)
  const scheduleAll = async (at: Date): Promise<string | undefined> => {
    if (!user) return undefined;
    await flush();
    const out = await scheduleAt(user, sendable, at);
    const ok = out.filter((o) => o.ok).length;
    if (!ok) {
      const bad = out.find((o): o is Extract<typeof o, { ok: false }> => !o.ok);
      return bad?.error ?? 'Nothing could be scheduled.';
    }
    setPlanned({ at, ok, stayed: out.length - ok });
    toast.push({ text: `Scheduled ${ok} for ${whenWords(at)}.`, tone: 'good' });
    return undefined;
  };
  const remove = async (d: OutboundMessage) => {
    setRemoved((r) => [...r, d.id]);
    await discardDraft(d.id);
  };
  const undoRemove = async (id: string) => {
    await restoreDraft(id);
    setRemoved((r) => r.filter((x) => x !== id));
  };
  return (
    <div data-testid="send-list">
      {(!PACING_ENABLED || !user || canSchedule === false) &&
        (sendable.length > 1 || sender.busy || done || planned) && (
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {sendable.length > 1 && !sender.busy && !confirming && (
              <Button
                variant="primary"
                size="md"
                onClick={() => setConfirming(true)}
                disabled={sender.busy || sendable.length === 0}
                className="max-sm:min-h-11"
                data-testid="send-list-send-all"
              >
                {`Send all ${sendable.length} now`}
              </Button>
            )}
            {!PACING_ENABLED &&
              user &&
              emailsCanSchedule &&
              sendable.length > 1 &&
              !confirming &&
              !sender.busy &&
              emailsToSchedule.length > 0 && (
                <ScheduleButton size="md" align="left" onPick={scheduleAll} testId="send-list-schedule-all" />
              )}
            {confirming && !sender.busy && sendable.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="send-list-confirm">
                <p className="text-[13px] text-ink-2">
                  Send these {sendable.length} messages now? Each can be undone for a few seconds.
                </p>
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => void sendAll()}
                  className="max-sm:min-h-11"
                  data-testid="send-list-send-all-yes"
                >
                  Yes, send {sendable.length}
                </Button>
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() => setConfirming(false)}
                  className="max-sm:min-h-11"
                  data-testid="send-list-send-all-no"
                >
                  Not yet
                </Button>
              </div>
            )}
            {planned && !sender.busy && (
              <p className="text-[12.5px] text-ink-2" data-testid="send-list-scheduled" aria-live="polite">
                Scheduled {planned.ok} for {whenWords(planned.at)}.
                {planned.stayed
                  ? ` ${planned.stayed} ${planned.stayed === 1 ? 'stays a draft' : 'stay drafts'}: only emails can be scheduled.`
                  : ''}
              </p>
            )}
            {done && !sender.busy && (
              <p
                className={cx('text-[12.5px]', done.failed || done.byHand ? 'text-ink-2' : 'text-good')}
                data-testid="send-list-done"
                aria-live="polite"
              >
                {[
                  done.sent ? `Sent ${done.sent}.` : '',
                  done.byHand
                    ? `${done.byHand === 1 ? 'One is' : `${done.byHand} are`} ready to send where ${done.byHand === 1 ? 'it' : 'they'} opened; mark ${done.byHand === 1 ? 'it' : 'each'} sent once ${done.byHand === 1 ? 'it is' : 'they are'}.`
                    : '',
                  done.failed
                    ? `${done.failed} not sent, the reason is under ${done.failed === 1 ? 'it' : 'each'}. Unsent drafts stay in Drafts.`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              </p>
            )}
          </div>
        )}
      {drafts.length > 0 && (
        <ul className="divide-y divide-line-2">
          {drafts.map((d) =>
            removed.includes(d.id) ? (
              // a removed draft says so where it was, with its own Undo beside it
              <RemovedRow key={d.id} draft={d} onUndo={() => void undoRemove(d.id)} />
            ) : (
              <DraftItem
                key={d.id}
                draft={d}
                text={textFor(d)}
                onText={(t) => setTexts((cur) => ({ ...cur, [d.id]: t }))}
                send={sender.states[d.id]}
                onSend={() => void sender.run(() => sender.sendOne(d, textFor(d)))}
                onRemove={() => void remove(d)}
                locked={sender.busy && sender.states[d.id]?.state !== 'sending'}
                {...(fold
                  ? {
                      folded: !unfolded.includes(d.id),
                      onToggle: () =>
                        setUnfolded((u) => (u.includes(d.id) ? u.filter((x) => x !== d.id) : [...u, d.id])),
                    }
                  : {})}
              />
            ),
          )}
        </ul>
      )}
      {PACING_ENABLED && canSchedule && user && (
        <SendAll user={user} drafts={shown} autoOpen={askedAll} flush={flush} />
      )}
    </div>
  );
}
