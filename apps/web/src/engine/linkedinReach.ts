/**
 * The facts behind the one LinkedIn rule (core linkedin/reach.ts), read from this browser's store: the LinkedIn
 * conversations Orbit has with a person, and Orbit's own chats with them. Every screen and every send that has to
 * choose between a message and a connection request asks here, so a 2nd degree person the student already writes
 * with is never offered a second request.
 */
import type { EmailMessage, EmailThread, Person } from '@orbit/core';
import {
  canMessageOnLinkedIn,
  type LinkedInFacts,
  type LinkedInReach,
  type LinkedInThreadFact,
  linkedinReach,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { messagesByThread, threadsWith } from '../db/reads';
import { db } from '../db/schema';

type ReachPerson = Pick<Person, 'id' | 'userId'> &
  Partial<Pick<Person, 'linkedinConnectedOn' | 'linkedinUrl' | 'linkedinSlug' | 'linkedinMemberId'>>;

/** LinkedIn's own chat id: this browser's reader keeps it as `linkedin:<chat id>`, the server as the id alone. */
const chatIdOf = (t: Pick<EmailThread, 'externalThreadId'>) =>
  t.externalThreadId?.replace(/^linkedin:/, '') || undefined;

/** The words of a stored message: its text, or the preview kept when the text was not. */
const textOf = (m: EmailMessage): string => {
  const preview = (m as { snippet?: unknown }).snippet;
  return ((m.bodyText ?? '').trim() || (typeof preview === 'string' ? preview : '')).trim();
};

/** One stored LinkedIn thread and its messages, as the rule reads it. */
function threadFact(t: EmailThread, all: readonly EmailMessage[]): LinkedInThreadFact {
  const msgs = all.filter((m) => !m.isAutomated);
  const mine = msgs.filter((m) => m.direction === 'outbound');
  return {
    chatId: chatIdOf(t),
    inbound: msgs.length - mine.length,
    outbound: mine.length,
    // a row from the server can carry only the preview of a message (as the server's own count reads it)
    longestOutbound: mine.reduce((n, m) => Math.max(n, textOf(m).length), 0),
    contentType: t.contentType,
    group: (t.participantPersonIds ?? []).length > 1,
    lastAt:
      t.lastMessageAt ??
      msgs
        .map((m) => m.sentAt)
        .sort()
        .pop(),
  };
}

const isLinkedInThread = (t: EmailThread) => t.channel === 'linkedin';

/** What Orbit knows about LinkedIn with each of these people, in one read of the threads. */
export async function linkedinFactsForMany(
  userId: string,
  personIds: readonly string[],
): Promise<Map<string, LinkedInFacts>> {
  const out = new Map<string, LinkedInFacts>();
  const ids = [...new Set(personIds)];
  if (!ids.length) return out;
  for (const id of ids) out.set(id, { threads: [], chats: [] });
  const [threads, chats] = await Promise.all([
    threadsWith(userId, ids).then((all) => all.filter(isLinkedInThread)),
    db.chats.where('personId').anyOf(ids).toArray(),
  ]);
  const messages = await messagesByThread(threads.map((t) => t.id));
  for (const t of threads) {
    const fact = threadFact(t, messages.get(t.id) ?? []);
    for (const p of t.participantPersonIds ?? []) out.get(p)?.threads?.push(fact);
  }
  for (const c of chats) out.get(c.personId)?.chats?.push(c);
  return out;
}

/** What Orbit knows about LinkedIn with this person. */
export async function linkedinFactsFor(person: Pick<Person, 'id' | 'userId'>): Promise<LinkedInFacts> {
  return (await linkedinFactsForMany(person.userId, [person.id])).get(person.id) ?? {};
}

/** The right first LinkedIn move with this person (message, accept, wait, connect, none). */
export async function linkedinReachFor(person: ReachPerson): Promise<LinkedInReach> {
  return linkedinReach(person, await linkedinFactsFor(person));
}

/** Can the student write to them on LinkedIn now, like a 1st degree connection? */
export async function messageableOnLinkedIn(person: ReachPerson): Promise<boolean> {
  // a connection needs no look at the store
  if (person.linkedinConnectedOn) return true;
  return canMessageOnLinkedIn(person, await linkedinFactsFor(person));
}

/**
 * They have written back and forth on LinkedIn, or have an open conversation there: not a stranger, however low the
 * tie reads, so nobody is offered a warm-up to them. A connection never written to is still one.
 */
export async function talkedOnLinkedIn(person: ReachPerson): Promise<boolean> {
  const facts = await linkedinFactsFor(person);
  if ((facts.threads ?? []).some((t) => !t.group && (t.inbound ?? 0) > 0 && (t.outbound ?? 0) > 0))
    return true;
  return !person.linkedinConnectedOn && canMessageOnLinkedIn(person, facts);
}

/**
 * The same answer for a screen, kept up to date as conversations arrive. A connection is known at once; anyone else
 * reads as not yet messageable for the moment the store takes to answer.
 */
export function useMessageableOnLinkedIn(person: ReachPerson | null | undefined): boolean {
  const open = useLiveQuery(
    async () => (person && !person.linkedinConnectedOn ? messageableOnLinkedIn(person) : false),
    [person?.id, person?.userId, person?.linkedinConnectedOn, person?.linkedinSlug, person?.linkedinUrl],
  );
  return !!person?.linkedinConnectedOn || !!open;
}

/** The people among these the student can write to on LinkedIn now, by id. */
export async function messageableAmong(people: readonly ReachPerson[]): Promise<Set<string>> {
  const out = new Set<string>();
  const rest: ReachPerson[] = [];
  for (const p of people) p.linkedinConnectedOn ? out.add(p.id) : rest.push(p);
  if (!rest.length) return out;
  const byUser = new Map<string, ReachPerson[]>();
  for (const p of rest) byUser.set(p.userId, [...(byUser.get(p.userId) ?? []), p]);
  for (const [userId, list] of byUser) {
    const facts = await linkedinFactsForMany(
      userId,
      list.map((p) => p.id),
    );
    for (const p of list) if (canMessageOnLinkedIn(p, facts.get(p.id))) out.add(p.id);
  }
  return out;
}
