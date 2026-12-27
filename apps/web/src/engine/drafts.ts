import type {
  CoffeeChat,
  MessageKind,
  OutboundMessage,
  Person,
  ReachPath,
  Suggestion,
  User,
} from '@orbit/core';
import {
  composeKindFor,
  fitConnectionNote,
  newId,
  promisesNote,
  settleIntroAsk,
  withoutNotePromise,
} from '@orbit/core';
import { db } from '../db/schema';
import { track } from '../lib/analytics';
import { followUpFor, saveFollowUp } from './afterAccept';
import {
  type DraftInputs,
  draftForSuggestion,
  draftMessage,
  startWarmUpOrOutreach,
  unsentDraftOf,
} from './brief';
import { inTouchAt } from './contact';
import { latestReply, newer } from './conversation';
import { settledDraft } from './draftLater';
import { type AskPosting, introNoteBase, noteForAsk, withoutNotePointer } from './introNote';
import { canReach } from './reach';
import { lastTouch } from './search';
import { awaitsWords, talksOn, writeOnServer } from './serverWords';

// ---------- the student's edits ----------

/** Write the student's edits to a draft that is still a draft; the suggested text itself is never stored twice. */
export function saveDraftEdits(draft: OutboundMessage, body: string, subject: string): Promise<unknown> {
  const changedBody = body !== (draft.bodyFinal ?? draft.bodyDraft);
  const changedSubject = subject !== (draft.subject ?? '');
  if (!changedBody && !changedSubject) return Promise.resolve();
  return db.outbound
    .where('id')
    .equals(draft.id)
    .filter((m) => m.status === 'draft')
    .modify({
      bodyFinal: body.trim() === draft.bodyDraft.trim() ? undefined : body,
      ...(changedSubject ? { subject: subject || undefined } : {}),
    })
    .catch(() => undefined);
}

/** Set a draft's text by id (the chat's edit): the body, the subject, or both. */
export async function setDraftText(
  draftId: string,
  changes: { body?: string; subject?: string },
): Promise<OutboundMessage | undefined> {
  const draft = await db.outbound.get(draftId);
  if (draft?.status !== 'draft') return undefined;
  await saveDraftEdits(
    draft,
    changes.body ?? draft.bodyFinal ?? draft.bodyDraft,
    changes.subject ?? draft.subject ?? '',
  );
  return db.outbound.get(draftId);
}

/** "Reset to suggested": the student's edits go, Orbit's text stays. */
export async function resetDraftToSuggested(draftId: string): Promise<boolean> {
  const n = await db.outbound
    .where('id')
    .equals(draftId)
    .filter((m) => m.status === 'draft')
    .modify({ bodyFinal: undefined, bodyFinalHash: undefined });
  return n > 0;
}

/** "Undo changes": put the text back to what the editor showed when it opened. */
export async function restoreDraftText(
  draft: Pick<OutboundMessage, 'id' | 'bodyDraft'>,
  opened: { body: string; subject: string },
): Promise<unknown> {
  return db.outbound
    .where('id')
    .equals(draft.id)
    .filter((m) => m.status === 'draft')
    .modify({
      bodyFinal: opened.body.trim() === draft.bodyDraft.trim() ? undefined : opened.body,
      subject: opened.subject || undefined,
    });
}

/** Drop a draft the student started or a card's draft. Only a draft can be discarded; Undo is restoreDraft. */
export async function discardDraft(draftId: string): Promise<boolean> {
  const n = await db.outbound
    .where('id')
    .equals(draftId)
    .filter((m) => m.status === 'draft')
    .modify({ status: 'cancelled' });
  return n > 0;
}

export async function restoreDraft(draftId: string): Promise<boolean> {
  const n = await db.outbound
    .where('id')
    .equals(draftId)
    .filter((m) => m.status === 'cancelled')
    .modify({ status: 'draft', discardReason: undefined });
  return n > 0;
}

/** A snoozed card comes back to Today now instead of on its day. */
export async function unsnoozeSuggestion(suggestionId: string): Promise<boolean> {
  const s = await db.suggestions.get(suggestionId);
  if (s?.status !== 'snoozed') return false;
  await db.suggestions.update(suggestionId, { status: 'pending', snoozedUntil: undefined });
  return true;
}

/** "Open prep" on a Prep card: the card is done once the student has looked. */
export async function markPrepOpened(suggestionId: string, now = new Date()): Promise<boolean> {
  const s = await db.suggestions.get(suggestionId);
  if (s?.status !== 'pending') return false;
  await db.suggestions.update(suggestionId, { status: 'done', decidedAt: now.toISOString() });
  return true;
}

// ---------- "Write to X" ----------

/** The chat's thread, as the kind picker reads it: their last message and what it asked. */
export async function lastInboundOf(chat: CoffeeChat | undefined) {
  if (!chat) return undefined;
  const msgs = chat.threadId
    ? await db.messages.where('threadId').equals(chat.threadId).sortBy('sentAt')
    : [];
  // a LinkedIn reply newer than the email thread is their last message (plan 25)
  const reply = await latestReply(chat);
  const m = newer(
    [...msgs].reverse().find((x) => x.direction === 'inbound'),
    reply?.channel === 'linkedin' ? reply : undefined,
  );
  return m
    ? {
        lastInboundAt: m.sentAt,
        lastInboundBody: m.bodyText,
        lastSignal: m.signal,
        asksOfUser: m.extraction?.asksOfUser,
        proposedTimes: m.extraction?.proposedTimes,
      }
    : undefined;
}

/** The person's live chat: the one not archived, else the newest. */
export async function liveChatOf(personId: string): Promise<CoffeeChat | undefined> {
  const chats = await db.chats.where('personId').equals(personId).toArray();
  return chats.find((c) => c.stage !== 'archived') ?? chats[0];
}

/** How long after a booked chat ends it counts as held (the same grace the stage sweep gives it). */
const HELD_AFTER_MS = 15 * 60_000;

/**
 * Whether a booked chat has already happened: its time on the calendar is over, though the sweep that moves the chat
 * on to Completed has not run yet. Until then the stage still says "scheduled".
 */
export async function chatHeld(chat: CoffeeChat | undefined, now = new Date()): Promise<boolean> {
  const end = await bookedEnd(chat);
  return !!end && Date.parse(end) + HELD_AFTER_MS < now.getTime();
}

/** When a booked chat's time on the calendar ends; undefined when the chat is not booked or the event was cancelled. */
async function bookedEnd(chat: CoffeeChat | undefined): Promise<string | undefined> {
  if (chat?.stage !== 'scheduled') return undefined;
  const own = chat.scheduledEventId ? await db.events.get(chat.scheduledEventId) : undefined;
  const ev =
    own ??
    (await db.events.where('chatId').equals(chat.id).toArray()).sort((a, b) =>
      b.startAt.localeCompare(a.startAt),
    )[0];
  return ev && ev.status !== 'cancelled' ? ev.endAt : undefined;
}

/**
 * What to write to someone next, from where the chat stands and what the thread says: a kind, or a wait. A booked
 * chat whose time has passed is a chat that happened: the next message is the thank-you, never a reply about a time
 * that is gone.
 */
export async function nextMessageKind(
  user: Pick<User, 'timezone'>,
  personId: string,
  now = new Date(),
): Promise<ReturnType<typeof composeKindFor> & { chat?: CoffeeChat }> {
  const [chat, person] = await Promise.all([liveChatOf(personId), db.people.get(personId)]);
  if (await chatHeld(chat, now)) return { kind: 'thank_you', chat };
  const next = composeKindFor(chat, now, {
    lastInbound: await lastInboundOf(chat),
    timezone: user.timezone,
    talkedAt: person && inTouchAt(person, lastTouch(person)),
  });
  return { ...next, chat };
}

/**
 * Whether they have written to the student: a message of theirs on the thread (email or LinkedIn). A scheduling note
 * ("thanks for getting back to me") or a reply is only true to someone who has.
 */
export async function theyHaveWritten(personId: string): Promise<boolean> {
  const chat = await liveChatOf(personId);
  if (!chat) return false;
  const last = await lastInboundOf(chat);
  // an out-of-office reply is a machine's, not theirs: "Thanks for getting back to me" would not be true
  if (last) return last.lastSignal !== 'out_of_office';
  return !!chat.lastInboundAt && !chat.outOfOfficeUntil;
}

/**
 * When the student already thanked this person for their last meeting, so a second thank-you is not written without
 * a word: the latest thank-you sent (or on its way) since the meeting, from an Orbit draft or from their mail.
 * Undefined when none, and when a thank-you draft is already open (that one is reopened, not warned about).
 */
export async function thankedOn(personId: string): Promise<string | undefined> {
  const chat = await liveChatOf(personId);
  // a booked chat that is over but not yet moved on to Completed counts from the end of its time
  const since = chat?.completedAt ?? (await bookedEnd(chat)) ?? '';
  const mine = await db.outbound
    .where('personId')
    .equals(personId)
    .filter((m) => m.kind === 'thank_you')
    .toArray();
  if (mine.some((m) => m.status === 'draft')) return undefined;
  const onItsWay = new Set<string>(['approved', 'queued', 'sending', 'handed_off', 'sent']);
  const at = mine
    .filter((m) => onItsWay.has(m.status))
    .map((m) => m.sentAt ?? m.approvedAt ?? m.queuedAt ?? m.createdAt);
  if (chat?.threadId) {
    const msgs = await db.messages.where('threadId').equals(chat.threadId).toArray();
    for (const m of msgs) if (m.direction === 'outbound' && m.signal === 'thank_you') at.push(m.sentAt);
  }
  const after = at.filter((t) => !!t && t >= since).sort();
  return after[after.length - 1];
}

export type ComposeOutcome =
  /** a draft to edit and send (a draft already started for this kind is reopened, never written twice) */
  | { kind: 'draft'; draft: OutboundMessage; reopened: boolean }
  /** the LinkedIn warm-up the student asked for (`warmUp`) started; its first step is in Drafts */
  | { kind: 'warmup_started'; chat: CoffeeChat }
  /** no email and no LinkedIn: nothing to send to, so nothing is written (and no draft is saved) until there is */
  | { kind: 'no_way_to_reach' }
  | { kind: 'no_person' };

/**
 * Create (or reopen) a draft of a given kind for a person, the way the person page's "Write to" does it: a draft
 * already started is reopened; a first message with no chat, or in a warm-up being skipped, goes through
 * startWarmUpOrOutreach; anything else is drafted in the person's chat. Asking for a message always gives the
 * message, a stranger known only from LinkedIn included: a warm-up is an option beside the draft
 * (components/WarmUpFirst.tsx), and starts here only when the student asked for one (`warmUp`).
 */
export async function composeDraft(
  user: User,
  personId: string,
  kind: MessageKind,
  /** `channel`: the way it goes (Send to many picks one per person); by default email when there is an address */
  opts: {
    /** write now although a warm-up is on: it ends */
    skipWarmUp?: boolean;
    /** the student asked for a warm-up instead of the message; someone it does not suit gets the message */
    warmUp?: boolean;
    chat?: CoffeeChat | null;
    channel?: 'gmail' | 'linkedin';
    /** what the student would otherwise type in (a referral ask's role and posting) */
    inputs?: DraftInputs;
  } = {},
): Promise<ComposeOutcome> {
  const person = await db.people.get(personId);
  if (!person) return { kind: 'no_person' };
  const channel = opts.channel ?? (person.primaryEmail ? 'gmail' : 'linkedin');
  const chat = opts.chat === undefined ? await liveChatOf(personId) : (opts.chat ?? undefined);
  // a card at To contact (Add a person puts one there) with nothing sent is not a started chat: the first message
  // still opens through startWarmUpOrOutreach
  const fresh = !chat || chat.stage === 'identified';
  const warmUp = kind === 'outreach' && fresh && !!opts.warmUp;
  const started = await unsentDraftOf(personId, kind);
  if (started && !warmUp) {
    // a card's template nobody opened yet: the student asks for it now, so it is written now
    if (awaitsWords(started)) writeOnServer(user, started, { inputs: opts.inputs });
    return { kind: 'draft', draft: started, reopened: true };
  }
  if (!canReach(person)) return { kind: 'no_way_to_reach' };
  if (kind === 'outreach' && (fresh || (chat!.stage === 'warming' && opts.skipWarmUp))) {
    const r = await startWarmUpOrOutreach(user, personId, channel, 'manual', { skipWarmUp: !warmUp });
    if (!r.draft) return { kind: 'warmup_started', chat: r.chat! };
    const reopened = r.draft.id === started?.id;
    if (!reopened) countDraft(r.draft);
    return { kind: 'draft', draft: r.draft, reopened };
  }
  const draft = await draftMessage(user, personId, kind, channel, chat?.id, opts.inputs);
  countDraft(draft);
  return { kind: 'draft', draft, reopened: false };
}

/** One draft made, for the usage count: its kind and channel, nothing of what it says or who it is to. */
function countDraft(d: Pick<OutboundMessage, 'kind' | 'channel'>): void {
  if (d.channel === 'gmail' || d.channel === 'linkedin')
    track('draft_made', { kind: d.kind, channel: d.channel });
}

/** Kinds that read the same wherever they are sent: one of these, untouched, can move to the channel asked for. */
const MOVABLE_KINDS: ReadonlySet<MessageKind> = new Set([
  'outreach',
  'bump',
  'nurture',
  'thank_you',
  'schedule',
]);

/**
 * Rewrite a started draft for the channel the student asked for ("draft LinkedIn messages" while an email to the same
 * person was already started). Only a draft Orbit wrote and the student has not changed moves: their own words stay
 * where they wrote them. The same draft is kept (its id, its card), written again the way a fresh one on that channel
 * would be. Undefined when it cannot move: edited, no way to reach them there, or the thread calls for the other
 * channel (an introduction made by email is answered by email).
 */
export async function moveDraftToChannel(
  user: User,
  draftId: string,
  channel: 'gmail' | 'linkedin',
): Promise<OutboundMessage | undefined> {
  const cur = await db.outbound.get(draftId);
  if (!cur || cur.userId !== user.id || cur.status !== 'draft') return undefined;
  if (cur.channel === channel) return cur;
  if (cur.bodyFinal || cur.forwardNote || !MOVABLE_KINDS.has(cur.kind)) return undefined;
  const person = await db.people.get(cur.personId);
  if (!person) return undefined;
  if (channel === 'gmail' ? !person.primaryEmail : !person.linkedinUrl && !person.linkedinSlug)
    return undefined;
  // the draft that stays takes these words whole, so they are waited for
  const fresh = await settledDraft(
    await draftMessage(user, cur.personId, cur.kind, channel, cur.chatId ?? null),
  );
  await db.outbound.delete(fresh.id);
  if (fresh.channel !== channel || fresh.kind !== cur.kind) return undefined;
  const next: OutboundMessage = {
    ...fresh,
    id: cur.id,
    suggestionId: cur.suggestionId,
    createdAt: cur.createdAt,
  };
  await db.outbound.put(next);
  // a full message kept for after they accept (a note had no room for it) follows the draft that stays
  const kept = await followUpFor(cur.personId).catch(() => undefined);
  if (kept?.noteDraftId === fresh.id) await saveFollowUp(cur.personId, kept.text, cur.id);
  // a card's draft is rewritten from the card: it keeps the channel the student asked for
  const card = cur.suggestionId ? await db.suggestions.get(cur.suggestionId) : undefined;
  if (card) await db.suggestions.update(card.id, { payload: { ...card.payload, channel } });
  return next;
}

// ---------- intro requests from the Map ----------

/**
 * "Ask X for an intro": the first hop of a route becomes an intro-request card for that person, drafted at once.
 * The same pair is never asked twice (dedupeKey intro:<connector>:<target>).
 */
export async function requestIntro(
  user: User,
  connectorId: string,
  targetId: string,
  opts: {
    path?: Pick<ReachPath, 'score'> & Partial<Pick<ReachPath, 'hops'>>;
    now?: Date;
    /** the posting the ask is for (a target plan): the ask says why this person, the note names the role */
    posting?: AskPosting;
    /** why this person, in the student's words for the ask: "Priya recruits for the Payments team I'm applying to" */
    why?: string;
    /** the plan that asked, kept on the card */
    targetCompanyId?: string;
  } = {},
): Promise<{ suggestion: Suggestion; draft?: OutboundMessage; existed: boolean } | undefined> {
  const [connector, target] = await Promise.all([db.people.get(connectorId), db.people.get(targetId)]);
  if (!connector || !target) return undefined;
  const now = opts.now ?? new Date();
  const dedupeKey = `intro:${connectorId}:${target.id}`;
  const existing = await db.suggestions.where('dedupeKey').equals(dedupeKey).first();
  if (existing) {
    const draft = existing.outboundMessageId ? await db.outbound.get(existing.outboundMessageId) : undefined;
    if (draft && awaitsWords(draft)) writeOnServer(user, draft);
    return { suggestion: existing, draft, existed: true };
  }
  const knows = opts.path?.hops?.find((h) => h.toId === target.id)?.band;
  const s: Suggestion = {
    id: newId('s'),
    userId: user.id,
    kind: 'intro_request',
    personId: connectorId,
    priorityScore: 0.55,
    reasonText: `Ask ${connector.firstName} to introduce you to ${target.displayName}`,
    signals: { path: opts.path?.score ?? 0 },
    payload: {
      targetPersonId: target.id,
      target: {
        name: target.displayName,
        title: target.currentTitle,
        org: target.currentOrganizationRaw,
        why: target.currentOrganizationRaw ? `their work at ${target.currentOrganizationRaw}` : undefined,
        // plan 23 §4.3: the note to forward is its own text under the ask
        noteBelow: true,
        ...(opts.why ? { whyLine: opts.why } : {}),
        // how well the person asked knows them, as the route weighed it: a thin tie is asked about first
        ...(knows ? { knows } : {}),
      },
      ...(opts.targetCompanyId ? { targetCompanyId: opts.targetCompanyId } : {}),
      // where the two of them already write to each other, when that is somewhere the student can reach them
      channel:
        (await talksOn(user.id, connector.id)) === 'linkedin' &&
        (connector.linkedinSlug || connector.linkedinUrl)
          ? 'linkedin'
          : connector.primaryEmail
            ? 'gmail'
            : 'linkedin',
      // plan 21 §8: the route as it was weighed when the student asked, for learning from how intros turn out
      ...(opts.path?.hops
        ? {
            path: {
              score: opts.path.score,
              at: now.toISOString(),
              hops: opts.path.hops.map((h) => ({
                fromId: h.fromId,
                toId: h.toId,
                p: Math.round(h.weight * 1000) / 1000,
                kind: h.type,
                ...(h.band ? { band: h.band } : {}),
              })),
            },
          }
        : {}),
    },
    status: 'pending',
    dedupeKey,
    carriedOver: 0,
    expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
    createdAt: now.toISOString(),
  };
  await db.suggestions.add(s);
  // the note the introducer can forward (the student's saved lines, and a last line for this ask), written into the
  // ask itself: the one message the student edits is exactly what is sent
  const base = await introNoteBase(user, now);
  const note = noteForAsk(
    base.text,
    user,
    {
      firstName: target.firstName || target.displayName,
      title: target.currentTitle,
      org: target.currentOrganizationRaw,
    },
    opts.posting,
  );
  const { connectionNoteFor } = await import('./send');
  // the template's words come first and say which kind of ask this is (core drafts/introAsk.ts): one that points to
  // the note carries it, and one that asks first never says a note is there. The model's version is held to the same
  let withNoteIn: boolean | undefined;
  const draft = await draftForSuggestion(user, s, now, async (body, d) => {
    // a LinkedIn connection note is 200 characters at most: the ask goes alone there, with no pointer to a note
    if (await connectionNoteFor(d, connector))
      return fitConnectionNote(withoutNotePromise(withoutNotePointer(body)));
    withNoteIn ??= promisesNote(body);
    return settleIntroAsk(body, withNoteIn ? note : undefined);
  });
  // an ask that checks first says "I can send a short note": that note is kept ready as its own draft, for the yes
  if (draft && withNoteIn === false) {
    const { queueNoteMessage } = await import('./send');
    await queueNoteMessage(user, draft, note, now);
  }
  // the student asked for this one: the server starts on it now
  if (draft && awaitsWords(draft)) writeOnServer(user, draft);
  track('intro_asked', { through: 'contact' });
  return { suggestion: s, draft, existed: false };
}

/** The person a draft is to, for the words around it. */
export async function personOfDraft(draft: Pick<OutboundMessage, 'personId'>): Promise<Person | undefined> {
  return db.people.get(draft.personId);
}
