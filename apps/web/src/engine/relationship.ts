/**
 * Where the student and one person stand, from what this browser holds (plan 53 §4.1): the same brief and planner the
 * server writes from (core relationship/), so a card, a connect box or a template here never treats someone the
 * student already talks to as a stranger. Reads only.
 */
import {
  buildBrief,
  type DraftPlan,
  type MessageKind,
  type Person,
  planDraft,
  type RelationshipBrief,
} from '@orbit/core';
import { db } from '../db/schema';
import { conversationWith } from './conversation';

/** The brief for one person. */
export async function briefOf(
  userId: string,
  person: Pick<Person, 'id' | 'contact' | 'doNotContact'>,
  now = new Date(),
): Promise<RelationshipBrief> {
  const [items, chats] = await Promise.all([
    conversationWith(userId, person.id),
    db.chats.where('personId').equals(person.id).toArray(),
  ]);
  const mine = chats.filter((c) => c.userId === userId);
  const booked = await db.events.bulkGet(
    mine.map((c) => c.scheduledEventId).filter((id) => !!id) as string[],
  );
  const calls = [
    ...mine.map((c) => c.completedAt),
    ...booked.filter((e) => e && e.status !== 'cancelled').map((e) => e!.startAt),
  ]
    .filter((at): at is string => !!at)
    .map((at) => ({ at }));
  return buildBrief({
    now,
    messages: items.map((i) => ({
      id: i.id,
      at: i.at,
      out: i.out,
      channel: i.channel,
      text: i.text,
      ...(i.group ? { group: true } : {}),
    })),
    calls,
    talked: person.contact?.state === 'talked',
    doNotContact: person.doNotContact,
  });
}

/** What Orbit's own card to them should do, from the conversation as it is now. */
export async function planCard(
  userId: string,
  person: Pick<Person, 'id' | 'firstName' | 'displayName' | 'contact' | 'doNotContact'>,
  kind: MessageKind,
  now = new Date(),
): Promise<DraftPlan> {
  const brief = await briefOf(userId, person, now);
  return planDraft(kind, brief, {
    now,
    first: person.firstName || person.displayName.split(/\s+/)[0] || 'They',
    orbitStarted: true,
  });
}

/**
 * They have dealt with each other already: a line written for a stranger (the
 * note on a request, the follow-up kept for after it) does not fit any more.
 */
export async function talkedAlready(
  userId: string,
  person: Pick<Person, 'id' | 'contact' | 'doNotContact'>,
  now = new Date(),
): Promise<boolean> {
  return (await briefOf(userId, person, now)).known;
}

/**
 * Something passed between them after `since` that is not `except` (the note itself): their message, or one the
 * student wrote by hand.
 */
export async function wroteAfter(
  userId: string,
  personId: string,
  since: string,
  except: readonly string[] = [],
): Promise<boolean> {
  const plain = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
  const skip = new Set(except.map(plain));
  return (await conversationWith(userId, personId)).some(
    (i) => !i.group && Date.parse(i.at) > Date.parse(since) && !(i.out && skip.has(plain(i.text))),
  );
}
