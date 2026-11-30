/**
 * The reply funnel in the browser (plan 29 §B2.3): the class table from core, run on what the reply check found.
 *
 * Local mode reads this browser's own mail: each chat's newest reply is classified and the table says what follows.
 * A question raises a Needs you card with its words and nothing is drafted; a decline or an unsubscribe closes the
 * chat, marks the person do not contact and tells the student; the other classes the brief's rules already cover (a
 * time someone picked is a card to confirm it, which the student sends). Nothing is booked or sent here: Orbit acts
 * only on the student's press.
 *
 * Account mode reads the server's replies and raises the same cards here, and puts a call booked before on this
 * calendar. Every reply is handled once, by its id, in db.kv.
 */
import type { CoffeeChat, ReplyClass, ReplyItem, Suggestion, User } from '@orbit/core';
import { classifyReply, extractProposedTimes, newId, REPLY_NEXT_ACTION } from '@orbit/core';
import { db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import { latestReply } from './conversation';
import { listReplies } from './replies';
import { applyStage } from './stages';

/** A named time within this many minutes of an offered slot is that slot. */
export const SLOT_MATCH_MIN = 15;
const HANDLED_KV = 'funnel:handled:';

export interface FunnelSummary {
  handled: number;
  needsYou: number;
  closed: number;
}

async function handled(userId: string): Promise<Record<string, string>> {
  return ((await db.kv.get(`${HANDLED_KV}${userId}`))?.value as Record<string, string> | undefined) ?? {};
}

async function markHandled(userId: string, ids: Record<string, string>) {
  await db.kv.put({ key: `${HANDLED_KV}${userId}`, value: ids });
}

async function upsertCard(
  userId: string,
  c: Omit<Suggestion, 'id' | 'userId' | 'status' | 'carriedOver' | 'expiresAt' | 'createdAt'>,
  now: Date,
): Promise<Suggestion> {
  // one read-write transaction: two funnel runs at once (the reply check and Drafts opening) must not both add it
  return db.transaction('rw', db.suggestions, async () => {
    const had = await db.suggestions.where('dedupeKey').equals(c.dedupeKey).first();
    if (had) return had;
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
    return s;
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

/** A decline or an unsubscribe (plan 29 §B2.3): close, do not contact, and tell the student. */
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
  const person = await db.people.get(p.personId);
  if (person && !person.doNotContact) await db.people.update(person.id, { doNotContact: true });
  if (p.chat && p.chat.stage !== 'declined' && p.chat.stage !== 'archived')
    await applyStage(
      p.chat,
      'declined',
      'system',
      p.cls === 'unsubscribe' ? 'asked not to be contacted' : 'declined',
      {
        evidenceTable: 'messages',
        evidenceId: p.messageId,
      },
    ).catch(() => undefined);
  const { cancelScheduled } = await import('./scheduledSends');
  const queued = await db.outbound
    .where('personId')
    .equals(p.personId)
    .filter((o) => o.userId === user.id && (o.status === 'queued' || o.status === 'draft'))
    .toArray();
  for (const q of queued)
    if (q.status === 'queued') await cancelScheduled(user.id, q.id);
    else await db.outbound.update(q.id, { status: 'cancelled', error: p.cls });
  await upsertCard(
    user.id,
    {
      kind: 'needs_you',
      dedupeKey: `closed:${p.messageId}`,
      personId: p.personId,
      chatId: p.chat?.id,
      priorityScore: 0.6,
      reasonText: `${p.personName} ${p.cls === 'unsubscribe' ? 'asked to stop' : 'declined'}. Orbit closed the thread and will not write to them again.`,
      signals: { replyClass: p.cls, closed: true },
      payload: {
        replyClass: p.cls,
        closed: true,
        personName: p.personName,
        company: p.company,
        messageId: p.messageId,
      },
    },
    p.now,
  );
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

/** Local mode: every chat whose newest reply has not been handled yet, through the table. */
export async function runLocalFunnel(user: User, now = new Date()): Promise<FunnelSummary> {
  const out: FunnelSummary = { handled: 0, needsYou: 0, closed: 0 };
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
  r: ReplyItem,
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

/** Account mode: the server's replies mirrored as cards here, and a call booked before put on this calendar. */
export async function runAccountFunnel(user: User, now = new Date()): Promise<FunnelSummary> {
  const out: FunnelSummary = { handled: 0, needsYou: 0, closed: 0 };
  const replies = await listReplies(user);
  if (!replies.ok) return out;
  const done = await handled(user.id);
  for (const r of replies.replies as ReplyItem[]) {
    // a call booked before (here, or on another device) is on this calendar too
    if (r.replyClass === 'scheduling' && r.outcome === 'booked' && r.offered?.slots.length) {
      const slot = matchOfferedSlot(
        r.snippet,
        r.offered.slots,
        new Date(r.receivedAt),
        user.timezone || undefined,
      );
      if (slot) await ensureBookedEvent(user, r, undefined, slot, undefined, now).catch(() => undefined);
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
    return { handled: 0, needsYou: 0, closed: 0 };
  }
}
