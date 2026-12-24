/**
 * Scheduled sends. Two ways in:
 *
 * Schedule send (always on): the student picks the exact time for one email, or one time for several (`scheduleAt`).
 * Each is approved for that time, waits (in this browser's outbox, or on the server for an account) and is checked
 * again right before it goes. Nothing is spread out or moved by Orbit.
 *
 * Planned sends (pacing, only with PACING_ENABLED in core, docs/pacing.md), in the browser (plan 29 §B2.1, local mode
 * and the demo): the student approves a set of email drafts
 * with the times Orbit planned for them, and they go out over the coming days, spaced the way a person writes: each
 * in its recipient's morning send window (core's `nextSendWindow`, the same one the server uses), a different gap
 * each time, never more in a day than the student's daily limits. Email only: a LinkedIn message gets a time only from
 * Send to many's one click, paced one at a time (engine/linkedinPace.ts, and the outbox in send.ts), never from this
 * plan. Each message is approved like any other (the text is bound and checked), then waits in the
 * outbox with its own time. When its time comes it is checked again (a reply since, a cooldown, a hidden person) and
 * sent, or put back as a draft with the reason. If Orbit was closed, the ones it missed are spread out again instead
 * of going all at once.
 */
import type { OutboundMessage, User } from '@orbit/core';
import { SEND_CAPS } from '@orbit/core';
import { db } from '../db/schema';
import { usesMockConnectors } from '../integrations/connectorsMock';
import { approveAndSend, emailSendsFromOrbit } from './send';
import { PLANNED_PER_DAY, planSpread } from './sendSpread';
import { personZone } from './timezone';

/** The one reason a LinkedIn draft is never in this plan (Send to many's one click paces them), said the same way. */
export const LINKEDIN_WAITS =
  'LinkedIn messages go on your own tap, or one at a time from Send to many with one click.';

/** A planned send of this message can go out from Orbit: Gmail with send permission, or the demo. Never LinkedIn. */
export async function canPlanSend(user: User, msg: OutboundMessage): Promise<boolean> {
  if (msg.channel !== 'gmail') return false;
  if (usesMockConnectors(user.id)) return true;
  return emailSendsFromOrbit(user, msg);
}

/** Sends already planned, soonest first. */
export async function scheduledSends(userId: string): Promise<OutboundMessage[]> {
  const rows = await db.outbound
    .where('userId')
    .equals(userId)
    .filter((o) => o.status === 'queued' && !!o.autopilot && !!o.sendAt)
    .toArray();
  return rows.sort((a, b) => a.sendAt!.localeCompare(b.sendAt!));
}

export interface SchedulePlanItem {
  id: string;
  personId: string;
  at: Date;
}

/** The recipient's zone when Orbit knows it (kept on them, or read from where they are), else the student's. */
async function zoneFor(user: Pick<User, 'timezone'>, personId: string): Promise<string> {
  const person = await db.people.get(personId);
  return (person && personZone(person)) || user.timezone;
}

/**
 * The plan for these drafts: each gets a time in its recipient's next send window, spread out (or at the times given),
 * around what is already planned. The day's limit is the student's own email cap, or the default, whichever is lower.
 */
export async function planSchedule(
  user: User,
  drafts: OutboundMessage[],
  opts: { perDay?: number; start?: Date; at?: Record<string, Date>; now?: Date } = {},
): Promise<SchedulePlanItem[]> {
  const now = opts.now ?? new Date();
  const settings = await db.settings.get(user.id);
  const cap = Math.min(settings?.dailySendCapGmail ?? SEND_CAPS.gmailPerDay, SEND_CAPS.gmailPerDay);
  const perDay = Math.max(1, Math.min(cap, opts.perDay ?? PLANNED_PER_DAY));
  const fixed = drafts.filter((d) => opts.at?.[d.id]);
  const spread = drafts.filter((d) => !opts.at?.[d.id]);
  const taken = (await scheduledSends(user.id)).map((o) => new Date(o.sendAt!));
  const zones: string[] = [];
  for (const d of spread) zones.push(await zoneFor(user, d.personId));
  const times = planSpread({
    count: spread.length,
    start: opts.start && opts.start > now ? opts.start : now,
    perDay,
    zones,
    taken: [...taken, ...fixed.map((d) => opts.at![d.id]!)],
    seed: drafts.length * 31 + Math.floor(now.getTime() / 3_600_000),
  });
  return [
    ...fixed.map((d) => ({ id: d.id, personId: d.personId, at: opts.at![d.id]! })),
    ...spread.map((d, i) => ({ id: d.id, personId: d.personId, at: times[i]! })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}

export type ScheduleOutcome = { id: string; ok: true; at: string } | { id: string; ok: false; error: string };

/**
 * Approve each draft for its planned time. The engine checks each one as if it were sent then (caps
 * count on the day it goes out); one that cannot go is left as a draft with the reason. LinkedIn drafts are refused
 * with the reason: they are never sent without a tap.
 */
export async function scheduleSends(
  user: User,
  plan: SchedulePlanItem[],
  now = new Date(),
  /** every time in the plan is one the student picked (Schedule send) */
  pickedTime = false,
): Promise<ScheduleOutcome[]> {
  const out: ScheduleOutcome[] = [];
  for (const p of plan) {
    const msg = await db.outbound.get(p.id);
    if (!msg) {
      out.push({ id: p.id, ok: false, error: 'That draft is gone.' });
      continue;
    }
    if (msg.channel !== 'gmail') {
      out.push({ id: p.id, ok: false, error: LINKEDIN_WAITS });
      continue;
    }
    if (!(await canPlanSend(user, msg))) {
      out.push({
        id: p.id,
        ok: false,
        error:
          'Planned emails go out through Gmail. Connect Google with permission to send, in Settings, Integrations.',
      });
      continue;
    }
    const r = await approveAndSend(user, msg.id, msg.bodyFinal ?? msg.bodyDraft, msg.subject, now, {
      scheduleAt: p.at,
      ...(pickedTime ? { pickedTime: true } : {}),
    });
    out.push(r.ok ? { id: p.id, ok: true, at: p.at.toISOString() } : { id: p.id, ok: false, error: r.error });
  }
  return out;
}

/** Schedule send for one draft: approved as written now, for the time the student picked. */
export function scheduleOne(
  user: User,
  draftId: string,
  body: string,
  subject: string | undefined,
  at: Date,
  now = new Date(),
) {
  return approveAndSend(user, draftId, body, subject, now, {
    scheduleAt: at,
    pickedTime: true,
    background: true,
  });
}

/** The one reason a LinkedIn draft cannot be scheduled by the student, said the same way everywhere. */
export const LINKEDIN_NOW_ONLY = 'Only emails can be scheduled. LinkedIn messages go when you press Send.';

/**
 * Schedule send: every draft listed goes at the one time the student picked, together, each checked again right
 * before it goes. A LinkedIn draft is refused with the reason (it stays a draft); so is one Orbit cannot send itself.
 */
export async function scheduleAt(
  user: User,
  drafts: OutboundMessage[],
  at: Date,
  now = new Date(),
): Promise<ScheduleOutcome[]> {
  const out: ScheduleOutcome[] = [];
  const emails: SchedulePlanItem[] = [];
  for (const d of drafts) {
    if (d.channel !== 'gmail') out.push({ id: d.id, ok: false, error: LINKEDIN_NOW_ONLY });
    else emails.push({ id: d.id, personId: d.personId, at });
  }
  return [...(await scheduleSends(user, emails, now, true)), ...out];
}

/** Take a planned send off the schedule: it goes back to a draft, untouched. */
export async function cancelScheduled(userId: string, id: string): Promise<boolean> {
  return db.transaction('rw', db.outbound, async () => {
    const m = await db.outbound.get(id);
    if (!m || m.userId !== userId || m.status !== 'queued' || !m.autopilot) return false;
    await db.outbound.update(id, {
      status: 'draft',
      sendAt: undefined,
      queuedAt: undefined,
      autopilot: undefined,
      pickedTime: undefined,
    });
    return true;
  });
}

export { nextOpen, PLANNED_PER_DAY, planSpread, SEND_GAP_MIN } from './sendSpread';
