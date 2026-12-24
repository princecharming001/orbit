import type {
  Actor,
  ChatStage,
  CoffeeChat,
  OutboundMessage,
  StageEvent,
  StageTrigger,
  Suggestion,
} from '@orbit/core';
import {
  addBusinessDays,
  businessDaysBetween,
  canTransition,
  decideTransition,
  kindAllowedInStage,
  maxBumpsFor,
  NO_RESPONSE_AFTER_BUMPS_BUSINESS_DAYS,
  NO_RESPONSE_SILENT_BUSINESS_DAYS,
  newId,
  PROPOSE_THRESHOLD,
  replanWarmUp,
  sectorOf,
} from '@orbit/core';
import { addTouchpoint, feedback, recomputePersonStrength } from '../db/repo';
import { db } from '../db/schema';

/**
 * Retire suggestions the system no longer stands behind (status `expired` with a reason). This is not a user
 * decision: the same dedupeKey may come back as pending when its trigger becomes true again. An untouched draft
 * attached to it is cancelled so it cannot be sent by accident.
 */
/** Events the student entered by hand ("When is the chat?") rather than read from a calendar. */
export const MANUAL_EVENT_PREFIX = 'manual:';

/**
 * A stage event as this browser stores it. `fromEnteredAt` is when the chat entered the stage it left, so Undo can put
 * the days in stage back; it is not a column on the server, so it stays on this device.
 */
export type StageEventRow = StageEvent & { fromEnteredAt?: string };

export async function retireSuggestions(rows: Suggestion[], reason: string, now = new Date()): Promise<void> {
  for (const s of rows) {
    if (s.status !== 'pending' && s.status !== 'snoozed') continue;
    await db.suggestions.update(s.id, {
      status: 'expired',
      expiredReason: reason,
      decidedAt: now.toISOString(),
    });
    s.status = 'expired';
    s.expiredReason = reason;
    if (s.outboundMessageId) {
      const out = await db.outbound.get(s.outboundMessageId);
      if (out?.status === 'draft') await db.outbound.update(out.id, { status: 'cancelled' });
    }
    await feedback(s.userId, 'expire', { suggestionId: s.id, reason });
  }
}

/** After a chat changes stage: older proposals for it are moot, and so are cards that only made sense before. */
const REPLIED_OR_LATER: ReadonlySet<ChatStage> = new Set([
  'replied',
  'scheduling',
  'scheduled',
  'completed',
  'followed_up',
  'nurturing',
]);
const MET: ReadonlySet<ChatStage> = new Set(['completed', 'followed_up', 'nurturing']);
const BEFORE_REPLY: ReadonlySet<ChatStage> = new Set(['identified', 'warming', 'outreach_sent']);
const TWO_WAY_KINDS = new Set(['meeting', 'email_in', 'linkedin_in', 'manual_log', 'intro_observed']);

/**
 * A chat the student moved on by hand (a reply Orbit cannot see without Gmail, a chat booked by hand that happened) is
 * evidence about the relationship, the same as the email or calendar event would have been: without it, someone who
 * replied, met the student and was thanked stays "new or cold", and Reach calls them a long shot. The evidence goes
 * again when the chat is moved back (an undo).
 *
 * A move Orbit made itself never invents history (plan 17 B): the message or meeting that moved it is its own touch
 * already (the email, the LinkedIn message, the text, the calendar event, the notes). The one exception is a meeting
 * the student put on the calendar by hand whose time has passed: that event is the evidence.
 */
async function recordStageEvidence(chat: CoffeeChat, to: ChatStage, now: Date, actor: Actor): Promise<void> {
  const since = chat.firstOutreachAt ?? chat.createdAt;
  const tps = await db.touchpoints.where('personId').equals(chat.personId).toArray();
  const mine = (kind: string) =>
    tps.find((t) => t.refTable === 'stage_evidence' && t.refId === `${chat.id}:${kind}`);
  const ofThisChat = (t: (typeof tps)[number]) => !since || t.occurredAt >= since;
  let changed = false;
  const evidence = async (
    key: string,
    kind: 'manual_log' | 'meeting' | 'email_in' | 'linkedin_in',
    at: string,
    summary: string,
    weight: number,
  ) => {
    changed =
      (await addTouchpoint({
        userId: chat.userId,
        personId: chat.personId,
        kind,
        occurredAt: at,
        refTable: 'stage_evidence',
        refId: `${chat.id}:${key}`,
        summary,
        weight,
      })) || changed;
  };
  // moved back (an undo): the evidence goes; a chat that ends (declined, archived) keeps what happened
  const ended = to === 'declined' || to === 'no_response' || to === 'archived';
  if (REPLIED_OR_LATER.has(to)) {
    if (actor === 'user' && !tps.some((t) => TWO_WAY_KINDS.has(t.kind) && ofThisChat(t))) {
      // the reply came back the way the student wrote
      const wrote = tps.filter((t) => ofThisChat(t)).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
      const via = wrote.find((t) => t.kind === 'email_out' || t.kind === 'linkedin_out')?.kind;
      const kind = via === 'email_out' ? 'email_in' : via === 'linkedin_out' ? 'linkedin_in' : 'manual_log';
      await evidence('replied', kind, chat.lastInboundAt ?? now.toISOString(), 'They replied', 0.6);
    }
  } else if (BEFORE_REPLY.has(to) && mine('replied')) {
    await db.touchpoints.delete(mine('replied')!.id);
    changed = true;
  }
  if (MET.has(to) && chat.completedAt) {
    const event = chat.scheduledEventId ? await db.events.get(chat.scheduledEventId) : undefined;
    const happened = !!event && event.status !== 'cancelled' && event.startAt <= now.toISOString();
    const at = happened ? event.startAt : chat.completedAt;
    // the student says they met, or the meeting they booked is over; Orbit's own guess alone is not a meeting
    if ((actor === 'user' || happened) && !tps.some((t) => t.kind === 'meeting' && ofThisChat(t)))
      await evidence('met', 'meeting', at, 'Coffee chat', 1);
  } else if (!MET.has(to) && !ended && mine('met')) {
    await db.touchpoints.delete(mine('met')!.id);
    changed = true;
  }
  if (changed) await recomputePersonStrength(chat.personId, now);
}

/** How far along a chat is, for "the chat moved past what this message was for". The closed stages are past all of it. */
const STAGE_RANK: Record<ChatStage, number> = {
  identified: 0,
  warming: 1,
  outreach_sent: 2,
  replied: 3,
  scheduling: 4,
  scheduled: 5,
  completed: 6,
  followed_up: 7,
  nurturing: 8,
  declined: 9,
  no_response: 9,
  archived: 9,
};
/** The stage a message of this kind leaves its chat in once it went out. */
const LANDS_IN: Partial<Record<OutboundMessage['kind'], ChatStage>> = {
  outreach: 'outreach_sent',
  first_touch: 'outreach_sent',
  warm_first_touch: 'outreach_sent',
  bump: 'outreach_sent',
  schedule: 'scheduling',
  thank_you: 'followed_up',
};

/**
 * A message opened in LinkedIn waits as "Did it go out?" until the student says so. When the chat moves to or past the
 * stage that message would have put it in (a note said they talked, a reply came, the student moved the card), the
 * question is moot: it goes, with the card that raised it, instead of sitting beside the next step (audit PL-15). It is
 * not marked sent: Orbit never claims a message went out that nobody confirmed.
 */
async function retireHandOffs(chat: CoffeeChat, to: ChatStage, now: Date): Promise<void> {
  const stale = await db.outbound
    .where('personId')
    .equals(chat.personId)
    .filter((o) => {
      if (o.status !== 'handed_off' || (o.chatId && o.chatId !== chat.id)) return false;
      const lands = LANDS_IN[o.kind];
      return !!lands && STAGE_RANK[to] >= STAGE_RANK[lands];
    })
    .toArray();
  if (!stale.length) return;
  const ids = new Set(stale.map((o) => o.id));
  await db.outbound.bulkUpdate(stale.map((o) => ({ key: o.id, changes: { status: 'cancelled' as const } })));
  const cards = await db.suggestions
    .where('personId')
    .equals(chat.personId)
    .filter((c) => !!c.outboundMessageId && ids.has(c.outboundMessageId))
    .toArray();
  await retireSuggestions(cards, `stage:${to}`, now);
}

async function settleAfterStageChange(
  chat: CoffeeChat,
  to: ChatStage,
  now: Date,
  actor: Actor,
): Promise<void> {
  await recordStageEvidence(chat, to, now, actor);
  const stale = await db.stageEvents
    .where('chatId')
    .equals(chat.id)
    .filter((e) => e.status === 'proposed')
    .toArray();
  for (const e of stale) {
    await db.stageEvents.update(e.id, {
      status: 'rejected',
      reason: `${e.reason}|superseded:${to}`,
      decidedAt: now.toISOString(),
    });
    const cards = await db.suggestions.where('dedupeKey').equals(`stage:${e.id}`).toArray();
    await retireSuggestions(cards, `superseded:${to}`, now);
  }
  const open = await db.suggestions
    .where('chatId')
    .equals(chat.id)
    .filter(
      (s) =>
        (s.status === 'pending' || s.status === 'snoozed') &&
        s.kind !== 'confirm_stage' &&
        !kindAllowedInStage(s.kind, to),
    )
    .toArray();
  await retireSuggestions(open, `stage:${to}`, now);
  await retireHandOffs(chat, to, now);
}

export async function applyStage(
  chat: CoffeeChat,
  to: ChatStage,
  actor: Actor,
  reason: string,
  opts: {
    confidence?: number;
    evidenceTable?: string;
    evidenceId?: string;
    now?: Date;
    /**
     * When the evidence happened (a message's sentAt, an event's end, a note taken). The stage is entered then, not
     * at ingest; an invalid or missing time means `now`.
     */
    at?: Date | string;
    /** An Undo: the chat goes back with the time it first entered that stage, so its days in stage are not reset. */
    restoreEnteredAt?: string;
    /** An Undo: the chat's last-changed time before the move, so the board puts its card back in the same place */
    restoreUpdatedAt?: string;
  } = {},
): Promise<'applied' | 'proposed' | 'rejected'> {
  const now = opts.now ?? new Date();
  // read and write in one transaction: two callers deciding the same move at once (the timed rules and a calendar
  // sync) are serialized, so the second sees the first's stage and records nothing
  const status = await db.transaction('rw', db.chats, db.stageEvents, () =>
    decideAndRecord(chat, to, actor, reason, opts, now),
  );
  if (status === 'applied') await settleAfterStageChange(chat, to, now, actor);
  return status;
}

async function decideAndRecord(
  chat: CoffeeChat,
  to: ChatStage,
  actor: Actor,
  reason: string,
  opts: {
    confidence?: number;
    evidenceTable?: string;
    evidenceId?: string;
    at?: Date | string;
    restoreEnteredAt?: string;
    restoreUpdatedAt?: string;
  },
  now: Date,
): Promise<'applied' | 'proposed' | 'rejected'> {
  // the stored row wins over a copy held across other work (two readers at once, the reply check and a sync): a
  // move Orbit decided from a stale copy is dropped, the student's move continues from where the chat really is
  const stored = await db.chats.get(chat.id);
  if (stored && stored.stage !== chat.stage) {
    if (actor !== 'user') return 'rejected';
    chat.stage = stored.stage;
    chat.stageEnteredAt = stored.stageEnteredAt;
  }
  // stage dates follow the evidence, never the sync clock, and never lie in the future
  const evidenceMs = Math.min(now.getTime(), evidenceTime(opts.at, now));
  const at = new Date(evidenceMs).toISOString();
  // days-in-stage cannot run backwards past the previous stage change
  const floor = new Date(chat.stageEnteredAt).getTime();
  const restored = opts.restoreEnteredAt ? new Date(opts.restoreEnteredAt).getTime() : Number.NaN;
  const enteredAt = Number.isFinite(restored)
    ? new Date(Math.min(restored, now.getTime())).toISOString()
    : new Date(Math.max(evidenceMs, Number.isNaN(floor) ? 0 : floor)).toISOString();
  if (chat.stage === to) return 'rejected';
  if (!canTransition(chat.stage, to, actor)) return 'rejected';
  const confidence = opts.confidence ?? 1;
  const status = actor === 'user' || confidence >= PROPOSE_THRESHOLD ? 'applied' : 'proposed';
  if (status === 'proposed') {
    const dup = await db.stageEvents
      .where('chatId')
      .equals(chat.id)
      .filter((e) => e.status === 'proposed' && e.toStage === to)
      .first();
    if (dup) return 'proposed';
  }
  const event: StageEventRow = {
    id: newId('se'),
    userId: chat.userId,
    chatId: chat.id,
    fromStage: chat.stage,
    toStage: to,
    status,
    actor,
    reason,
    evidenceRefTable: opts.evidenceTable,
    evidenceRefId: opts.evidenceId,
    confidence,
    createdAt: now.toISOString(),
    decidedAt: status === 'applied' ? now.toISOString() : undefined,
    fromEnteredAt: chat.stageEnteredAt,
  };
  await db.stageEvents.add(event);
  if (status === 'applied') {
    const changes: Partial<CoffeeChat> = {
      stage: to,
      stageEnteredAt: enteredAt,
      updatedAt: restoredTime(opts.restoreUpdatedAt, now) ?? now.toISOString(),
    };
    if (to === 'completed' && !chat.completedAt) changes.completedAt = at;
    if (to === 'followed_up' && !chat.followedUpAt) changes.followedUpAt = at;
    if (to === 'archived') changes.archivedAt = at;
    // out of Archived by any route (Undo, "Move to"): the chat is live again, so every screen that reads archivedAt
    // (Chats, the morning deck, the week review, the target plan) agrees with the board
    else if (chat.archivedAt) changes.archivedAt = undefined;
    await db.chats.update(chat.id, changes);
    Object.assign(chat, changes);
  }
  return status;
}

/** The meeting a booked chat is about: the event on the chat, else the latest event the calendar tied to it. */
async function bookedEvent(chat: CoffeeChat) {
  const own = chat.scheduledEventId ? await db.events.get(chat.scheduledEventId) : undefined;
  if (own) return own;
  const tied = await db.events.where('chatId').equals(chat.id).toArray();
  return tied.sort((a, b) => b.startAt.localeCompare(a.startAt))[0];
}

/** A time to put back on Undo, when it is valid and not in the future. */
function restoredTime(at: string | undefined, now: Date): string | undefined {
  const t = at === undefined ? Number.NaN : new Date(at).getTime();
  return Number.isFinite(t) && t <= now.getTime() ? new Date(t).toISOString() : undefined;
}

/** The evidence time in ms when it is valid, else now (callers cap it at now). */
function evidenceTime(at: Date | string | undefined, now: Date): number {
  const t = at === undefined ? Number.NaN : new Date(at).getTime();
  return Number.isFinite(t) ? t : now.getTime();
}

export async function evaluateTrigger(
  chat: CoffeeChat,
  trig: StageTrigger,
  evidence?: { table: string; id: string; at?: string },
  now = new Date(),
  /** when the evidence happened; defaults to `evidence.at`, then `now` */
  at?: Date,
): Promise<'applied' | 'proposed' | 'rejected' | 'none'> {
  const d = decideTransition(chat.stage, trig);
  if (!d) return 'none';
  return applyStage(chat, d.to, 'system', d.reason, {
    confidence: d.confidence,
    evidenceTable: evidence?.table,
    evidenceId: evidence?.id,
    now,
    at: at ?? evidence?.at,
  });
}

export async function decideProposedStage(
  eventId: string,
  accept: boolean,
  correction?: ChatStage,
): Promise<'applied' | 'rejected' | 'moved_on' | 'none'> {
  const ev = await db.stageEvents.get(eventId);
  if (ev?.status !== 'proposed') return 'none';
  const chat = await db.chats.get(ev.chatId);
  const now = new Date();
  if (!chat) return 'none';
  if (accept && ev.fromStage && chat.stage !== ev.fromStage) {
    // the chat moved on since this was proposed: applying it now would overwrite newer, better evidence
    await db.stageEvents.update(eventId, {
      status: 'rejected',
      reason: `${ev.reason}|superseded:${chat.stage}`,
      decidedAt: now.toISOString(),
    });
    const cards = await db.suggestions.where('dedupeKey').equals(`stage:${eventId}`).toArray();
    await retireSuggestions(cards, `superseded:${chat.stage}`, now);
    return 'moved_on';
  }
  if (accept) {
    await db.stageEvents.update(eventId, { status: 'confirmed', decidedAt: now.toISOString() });
    await applyStage(chat, ev.toStage, 'user', `confirmed:${ev.reason}`, { now });
    await feedback(chat.userId, 'stage_confirm', { refTable: 'stageEvents', refId: eventId });
  } else {
    await db.stageEvents.update(eventId, { status: 'rejected', decidedAt: now.toISOString() });
    if (correction) await applyStage(chat, correction, 'user', `corrected:${ev.reason}`, { now });
    await feedback(chat.userId, 'stage_correct', {
      refTable: 'stageEvents',
      refId: eventId,
      reason: correction,
    });
  }
  await db.suggestions
    .where('dedupeKey')
    .equals(`stage:${eventId}`)
    .modify({ status: 'done', decidedAt: now.toISOString() });
  return accept ? 'applied' : 'rejected';
}

/**
 * The student says they already did what a card suggested (sent the bump or the thank-you from their own mail).
 * Record it as done so the pipeline moves on: a bump counts toward the bump limit, a thank-you closes the chat as
 * followed up, sent times move the chat to scheduling.
 */
export async function recordAlreadyDone(s: Suggestion, now = new Date()): Promise<void> {
  if (!s.chatId) return;
  const chat = await db.chats.get(s.chatId);
  if (!chat) return;
  const iso = now.toISOString();
  const log = async (summary: string) =>
    addTouchpoint({
      userId: chat.userId,
      personId: chat.personId,
      kind: 'manual_log',
      occurredAt: iso,
      refTable: 'suggestions',
      refId: s.id,
      summary,
      weight: 0.3,
    });
  if (s.kind === 'follow_up_bump' && chat.stage === 'outreach_sent') {
    const changes = { bumpCount: chat.bumpCount + 1, lastOutboundAt: iso, updatedAt: iso };
    await db.chats.update(chat.id, changes);
    Object.assign(chat, changes);
    await log('Follow-up sent outside Orbit');
  } else if (s.kind === 'thank_you') {
    await db.chats.update(chat.id, { lastOutboundAt: iso, updatedAt: iso });
    chat.lastOutboundAt = iso;
    await log('Thank-you sent outside Orbit');
    await applyStage(chat, 'followed_up', 'user', 'user:already_did:thank_you', { now });
  } else if (s.kind === 'schedule_propose' || s.kind === 'schedule_confirm') {
    await db.chats.update(chat.id, { lastOutboundAt: iso, updatedAt: iso });
    chat.lastOutboundAt = iso;
    await log('Replied about times outside Orbit');
    await evaluateTrigger(chat, { type: 'outbound_sent', kind: 'schedule' }, undefined, now);
  }
}

/** A meeting counts as over this long after its end, so a chat that runs late is not closed mid-sentence. */
export const MEETING_OVER_AFTER_MS = 15 * 60_000;

/**
 * Timed rules: followed_up → nurturing after 14 days; completed → nurturing 14 days after a chat whose thank-you
 * never got recorded; scheduled → completed once the booked meeting ended (plus a quarter hour), whichever calendar
 * it came from; outreach_sent → no_response after max bumps + 10 business days of silence, or 15 business
 * days (three weeks; holidays and the winter freeze do not count) of silence however many bumps went out. A thread with a reply after the last message is not silent, and an
 * out-of-office return date restarts the clock. The new stage is dated when the timer ran out, not when Orbit
 * noticed. Runs after every reply check (engine/checkReplies.ts) and before every brief; every rule is idempotent.
 */
export async function runTimedStageRules(
  userId: string,
  settingsMaxBumps: number,
  now = new Date(),
): Promise<void> {
  // one run at a time: the reply check and the day's brief both ask on open, and must not both move one chat
  while (timedRulesRunning) await timedRulesRunning.catch(() => undefined);
  const run = runTimedStageRulesOnce(userId, settingsMaxBumps, now);
  timedRulesRunning = run;
  try {
    await run;
  } finally {
    if (timedRulesRunning === run) timedRulesRunning = undefined;
  }
}

let timedRulesRunning: Promise<void> | undefined;

async function runTimedStageRulesOnce(userId: string, settingsMaxBumps: number, now: Date): Promise<void> {
  const chats = await db.chats.where('userId').equals(userId).toArray();
  const tz = (await db.users.get(userId))?.timezone;
  for (const c of chats) {
    // rows an earlier build left half archived (moved out of Archived, archivedAt kept): clear the stale date so the
    // chat is live on every screen again. No migration: it heals at the next reply check or brief.
    if (c.archivedAt && c.stage !== 'archived') {
      await db.chats.update(c.id, { archivedAt: undefined });
      c.archivedAt = undefined;
    }
    // a by-hand warm-up is brought up to date whenever it is read (core `replanWarmUp`, never destructive): a plan
    // from before the two-day warm-up gets its last step, the request (or the message, for someone the student can
    // already write to); a request that went closes it; and steps the student fell behind on move forward, so no
    // card lists a day already over
    if (c.stage === 'warming' && c.warmUp) {
      const { personNeedsRequest } = await import('./warmupSend');
      const who = await db.people.get(c.personId);
      const re = replanWarmUp(c.warmUp, now, tz, {
        needsRequest: await personNeedsRequest(c.personId),
        sentAt: c.connectionRequestedAt ?? c.firstOutreachAt,
        ...(who?.linkedinSlug ? { slug: who.linkedinSlug } : {}),
      });
      if (re) {
        await db.chats.update(c.id, { warmUp: re, updatedAt: now.toISOString() });
        c.warmUp = re;
      }
    }
    const person = await db.people.get(c.personId);
    const maxBumps = maxBumpsFor(
      sectorOf({ title: person?.currentTitle, org: person?.currentOrganizationRaw }),
      settingsMaxBumps,
    );
    if (
      c.stage === 'followed_up' &&
      c.followedUpAt &&
      now.getTime() - new Date(c.followedUpAt).getTime() >= 14 * 86_400_000
    )
      await evaluateTrigger(
        c,
        { type: 'timer_followed_up_14d' },
        undefined,
        now,
        new Date(new Date(c.followedUpAt).getTime() + 14 * 86_400_000),
      );
    if (
      c.stage === 'completed' &&
      c.completedAt &&
      now.getTime() - new Date(c.completedAt).getTime() >= 14 * 86_400_000
    )
      await evaluateTrigger(
        c,
        { type: 'timer_completed_14d' },
        undefined,
        now,
        new Date(new Date(c.completedAt).getTime() + 14 * 86_400_000),
      );
    // a booked chat whose meeting is over happened: the one the student typed in, the one Orbit booked, or the one
    // read from the calendar (the calendar sync runs first when Google is signed in, so a cancellation is known)
    if (c.stage === 'scheduled') {
      const ev = await bookedEvent(c);
      if (
        ev &&
        ev.status !== 'cancelled' &&
        new Date(ev.endAt).getTime() + MEETING_OVER_AFTER_MS < now.getTime()
      ) {
        await evaluateTrigger(
          c,
          { type: 'event_ended', confidence: 0.95 },
          { table: 'events', id: ev.id },
          now,
          new Date(ev.endAt),
        );
        continue;
      }
    }
    if (
      c.stage === 'outreach_sent' &&
      c.lastOutboundAt &&
      !(c.lastInboundAt && c.lastInboundAt > c.lastOutboundAt)
    ) {
      // silence counts from the last message, or from when an out-of-office person is back
      const fromIso =
        c.bumpNotBefore && c.bumpNotBefore > c.lastOutboundAt ? c.bumpNotBefore : c.lastOutboundAt;
      const from = new Date(fromIso);
      if (from.getTime() > now.getTime()) continue;
      const daysSilent = (now.getTime() - from.getTime()) / 86_400_000;
      const businessDaysSilent = businessDaysBetween(from, now, tz);
      const exhausted = c.bumpCount >= maxBumps;
      const silentAt = addBusinessDays(from, NO_RESPONSE_SILENT_BUSINESS_DAYS, tz);
      const doneAt = exhausted
        ? new Date(
            Math.min(
              silentAt.getTime(),
              addBusinessDays(from, NO_RESPONSE_AFTER_BUMPS_BUSINESS_DAYS, tz).getTime(),
            ),
          )
        : silentAt;
      await evaluateTrigger(
        c,
        { type: 'timer_no_response', bumps: c.bumpCount, maxBumps, daysSilent, businessDaysSilent },
        undefined,
        now,
        doneAt,
      );
    }
  }
}
