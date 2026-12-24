/**
 * Who is waiting on the student: people whose newest message on any channel (email, LinkedIn) is theirs and has no
 * answer yet. One list, read the same way by the chat's context, the greeting, the no-key router's nudge and the
 * brief tool, so they never disagree about who is waiting.
 *
 * Anyone Orbit never brings up on its own is left out here, at the source: a cold pitch (flagged by the rules here or
 * on the server, or marked by the student), or someone whose messages read as selling even before the rules flagged
 * them (engine/coldPitch.ts `notVolunteeredAmong`). So nothing built on this list can raise a pitcher as "waiting on
 * you" or hand the model their name for it. A student who asks about that person by name still sees the thread.
 */
import { allPeople } from '../db/rows';
import { db } from '../db/schema';
import { notVolunteeredAmong } from './coldPitch';

const DAY = 86_400_000;
/** how far back a message still counts as waiting */
export const WAITING_DAYS = 14;
/** replies that need no answer from the student */
const NO_ANSWER_NEEDED = new Set(['unsubscribe', 'decline', 'out_of_office']);

export interface WaitingReply {
  personId: string;
  name: string;
  firstName?: string;
  channel: 'email' | 'linkedin';
  /** when their newest message came in (ISO) */
  at: string;
  /** that message's own words (the text Orbit kept, else the preview) */
  text: string;
  subject?: string;
  messageId: string;
}

/**
 * The people waiting on the student, newest first: their newest message is within `days` and newer than anything the
 * student sent them (a message read back from the channel, or one sent from Orbit). Pitchers are never in it.
 */
export async function waitingOnYou(
  userId: string,
  now: Date,
  opts: { days?: number; limit?: number } = {},
): Promise<WaitingReply[]> {
  const since = new Date(now.getTime() - (opts.days ?? WAITING_DAYS) * DAY).toISOString();
  const [mail, people, outbound] = await Promise.all([
    db.messages.where('sentAt').aboveOrEqual(since).toArray(),
    allPeople(userId),
    db.outbound.where('userId').equals(userId).toArray(),
  ]);
  const byId = new Map(
    people.filter((p) => p.isHuman && !p.hiddenAt && !p.doNotContact).map((p) => [p.id, p]),
  );
  const mine = mail.filter((m) => m.userId === userId && !m.isAutomated);
  const threads = new Map(
    (await db.threads.bulkGet([...new Set(mine.map((m) => m.threadId))]))
      .filter((t): t is NonNullable<typeof t> => !!t)
      .map((t) => [t.id, t]),
  );
  // the newest thing the student sent each person, any channel, any time since
  const lastOut = new Map<string, string>();
  const sentTo = (pid: string, at: string) => {
    if ((lastOut.get(pid) ?? '') < at) lastOut.set(pid, at);
  };
  for (const m of mine) {
    if (m.direction !== 'outbound') continue;
    const to = (m as { toPersonIds?: unknown }).toPersonIds;
    const ids = Array.isArray(to)
      ? (to as string[])
      : (threads.get(m.threadId)?.participantPersonIds ?? []).filter((id) => byId.has(id));
    for (const id of ids) sentTo(id, m.sentAt);
  }
  for (const o of outbound) if (o.status === 'sent' && o.sentAt) sentTo(o.personId, o.sentAt);
  // the newest message from each person
  const newest = new Map<string, (typeof mine)[number]>();
  for (const m of mine) {
    if (m.direction !== 'inbound' || !m.fromPersonId || !byId.has(m.fromPersonId)) continue;
    const had = newest.get(m.fromPersonId);
    if (!had || had.sentAt < m.sentAt) newest.set(m.fromPersonId, m);
  }
  const waiting = [...newest.values()].filter(
    (m) => (lastOut.get(m.fromPersonId!) ?? '') < m.sentAt && !NO_ANSWER_NEEDED.has(m.replyClass ?? ''),
  );
  const quiet = await notVolunteeredAmong(
    userId,
    waiting.map((m) => m.fromPersonId),
  );
  return waiting
    .filter((m) => !quiet.has(m.fromPersonId!))
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))
    .slice(0, opts.limit ?? 20)
    .map((m) => {
      const p = byId.get(m.fromPersonId!)!;
      const linkedIn = threads.get(m.threadId)?.channel === 'linkedin' || m.channel === 'linkedin';
      const snippet = (m as { snippet?: unknown }).snippet;
      return {
        personId: p.id,
        name: p.displayName,
        firstName: p.firstName,
        channel: linkedIn ? 'linkedin' : 'email',
        at: m.sentAt,
        text: (m.bodyText || (typeof snippet === 'string' ? snippet : '') || '').trim(),
        ...(m.subject ? { subject: m.subject } : {}),
        messageId: m.id,
      };
    });
}
