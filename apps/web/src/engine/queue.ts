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
import { isScheduled } from './heldForTime';
import { lateNotice } from './lateNotice';
import { studentZone } from './linkedinPace';
import { whenWords } from './pickTime';
import { finishPressed, keepPressed, type SendNowPress } from './pressed';
import { cancelScheduled } from './scheduledSends';
import { approveAndSend, undoQueued } from './send';
import { personZone } from './timezone';

export { isScheduled };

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

/**
 * An account's waiting send, approved again by this press: it goes now (LinkedIn on the tap, email at once). The row
 * reads as going now from the press on, and the press is kept until the server has answered, so a page reloaded in
 * the middle does not show it waiting for its old time again (`finishSendNow` at the next start).
 */
async function sendNowOnServer(user: User, o: OutboundMessage, now: Date): Promise<boolean> {
  const sync = await import('./serverSync');
  if (!o.sendAt || !sync.serverIdOf(o.id)) return false;
  const person = await db.people.get(o.personId);
  const p: SendNowPress = {
    kind: 'send_now',
    id: `send_now:${o.id}`,
    userId: user.id,
    at: now.toISOString(),
    who: person?.firstName || 'them',
    draftId: o.id,
    personId: o.personId,
    channel: o.channel,
    sendAt: o.sendAt,
  };
  const claimed = await db.transaction('rw', db.outbound, db.kv, async () => {
    const row = await db.outbound.get(o.id);
    if (row?.status !== 'approved' || row.sendAt !== o.sendAt) return false;
    await keepPressed(p);
    await db.outbound.update(o.id, { sendAt: p.at });
    return true;
  });
  if (!claimed) return false;
  return finishPressed(p, () => askToSendNow(user, p));
}

/** The one question for a kept Send now. The server sends a draft once however often it is asked. */
async function askToSendNow(user: User, p: SendNowPress): Promise<boolean> {
  const sync = await import('./serverSync');
  const id = sync.serverIdOf(p.draftId);
  const r = id
    ? await callApi('/drafts/approve', {
        draftId: id,
        ...(p.channel === 'linkedin' ? { confirm: true } : { undoSec: 0 }),
      })
    : undefined;
  if (!r?.ok) {
    await waitsAgain(p);
    return false;
  }
  await sync.keepServerDraft(r.value.draft, user.id);
  return ['sent', 'sending', 'approved'].includes(r.value.draft.status);
}

/** It could not go now: it waits for its own time again, as it still does on the server. */
async function waitsAgain(p: SendNowPress): Promise<boolean> {
  return db.transaction('rw', db.outbound, async () => {
    const row = await db.outbound.get(p.draftId);
    if (row?.status !== 'approved' || row.sendAt !== p.at) return false;
    await db.outbound.update(p.draftId, { sendAt: p.sendAt });
    return true;
  });
}

/**
 * A Send now whose page went away before the server had answered, once this browser has what the server knows. Already
 * sent, stopped or refused there: nothing is asked again. Pressed long ago: it is not sent late on its own.
 */
export async function finishSendNow(user: User, p: SendNowPress, stale: boolean): Promise<void> {
  const row = await db.outbound.get(p.draftId);
  if (!row) return;
  const heard = row.status !== 'approved' || row.sendAt !== p.at;
  if (heard && row.status !== 'failed') return;
  if (!heard && !stale && (await askToSendNow(user, p))) return;
  if (stale) await waitsAgain(p);
  const after = await db.outbound.get(p.draftId);
  const waits = after?.status === 'approved' && Date.parse(after.sendAt ?? '') > Date.now();
  lateNotice({
    text: `Your message to ${p.who} was not sent when you pressed Send now. ${
      waits
        ? `It is still scheduled for ${whenWords(new Date(after!.sendAt!))}.`
        : after?.error || 'Open it to see where it stands.'
    }`,
    tone: 'bad',
    link: { label: 'Open', to: `/inbox?person=${encodeURIComponent(p.personId)}` },
  });
}

/**
 * Send it now, on this press. With pacing on, its time moves to a few seconds from now. With pacing off it is approved
 * again as written, so every check a single send gets holds; one that cannot go is a draft again with the reason.
 */
export async function sendNow(user: User, o: OutboundMessage, now = new Date()): Promise<boolean> {
  if (PACING_ENABLED) return setTime(user, o, new Date(now.getTime() + 5_000));
  if (o.status === 'approved' && isServerUser(user.id)) return sendNowOnServer(user, o, now);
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

/**
 * Take it out of the queue: back to a draft, untouched. `background`: the page's Cancel, answered once it is a draft
 * here; the server is told behind it, and again at the next start when the page goes away first. That it went out
 * before it could be stopped is then said through lateNotice.
 */
export async function cancelSend(
  user: User,
  o: OutboundMessage,
  opts: { background?: boolean } = {},
): Promise<boolean> {
  // a follow-up waiting for its time after the accept: a ready message again ("Jane accepted your request")
  const afterAccept = sendsAfterAccept(o);
  if (o.status === 'approved' && isServerUser(user.id)) {
    const ok = await undoQueued(user, o.id, opts);
    // stopped on the server by the student: here it is their draft again (the server keeps it approvable). With
    // pacing on (PACING_ENABLED in core) it stays cancelled, as it did then
    if (ok && (!PACING_ENABLED || afterAccept) && (await db.outbound.get(o.id))?.status !== 'draft')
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
