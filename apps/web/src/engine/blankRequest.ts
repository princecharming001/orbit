/**
 * A connection request with no note, and the note kept as the message for after they accept.
 *
 * A free LinkedIn account can add a note to only a few connection requests a month. When LinkedIn refuses the note (or
 * Orbit already knows this month's notes are used up), the draft card offers one thing: "Send a request without a
 * note". That tap (Connect on click) sends one request with no note from the student's own LinkedIn, keeps the note
 * as their draft, marked to wait (DRAFT_AFTER_ACCEPT), and puts the person in Warming up with the request on their
 * card. The same tap approves the kept words (core linkedin/afterAccept.ts): when they accept, the message goes on its
 * own about 5 to 15 minutes later, checked again at that time. Words changed since, an accept seen too late, or no way
 * to send from Orbit: a ready message ("Jane accepted your request") with no note limit, for the student's tap. A
 * person with a request already out is never sent a second one.
 *
 *   An Orbit account: POST /source/connect with `keep` (the server sends it, once per person, with every limit).
 *   No account, LinkedIn connected live in this browser (or the sample student): the connector sends the request.
 *   Otherwise Orbit cannot send a request, and the card keeps "Copy note & open LinkedIn".
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import {
  afterAcceptApproved,
  afterAcceptAskLine,
  afterAcceptHash,
  afterAcceptSendAt,
  afterAcceptState,
  clockWords,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  joinNoteAndFollowUp,
  offPipeline,
  sha256Hex,
} from '@orbit/core';
import { audit, notify } from '../db/repo';
import { db } from '../db/schema';
import { callBehind } from '../integrations/behind';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { followUpFor, saveFollowUp, watchingForAccepts } from './afterAccept';
import { invitesRoom } from './invitesRoom';
import { linkedInSendWay, sendLinkedInLive } from './linkedinLive';
import { messageableOnLinkedIn } from './linkedinReach';
import { applyStage } from './stages';

/** LinkedIn gives a free account its few notes a month: a refusal is remembered this long, then Orbit tries again. */
export const NOTE_LIMIT_DAYS = 30;
const noteLimitKey = (userId: string) => `linkedin:noteLimit:${userId}`;

/** LinkedIn refused a note for its limit: remembered, so the next note offers the request with no note first. */
export async function rememberNoteLimit(userId: string, now = new Date()): Promise<void> {
  await db.kv.put({ key: noteLimitKey(userId), value: now.toISOString() }).catch(() => undefined);
}

/** A note went: the limit is not reached (a new month, or Premium). */
export async function forgetNoteLimit(userId: string): Promise<void> {
  await db.kv.delete(noteLimitKey(userId)).catch(() => undefined);
}

/** Whether this month's notes are known to be used up (LinkedIn refused one in the last 30 days). */
export async function noteLimitKnown(userId: string, now = new Date()): Promise<boolean> {
  const at = (await db.kv.get(noteLimitKey(userId)).catch(() => undefined))?.value;
  return typeof at === 'string' && now.getTime() - Date.parse(at) < NOTE_LIMIT_DAYS * 86_400_000;
}

export type BlankRequestResult =
  /** `waiting`: the request went or one was out, the message waits; `ready`: they are connected, send it now */
  | { ok: true; state: 'waiting' | 'ready'; text: string }
  /** `code`: the limit or reason it was refused for */
  | { ok: false; error: string; code?: string };

/** "Request sent to Jane. Your message goes out soon after they accept." and the rest, for the toast and the card. */
export function blankRequestWords(
  first: string,
  outcome: 'sent' | 'already' | 'unconfirmed' | 'connected',
): string {
  switch (outcome) {
    case 'sent':
      return `Request sent to ${first}. Your message goes out soon after they accept.`;
    case 'already':
      return `Your request to ${first} is still waiting. Your message goes out soon after they accept.`;
    case 'unconfirmed':
      return `LinkedIn did not confirm the request to ${first}. Check their profile. Your message goes out soon after they accept.`;
    case 'connected':
      return `You are already connected with ${first}. Your message is ready to send.`;
  }
}

/** What the server's code means on a draft card (its own words end in "Saved to People", which is no news here). */
function refusalWords(code: string | undefined, reason: string | undefined): string {
  if (code === 'linkedin_limit')
    return 'LinkedIn says you have sent too many connection requests for now. Try again in a few days.';
  if (code === 'weekly_limit')
    return 'You have sent as many connection requests as Orbit allows in a week. Try again in a few days.';
  if (code === 'daily_limit')
    return 'You have sent as many connection requests as Orbit allows in a day. Try again tomorrow.';
  return (reason ?? 'LinkedIn would not take the request.').replace(/\s*Saved to People( instead)?\.$/, '');
}

/**
 * The note and the follow-up the chat's LinkedIn card kept for after they accept (engine/afterAccept.ts): with no note
 * limit once they accept, both go as one message, so the student is not left with two to send back to back. Joined
 * as one (core `joinNoteAndFollowUp`): one greeting with a thank-you, one ask, never two of each.
 */
async function wordsToKeep(draft: OutboundMessage, body: string): Promise<string> {
  const follow = await followUpFor(draft.personId).catch(() => undefined);
  if (!follow || follow.noteDraftId !== draft.id) return body;
  await saveFollowUp(draft.personId, '', draft.id).catch(() => undefined);
  return joinNoteAndFollowUp(body, follow.text);
}

/**
 * "Send a request without a note" on a LinkedIn note: one request with no note, the note kept as the message for
 * after they accept. The tap is the student's approval of that one request; nothing else goes.
 */
export async function sendRequestWithoutNote(
  user: User,
  draftId: string,
  body: string,
  now = new Date(),
  /** `alone`: keep `body` as it is, never joined by a follow-up kept with the note (the connect composer's rule) */
  opts: {
    alone?: boolean;
    /** the student chose, on this press, to go past the safe number of requests (core OVER_CAPS) */
    pastSafe?: boolean;
  } = {},
): Promise<BlankRequestResult> {
  const draft = await db.outbound.get(draftId);
  if (!draft || draft.userId !== user.id || draft.channel !== 'linkedin')
    return { ok: false, error: 'Message not found' };
  if (draft.status !== 'draft' && draft.status !== 'failed')
    return { ok: false, error: 'This message is not waiting to be sent.' };
  const person = await db.people.get(draft.personId);
  if (!person) return { ok: false, error: 'Person not found' };
  const first = person.firstName || person.displayName.split(/\s+/)[0] || 'them';
  if (person.doNotContact)
    return { ok: false, error: 'They asked not to be contacted, so Orbit sends nothing.' };
  // a conversation is already open with them, whatever their degree (core linkedin/reach.ts): no request goes, the
  // words are a message. A connection keeps the path below, which marks the message ready.
  if (!person.linkedinConnectedOn && (await messageableOnLinkedIn(person)))
    return { ok: false, error: `You can already message ${first} on LinkedIn. Send this as a message.` };
  const words = opts.alone ? body : await wordsToKeep(draft, body);
  if (opts.alone) await saveFollowUp(draft.personId, '', draft.id).catch(() => undefined);
  const way = await linkedInSendWay(user, person, draft.id, { now: true });
  if (!way.inApp) return { ok: false, error: way.text ?? 'Orbit cannot send LinkedIn requests from here.' };
  return isServerUser(user.id)
    ? onServer(user, draft, person, first, words, way.serverId!, now, !!opts.pastSafe)
    : here(user, draft, person, first, words, now, !!opts.pastSafe);
}

/** An Orbit account: the server sends the request, keeps the note, and moves the card. */
async function onServer(
  user: User,
  draft: OutboundMessage,
  person: Person,
  first: string,
  body: string,
  serverId: string,
  now: Date,
  pastSafe: boolean,
): Promise<BlankRequestResult> {
  const sync = await import('./serverSync');
  if (serverId !== draft.id) {
    // made in this browser: the server keeps it under its uuid, and its copy comes back onto this row
    await sync.rememberAlias(serverId, draft.id);
    await sync.pushOutbox().catch(() => undefined);
  } else await sync.flushQueue().catch(() => undefined);
  const personId = sync.serverIdOf(person.id);
  if (!personId) return { ok: false, error: 'Orbit has not saved them to your account yet.' };
  const r = await callBehind('/source/connect', {
    personId,
    keep: { draftId: serverId, body, kind: draft.kind },
    ...(pastSafe ? { pastSafe: true } : {}),
  });
  if (!r.ok) return { ok: false, error: r.message, ...(r.code ? { code: r.code } : {}) };
  const { sent, code, reason, kept } = r.value;
  if (!kept) return { ok: false, error: refusalWords(code, reason), ...(code ? { code } : {}) };
  const ready = code === 'already_connected';
  await keepHere(draft, body, ready, now);
  await audit(user.id, 'linkedin.request_without_note', {
    objectTable: 'outbound',
    objectId: draft.id,
    metadata: { sent, ...(code ? { code } : {}) },
  }).catch(() => undefined);
  // the card's new stage and the request on it come down now, not at the next pull
  await sync.pullNow(user.id).catch(() => undefined);
  return {
    ok: true,
    state: ready ? 'ready' : 'waiting',
    text: blankRequestWords(
      first,
      sent ? 'sent' : ready ? 'connected' : code === 'unconfirmed' ? 'unconfirmed' : 'already',
    ),
  };
}

/** LinkedIn connected live in this browser (or the sample student): the connector sends the request. */
async function here(
  user: User,
  draft: OutboundMessage,
  person: Person,
  first: string,
  body: string,
  now: Date,
  pastSafe: boolean,
): Promise<BlankRequestResult> {
  if (person.linkedinConnectedOn) {
    await keepHere(draft, body, true, now);
    return { ok: true, state: 'ready', text: blankRequestWords(first, 'connected') };
  }
  const chats = await db.chats.where('personId').equals(person.id).toArray();
  const waiting = chats.some((c) => c.connectionRequestedAt && !c.archivedAt);
  let outcome: 'sent' | 'already' = 'already';
  if (!waiting) {
    // no server counts these, so Orbit's own limits hold here
    const left = await invitesRoom(user.id, now, { pastSafe });
    if (left.room <= 0) {
      const code = left.week <= 0 ? 'weekly_limit' : 'daily_limit';
      return { ok: false, error: refusalWords(code, undefined), code };
    }
    const r = await sendLinkedInLive(user, person, '', true);
    if (!r.ok && r.code !== 'already_invited') {
      if (r.code === 'invite_limit')
        return { ok: false, error: refusalWords('linkedin_limit', undefined), code: 'linkedin_limit' };
      return { ok: false, error: r.error, ...(r.code ? { code: r.code } : {}) };
    }
    if (r.ok) outcome = 'sent';
  }
  await keepHere(draft, body, false, now);
  await requestOnCard(user, person, draft, now);
  await audit(user.id, 'linkedin.request_without_note', {
    objectTable: 'outbound',
    objectId: draft.id,
    metadata: { sent: outcome === 'sent' },
  }).catch(() => undefined);
  await audit(user.id, 'message.approved', {
    objectTable: 'outbound',
    objectId: draft.id,
    metadata: { channel: 'linkedin', kind: draft.kind, hash: afterAcceptHash(body), reason: 'after_accept' },
  }).catch(() => undefined);
  return { ok: true, state: 'waiting', text: blankRequestWords(first, outcome) };
}

/**
 * This browser's row: a draft again, its words kept, marked to wait for them to accept (or ready, if they have).
 * Waiting, the tap that sent the request approved these words to go on their own once they accept.
 */
async function keepHere(draft: OutboundMessage, body: string, ready: boolean, now: Date): Promise<void> {
  await db.outbound.update(draft.id, {
    status: 'draft',
    error: ready ? DRAFT_ACCEPTED : DRAFT_AFTER_ACCEPT,
    bodyFinal: body,
    sendAt: undefined,
    queuedAt: undefined,
    afterAccept: ready ? undefined : { hash: afterAcceptHash(body), approvedAt: now.toISOString() },
  });
}

/** The person's card, here: the request on it, and To contact moved to Warming up (a request is not a message). */
async function requestOnCard(user: Pick<User, 'id'>, person: Person, draft: OutboundMessage, now: Date) {
  const chats = await db.chats.where('personId').equals(person.id).toArray();
  const chat =
    (draft.chatId ? chats.find((c) => c.id === draft.chatId && !c.archivedAt) : undefined) ??
    chats.filter((c) => !c.archivedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!chat) return;
  await db.chats.update(chat.id, {
    connectionRequestedAt: chat.connectionRequestedAt ?? now.toISOString(),
    outreachChannel: chat.outreachChannel ?? 'linkedin',
    updatedAt: now.toISOString(),
  });
  if (chat.stage === 'identified')
    await applyStage(
      { ...chat, connectionRequestedAt: chat.connectionRequestedAt ?? now.toISOString() },
      'warming',
      'user',
      'connection request sent',
      { now },
    ).catch(() => undefined);
  void user;
}

/** A note went as a request (no account): the request is on the person's card, so no second one is offered. */
export async function noteRequestSent(draft: Pick<OutboundMessage, 'personId' | 'chatId'>, now: Date) {
  const chats = (await db.chats.where('personId').equals(draft.personId).toArray()).filter(
    (c) => !c.archivedAt,
  );
  const chat =
    (draft.chatId ? chats.find((c) => c.id === draft.chatId) : undefined) ??
    chats.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!chat || chat.connectionRequestedAt) return;
  await db.chats.update(chat.id, { connectionRequestedAt: now.toISOString() });
}

/**
 * The messages kept for after a request whose person has accepted since (LinkedIn now lists them as a connection).
 * An account's server decides what happens and tells the student (sending/requests.ts), so for an account this only
 * brings the browser's own rows up to date. Without an account, one the student approved with the request goes on
 * its own about 5 to 15 minutes from now (queued in this browser's outbox, checked again at its time) when the app was
 * watching for accepts just before (so the accept is minutes old) and nothing stops it: they are not hidden or
 * do-not-contact and did not write first. Otherwise it is a ready draft, and the student is told once. Returns how
 * many messages changed.
 */
export async function noticeAcceptedRequests(
  user: Pick<User, 'id'> & { timezone?: string },
  now = new Date(),
): Promise<number> {
  const server = isServerUser(user.id);
  // the gap since the last look: an accept seen after the app was closed is not followed by a surprise send
  const watching = !server && (await watchingForAccepts(user.id, now));
  const rows = await db.outbound
    .where('userId')
    .equals(user.id)
    .filter((o) => o.channel === 'linkedin' && o.status === 'draft' && o.error === DRAFT_AFTER_ACCEPT)
    .toArray();
  let n = 0;
  for (const o of rows) {
    const person = await db.people.get(o.personId);
    if (afterAcceptState(o, person) !== 'accepted') continue;
    n++;
    if (server) {
      await db.outbound.update(o.id, { error: DRAFT_ACCEPTED });
      continue;
    }
    const first = person?.firstName || person?.displayName.split(/\s+/)[0] || 'They';
    const approved = afterAcceptApproved(o, now);
    if (approved && watching && person && !(await stopsAfterAccept(person, o.afterAccept!.approvedAt))) {
      const sendAt = afterAcceptSendAt(now, now)!;
      const words = o.bodyFinal ?? o.bodyDraft;
      await db.outbound.update(o.id, {
        status: 'queued',
        autopilot: true,
        sendAt: sendAt.toISOString(),
        queuedAt: sendAt.toISOString(),
        bodyFinal: words,
        bodyFinalHash: await sha256Hex(words),
        approvedAt: o.afterAccept!.approvedAt,
        acceptedAt: now.toISOString(),
        error: undefined,
      });
      await notify(
        user.id,
        'system',
        `${first} accepted your request`,
        `Your follow up sends about ${clockWords(sendAt, user.timezone || undefined)}. Cancel it in Drafts, Scheduled.`,
        '/inbox?tab=scheduled',
      ).catch(() => undefined);
      continue;
    }
    await db.outbound.update(o.id, { error: DRAFT_ACCEPTED, acceptedAt: now.toISOString() });
    await notify(
      user.id,
      'system',
      approved ? afterAcceptAskLine(first) : `${first} accepted your request`,
      approved ? 'Your follow up is ready in Drafts.' : 'Your message is ready to send.',
      '/inbox',
    ).catch(() => undefined);
  }
  return n;
}

/**
 * Why an approved follow-up does not go on its own after all: hidden, do-not-contact, taken off the pipeline, or they
 * wrote first since.
 */
async function stopsAfterAccept(person: Person, approvedAt: string): Promise<boolean> {
  if (person.hiddenAt || person.doNotContact) return true;
  const chats = await db.chats.where('personId').equals(person.id).toArray();
  if (offPipeline(chats)) return true;
  return chats.some((c) => !!c.lastInboundAt && c.lastInboundAt > approvedAt);
}
