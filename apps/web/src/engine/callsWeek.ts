/**
 * The calls, at a glance (plan 38 §F): a week of booked calls by day, and how the student's outreach turned into them
 * over the last 30 days (people written to first, of them who replied, and who booked a call). Read from this
 * browser's events, messages and chats; an account's come down with each pull.
 */
import type { CalendarEvent, CoffeeChat, OutboundMessage } from '@orbit/core';
import { db } from '../db/schema';

const DAY = 86_400_000;

/** Monday 00:00 of the week `at` falls in, in the student's own time. */
export function weekStart(at: Date): Date {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  const dow = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dow);
  return d;
}

export interface WeekCall {
  id: string;
  startAt: string;
  endAt: string;
  title: string;
  personId?: string;
  conferenceUrl?: string;
}

export interface WeekView {
  start: Date;
  days: { date: Date; calls: WeekCall[] }[];
  total: number;
}

/** A call: a coffee chat, or any meeting with someone the student knows, not cancelled. */
export function isCall(e: CalendarEvent): boolean {
  return e.status !== 'cancelled' && (!!e.isCoffeeChat || e.attendeePersonIds.length > 0);
}

/** Every call between two times, by start, one per person and time (a booking and the calendar's copy are one). */
export async function callsBetween(userId: string, from: Date, to: Date): Promise<WeekCall[]> {
  const events = await db.events
    .where('userId')
    .equals(userId)
    .filter((e) => isCall(e) && e.startAt >= from.toISOString() && e.startAt < to.toISOString())
    .toArray();
  const seen = new Set<string>();
  const out: WeekCall[] = [];
  for (const e of events.sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    const key = `${e.attendeePersonIds[0] ?? e.title}|${e.startAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: e.id,
      startAt: e.startAt,
      endAt: e.endAt,
      title: e.title ?? 'Call',
      personId: e.attendeePersonIds[0],
      conferenceUrl: e.conferenceUrl,
    });
  }
  return out;
}

/** The calls of `count` days from `start` (a local midnight), placed on their own day. */
async function callsByDay(userId: string, start: Date, count: number): Promise<WeekView> {
  const days = Array.from({ length: count }, (_, i) => {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    return { date, calls: [] as WeekCall[] };
  });
  const end = new Date(days[count - 1]!.date);
  end.setDate(end.getDate() + 1);
  const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const byKey = new Map(days.map((d) => [key(d.date), d]));
  for (const c of await callsBetween(userId, start, end)) byKey.get(key(new Date(c.startAt)))?.calls.push(c);
  return { start, days, total: days.reduce((n, d) => n + d.calls.length, 0) };
}

export async function callsWeek(userId: string, start: Date): Promise<WeekView> {
  return callsByDay(userId, start, 7);
}

/** The first of the month `offset` months from the one `at` falls in. */
export function monthStart(at: Date, offset = 0): Date {
  return new Date(at.getFullYear(), at.getMonth() + offset, 1);
}

/** A month as whole weeks, Monday to Sunday: the days around it are there, and `inMonth` says which are its own. */
export async function callsMonth(
  userId: string,
  month: Date,
): Promise<WeekView & { month: Date; weeks: number }> {
  const first = weekStart(month);
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const weeks = Math.ceil((Math.round((last.getTime() - first.getTime()) / DAY) + 1) / 7);
  const v = await callsByDay(userId, first, weeks * 7);
  return { ...v, month, weeks };
}

/** The list: calls from today on (the next `ahead` days), and the last `behind` days' calls, latest first. */
export async function callsList(
  userId: string,
  now = new Date(),
  ahead = 90,
  behind = 365,
): Promise<{ upcoming: WeekCall[]; past: WeekCall[] }> {
  const all = await callsBetween(
    userId,
    new Date(now.getTime() - behind * DAY),
    new Date(now.getTime() + ahead * DAY),
  );
  const at = now.toISOString();
  return {
    upcoming: all.filter((c) => c.endAt >= at),
    past: all.filter((c) => c.endAt < at).reverse(),
  };
}

/** A notetaker's note counts for a call when it names the call, or the person within three hours of its start. */
const NOTE_WINDOW_MS = 3 * 3_600_000;

/** Which of these calls already have notes: the list says "Notes in" for them, never "Add a note". */
export async function callsWithNotes(
  userId: string,
  calls: Pick<WeekCall, 'id' | 'startAt' | 'personId'>[],
): Promise<Set<string>> {
  if (!calls.length) return new Set();
  const notes = (await db.notes.where('userId').equals(userId).toArray()).filter(
    (n) => n.matchStatus !== 'rejected',
  );
  const out = new Set<string>();
  for (const c of calls) {
    const start = Date.parse(c.startAt);
    if (
      notes.some(
        (n) =>
          n.calendarEventId === c.id ||
          (!!c.personId &&
            n.personIds.includes(c.personId) &&
            Math.abs(Date.parse(n.occurredAt) - start) <= NOTE_WINDOW_MS),
      )
    )
      out.add(c.id);
  }
  return out;
}

/**
 * What the strip counts, said under it (audit PL-4): people written to through Orbit, and the replies and calls that
 * followed. A chat the student started elsewhere is on the board, not in these numbers, so the strip never reads as
 * a contradiction of the board or of the calls under it.
 */
export const FUNNEL_NOTE = 'Counts the people you wrote first to in the last 30 days.';

export interface OutreachFunnel {
  /** people written to first in the window */
  wrote: number;
  replied: number;
  booked: number;
}

/** The same funnel with who is in it, for the answers that name the people who replied. */
export interface OutreachFunnelWho extends OutreachFunnel {
  /** the people written to first in the window */
  wroteIds: string[];
  /** the people among them who replied (or booked a call): `replied` of them */
  repliedIds: string[];
}

/** What opens a conversation, or asks for one: a first message of any kind, a bump, an intro asked of a friend. */
const FIRST: OutboundMessage['kind'][] = [
  'outreach',
  'first_touch',
  'warm_first_touch',
  'bump',
  'intro_request',
];

/** Stages that mean the person answered, when the reply itself is not in this browser. */
const ANSWERED: CoffeeChat['stage'][] = ['replied', 'scheduling', 'scheduled', 'completed', 'followed_up'];

const time = (at: string | undefined): number => (at ? Date.parse(at) : Number.NaN);

/**
 * Of the people the student wrote to first in the last `days` days: how many replied, how many booked a call.
 *
 * A first message is one Orbit sent in the window, or one the student sent outside Orbit that a chat shows
 * (`firstOutreachAt`, set when the mail or LinkedIn inbox is read): the Chats strip, the Home "Reply rate" and the
 * chat's answer count the same people, so a first message sent from the mail app is never "nobody written to".
 *
 * A reply is the person writing back on any channel after the student's first message in the window: a message from
 * them (Gmail or LinkedIn, not automated, not an out-of-office), the chat's reply time, or the chat moving on to
 * replied or later after it. The messages are read as well as the chat because not every first message has a chat:
 * an intro asked of a friend on LinkedIn has none, and that reply was left out ("Replied 0" with a reply in). A call
 * booked with them counts as a reply too, so booked is never more than replied. Times are compared as instants, since
 * the server's and the browser's are not always written the same way.
 */
export async function outreachFunnel(userId: string, now = new Date(), days = 30): Promise<OutreachFunnel> {
  const { wrote, replied, booked } = await outreachFunnelWho(userId, now, days);
  return { wrote, replied, booked };
}

/** `outreachFunnel` with the people in it. */
export async function outreachFunnelWho(
  userId: string,
  now = new Date(),
  days = 30,
): Promise<OutreachFunnelWho> {
  const since = now.getTime() - days * DAY;
  const sent = await db.outbound
    .where('userId')
    .equals(userId)
    .filter((o) => o.status === 'sent' && time(o.sentAt) >= since && FIRST.includes(o.kind))
    .toArray();
  const firstAt = new Map<string, number>();
  const note = (personId: string, t: number) => {
    if (Number.isFinite(t) && t < (firstAt.get(personId) ?? Number.POSITIVE_INFINITY))
      firstAt.set(personId, t);
  };
  for (const o of sent) note(o.personId, time(o.sentAt));
  // the student's own first messages, sent from the mail app or LinkedIn and seen there: the chat holds the time
  const allChats = await db.chats.where('userId').equals(userId).toArray();
  for (const c of allChats) if (time(c.firstOutreachAt) >= since) note(c.personId, time(c.firstOutreachAt));
  if (!firstAt.size) return { wrote: 0, replied: 0, booked: 0, wroteIds: [], repliedIds: [] };
  const ids = [...firstAt.keys()];
  const after = (id: string, at: string | undefined) => time(at) > firstAt.get(id)!;
  const chats = allChats.filter((c) => firstAt.has(c.personId));
  const wroteBack = new Set(
    (await db.messages.where('fromPersonId').anyOf(ids).toArray())
      .filter(
        (m) =>
          m.userId === userId &&
          m.direction === 'inbound' &&
          !m.isAutomated &&
          m.signal !== 'out_of_office' &&
          m.replyClass !== 'out_of_office' &&
          after(m.fromPersonId!, m.sentAt),
      )
      .map((m) => m.fromPersonId!),
  );
  const events = await db.events
    .where('userId')
    .equals(userId)
    .filter((e) => isCall(e) && e.attendeePersonIds.some((p) => firstAt.has(p)))
    .toArray();
  const repliedIds: string[] = [];
  let booked = 0;
  for (const id of ids) {
    const answered =
      wroteBack.has(id) ||
      chats.some(
        (c) =>
          c.personId === id &&
          (after(id, c.lastInboundAt) || (ANSWERED.includes(c.stage) && after(id, c.stageEnteredAt))),
      );
    const call = events.some(
      (e) => e.attendeePersonIds.includes(id) && time(e.inviteSentAt ?? e.startAt) >= firstAt.get(id)!,
    );
    if (answered || call) repliedIds.push(id);
    if (call) booked++;
  }
  return { wrote: ids.length, replied: repliedIds.length, booked, wroteIds: ids, repliedIds };
}
