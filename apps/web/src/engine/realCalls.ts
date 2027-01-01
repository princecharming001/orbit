/**
 * The calls Orbit talks about, out of everything on the student's calendar. One rule decides (core calendar/realCall.ts);
 * this reads what it needs from the browser's rows. Every place that names a call goes through here, so the morning
 * report, Orbi and Conversations can never disagree about what is one.
 */
import { type CalendarEvent, callStanding, type User } from '@orbit/core';
import { db } from '../db/schema';

const WROTE = new Set(['email_out', 'linkedin_out']);
const HEARD = new Set(['email_in', 'linkedin_in']);

/**
 * When the student joined. A browser they sign in on later writes its own first day as `createdAt`; the end of setup is
 * the server's, so the earlier of the two is right on every device.
 */
export function joinedAt(
  user: Partial<Pick<User, 'onboardingCompletedAt' | 'createdAt'>> | null | undefined,
): string | undefined {
  const [a, b] = [user?.createdAt, user?.onboardingCompletedAt];
  return a && b ? (Date.parse(b) < Date.parse(a) ? b : a) : (a ?? b);
}

/** The local calendar day the student joined: the day after is their second day on Orbit. */
export function firstDay(
  user: Partial<Pick<User, 'onboardingCompletedAt' | 'createdAt'>> | null | undefined,
  now = new Date(),
): boolean {
  const joined = new Date(user?.onboardingCompletedAt ?? user?.createdAt ?? Number.NaN);
  return !Number.isNaN(joined.getTime()) && joined.toDateString() === now.toDateString();
}

/**
 * The same events, each marked with whether it is a call Orbit can be sure of (`isCoffeeChat`), with the person it is
 * with first. For code that also needs the rest of the calendar (when the student is busy).
 */
export async function markCalls(userId: string, events: CalendarEvent[]): Promise<CalendarEvent[]> {
  // nobody Orbit knows is on it and it was not booked here: nothing to look up
  const maybe = events.filter(
    (e) => e.status !== 'cancelled' && (e.attendeePersonIds.length > 0 || e.chatId),
  );
  if (!maybe.length) return events.map((e) => (e.isCoffeeChat ? { ...e, isCoffeeChat: false } : e));
  const [user, chats] = await Promise.all([
    db.users.get(userId),
    db.chats.where('userId').equals(userId).toArray(),
  ]);
  const chatPerson = new Map(chats.map((c) => [c.id, c.personId]));
  const ids = [
    ...new Set(maybe.flatMap((e) => [...e.attendeePersonIds, chatPerson.get(e.chatId ?? '') ?? ''])),
  ].filter(Boolean);
  const [people, touches, sent] = await Promise.all([
    db.people.bulkGet(ids),
    db.touchpoints
      .where('personId')
      .anyOf(ids)
      .filter((t) => t.userId === userId && (WROTE.has(t.kind) || HEARD.has(t.kind)))
      .toArray(),
    db.outbound
      .where('personId')
      .anyOf(ids)
      .filter((o) => o.userId === userId && o.status === 'sent')
      .toArray(),
  ]);
  const ctx = {
    people: new Map(people.flatMap((p) => (p && p.userId === userId ? [[p.id, p] as const] : []))),
    chats,
    wroteTo: new Set([
      ...sent.map((o) => o.personId),
      ...touches.filter((t) => WROTE.has(t.kind)).map((t) => t.personId),
    ]),
    heardFrom: new Set(touches.filter((t) => HEARD.has(t.kind)).map((t) => t.personId)),
    bookedOnly: firstDay(user),
  };
  return events.map((e) => {
    const v = callStanding(e, ctx);
    if (v.standing === 'other' || !v.personId) return e.isCoffeeChat ? { ...e, isCoffeeChat: false } : e;
    return {
      ...e,
      isCoffeeChat: true,
      attendeePersonIds: [v.personId, ...e.attendeePersonIds.filter((id) => id !== v.personId)],
    };
  });
}

/** Only the calls. Each one's `attendeePersonIds[0]` is who it is with. */
export const realCalls = async (userId: string, events: CalendarEvent[]): Promise<CalendarEvent[]> =>
  (await markCalls(userId, events)).filter((e) => e.isCoffeeChat);
