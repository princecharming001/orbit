/**
 * The reply funnel in the browser (plan 29 §B2.3): the class table from core, run on what the reply check found.
 *
 * Local mode reads this browser's own mail: each chat's newest reply is classified and the table says what follows.
 * A question raises a Needs you card with its words and nothing is drafted; a decline moves the chat to Declined and
 * tells the student, and only an explicit request to stop also marks the person do not contact and cancels the
 * unsent drafts to them. What was changed is kept on the card, so Undo puts the stage, the drafts and the flag back
 * (`undoClose`). Nothing is paused from a reply: Orbit never sends on its own, so there is nothing to pause. A scheduling reply that names a time the student offered raises
 * a card that asks before anything is booked; on the student's click the call is booked through the local calendar
 * invite path, the prep card is raised and the confirmation is left as a draft. The other classes the brief's rules
 * already cover.
 *
 * Booking sends a calendar invite to another person, so it never happens on its own: the reply check only raises a
 * card, "Dana picked Thu 2:00 pm. Book it and send the invite?", and `bookOffered` books on the student's click.
 *
 * Account mode reads the server's replies and status: the server's funnel did the work, so this side raises the same
 * cards here and asks about a named slot the server has not booked (the server never books one on its own). Every reply is handled once, by its id, in db.kv.
 */
import type {
  ChatStage,
  CoffeeChat,
  EmailMessage,
  ReplyClass,
  ReplyItem,
  Suggestion,
  User,
} from '@orbit/core';
import { classifyReply, extractProposedTimes, newId, REPLY_NEXT_ACTION, stripQuotedReply } from '@orbit/core';
import { db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import { calendarInvitesAvailable, sendCalendarInvite } from './calendarInvite';
import { notVolunteeredAmong } from './coldPitch';
import { latestReply } from './conversation';
import { mailAddress } from './mailAddress';
import { bookCall, listReplies } from './replies';
import { applyStage } from './stages';
import { personZone } from './timezone';

/** A named time within this many minutes of an offered slot is that slot. */
export const SLOT_MATCH_MIN = 15;
const HANDLED_KV = 'funnel:handled:';

export interface FunnelSummary {
  handled: number;
  needsYou: number;
  closed: number;
  /** named times the student is asked about first ("Book it and send the invite?") */
  offered: number;
}

const NONE: FunnelSummary = { handled: 0, needsYou: 0, closed: 0, offered: 0 };

async function handled(userId: string): Promise<Record<string, string>> {
  return ((await db.kv.get(`${HANDLED_KV}${userId}`))?.value as Record<string, string> | undefined) ?? {};
}

async function markHandled(userId: string, ids: Record<string, string>) {
  await db.kv.put({ key: `${HANDLED_KV}${userId}`, value: ids });
}

type NewCard = Omit<Suggestion, 'id' | 'userId' | 'status' | 'carriedOver' | 'expiresAt' | 'createdAt'> &
  Partial<Pick<Suggestion, 'expiresAt'>>;

async function upsertCard(userId: string, c: NewCard, now: Date): Promise<Suggestion> {
  return (await claimCard(userId, c, now)).card;
}

/** The card for a key, and whether this call made it: the run that made it is the one that acts on the reply. */
async function claimCard(
  userId: string,
  c: NewCard,
  now: Date,
): Promise<{ card: Suggestion; created: boolean }> {
  // one read-write transaction: two funnel runs at once (the reply check and Drafts opening) must not both add it
  return db.transaction('rw', db.suggestions, async () => {
    const had = await db.suggestions.where('dedupeKey').equals(c.dedupeKey).first();
    if (had) return { card: had, created: false };
    const s: Suggestion = {
      id: newId('s'),
      userId,
      status: 'pending',
      carriedOver: 0,
      expiresAt: new Date(now.getTime() + 14 * 86_400_000).toISOString(),
      createdAt: now.toISOString(),
      ...c,
    };
    await db.suggestions.add(s);
    return { card: s, created: true };
  });
}

async function notify(userId: string, title: string, body: string | undefined, link: string, now: Date) {
  await db.notifications.add({
    id: newId('nt'),
    userId,
    kind: 'reply_received',
    title,
    body,
    link,
    createdAt: now.toISOString(),
  });
}

/** The question a reply asked: the first sentence ending in a question mark, else the first 200 characters. */
export function questionIn(text: string): string {
  const sentence = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .find((s) => s.endsWith('?'));
  return (sentence ?? text.trim().slice(0, 200)).replace(/\s+/g, ' ');
}

/** A question kept in Orbit's words about the reply ("asks whether he needs help"), not the person's own. */
const SUMMARY_WORDS =
  /(?:^|[;,.]\s*|\s)(?:asks?|asked|asking|wants to know|wondering|wonders|inquires?)\s+(?:whether|if|about|what|how|when|where|why|who)\b/i;

/** Whether a kept question reads as a summary of the reply rather than its words. */
export function readsAsSummary(q: string): boolean {
  return SUMMARY_WORDS.test(q);
}

/** A summary cut to one clean line: its first clause, with "asks whether he ..." said to the student. */
function gistOf(q: string): string {
  let first = q
    .split(/\s*;\s*|\s+-\s+/)[0]!
    .replace(/(?:\.{3}|\u2026)$/, '')
    .trim();
  first = first.replace(
    /^asks?\s+(?:whether|if)\s+(?:he|she|they)\s+(\w+?)s?\b/i,
    (_m, verb: string) => `Whether you ${verb}`,
  );
  first = first.replace(/[.;,]+$/, '');
  return first ? first[0]!.toUpperCase() + first.slice(1) : q;
}

/**
 * What a reply asked, in the person's own words where Orbit has them: the question in their message, else the
 * question kept on the card when it reads as theirs, else the start of their message, else a one-line gist of the
 * kept summary (never "asks whether he ...").
 */
export function askedInTheirWords(body: string | undefined, kept: string | undefined): string {
  const own = body ? stripQuotedReply(body).replace(/\s+/g, ' ').trim() : '';
  const sentence = own
    ? own
        .split(/(?<=[.!?])\s+/)
        .map((x) => x.trim())
        .find((x) => x.endsWith('?'))
    : undefined;
  if (sentence) return sentence.slice(0, 240);
  const q = (kept ?? '').replace(/\s+/g, ' ').trim();
  if (q && !readsAsSummary(q)) return q;
  if (own) return own.length > 200 ? `${own.slice(0, 200).replace(/\s+\S*$/, '')}...` : own;
  return q ? gistOf(q) : '';
}

/** The offered slot a reply names, when one does. */
export function matchOfferedSlot(
  text: string,
  offered: string[],
  reference: Date,
  tz?: string,
): string | undefined {
  for (const p of extractProposedTimes(text, reference, tz)) {
    const t = Date.parse(p.startIso);
    const hit = offered.find((o) => Math.abs(Date.parse(o) - t) <= SLOT_MATCH_MIN * 60_000);
    if (hit) return hit;
  }
  return undefined;
}

/** What closing on a reply changed, kept on its card so Undo puts exactly that back. */
export interface CloseUndo {
  chatId?: string;
  /** where the chat stood before it moved to Declined */
  fromStage?: ChatStage;
  /** this close set do not contact (it was not set before) */
  doNotContact?: boolean;
  /** unsent drafts this close cancelled (an explicit request to stop only) */
  cancelledDraftIds?: string[];
  /** sends the student had set for a time, held back: they are drafts again and stay drafts on Undo */
  unqueuedIds?: string[];
}

/** The sentence that tells the student: "Dana Lee said no. Moved to Declined." */
export function closedText(personName: string, cls: 'decline' | 'unsubscribe', moved: boolean): string {
  if (cls === 'unsubscribe')
    return moved
      ? `${personName} asked to stop. Moved to Declined and marked do not contact.`
      : `${personName} asked to stop. Marked do not contact.`;
  return moved ? `${personName} said no. Moved to Declined.` : `${personName} said no.`;
}

/**
 * A decline or an unsubscribe (plan 29 §B2.3), read from one reply in a background check, so it only does what is
 * expected and can be taken back:
 *
 * - the chat moves to Declined (both classes), and a send queued for later to them is held back as a draft;
 * - only an explicit request to stop (`unsubscribe`) marks the person do not contact and cancels the unsent drafts to
 *   them. "No thanks" or "not now" is not do not contact, and the student's own drafts are left alone;
 * - the card tells the student and carries what changed (`payload.undo`), for `undoClose`;
 */
async function closeOnReply(
  user: Pick<User, 'id'>,
  p: {
    cls: 'decline' | 'unsubscribe';
    personId: string;
    personName: string;
    company: string | null;
    chat: CoffeeChat | undefined;
    messageId: string;
    now: Date;
  },
): Promise<void> {
  const stop = p.cls === 'unsubscribe';
  const moved = !!p.chat && p.chat.stage !== 'archived';
  // the card is made first and only the run that made it acts: a second check, or two at once (the reply check and
  // Drafts opening), finds it and changes nothing again, so what Undo puts back is exactly what this one run changed
  const claim = await claimCard(
    user.id,
    {
      kind: 'needs_you',
      dedupeKey: `closed:${p.messageId}`,
      personId: p.personId,
      chatId: p.chat?.id,
      priorityScore: 0.6,
      reasonText: closedText(p.personName, p.cls, moved),
      signals: { replyClass: p.cls, closed: true },
      payload: {
        replyClass: p.cls,
        closed: true,
        personName: p.personName,
        company: p.company,
        messageId: p.messageId,
        undo: {},
      },
    },
    p.now,
  );
  if (!claim.created) return;
  const undo: CloseUndo = {};
  const person = await db.people.get(p.personId);
  if (stop && person && !person.doNotContact) {
    await db.people.update(person.id, { doNotContact: true });
    undo.doNotContact = true;
  }
  if (p.chat) {
    undo.chatId = p.chat.id;
    if (p.chat.stage !== 'declined' && p.chat.stage !== 'archived') {
      const from = p.chat.stage;
      const moved = await applyStage(
        p.chat,
        'declined',
        'system',
        stop ? 'asked not to be contacted' : 'declined',
        { evidenceTable: 'messages', evidenceId: p.messageId },
      ).catch(() => undefined);
      if (moved === 'applied') undo.fromStage = from;
    } else if (p.chat.stage === 'declined') {
      // an account: the server moved it already; where it stood is on the move's own record
      const move = (await db.stageEvents.where('chatId').equals(p.chat.id).toArray())
        .filter((e) => e.toStage === 'declined' && e.status === 'applied' && !!e.fromStage)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (move?.fromStage) undo.fromStage = move.fromStage;
    }
  }
  const { cancelScheduled } = await import('./scheduledSends');
  const unsent = await db.outbound
    .where('personId')
    .equals(p.personId)
    .filter((o) => o.userId === user.id && (o.status === 'queued' || o.status === 'draft'))
    .toArray();
  for (const q of unsent) {
    if (q.status === 'queued') {
      // nothing goes out later to someone who just said no: it waits as a draft
      if (await cancelScheduled(user.id, q.id)) undo.unqueuedIds = [...(undo.unqueuedIds ?? []), q.id];
    } else if (stop) {
      await db.outbound.update(q.id, { status: 'cancelled', error: p.cls });
      undo.cancelledDraftIds = [...(undo.cancelledDraftIds ?? []), q.id];
    }
  }
  await db.suggestions.update(claim.card.id, { payload: { ...claim.card.payload, undo } });
}

/**
 * Undo on the card or the toast that said "Dana said no. Moved to Declined.": the chat goes back to the stage it was
 * in, the drafts this close cancelled are drafts again and the do not contact flag it set is lifted. Only what this
 * close changed is touched. The reply stays handled, so the next
 * check does not close it again.
 */
export async function undoClose(
  user: Pick<User, 'id'>,
  suggestionId: string,
  now = new Date(),
): Promise<{ ok: true; stage?: ChatStage } | { ok: false; message: string }> {
  const card = await db.suggestions.get(suggestionId);
  if (!card || card.userId !== user.id || card.kind !== 'needs_you' || !card.payload.closed)
    return { ok: false, message: 'There is nothing to undo here.' };
  if (card.payload.undone) return { ok: true };
  const undo = (card.payload.undo ?? {}) as CloseUndo;
  let stage: ChatStage | undefined;
  const chat = undo.chatId ? await db.chats.get(undo.chatId) : undefined;
  // only a chat still where this close left it goes back: one the student moved since is theirs
  if (chat && undo.fromStage && chat.stage === 'declined') {
    await applyStage(chat, undo.fromStage, 'user', 'user:undo', { now });
    stage = (await db.chats.get(chat.id))?.stage;
  }
  if (undo.doNotContact && card.personId) await db.people.update(card.personId, { doNotContact: false });
  for (const id of undo.cancelledDraftIds ?? []) {
    const d = await db.outbound.get(id);
    if (d?.status === 'cancelled') await db.outbound.update(id, { status: 'draft', error: undefined });
  }
  await db.suggestions.update(card.id, {
    status: 'dismissed',
    decidedAt: now.toISOString(),
    payload: { ...card.payload, undone: true },
  });
  return { ok: true, stage };
}

/** Needs you (plan 29 §B2.3): the card with the question, and a notification. */
async function raiseNeedsYou(
  user: Pick<User, 'id'>,
  p: {
    personId: string;
    personName: string;
    company: string | null;
    chat?: CoffeeChat;
    messageId: string;
    draftId?: string;
    question: string;
    now: Date;
  },
): Promise<void> {
  await upsertCard(
    user.id,
    {
      kind: 'needs_you',
      dedupeKey: `needs_you:${p.messageId}`,
      personId: p.personId,
      chatId: p.chat?.id,
      priorityScore: 0.85,
      reasonText: `${p.personName} asked: "${p.question}" What should I say?`,
      signals: { replyClass: 'question' },
      payload: {
        question: p.question,
        personName: p.personName,
        company: p.company,
        messageId: p.messageId,
        draftId: p.draftId,
        replyClass: 'question',
      },
    },
    p.now,
  );
  await notify(
    user.id,
    `${p.personName.split(' ')[0]} asked one thing`,
    'Answer it in one line and Orbit drafts the reply.',
    '/inbox',
    p.now,
  );
}

/** The prep card for a call just booked, the way plan 22 raises it: from the chat's event, at once. */
async function raisePrepCard(user: User, chat: CoffeeChat, eventId: string, startAt: string, now: Date) {
  const person = await db.people.get(chat.personId);
  await upsertCard(
    user.id,
    {
      kind: 'prep_brief',
      dedupeKey: `prep:${eventId}`,
      personId: chat.personId,
      chatId: chat.id,
      priorityScore: 0.9,
      reasonText: `Chat with ${person?.firstName ?? 'them'} is booked for ${new Date(startAt).toLocaleString(
        'en-US',
        {
          weekday: 'short',
          hour: 'numeric',
          minute: '2-digit',
          timeZone: user.timezone || undefined,
        },
      )}. Prep takes two minutes.`,
      signals: { startAt },
      payload: { eventId },
    },
    now,
  );
}

/** The times the student offered this person: what their last outbound message in the thread proposed. */
async function offeredSlotsLocal(chat: CoffeeChat, user: User): Promise<string[]> {
  if (!chat.threadId) return [];
  const msgs = await db.messages.where('threadId').equals(chat.threadId).sortBy('sentAt');
  const mine = [...msgs].reverse().find((m) => m.direction === 'outbound');
  if (!mine) return [];
  return extractProposedTimes(mine.bodyText, new Date(mine.sentAt), user.timezone || undefined).map(
    (t) => t.startIso,
  );
}

/** "Thu, Oct 8, 2:00 PM" in the student's own time zone, for the card that asks them. */
function slotLabel(slotStart: string, tz: string | undefined): string {
  return new Date(slotStart).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz || undefined,
  });
}

/**
 * The card that asks before anything is booked: who picked which time, one button to book and send the invite. It
 * lives until the time itself; a second check for the same reply finds the card and raises nothing new.
 */
async function raiseBookOffer(
  user: User,
  p: {
    personId: string | null;
    personName: string;
    chat?: CoffeeChat;
    messageId: string;
    slotStart: string;
    /** account mode: the sent draft that offered the slots, which `/calendar/book` books from */
    draftId?: string;
    now: Date;
  },
): Promise<Suggestion> {
  const first = p.personName.split(' ')[0] || 'They';
  const card = await upsertCard(
    user.id,
    {
      kind: 'book_call',
      dedupeKey: `book:${p.messageId}`,
      personId: p.personId ?? undefined,
      chatId: p.chat?.id,
      priorityScore: 0.9,
      reasonText: `${first} picked ${slotLabel(p.slotStart, user.timezone)}. Book it and send the invite?`,
      signals: { startAt: new Date(p.slotStart).toISOString() },
      payload: {
        slotStart: p.slotStart,
        messageId: p.messageId,
        personName: p.personName,
        ...(p.draftId ? { draftId: p.draftId } : {}),
      },
      expiresAt: new Date(p.slotStart).toISOString(),
    },
    p.now,
  );
  return card;
}

export type BookOffered = { ok: true } | { ok: false; message: string };

/**
 * "Book and send invite" on the card: the student's own click. The card is claimed first (pending to approved in one
 * transaction), so a second click or a second tab can never send a second invite; a booking that fails puts the card
 * back with the reason.
 */
export async function bookOffered(user: User, suggestionId: string, now = new Date()): Promise<BookOffered> {
  const card = await db.transaction('rw', db.suggestions, async () => {
    const s = await db.suggestions.get(suggestionId);
    if (!s || s.userId !== user.id || s.kind !== 'book_call' || s.status !== 'pending') return undefined;
    await db.suggestions.update(s.id, { status: 'approved' });
    return s;
  });
  if (!card) return { ok: false, message: 'This time is already booked or no longer open.' };
  const back = async (message: string): Promise<BookOffered> => {
    await db.suggestions.update(card.id, { status: 'pending' });
    return { ok: false, message };
  };
  const slot = card.payload.slotStart as string;
  const messageId = card.payload.messageId as string;
  const personName = (card.payload.personName as string | undefined) ?? 'them';
  if (!(Date.parse(slot) > now.getTime())) {
    await db.suggestions.update(card.id, {
      status: 'expired',
      expiredReason: 'the time has passed',
      decidedAt: now.toISOString(),
    });
    return { ok: false, message: 'That time has passed. Reply with new times instead.' };
  }
  try {
    const chat = card.chatId ? await db.chats.get(card.chatId) : undefined;
    if (isServerUser(user.id)) {
      const draftId = card.payload.draftId as string | undefined;
      if (!draftId) return back('Orbit could not find the message that offered this time.');
      const b = await bookCall(user, draftId, slot);
      if (!b.ok) return back(b.message);
      if (!b.eventId)
        return back(
          'Google Calendar access is needed to send the invite. Allow it in Settings, then book again.',
        );
      const who = { personId: card.personId ?? null, personName, messageId };
      const evId = await ensureBookedEvent(user, who, chat, slot, b.eventId, now);
      await raisePrepFor(user, who, chat, evId, slot, now);
    } else {
      const reply = await db.messages.get(messageId);
      if (!chat || !reply) return back('Orbit could not find the chat this time belongs to.');
      const r = await bookLocal(user, chat, reply, slot, now);
      if (!r.ok) return back(r.message);
    }
  } catch (e) {
    return back(
      e instanceof Error && e.message.length < 160 ? e.message : 'The invite did not go out. Try again.',
    );
  }
  await db.suggestions.update(card.id, { status: 'done', decidedAt: now.toISOString() });
  return { ok: true };
}

/** Local mode, on the student's click: book the call a reply named (the invite goes out), raise the prep card and leave the confirmation as a draft. */
async function bookLocal(
  user: User,
  chat: CoffeeChat,
  reply: EmailMessage,
  slotStart: string,
  now: Date,
): Promise<BookOffered> {
  if (!calendarInvitesAvailable(user))
    return {
      ok: false,
      message: 'Calendar invites need Google sign-in, which this copy of Orbit does not have yet.',
    };
  const r = await sendCalendarInvite(user, chat, { at: new Date(slotStart), now });
  if (!r.ok) return { ok: false, message: r.message };
  await raisePrepCard(user, chat, r.event.id, r.event.startAt, now);
  const person = await db.people.get(chat.personId);
  const label = new Date(slotStart).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: (person && personZone(person)) || user.timezone || undefined,
  });
  // the confirmation goes back where they named the time
  const onLinkedIn = reply.channel === 'linkedin';
  const works = `${label} works for me, and the calendar invite is on its way. Looking forward to it.`;
  const draft = {
    id: newId('out'),
    userId: user.id,
    personId: chat.personId,
    chatId: chat.id,
    goalId: chat.goalId,
    ...(onLinkedIn
      ? { channel: 'linkedin' as const, toLinkedinUrl: person?.linkedinUrl }
      : {
          channel: 'gmail' as const,
          externalThreadId: chat.threadId
            ? (await db.threads.get(chat.threadId))?.externalThreadId
            : undefined,
          inReplyToMessageId: reply.externalMessageId,
          toEmail: mailAddress(person),
        }),
    kind: 'schedule' as const,
    bodyDraft: onLinkedIn
      ? `Hi ${person?.firstName ?? 'there'}, ${works}`
      : `Hi ${person?.firstName ?? 'there'},\n\n${works}\n\nBest,\n${user.firstName ?? ''}`.trim(),
    status: 'draft' as const,
    generatedBy: 'template' as const,
    draftedAt: now.toISOString(),
    createdAt: now.toISOString(),
  };
  await db.outbound.add(draft);
  const card = await upsertCard(
    user.id,
    {
      kind: 'schedule_confirm',
      dedupeKey: `confirm:${reply.id}`,
      personId: chat.personId,
      chatId: chat.id,
      outboundMessageId: draft.id,
      priorityScore: 0.8,
      reasonText: `${person?.firstName ?? 'They'} picked ${label}. The call is booked; this confirms it.`,
      signals: { startAt: slotStart },
      payload: { time: { startIso: slotStart }, messageId: reply.id },
    },
    now,
  );
  // the confirmation waits as a draft: the student sends it
  await db.outbound.update(draft.id, { suggestionId: card.id });
  return { ok: true };
}

/** Whether Orbit keeps this person out of what it raises: a cold pitch, or messages that read as selling. */
const quietOne = async (userId: string, personId: string) =>
  (await notVolunteeredAmong(userId, [personId]).catch(() => new Set<string>())).has(personId);

/** Local mode: every chat whose newest reply has not been handled yet, through the table. */
export async function runLocalFunnel(user: User, now = new Date()): Promise<FunnelSummary> {
  const out: FunnelSummary = { ...NONE };
  const done = await handled(user.id);
  const chats = await db.chats
    .where('userId')
    .equals(user.id)
    .filter((c) => !!c.lastInboundAt && !c.archivedAt && c.stage !== 'declined' && c.stage !== 'archived')
    .toArray();
  for (const chat of chats) {
    const reply = await latestReply(chat);
    if (!reply || done[reply.id] || reply.direction !== 'inbound') continue;
    const person = await db.people.get(chat.personId);
    if (!person) continue;
    const cls: ReplyClass =
      (reply.replyClass as ReplyClass | undefined) ??
      classifyReply(reply.bodyText, { now: new Date(reply.sentAt), timeZone: user.timezone || undefined })
        .class;
    const step = REPLY_NEXT_ACTION[cls];
    done[reply.id] = now.toISOString();
    out.handled++;
    const company = person.currentOrganizationRaw ?? null;
    // a sales message is never a question to answer or a no to act on (engine/coldPitch.ts), as on the server
    if (
      (step.action === 'needs_you' || cls === 'decline' || cls === 'unsubscribe') &&
      (await quietOne(user.id, person.id))
    )
      continue;
    if (cls === 'decline' || cls === 'unsubscribe') {
      await closeOnReply(user, {
        cls,
        personId: person.id,
        personName: person.displayName,
        company,
        chat,
        messageId: reply.id,
        now,
      });
      out.closed++;
      continue;
    }
    if (step.action === 'needs_you') {
      await raiseNeedsYou(user, {
        personId: person.id,
        personName: person.displayName,
        company,
        chat,
        messageId: reply.id,
        question: questionIn(reply.bodyText),
        now,
      });
      out.needsYou++;
      continue;
    }
    if (cls === 'scheduling') {
      const offered = await offeredSlotsLocal(chat, user);
      const slot = offered.length
        ? matchOfferedSlot(
            reply.bodyText,
            offered,
            new Date(reply.sentAt),
            personZone(person) ?? user.timezone,
          )
        : undefined;
      if (!slot || Date.parse(slot) <= now.getTime()) continue;
      if (calendarInvitesAvailable(user)) {
        // never on its own: the student is asked, and nothing is booked or sent until they press the button
        await raiseBookOffer(user, {
          personId: person.id,
          personName: person.displayName,
          chat,
          messageId: reply.id,
          slotStart: slot,
          now,
        });
        out.offered++;
      }
    }
  }
  await markHandled(user.id, done);
  return out;
}

/**
 * The booked call as this browser's event (the next pull brings the server's row too), so Coming up shows it at once
 * and the prep rule (plan 22) raises its card from it. One event per person and start: an existing one is kept.
 */
async function ensureBookedEvent(
  user: Pick<User, 'id'>,
  r: Pick<ReplyItem, 'personId' | 'personName' | 'messageId'>,
  chat: CoffeeChat | undefined,
  slot: string,
  eventId: string | undefined,
  now: Date,
): Promise<string> {
  const startAt = new Date(slot).toISOString();
  const had = await db.events
    .where('startAt')
    .equals(startAt)
    .filter((e) => e.userId === user.id && (!r.personId || e.attendeePersonIds.includes(r.personId)))
    .first();
  if (had) return had.id;
  const id = `ev_${eventId ?? `booked_${r.messageId}`}`;
  const person = r.personId ? await db.people.get(r.personId) : undefined;
  await db.events.put({
    id,
    userId: user.id,
    externalEventId: eventId ?? `booked_${r.messageId}`,
    title: `Coffee chat with ${r.personName}`,
    startAt,
    endAt: new Date(Date.parse(slot) + 30 * 60_000).toISOString(),
    status: 'confirmed',
    attendees: person?.primaryEmail ? [{ email: mailAddress(person)!, displayName: r.personName }] : [],
    attendeePersonIds: r.personId ? [r.personId] : [],
    inviteSentAt: now.toISOString(),
    isCoffeeChat: true,
    coffeeChatConfidence: 0.95,
    chatId: chat?.id,
  });
  return id;
}

/** The prep card for a call booked in account mode: the chat's own when there is one, else by the event. */
async function raisePrepFor(
  user: User,
  r: Pick<ReplyItem, 'personId' | 'personName'>,
  chat: CoffeeChat | undefined,
  evId: string,
  slot: string,
  now: Date,
): Promise<void> {
  // the event is here at once (the next pull brings the same row), so the prep rule (plan 22) keeps the card it
  // raises from it; the card's key is the rule's own
  if (chat) return raisePrepCard(user, chat, evId, slot, now);
  await upsertCard(
    user.id,
    {
      kind: 'prep_brief',
      dedupeKey: `prep:${evId}`,
      personId: r.personId ?? undefined,
      priorityScore: 0.9,
      reasonText: `Chat with ${r.personName.split(' ')[0]} is booked for ${new Date(slot).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: user.timezone || undefined })}. Prep takes two minutes.`,
      signals: { startAt: new Date(slot).toISOString() },
      payload: { eventId: evId, personName: r.personName },
    },
    now,
  );
}

/** Account mode: the server's replies and status, mirrored as cards here; a named slot booked when the server has not. */
export async function runAccountFunnel(user: User, now = new Date()): Promise<FunnelSummary> {
  const out: FunnelSummary = { ...NONE };
  const replies = await listReplies(user);
  if (!replies.ok) return out;
  const done = await handled(user.id);
  for (const r of replies.replies as ReplyItem[]) {
    // a call booked before (here, on another device, or by the server's funnel) is on this calendar too
    if (r.replyClass === 'scheduling' && r.outcome === 'booked' && r.offered?.slots.length) {
      const slot = matchOfferedSlot(
        r.snippet,
        r.offered.slots,
        new Date(r.receivedAt),
        user.timezone || undefined,
      );
      if (slot) await ensureBookedEvent(user, r, undefined, slot, undefined, now).catch(() => undefined);
      // booked elsewhere since the student was asked: the question is answered
      await db.suggestions
        .where('dedupeKey')
        .equals(`book:${r.messageId}`)
        .filter((s) => s.status === 'pending')
        .modify({ status: 'done', decidedAt: now.toISOString() });
    }
    if (done[r.messageId]) continue;
    done[r.messageId] = now.toISOString();
    out.handled++;
    const chat = r.personId
      ? (await db.chats.where('personId').equals(r.personId).toArray()).find((c) => !c.archivedAt)
      : undefined;
    // a sales message is never a question to answer or a no to act on, flagged on the server yet or not
    if (
      r.personId &&
      ['question', 'decline', 'unsubscribe'].includes(r.replyClass) &&
      (await quietOne(user.id, r.personId))
    )
      continue;
    if (r.replyClass === 'question') {
      if (r.answer) continue;
      await raiseNeedsYou(user, {
        personId: r.personId ?? '',
        personName: r.personName,
        company: r.company ?? null,
        chat,
        messageId: r.messageId,
        draftId: r.draftId ?? undefined,
        question: askedInTheirWords(r.snippet, r.question ?? undefined) || questionIn(r.snippet),
        now,
      });
      out.needsYou++;
      continue;
    }
    if (r.replyClass === 'decline' || r.replyClass === 'unsubscribe') {
      await closeOnReply(user, {
        cls: r.replyClass,
        personId: r.personId ?? '',
        personName: r.personName,
        company: r.company ?? null,
        chat,
        messageId: r.messageId,
        now,
      });
      out.closed++;
      continue;
    }
    if (r.replyClass === 'scheduling' && r.offered?.slots.length && r.outcome !== 'booked') {
      const slot = matchOfferedSlot(
        r.snippet,
        r.offered.slots,
        new Date(r.receivedAt),
        user.timezone || undefined,
      );
      if (slot && Date.parse(slot) > now.getTime()) {
        // the server never books one on its own: the student is asked first
        await raiseBookOffer(user, {
          personId: r.personId,
          personName: r.personName,
          chat,
          messageId: r.messageId,
          slotStart: slot,
          draftId: r.offered.draftId,
          now,
        });
        out.offered++;
      }
    }
  }
  await markHandled(user.id, done);
  return out;
}

/** The funnel for this student, by mode. Never throws. */
export async function runReplyFunnel(user: User, now = new Date()): Promise<FunnelSummary> {
  try {
    return isServerUser(user.id) ? await runAccountFunnel(user, now) : await runLocalFunnel(user, now);
  } catch {
    return { ...NONE };
  }
}
