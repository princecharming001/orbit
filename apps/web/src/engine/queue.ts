/**
 * With pacing off (PACING_ENABLED in core, docs/pacing.md) the queue holds the emails the student scheduled themselves
 * (Schedule send), with Change and Cancel, and any send Orbit timed before (a paced batch): those no longer go on their
 * own and wait for the student's Send now or Cancel (`waitsForYou`). Moving to the next day is pacing's and stays off.
 *
 * The queue (plan 38 §C): every message that is going out at a set time the student set (a batch they scheduled, a
 * time they picked, an account's email the server holds for that time, the LinkedIn messages Send to many's one click
 * paced), by day, with Send now, Move to the next day and Cancel. A move is a new time in the same hours of the
 * recipient's next working day (a LinkedIn message: the same time in the student's next day, inside their daytime);
 * the server never sends a held message before its time, so moving one later is safe. Moving or sending a LinkedIn
 * message now is the student's own press again, so it goes up as their paced approval.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { DRAFT_ACCEPTED, nextPaceDaytime, PACING_ENABLED, sendsAfterAccept } from '@orbit/core';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { nextBatchOpen, seeded, studentDay } from './batchTime';
import { studentZone } from './linkedinPace';
import { cancelScheduled } from './scheduledSends';
import { approveAndSend, undoQueued } from './send';
import { personZone } from './timezone';

/** Whether a row is waiting for its time: queued here with a time, or held by the server for one. */
export function isScheduled(
  o: Pick<OutboundMessage, 'status' | 'sendAt' | 'autopilot'> & Partial<Pick<OutboundMessage, 'channel'>>,
  now = Date.now(),
): boolean {
  if (!o.sendAt) return false;
  if (o.status === 'queued') return !!o.autopilot;
  if (o.status !== 'approved') return false;
  // a LinkedIn message the server holds waits for its paced time, however near
  if (o.channel === 'linkedin') return Date.parse(o.sendAt) > now;
  // an account's email approved on the server: the undo window's few seconds are not "scheduled"
  return Date.parse(o.sendAt) - now > 90_000;
}

/** A scheduled row whose time the student picked themselves (Schedule send). */
export function isPicked(
  o: Parameters<typeof isScheduled>[0] & Pick<OutboundMessage, 'pickedTime'>,
): boolean {
  return !!o.pickedTime && isScheduled(o);
}

/**
 * With pacing off: a row Orbit timed itself (a paced batch, the chat's plan, from before). It no longer goes on its
 * own; it waits for the student's Send now or Cancel.
 */
export function waitsForYou(
  o: Parameters<typeof isScheduled>[0] &
    Pick<OutboundMessage, 'pickedTime'> &
    Partial<Pick<OutboundMessage, 'afterAccept' | 'acceptedAt'>>,
  now = Date.now(),
): boolean {
  // a LinkedIn follow-up the student approved with the request goes at its time after the accept, on its own
  if (o.channel && sendsAfterAccept({ ...o, channel: o.channel })) return false;
  return !PACING_ENABLED && !o.pickedTime && isScheduled(o, now);
}

export interface QueueDay {
  key: string;
  label: string;
  rows: OutboundMessage[];
}

/** The scheduled rows by the student's day, soonest first. */
export function queueDays(rows: OutboundMessage[], now = new Date()): QueueDay[] {
  const by = new Map<string, OutboundMessage[]>();
  for (const o of rows
    .filter((x) => isScheduled(x, now.getTime()))
    .sort((a, b) => a.sendAt!.localeCompare(b.sendAt!))) {
    const k = studentDay(new Date(o.sendAt!));
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(o);
  }
  const today = studentDay(now);
  const tomorrow = studentDay(new Date(now.getTime() + 86_400_000));
  return [...by.entries()].map(([key, rows]) => ({
    key,
    label:
      key === today
        ? 'Today'
        : key === tomorrow
          ? 'Tomorrow'
          : new Date(rows[0]!.sendAt!).toLocaleDateString('en-US', {
              weekday: 'long',
              month: 'short',
              day: 'numeric',
            }),
    rows,
  }));
}

async function setServerTime(user: User, o: OutboundMessage, at: Date, picked = false): Promise<boolean> {
  const sync = await import('./serverSync');
  const id = sync.serverIdOf(o.id);
  if (!id) return false;
  const r = await callApi('/drafts/approve', {
    draftId: id,
    sendAt: at.toISOString(),
    ...(picked ? { pickedTime: true } : {}),
    // a LinkedIn message's new time is the student's own press, paced like the click that approved it
    ...(o.channel === 'linkedin' ? { confirm: true, paced: true, clickedAt: new Date().toISOString() } : {}),
  });
  if (!r.ok) return false;
  await sync.keepServerDraft(r.value.draft, user.id);
  return true;
}

async function setTime(user: User, o: OutboundMessage, at: Date, picked = false): Promise<boolean> {
  if (o.status === 'approved' && isServerUser(user.id)) return setServerTime(user, o, at, picked);
  if (o.status !== 'queued') return false;
  const iso = at.toISOString();
  await db.outbound.update(o.id, { sendAt: iso, queuedAt: iso, ...(picked ? { pickedTime: true } : {}) });
  return true;
}

/** Change a scheduled email's time to another the student picked. */
export async function reschedule(user: User, o: OutboundMessage, at: Date): Promise<boolean> {
  if (o.channel !== 'gmail') return false;
  return setTime(user, o, at, true);
}

/** An account's waiting send, approved again by this press: it goes now (LinkedIn on the tap, email at once). */
async function sendNowOnServer(user: User, o: OutboundMessage): Promise<boolean> {
  const sync = await import('./serverSync');
  const id = sync.serverIdOf(o.id);
  if (!id) return false;
  const r = await callApi('/drafts/approve', {
    draftId: id,
    ...(o.channel === 'linkedin' ? { confirm: true } : { undoSec: 0 }),
  });
  if (!r.ok) return false;
  await sync.keepServerDraft(r.value.draft, user.id);
  return ['sent', 'sending', 'approved'].includes(r.value.draft.status);
}

/**
 * Send it now, on this press. With pacing on, its time moves to a few seconds from now. With pacing off it is approved
 * again as written, so every check a single send gets holds; one that cannot go is a draft again with the reason.
 */
export async function sendNow(user: User, o: OutboundMessage, now = new Date()): Promise<boolean> {
  if (PACING_ENABLED) return setTime(user, o, new Date(now.getTime() + 5_000));
  if (o.status === 'approved' && isServerUser(user.id)) return sendNowOnServer(user, o);
  if (o.status !== 'queued' || !(await cancelScheduled(user.id, o.id))) return false;
  const r = await approveAndSend(user, o.id, o.bodyFinal ?? o.bodyDraft, o.subject, now, { undoWindowMs: 0 });
  if (!r.ok) await db.outbound.update(o.id, { error: r.error });
  return r.ok;
}

/** The same kind of time on the recipient's next working day; a LinkedIn message, the student's next day. */
export async function moveToNextDay(user: User, o: OutboundMessage): Promise<Date | undefined> {
  if (o.channel === 'linkedin') {
    const from = new Date(o.sendAt!);
    const at = nextPaceDaytime(new Date(from.getTime() + 86_400_000), studentZone(user));
    return (await setTime(user, o, at)) ? at : undefined;
  }
  const person: Person | undefined = await db.people.get(o.personId);
  const zone = (person && personZone(person)) || user.timezone || 'America/New_York';
  const from = new Date(o.sendAt!);
  const next = new Date(from);
  next.setDate(next.getDate() + 1);
  next.setHours(0, 0, 0, 0);
  const at = nextBatchOpen(next, zone, 'steady', seeded(o.id.length * 7 + from.getUTCMinutes()));
  // keep the minute it had, inside the hours, so the day's spacing holds
  const ok = await setTime(user, o, at);
  return ok ? at : undefined;
}

/** Take it out of the queue: back to a draft, untouched. */
export async function cancelSend(user: User, o: OutboundMessage): Promise<boolean> {
  // a follow-up waiting for its time after the accept: a ready message again ("Jane accepted your request")
  const afterAccept = sendsAfterAccept(o);
  if (o.status === 'approved' && isServerUser(user.id)) {
    const ok = await undoQueued(user, o.id);
    // stopped on the server by the student: here it is their draft again (the server keeps it approvable). With
    // pacing on (PACING_ENABLED in core) it stays cancelled, as it did then
    if (ok && (!PACING_ENABLED || afterAccept))
      await db.outbound.update(o.id, {
        status: 'draft',
        sendAt: undefined,
        approvedAt: undefined,
        pickedTime: undefined,
        ...(afterAccept ? { error: DRAFT_ACCEPTED } : {}),
      });
    return ok;
  }
  if (afterAccept) return undoQueued(user, o.id);
  return cancelScheduled(user.id, o.id);
}
