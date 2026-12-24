import type { CalendarEvent, ChatStage, CoffeeChat, User } from '@orbit/core';
import { newId } from '@orbit/core';
import { eventsWith } from '../db/reads';
import { db } from '../db/schema';
import { evaluateImmediateSuggestions } from './brief';
import { mailAddress } from './mailAddress';
import { applyStage, MANUAL_EVENT_PREFIX } from './stages';

/** Chats whose new stage is still being looked at for what it calls for, by chat id. */
const following = new Map<string, Promise<void>>();

/** What a chat's new stage calls for (its thank-you, its reply), worked out behind the page. */
function follow(
  user: Pick<User, 'id'>,
  chat: Pick<CoffeeChat, 'id' | 'personId'>,
  now?: Date,
): Promise<void> {
  const p = (following.get(chat.id) ?? Promise.resolve())
    .then(() => evaluateImmediateSuggestions(user.id, { chatId: chat.id, personId: chat.personId }, now))
    .catch(() => undefined)
    .finally(() => {
      if (following.get(chat.id) === p) following.delete(chat.id);
    });
  following.set(chat.id, p);
  return p;
}

/** Resolves once the cards a chat's last move calls for are written (at once when nothing is under way). */
export const moveSettled = (chatId: string): Promise<void> => following.get(chatId) ?? Promise.resolve();

/**
 * The student moves a chat themselves (the board, the table, the person page). What the new stage calls for shows up
 * at once: a chat moved to Completed gets its thank-you card now, not at the next brief. `later`: the page's own
 * press, answered as soon as the chat has moved; the card follows behind (`moveSettled`).
 */
export async function moveChat(
  user: Pick<User, 'id'>,
  chat: CoffeeChat,
  to: ChatStage,
  reason: string,
  /** `now`: the time the move is stamped with (a group move stamps its cards in order, so they keep it) */
  opts: { later?: boolean; now?: Date } = {},
): Promise<'applied' | 'proposed' | 'rejected'> {
  const r = await applyStage(chat, to, 'user', reason, { now: opts.now });
  if (r === 'applied') {
    const cards = follow(user, chat);
    if (!opts.later) await cards;
  }
  return r;
}

/** The chat's upcoming meeting, from the calendar or entered by hand. */
export async function upcomingMeeting(
  chat: CoffeeChat,
  now = new Date(),
): Promise<CalendarEvent | undefined> {
  // the chat's own events and the person's: one that is both counts once
  const [ofChat, theirs] = await Promise.all([
    db.events.where('chatId').equals(chat.id).toArray(),
    eventsWith(chat.userId, chat.personId),
  ]);
  const evs = [...new Map([...ofChat, ...theirs].map((e) => [e.id, e])).values()].filter(
    (e) =>
      e.userId === chat.userId && e.status !== 'cancelled' && new Date(e.endAt).getTime() > now.getTime(),
  );
  return evs.sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
}

/**
 * "When is the chat?" without a connected calendar: the time the student typed becomes a meeting Orbit knows about,
 * so it shows under Upcoming, gets a prep card the day before, and the chat moves to Completed once it has passed.
 */
export async function scheduleChatAt(
  user: Pick<User, 'id'>,
  chat: CoffeeChat,
  startAt: Date,
  minutes = 30,
  now = new Date(),
  /** the page's own press: answered once the time is saved, the prep card follows behind */
  opts: { later?: boolean } = {},
): Promise<CalendarEvent> {
  const person = await db.people.get(chat.personId);
  const existing = chat.scheduledEventId ? await db.events.get(chat.scheduledEventId) : undefined;
  const id = existing?.externalEventId.startsWith(MANUAL_EVENT_PREFIX) ? existing.id : newId('ev');
  const ev: CalendarEvent = {
    id,
    userId: user.id,
    externalEventId: `${MANUAL_EVENT_PREFIX}${id}`,
    title: `Coffee chat with ${person?.displayName ?? 'them'}`,
    startAt: startAt.toISOString(),
    endAt: new Date(startAt.getTime() + minutes * 60_000).toISOString(),
    status: 'confirmed',
    attendees: person?.primaryEmail ? [{ email: mailAddress(person)!, displayName: person.displayName }] : [],
    attendeePersonIds: [chat.personId],
    isCoffeeChat: true,
    coffeeChatConfidence: 1,
    chatId: chat.id,
  };
  await db.events.put(ev);
  await db.chats.update(chat.id, { scheduledEventId: ev.id, updatedAt: now.toISOString() });
  const fresh = (await db.chats.get(chat.id))!;
  if (fresh.stage !== 'scheduled') await applyStage(fresh, 'scheduled', 'user', 'user:scheduled', { now });
  const cards = follow(user, chat, now);
  if (!opts.later) await cards;
  return ev;
}
