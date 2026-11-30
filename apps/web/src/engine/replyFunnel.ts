/**
 * The reply funnel in the browser (plan 29 §B2.3): the class table from core, run on what the reply check found.
 *
 * Local mode reads this browser's own mail: each chat's newest reply is classified and the table says what follows.
 * A question raises a Needs you card with its words and nothing is drafted; a decline moves the chat to Declined and
 * tells the student, and only an explicit request to stop also marks the person do not contact and cancels the
 * unsent drafts to them. What was changed is kept on the card, so Undo puts the stage, the drafts and the flag back
 * (`undoClose`). A goal's own sends are never paused from a reply: the card offers it and the student's click pauses
 * (`acceptPause`, `settings.autopilotPausedGoals`). A scheduling reply that names a time the student offered books the call through
 * the local calendar invite path, raises the prep card and leaves the confirmation as a draft (or, when the student
 * handed scheduling replies to Orbit, sends it in the recipient's morning); the other classes the brief's rules
 * already cover.
 *
 * Booking sends a calendar invite to another person, so it happens on its own only when the student lets Orbit send
 * by itself (core's `bookingAllowed`: autopilot, or "Answer simple replies for me"). In every other mode the reply
 * check only raises a card, "Dana picked Thu 2:00 pm. Book it and send the invite?", and `bookOffered` books on the
 * student's click.
 *
 * Account mode reads the server's replies and status: the server's funnel did the work, so this side raises the same
 * cards here, books a named slot the server has not booked yet (the server's `/calendar/book` is idempotent) under the
 * same rule, and trips the breaker when the server has not. Every reply is handled once, by its id, in db.kv.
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
import {
  AUTOPILOT_MODE_LEVEL,
  bookingAllowed,
  classifyReply,
  extractProposedTimes,
  newId,
  REPLY_NEXT_ACTION,
} from '@orbit/core';
import { db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import { autopilotStatus } from './autopilotMode';
import { calendarInvitesAvailable, sendCalendarInvite } from './calendarInvite';
import { latestReply } from './conversation';
import { listGoals, refreshGoals } from './goals';
import { bookCall, listReplies } from './replies';
import { applyStage } from './stages';
import { personZone } from './trust';

/** A named time within this many minutes of an offered slot is that slot. */
export const SLOT_MATCH_MIN = 15;
/** How long the breaker's pause holds when the browser trips it for an account (the server's holds until lifted). */
export const BREAKER_DAYS = 30;
const HANDLED_KV = 'funnel:handled:';

export interface FunnelSummary {
  handled: number;
  needsYou: number;
  closed: number;
  booked: number;
  /** named times the student is asked about first ("Book it and send the invite?") */
  offered: number;
  /** the breaker's cards raised: an offer to pause a goal's first messages, never a pause made here */
  breakers: number;
}

const NONE: FunnelSummary = { handled: 0, needsYou: 0, closed: 0, booked: 0, offered: 0, breakers: 0 };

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

/** The goal a breaker pauses for this person: the chat's, else the student's first active goal. */
async function goalFor(
  userId: string,
  chat: CoffeeChat | undefined,
): Promise<{ id: string; title: string } | undefined> {
  if (chat?.goalId) {
    const g = await db.userGoals.get(chat.goalId);
    if (g) return { id: g.id, title: g.title };
  }
  let goals = await listGoals(userId);
  // an account whose goals have not been pulled yet: the server's list
  if (!goals.length && isServerUser(userId)) {
    await refreshGoals(userId).catch(() => undefined);
    goals = await listGoals(userId);
  }
  const first = goals.find((g) => g.status === 'active') ?? goals[0];
  return first ? { id: first.id, title: first.title } : undefined;
}

/**
 * Pause what Orbit sends on its own for one goal: the settings row (for an account also the server, through
 * `pauseAutopilot`), and the queued autopilot sends of that goal go back to drafts.
 */
async function pauseGoalSends(
  user: Pick<User, 'id'>,
  goal: { id: string },
  pause: { reason: 'unsubscribe' | 'declines' | 'bounce' | 'send_error'; text: string },
  now: Date,
): Promise<void> {
  const settings = await db.settings.get(user.id);
  const goals = { ...(settings?.autopilotPausedGoals ?? {}) };
  if (goals[goal.id]) return;
  const until = isServerUser(user.id) ? new Date(now.getTime() + BREAKER_DAYS * 86_400_000).toISOString() : null;
  goals[goal.id] = { reason: pause.reason, text: pause.text, until, at: now.toISOString() };
  await db.settings.update(user.id, { autopilotPausedGoals: goals });
  const { cancelScheduled } = await import('./autopilot');
  const queued = await db.outbound
    .where('userId')
    .equals(user.id)
    .filter((o) => o.status === 'queued' && !!o.autopilot && o.goalId === goal.id)
    .toArray();
  for (const q of queued) await cancelScheduled(user.id, q.id);
  if (isServerUser(user.id)) {
    const { pauseAutopilot } = await import('./autopilotMode');
    await pauseAutopilot(user, { until, goalId: goal.id }, now).catch(() => undefined);
  }
}

/**
 * The breaker (plan 29 §B2.7) in this browser. A reply never pauses a goal by itself here: one reading of one reply
 * is not the student's decision. The card says who pushed back and offers the pause ("Chloe Dubois asked to stop.
 * Pause Ramp first messages?"), and `acceptPause` pauses on their click. When the server already paused the goal
 * (an account on autopilot), the card says so instead and offers Resume.
 */
export async function tripBreaker(
  user: Pick<User, 'id'>,
  p: {
    reason: 'unsubscribe' | 'declines' | 'bounce' | 'send_error';
    personId: string | null;
    personName: string;
    company?: string | null;
    goal: { id: string; title: string } | undefined;
    messageId: string;
    now: Date;
    /** the server already paused this goal: only the card is raised here */
    serverPaused?: boolean;
  },
): Promise<boolean> {
  const what = {
    unsubscribe: 'asked to stop',
    declines: 'declined, the second today',
    bounce: 'bounced',
    send_error: 'could not be sent to',
  }[p.reason];
  const named = !!(p.company?.trim() || p.goal);
  const where = p.company?.trim() || p.goal?.title || 'first messages';
  const pausedText = `${p.personName} ${what}. Paused ${where}${named ? ' first messages' : ''}.`;
  const settings = await db.settings.get(user.id);
  const already = !!p.serverPaused || (!!p.goal && !!settings?.autopilotPausedGoals?.[p.goal.id]);
  // nothing to pause and nothing paused: no card to raise
  if (!p.goal && !already) return false;
  const offer = !already;
  const text = offer
    ? `${p.personName} ${what}. Pause ${named ? `${where} first messages` : 'first messages'}?`
    : pausedText;
  await upsertCard(
    user.id,
    {
      kind: 'breaker',
      dedupeKey: `breaker:${p.goal?.id ?? 'account'}:${p.messageId}`,
      personId: p.personId ?? undefined,
      priorityScore: 0.9,
      reasonText: offer ? text : `${text} Read it?`,
      signals: { reason: p.reason, goalId: p.goal?.id ?? null },
      payload: {
        goalId: p.goal?.id ?? null,
        title: p.goal?.title,
        reason: p.reason,
        personName: p.personName,
        company: p.company ?? null,
        text,
        ...(offer ? { offer: true, pausedText } : {}),
      },
    },
    p.now,
  );
  await notify(user.id, text, undefined, p.personId ? `/people/${p.personId}` : '/inbox', p.now);
  return true;
}

/**
 * "Pause first messages" on the breaker's offer: the student's click. The goal's auto sends pause, its queued
 * autopilot sends go back to drafts, and the card is done. Returns the sentence for the toast, and the goal to resume
 * on Undo.
 */
export async function acceptPause(
  user: Pick<User, 'id'>,
  suggestionId: string,
  now = new Date(),
): Promise<{ ok: true; text: string; goalId: string } | { ok: false; message: string }> {
  const s = await db.suggestions.get(suggestionId);
  const goalId = s?.payload.goalId as string | null | undefined;
  if (!s || s.userId !== user.id || s.kind !== 'breaker' || s.status !== 'pending' || !s.payload.offer || !goalId)
    return { ok: false, message: 'There is nothing to pause here.' };
  const reason = (s.payload.reason as 'unsubscribe' | 'declines' | undefined) ?? 'declines';
  const where = (s.payload.company as string | null)?.trim() || (s.payload.title as string | undefined);
  const text = `Paused ${where ? `${where} first messages` : 'first messages'}.`;
  await pauseGoalSends(user, { id: goalId }, { reason, text: (s.payload.pausedText as string) ?? text }, now);
  await db.suggestions.update(s.id, { status: 'done', decidedAt: now.toISOString() });
  return { ok: true, text, goalId };
}

/** Declines handled today for this goal (the second trips the breaker). */
async function declinesToday(userId: string, goalId: string | undefined, now: Date): Promise<number> {
  const day = now.toDateString();
  return db.suggestions
    .where('userId')
    .equals(userId)
    .filter(
      (s) =>
        s.kind === 'needs_you' &&
        s.payload.closed === true &&
        s.payload.replyClass === 'decline' &&
        new Date(s.createdAt).toDateString() === day &&
        (!goalId || s.payload.goalId === goalId),
    )
    .count();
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
  /** sends Orbit had queued on its own, held back: they are drafts again and stay drafts on Undo */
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
 * - the chat moves to Declined (both classes), and a send Orbit had queued on its own for them is held back as a draft;
 * - only an explicit request to stop (`unsubscribe`) marks the person do not contact and cancels the unsent drafts to
 *   them. "No thanks" or "not now" is not do not contact, and the student's own drafts are left alone;
 * - the card tells the student and carries what changed (`payload.undo`), for `undoClose`;
 * - the breaker never pauses a goal here: it offers (`tripBreaker`).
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
    serverPaused?: boolean;
  },
): Promise<boolean> {
  const stop = p.cls === 'unsubscribe';
  const goal = await goalFor(user.id, p.chat);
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
        goalId: goal?.id ?? null,
        undo: {},
      },
    },
    p.now,
  );
  if (!claim.created) return false;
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
  const { cancelScheduled } = await import('./autopilot');
  const unsent = await db.outbound
    .where('personId')
    .equals(p.personId)
    .filter((o) => o.userId === user.id && (o.status === 'queued' || o.status === 'draft'))
    .toArray();
  for (const q of unsent) {
    if (q.status === 'queued') {
      // nothing goes out on its own to someone who just said no: it waits as a draft
      if (await cancelScheduled(user.id, q.id)) undo.unqueuedIds = [...(undo.unqueuedIds ?? []), q.id];
    } else if (stop) {
      await db.outbound.update(q.id, { status: 'cancelled', error: p.cls });
      undo.cancelledDraftIds = [...(undo.cancelledDraftIds ?? []), q.id];
    }
  }
  await db.suggestions.update(claim.card.id, { payload: { ...claim.card.payload, undo } });
  const trips = stop || (await declinesToday(user.id, goal?.id, p.now)) >= 2;
  if (trips)
    return tripBreaker(user, {
      reason: p.cls === 'unsubscribe' ? 'unsubscribe' : 'declines',
      personId: p.personId,
      personName: p.personName,
      company: p.company,
      goal,
      messageId: p.messageId,
      now: p.now,
      serverPaused: p.serverPaused,
    });
  return false;
}

/**
 * Undo on the card or the toast that said "Dana said no. Moved to Declined.": the chat goes back to the stage it was
 * in, the drafts this close cancelled are drafts again, the do not contact flag it set is lifted, and the offer to
 * pause that came with it is put away. Only what this close changed is touched. The reply stays handled, so the next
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
  // the offer to pause that this reply raised goes with it
  const messageId = card.payload.messageId as string | undefined;
  if (messageId)
    await db.suggestions
      .where('userId')
      .equals(user.id)
      .filter(
        (s) =>
          s.kind === 'breaker' &&
          s.status === 'pending' &&
          !!s.payload.offer &&
          s.dedupeKey.endsWith(`:${messageId}`),
      )
      .modify({ status: 'dismissed', decidedAt: now.toISOString() });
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

/**
 * Whether a named slot is booked without asking (core's `bookingAllowed`): the student's mode, the goal's own level
 * when the chat has a goal with one, and "Answer simple replies for me". `mode` is the server's when it was just read.
 */
export async function booksOnItsOwn(
  userId: string,
  chat: Pick<CoffeeChat, 'goalId'> | undefined,
  mode?: keyof typeof AUTOPILOT_MODE_LEVEL,
): Promise<boolean> {
  const settings = await db.settings.get(userId);
  const goal = chat?.goalId ? await db.userGoals.get(chat.goalId) : undefined;
  const level = goal?.autonomyLevel;
  return bookingAllowed({
    userAutonomy: AUTOPILOT_MODE_LEVEL[mode ?? settings?.autopilotMode ?? 'off'],
    goalAutonomy: level === 0 || level === 1 || level === 2 ? level : undefined,
    autoReplies: settings?.autoReplies === true,
  });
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
        return back('Google Calendar access is needed to send the invite. Allow it in Settings, then book again.');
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
    return back(e instanceof Error && e.message.length < 160 ? e.message : 'The invite did not go out. Try again.');
  }
  await db.suggestions.update(card.id, { status: 'done', decidedAt: now.toISOString() });
  return { ok: true };
}

/** Local mode: book the call a reply named (the invite goes out), raise the prep card and leave the confirmation. */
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
  const draft = {
    id: newId('out'),
    userId: user.id,
    personId: chat.personId,
    chatId: chat.id,
    goalId: chat.goalId,
    channel: 'gmail' as const,
    kind: 'schedule' as const,
    externalThreadId: chat.threadId ? (await db.threads.get(chat.threadId))?.externalThreadId : undefined,
    inReplyToMessageId: reply.externalMessageId,
    toEmail: person?.primaryEmail,
    bodyDraft:
      `Hi ${person?.firstName ?? 'there'},\n\n${label} works for me, and the calendar invite is on its way. Looking forward to it.\n\nBest,\n${user.firstName ?? ''}`.trim(),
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
  await db.outbound.update(draft.id, { suggestionId: card.id });
  // the ladder (plan 23 §4.9): a scheduling reply the student handed over goes on its own in their morning
  const { maybeAutoSend } = await import('./trust');
  await maybeAutoSend(user, card, now, draft.id).catch(() => undefined);
  return { ok: true };
}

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
    if (cls === 'decline' || cls === 'unsubscribe') {
      const raised = await closeOnReply(user, {
        cls,
        personId: person.id,
        personName: person.displayName,
        company,
        chat,
        messageId: reply.id,
        now,
      });
      out.closed++;
      if (raised) out.breakers++;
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
      if (await booksOnItsOwn(user.id, chat)) {
        if ((await bookLocal(user, chat, reply, slot, now)).ok) out.booked++;
      } else if (calendarInvitesAvailable(user)) {
        // not on its own: the student is asked, and nothing is booked or sent until they press the button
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
    .where('userId')
    .equals(user.id)
    .filter((e) => e.startAt === startAt && (!r.personId || e.attendeePersonIds.includes(r.personId)))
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
    attendees: person?.primaryEmail ? [{ email: person.primaryEmail, displayName: r.personName }] : [],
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
  const [replies, status] = await Promise.all([listReplies(user), autopilotStatus(user, now)]);
  if (!replies.ok) return out;
  const done = await handled(user.id);
  const pausedGoals = new Set(status.ok ? status.status.pausedGoals.map((g) => g.goalId) : []);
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
    if (r.replyClass === 'question') {
      if (r.answer) continue;
      await raiseNeedsYou(user, {
        personId: r.personId ?? '',
        personName: r.personName,
        company: r.company ?? null,
        chat,
        messageId: r.messageId,
        draftId: r.draftId ?? undefined,
        question: r.question ?? questionIn(r.snippet),
        now,
      });
      out.needsYou++;
      continue;
    }
    if (r.replyClass === 'decline' || r.replyClass === 'unsubscribe') {
      const goal = await goalFor(user.id, chat);
      await closeOnReply(user, {
        cls: r.replyClass,
        personId: r.personId ?? '',
        personName: r.personName,
        company: r.company ?? null,
        chat,
        messageId: r.messageId,
        now,
        serverPaused: !!goal && pausedGoals.has(goal.id),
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
        if (!(await booksOnItsOwn(user.id, chat, status.ok ? status.status.mode : undefined))) {
          // the server did not book it either (the same rule): the student is asked first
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
          continue;
        }
        const b = await bookCall(user, r.offered.draftId, slot);
        if (b.ok && b.eventId) {
          out.booked++;
          const evId = await ensureBookedEvent(user, r, chat, slot, b.eventId, now);
          await raisePrepFor(user, r, chat, evId, slot, now);
        }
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
