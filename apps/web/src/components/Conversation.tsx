/**
 * A person's Messages tab (plan 25): every message with them, oldest first, whatever it went through (Gmail or
 * LinkedIn), each marked by channel, and a box at the bottom to answer on the channel picked
 * without leaving Orbit. "Check now" reads Gmail and LinkedIn this second. When Orbit has a message waiting on the
 * student for them (a time to suggest, a thank-you, a follow-up), its draft fills that box, ready to edit and send,
 * with Dismiss beside it: the reply is written where the conversation is.
 */

import type { Person, Suggestion } from '@orbit/core';
import { dateText } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUp, MessagesSquare } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/schema';
import { sendRequestWithoutNote } from '../engine/blankRequest';
import { draftTypedMessage, ensureDrafts, isMessageSuggestion } from '../engine/brief';
import { type ConversationItem, conversationWith, gmailThreadUrl, textInstead } from '../engine/conversation';
import { linkedInSendWay } from '../engine/linkedinLive';
import { type LinkedInFix, requestTrouble } from '../engine/linkedinSendWords';
import { canFill, fillStateOf, fillVersion, requestFill, subscribeFill } from '../engine/messageFill';
import { whenWords } from '../engine/pickTime';
import { scheduleOne } from '../engine/scheduledSends';
import { canSendFromOrbit, dismissSuggestion, restoreSuggestion, switchDraftChannel } from '../engine/send';
import { SUGGESTION_KIND_LABELS } from '../engine/today';
import { isServerUser } from '../integrations/orbitApi';
import { useSession } from '../state/session';
import { Button, cx, GmailLogo, LinkedInGlyph, Skeleton, StateCard, Textarea, useToast } from '../ui';
import { runApproval } from './approve';
import { OutboxStatus } from './DraftEditor';
import { RepliesChecked } from './RepliesChecked';
import { ScheduleButton, useEmailSchedulable } from './ScheduleSend';
import { useFitHeight } from './useFitHeight';

type Filter = 'all' | ConversationItem['channel'];
const CHANNEL_NAME: Record<ConversationItem['channel'], string> = {
  gmail: 'Email',
  linkedin: 'LinkedIn',
};

/** Cards that are a reply in this conversation; a first message and a warm-up step keep their own card. */
export const composesHere = (s: Pick<Suggestion, 'kind' | 'status'>) =>
  (s.status === 'pending' || s.status === 'snoozed') &&
  s.kind !== 'new_outreach' &&
  s.kind !== 'warm_up_engage' &&
  isMessageSuggestion(s.kind);

/** The one reply shown for someone when several wait: the newest, everywhere it is named. */
export const newestReply = <T extends Pick<Suggestion, 'kind' | 'status' | 'createdAt'>>(
  waiting: readonly T[],
) => waiting.filter(composesHere).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

const bareSubject = (s: string | undefined) => (s ?? '').replace(/^\s*((re|fwd?)\s*:\s*)+/i, '').trim();

const when = (iso: string) =>
  dateText(new Date(iso), 'en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
const clock = (iso: string) => dateText(new Date(iso), 'en-US', { hour: 'numeric', minute: '2-digit' });
const dayOf = (iso: string) => new Date(iso).toDateString();
/** "Today", "Yesterday", "Thu, May 15", with the year when it is not this one */
function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round(
    (new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000,
  );
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return dateText(d, 'en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}
/** A run: one side's messages in a row, on one channel, with no gap of over an hour between them. */
function sameRun(
  a: { out: boolean; at: string; channel: string } | undefined,
  b: { out: boolean; at: string; channel: string } | undefined,
): boolean {
  return (
    !!a &&
    !!b &&
    a.out === b.out &&
    a.channel === b.channel &&
    dayOf(a.at) === dayOf(b.at) &&
    Math.abs(Date.parse(b.at) - Date.parse(a.at)) < 3_600_000
  );
}

/** How many messages show at first (about a screen), and how many more each press of Earlier messages brings. */
const AT_FIRST = 12;
const EARLIER = 40;

export function Conversation({ person }: { person: Person }) {
  const { user } = useSession();
  const toast = useToast();
  const items = useLiveQuery(() => (user ? conversationWith(user.id, person.id) : []), [user?.id, person.id]);
  const [filter, setFilter] = useState<Filter>('all');
  const channels = useMemo(() => [...new Set((items ?? []).map((i) => i.channel))], [items]);
  const shown = (items ?? []).filter((i) => filter === 'all' || i.channel === filter);
  // years of messages would bury the top of the page: the newest few, and the rest when asked for
  const [older, setOlder] = useState(0);
  useEffect(() => setOlder(0), [person.id, filter]);
  // the message being read stays where it is when older ones come in above it
  const list = useRef<HTMLOListElement>(null);
  const reading = useRef<{ row: Element; top: number }>(undefined);
  const showEarlier = () => {
    const row = list.current?.firstElementChild;
    reading.current = row ? { row, top: row.getBoundingClientRect().top } : undefined;
    setOlder((n) => n + EARLIER);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the older messages are drawn
  useLayoutEffect(() => {
    const was = reading.current;
    reading.current = undefined;
    if (!was?.row.isConnected) return;
    let box = was.row.parentElement;
    while (
      box &&
      !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))
    )
      box = box.parentElement;
    (box ?? document.scrollingElement)?.scrollBy(0, was.row.getBoundingClientRect().top - was.top);
  }, [older]);
  const recent = shown.slice(-(AT_FIRST + older));
  // an email Orbit kept without its text: its thread is read again from Gmail (once a session), and the bubble says so
  useEffect(() => {
    if (!user || !items) return;
    const want = items.filter((i) => i.channel === 'gmail' && !i.text.trim() && canFill(user.id, i));
    if (want.length)
      requestFill(
        user,
        want.map((i) => i.threadId),
      );
  }, [user, items]);
  // where Orbit can answer: LinkedIn when they are on it, email when Orbit has their address
  const canSend = useMemo(() => {
    const out: ('linkedin' | 'gmail')[] = [];
    if (person.linkedinUrl || person.linkedinMemberId) out.push('linkedin');
    if (person.primaryEmail) out.push('gmail');
    return out;
  }, [person.linkedinUrl, person.linkedinMemberId, person.primaryEmail]);
  // answer where they last wrote
  const lastIn = [...(items ?? [])].reverse().find((i) => !i.out);
  const preferred =
    lastIn && canSend.includes(lastIn.channel as 'linkedin' | 'gmail')
      ? (lastIn.channel as 'linkedin' | 'gmail')
      : canSend[0];
  // the newest message card waiting on the student for them, and its draft (written now if it has none yet)
  const waiting = useLiveQuery(
    async () =>
      newestReply(
        await db.suggestions
          .where('personId')
          .equals(person.id)
          .filter((s) => s.status === 'pending')
          .toArray(),
      ) ?? null,
    [person.id],
  );
  const suggested = useLiveQuery(
    async () =>
      waiting?.outboundMessageId ? ((await db.outbound.get(waiting.outboundMessageId)) ?? null) : null,
    [waiting?.outboundMessageId],
  );
  const [drafting, setDrafting] = useState(false);
  useEffect(() => {
    if (!user || !waiting || waiting.outboundMessageId) return;
    let live = true;
    setDrafting(true);
    ensureDrafts(user, [waiting.id])
      .catch(() => undefined)
      .finally(() => live && setDrafting(false));
    return () => {
      live = false;
    };
  }, [user, waiting?.id, waiting?.outboundMessageId]);
  const usable = suggested && suggested.status === 'draft' ? suggested : undefined;
  const [picked, setPicked] = useState<'linkedin' | 'gmail' | undefined>();
  const draftChannel =
    usable && canSend.includes(usable.channel as 'linkedin' | 'gmail')
      ? (usable.channel as 'linkedin' | 'gmail')
      : undefined;
  const channel = picked ?? draftChannel ?? preferred;
  const [body, setBody] = useState('');
  // the box grows with what is in it (a draft Orbit put there reads whole), with no scrolling inside it
  const inputId = useId();
  // it fits again when the box itself appears (the messages load, or a way to send turns up after the draft is in), not
  // only when the words change: a draft that arrived before the box did would otherwise sit cut off at three lines
  const boxShown = !!items && canSend.length > 0 && !!channel;
  useFitHeight(inputId, [body, boxShown]);
  // the student wrote here (typed, or sent what they typed): a draft that arrives after that is not put in the box,
  // where it would answer a message they already sent; Use it beside Orbit's draft puts it there
  const wroteOwn = useRef(false);
  // the draft fills the box once, when it arrives and the student has not typed anything of their own
  const [filledFrom, setFilledFrom] = useState<string>();
  useEffect(() => {
    if (!usable || filledFrom === usable.id) return;
    setFilledFrom(usable.id);
    if (wroteOwn.current) return;
    setBody((b) => (b.trim() ? b : (usable.bodyFinal ?? usable.bodyDraft)));
  }, [usable?.id, usable?.bodyFinal, usable?.bodyDraft, filledFrom]);
  // LinkedIn only copies the message and opens LinkedIn unless Orbit can send there itself: the button says which
  const linkedinDirect = useLiveQuery(
    async () =>
      user && channel === 'linkedin'
        ? canSendFromOrbit(user, { channel: 'linkedin', personId: person.id, id: usable?.id })
        : false,
    [user?.id, channel, person.id, usable?.id],
    false,
  );
  // Schedule send: an email Orbit sends itself gets the clock beside Send
  const schedulable = useEmailSchedulable(channel);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // An account's LinkedIn message Orbit could not send itself: the draft it is kept in (the next try sends that one,
  // not a copy), where the fix is, and pasting it into LinkedIn as the other way. Nothing opens until that is pressed.
  const [unsent, setUnsent] = useState<{ draftId: string; fix?: LinkedInFix }>();
  const end = useRef<HTMLDivElement>(null);
  // a send reads as sent at once and goes on behind (engine/send): if LinkedIn or the server refuses it while this
  // conversation is open, the refusal shows here in place, the words back in the box, with the same ways on as a send
  // that failed at once (a request with no note, the fix, pasting it)
  const [behind, setBehind] = useState<string>();
  const behindRow = useLiveQuery(() => (behind ? db.outbound.get(behind) : undefined), [behind]);
  useEffect(() => {
    if (!behindRow || !user) return;
    if (behindRow.status === 'sent' || behindRow.status === 'cancelled') return setBehind(undefined);
    if (!behindRow.error || !['failed', 'draft'].includes(behindRow.status)) return;
    const id = behindRow.id;
    setBehind(undefined);
    setError(behindRow.error);
    setBody((b) => (b.trim() ? b : (behindRow.bodyFinal ?? behindRow.bodyDraft)));
    if (behindRow.channel !== 'linkedin') return setUnsent({ draftId: id });
    void linkedInSendWay(user, person, id).then((way) =>
      setUnsent({ draftId: id, fix: way.inApp ? undefined : way.fix }),
    );
  }, [behindRow, user?.id]);
  // the newest message in view when the conversation opens or grows
  useEffect(() => {
    if (shown.length) end.current?.scrollIntoView?.({ block: 'nearest' });
  }, [shown.length]);
  if (!user) return null;
  // the messages are still being read: bubbles in outline, never an empty conversation
  if (!items)
    return (
      <div
        className="space-y-3 loading-in"
        role="status"
        aria-busy="true"
        aria-label="Loading"
        data-testid="conversation-loading"
      >
        {[
          ['self-start', '62%'],
          ['self-end', '48%'],
          ['self-start', '70%'],
          ['self-end', '40%'],
        ].map(([side, w]) => (
          <div key={w} className={cx('flex', side === 'self-end' ? 'justify-end' : 'justify-start')}>
            <Skeleton className="h-10 rounded-[14px]" style={{ width: w }} />
          </div>
        ))}
      </div>
    );

  /** Send now, or (`at`) at a time the student picked: resolves to the error, if it did not go */
  const send = async (at?: Date): Promise<string | undefined> => {
    const text = body.trim();
    if (!text || !channel) return;
    setBusy(true);
    setError(undefined);
    try {
      // the words that did not go a moment ago are still in their draft: this try sends that one
      const kept = unsent ? await db.outbound.get(unsent.draftId) : undefined;
      const again =
        kept && kept.channel === channel && ['draft', 'failed'].includes(kept.status) ? kept : undefined;
      // Orbit's draft, edited or not, goes out as itself (the card it answers is then done), on the way the student
      // picked: a follow-up written for email and sent on LinkedIn is still that follow-up, not a second "Reply".
      // Anything else goes as typed.
      const way =
        usable && usable.channel !== channel ? await switchDraftChannel(usable.id, channel) : undefined;
      const draft = usable
        ? ((await db.outbound.get(usable.id)) ?? usable)
        : (again ?? (await draftTypedMessage(user, person.id, channel, text)));
      if (!draft) {
        setError('Orbit could not find this person.');
        return 'Orbit could not find this person.';
      }
      const err = at
        ? await scheduleOne(user, draft.id, text, draft.subject, at).then((r) => (r.ok ? undefined : r.error))
        : // LinkedIn's note limit is said here, with "Send a request without a note" as the student's own pick
          await runApproval(user, draft, text, draft.subject, toast, person.firstName, undefined, {
            askOnNoteLimit: true,
          });
      if (!err) {
        if (at) toast.push({ text: `Scheduled for ${whenWords(at)}.`, tone: 'good' });
        else if (isServerUser(user.id)) setBehind(draft.id);
        setUnsent(undefined);
        setBody('');
        return;
      }
      // a time that could not be used is said in the picker; the draft stays as it was
      if (at) {
        await way?.undo();
        return err;
      }
      // a send that failed leaves the draft on the way it was written for, unless LinkedIn's hand-off is waiting on it
      if (!(draft.channel === 'linkedin' && isServerUser(user.id))) await way?.undo();
      setError(err);
      if (draft.channel === 'linkedin' && isServerUser(user.id)) {
        const way = await linkedInSendWay(user, person, draft.id);
        setUnsent({ draftId: draft.id, fix: way.inApp ? undefined : way.fix });
      }
      return err;
    } finally {
      setBusy(false);
    }
  };
  /**
   * LinkedIn refused the note for a free account's monthly limit: one request with no note on this tap, and the words
   * kept as the message to send once they accept (engine/blankRequest). Nothing else goes.
   */
  const requestWithoutNote = async () => {
    const text = body.trim();
    if (!text || !unsent) return;
    setBusy(true);
    try {
      const r = await sendRequestWithoutNote(user, unsent.draftId, text);
      if (!r.ok) return setError(r.error);
      setError(undefined);
      setUnsent(undefined);
      setBody('');
      toast.push({ text: r.text, tone: 'good', ttl: 8000 });
    } finally {
      setBusy(false);
    }
  };
  /** The other way, picked by the student: the words copied and LinkedIn opened, waiting for "I sent it". */
  const paste = async () => {
    const text = body.trim();
    const draft = unsent ? await db.outbound.get(unsent.draftId) : undefined;
    if (!text || !draft) return;
    setBusy(true);
    try {
      const err = await runApproval(user, draft, text, undefined, toast, person.firstName, 'handoff');
      if (err) return setError(err);
      setError(undefined);
      setUnsent(undefined);
      setBody('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="conversation">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {channels.length > 1 ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show messages from">
            {(['all', ...channels] as Filter[]).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setFilter(c)}
                aria-pressed={filter === c}
                className={cx(
                  'h-7 rounded-full border px-2.5 text-[12px] pointer-coarse:min-h-11',
                  filter === c ? 'border-ink bg-ink text-canvas' : 'border-line text-ink-2 hover:bg-canvas-2',
                )}
                data-testid={`conversation-filter-${c}`}
              >
                {c === 'all' ? 'All' : CHANNEL_NAME[c]}
              </button>
            ))}
          </div>
        ) : (
          <span />
        )}
        <RepliesChecked checkNow={false} className="text-[12px] text-ink-3" />
      </div>

      {shown.length === 0 ? (
        <StateCard
          tone="empty"
          size="inline"
          icon={MessagesSquare}
          title={`No messages with ${person.firstName} yet`}
          body="Emails and LinkedIn messages between you show here."
          className="py-1"
          testId="conversation-empty"
        />
      ) : (
        <>
          {recent.length < shown.length && (
            <div className="flex justify-center pt-1 pb-2">
              <Button variant="glass" size="sm" onClick={showEarlier} data-testid="conversation-earlier">
                Earlier messages
              </Button>
            </div>
          )}
          <ol ref={list} className="pt-1" aria-label={`Messages with ${person.firstName}`}>
            {recent.map((m, i) => {
              // an email's subject when it starts a new email thread (a "Re:" or a LinkedIn message between is not one)
              const prevMail = recent
                .slice(0, i)
                .reverse()
                .find((x) => x.channel === 'gmail');
              const newSubject =
                m.channel === 'gmail' &&
                !!m.subject &&
                bareSubject(m.subject) !== bareSubject(prevMail?.subject);
              const prev = recent[i - 1];
              const next = recent[i + 1];
              const newDay = !prev || dayOf(prev.at) !== dayOf(m.at);
              const startsRun = !sameRun(prev, m);
              const endsRun = !sameRun(m, next);
              // a day on one channel says it once, by the date; a day that mixes them says it under each run
              const sameDay = shown.filter((x) => dayOf(x.at) === dayOf(m.at));
              const oneChannel = sameDay.every((x) => x.channel === m.channel);
              return (
                <li
                  key={m.id}
                  className={cx(
                    'flex flex-col',
                    m.out ? 'items-end' : 'items-start',
                    newDay ? (i > 0 ? 'pt-7' : '') : startsRun ? 'pt-4' : 'pt-[3px]',
                  )}
                  data-testid="conversation-message"
                  data-channel={m.channel}
                  data-out={m.out ? 'true' : 'false'}
                >
                  {newDay && (
                    <div
                      className="self-stretch mb-4 text-center text-[12px] font-medium text-ink-3"
                      data-testid="conversation-day"
                    >
                      {dayLabel(m.at)}
                      {oneChannel ? ` · ${CHANNEL_NAME[m.channel]}` : ''}
                    </div>
                  )}
                  {newSubject && (
                    <div className="mb-1.5 px-1 text-[12.5px] font-medium text-ink-2">{m.subject}</div>
                  )}
                  <div
                    className={cx(
                      bubbleClass(m.out, endsRun),
                      'max-w-[min(72%,560px)] whitespace-pre-wrap text-[14.5px]',
                      m.pending && 'opacity-70',
                    )}
                    title={when(m.at)}
                  >
                    <BubbleText m={m} userId={user.id} />
                  </div>
                  {/* the time once at the end of a run, as a messaging app does */}
                  {endsRun && (
                    <div className="mt-1.5 px-2 text-[11.5px] text-ink-3">
                      {clock(m.at)}
                      {oneChannel ? '' : ` · ${CHANNEL_NAME[m.channel]}`}
                      {m.group ? ' · group thread' : ''}
                      {m.pending ? ' · sending' : ''}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
      <div ref={end} />
      {/* Orbit's draft went out through the mail app or LinkedIn: whether it was sent is asked here, where it was written */}
      {suggested && ['queued', 'sending', 'handed_off'].includes(suggested.status) && (
        <div data-testid="conversation-outbox">
          <OutboxStatus draft={suggested} />
        </div>
      )}

      {canSend.length > 0 && channel ? (
        <form
          className="rounded-[22px] border border-line bg-canvas p-3 shadow-[0_4px_18px_rgba(0,0,0,0.05)]"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          data-testid="conversation-reply"
        >
          {waiting && (!suggested || suggested.status === 'draft') && (
            <SuggestedLine
              s={waiting}
              userId={user.id}
              onGone={() => {
                // the draft leaves with its card; words the student changed stay in the box
                const text = usable ? (usable.bodyFinal ?? usable.bodyDraft) : undefined;
                if (text && body === text) setBody('');
              }}
              onUse={
                usable && body !== (usable.bodyFinal ?? usable.bodyDraft)
                  ? () => setBody(usable.bodyFinal ?? usable.bodyDraft)
                  : undefined
              }
            />
          )}
          <Textarea
            id={inputId}
            value={body}
            onChange={(e) => {
              if (e.target.value.trim()) wroteOwn.current = true;
              setBody(e.target.value);
            }}
            rows={3}
            placeholder={drafting ? 'Orbit is writing a draft…' : `Write to ${person.firstName}`}
            aria-label={`Message to ${person.firstName}`}
            className="resize-none overflow-hidden border-0 focus:ring-0 px-1"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
            data-testid="conversation-input"
          />
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
            <ChannelSwitch options={canSend} value={channel} onChange={setPicked} />
            <div className="ml-auto flex items-center gap-2">
              {schedulable && (
                <ScheduleButton
                  disabled={!body.trim() || busy}
                  onPick={(at) => send(at)}
                  testId="conversation-schedule"
                />
              )}
              {channel === 'linkedin' && !linkedinDirect ? (
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  className="rounded-full"
                  disabled={!body.trim()}
                  loading={busy}
                  data-testid="conversation-send"
                >
                  Copy and open LinkedIn
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  className="!h-10 !w-10 !rounded-full !px-0"
                  disabled={!body.trim()}
                  loading={busy}
                  title={`Send on ${channel === 'gmail' ? 'Gmail' : 'LinkedIn'}`}
                  data-testid="conversation-send"
                >
                  {!busy && <ArrowUp size={18} aria-hidden />}
                  <span className="sr-only">Send</span>
                </Button>
              )}
            </div>
          </div>
          {error && (
            <p className="mt-1.5 text-[12.5px] text-bad" role="alert" data-testid="conversation-error">
              {error}
            </p>
          )}
          {error && unsent && channel === 'linkedin' && (
            <div
              className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px]"
              data-testid="conversation-unsent"
            >
              {unsent.fix && (
                <Link
                  to={unsent.fix.to}
                  className="font-medium text-accent hover:underline"
                  data-testid="conversation-linkedin-fix"
                >
                  {unsent.fix.label}
                </Link>
              )}
              {requestTrouble(error) === 'note_limit' && !unsent.fix && (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={busy || !body.trim()}
                  onClick={() => void requestWithoutNote()}
                  title={`Send ${person.firstName} a request with no note now, and keep this message for when they accept`}
                  data-testid="conversation-request-without-note"
                >
                  Send a request without a note
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                disabled={busy || !body.trim()}
                onClick={() => void paste()}
                title={`Copy this and open LinkedIn to send it to ${person.firstName} yourself`}
                data-testid="conversation-linkedin-paste"
              >
                Copy and open LinkedIn
              </Button>
            </div>
          )}
        </form>
      ) : (
        <p className="text-[12.5px] text-ink-3">
          Orbit has no email address or LinkedIn profile for {person.firstName}, so there is nowhere to write
          from here.
        </p>
      )}
    </div>
  );
}

/**
 * Where the message goes: LinkedIn or Gmail, a clear-glass switch whose raised pill slides to the one in use. With one
 * way to reach them there is nothing to switch, so it is that logo and word alone.
 */
function ChannelSwitch({
  options,
  value,
  onChange,
}: {
  options: ('linkedin' | 'gmail')[];
  value: 'linkedin' | 'gmail';
  onChange: (c: 'linkedin' | 'gmail') => void;
}) {
  const both = options.length > 1;
  // LinkedIn is always on the left, whichever is used more with them
  const shown = both ? (['linkedin', 'gmail'] as const) : options;
  return (
    <div className={cx(both && 'glass-switch')} role="group" aria-label="Send on" data-on={value}>
      {shown.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onChange(c)}
          aria-pressed={value === c}
          className={cx(
            'relative inline-flex h-8 items-center justify-center gap-2 rounded-full text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 pointer-coarse:h-10',
            both ? 'w-[104px]' : 'cursor-default px-1.5',
            value === c ? 'text-ink' : 'text-ink-3 hover:text-ink',
          )}
          data-testid={`conversation-channel-${c}`}
        >
          {c === 'gmail' ? <GmailLogo size={16} /> : <LinkedInGlyph size={15} />}
          {c === 'gmail' ? 'Gmail' : 'LinkedIn'}
        </button>
      ))}
    </div>
  );
}

/**
 * What a bubble says. Its words when Orbit has them. An email without them: "Loading this email…" while its thread is
 * read again, else its subject (or Gmail's preview) with a link to the thread in Gmail. Anything else without words:
 * that the message is not available. Never an empty bubble.
 */
export function BubbleText({ m, userId }: { m: ConversationItem; userId: string }) {
  useSyncExternalStore(subscribeFill, fillVersion);
  if (m.text.trim()) return <>{m.text}</>;
  if (m.channel !== 'gmail')
    return (
      <span className="italic opacity-75" data-testid="conversation-unavailable">
        Message not available
      </span>
    );
  const fill = canFill(userId, m) ? (fillStateOf(userId, m.threadId) ?? { status: 'loading' }) : undefined;
  if (fill?.status === 'loading')
    return (
      <span className="italic opacity-75" role="status" data-testid="conversation-email-loading">
        Loading this email…
      </span>
    );
  const why =
    fill?.code === 'needs_reauth'
      ? 'Sign in with Google again to see this email in Orbit.'
      : fill?.code === 'not_connected'
        ? 'Connect Google to see this email in Orbit.'
        : undefined;
  return (
    <span data-testid="conversation-email-instead">
      {textInstead(m)}
      {why && (
        <span className="mt-1 block text-[12.5px] opacity-80" data-testid="conversation-email-why">
          {why}
        </span>
      )}
      {m.externalThreadId && (
        <a
          href={gmailThreadUrl(m.externalThreadId)}
          target="_blank"
          rel="noreferrer"
          className="mt-1 block text-[12.5px] underline underline-offset-2 opacity-90 hover:opacity-100"
          data-testid="conversation-open-gmail"
        >
          Open in Gmail
        </a>
      )}
    </span>
  );
}

/** What the draft in the box is for, with Dismiss: the waiting card, folded into the composer. */
function SuggestedLine({
  s,
  userId,
  onGone,
  onUse,
}: {
  s: Suggestion;
  userId: string;
  onGone: () => void;
  /** puts the draft in the box; given only while the box holds something else */
  onUse?: () => void;
}) {
  const toast = useToast();
  const label = SUGGESTION_KIND_LABELS[s.kind]?.label ?? 'Suggested';
  const dismiss = async () => {
    await dismissSuggestion(userId, s, 'not_relevant');
    onGone();
    toast.push({
      text: 'Draft removed.',
      action: { label: 'Undo', onClick: () => restoreSuggestion(s) },
      ttl: 6000,
    });
  };
  const link = 'underline-offset-2 hover:text-ink hover:underline pointer-coarse:min-h-11';
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 pb-1.5 text-[12px] text-ink-3"
      data-testid="conversation-suggested"
    >
      <span className="inline-flex items-center gap-1.5">
        <span>
          Orbit&apos;s draft: <span className="text-ink-2">{label}</span>
        </span>
      </span>
      <span className="inline-flex items-center gap-2.5">
        {onUse && (
          <button type="button" className={link} onClick={onUse} data-testid="conversation-use-draft">
            Use it
          </button>
        )}
        <button type="button" className={link} onClick={dismiss} data-testid="conversation-dismiss">
          Dismiss
        </button>
      </span>
    </div>
  );
}

/**
 * A message bubble shaped like a phone's messages: round, yours green on the right, theirs soft grey on the left, and
 * the corner at the bottom on the speaker's side tucked in on the last of a run (the tail).
 */
export function bubbleClass(out: boolean, lastOfRun: boolean): string {
  return cx(
    'break-words rounded-[20px] px-4 py-2.5 leading-[1.5]',
    out ? 'bg-accent text-[#fdfcfc]' : 'bg-[#ecebe8] text-ink',
    lastOfRun && (out ? 'rounded-br-[6px]' : 'rounded-bl-[6px]'),
  );
}
