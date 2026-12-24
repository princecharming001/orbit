import type {
  CalendarEvent,
  EmailMessage,
  EmailThread,
  MeetingNote,
  OutboundMessage,
  Suggestion,
} from '@orbit/core';
import { db } from './schema';

/**
 * The reads several places make of a few rows out of a big table, each through its index. Written once, so nobody
 * loads every card to find the ones still waiting, or every note to find one person's. In a live query they are also
 * what keeps it quiet: it runs again when a row in its range changes, not on every write to the table.
 */

const DAY = 86_400_000;
/** The ends of a range of times; a time that is no time at all leaves its side open. */
const from = (d: Date) => (Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() - DAY).toISOString());
const to = (d?: Date) =>
  !d || Number.isNaN(d.getTime()) ? '\uffff' : new Date(d.getTime() + DAY).toISOString();

/** The student's cards in these states, by the index on state. */
export const suggestionsIn = (userId: string, ...states: Suggestion['status'][]): Promise<Suggestion[]> =>
  db.suggestions
    .where('[userId+status]')
    .anyOf(states.map((s) => [userId, s]))
    .toArray();

export const pendingSuggestions = (userId: string): Promise<Suggestion[]> => suggestionsIn(userId, 'pending');

/** The student's messages in these states. */
export const outboundIn = (
  userId: string,
  ...states: OutboundMessage['status'][]
): Promise<OutboundMessage[]> =>
  db.outbound
    .where('[userId+status]')
    .anyOf(states.map((s) => [userId, s]))
    .toArray();

/**
 * The messages that carry a sent time from `since` (to `until`), a day wider on both sides: a time can be stored with
 * another zone's offset, and those do not sort by the moment they mean. The caller compares the moments.
 */
export const sentAround = (userId: string, since: Date, until?: Date): Promise<OutboundMessage[]> =>
  db.outbound
    .where('[userId+sentAt]')
    .between([userId, from(since)], [userId, to(until)], true, true)
    .toArray();

/** The notes about this person. */
export const notesAbout = (userId: string, personId: string): Promise<MeetingNote[]> =>
  db.notes
    .where('personIds')
    .equals(personId)
    .filter((n) => n.userId === userId)
    .distinct()
    .toArray();

/** The events this person is on. */
export const eventsWith = (userId: string, personId: string): Promise<CalendarEvent[]> =>
  db.events
    .where('attendeePersonIds')
    .equals(personId)
    .filter((e) => e.userId === userId)
    .distinct()
    .toArray();

/** The events that start from `since` on, a day wider (see `sentAround`). */
export const eventsFrom = (userId: string, since: Date, until?: Date): Promise<CalendarEvent[]> =>
  db.events
    .where('[userId+startAt]')
    .between([userId, from(since)], [userId, to(until)], true, true)
    .toArray();

/** The conversations any of these people are in, each once. */
export const threadsWith = (userId: string, personIds: readonly string[]): Promise<EmailThread[]> =>
  personIds.length
    ? db.threads
        .where('participantPersonIds')
        .anyOf([...new Set(personIds)])
        .filter((t) => t.userId === userId)
        .distinct()
        .toArray()
    : Promise.resolve([]);

/** Every message of these conversations, by conversation, in one read. */
export async function messagesByThread(threadIds: readonly string[]): Promise<Map<string, EmailMessage[]>> {
  const out = new Map<string, EmailMessage[]>();
  const ids = [...new Set(threadIds)];
  if (!ids.length) return out;
  for (const m of await db.messages.where('threadId').anyOf(ids).toArray()) {
    const had = out.get(m.threadId);
    if (had) had.push(m);
    else out.set(m.threadId, [m]);
  }
  return out;
}
