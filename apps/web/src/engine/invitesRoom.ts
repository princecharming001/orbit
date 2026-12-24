/**
 * How many LinkedIn connection requests still fit (docs/plan/47-outreach-commands.md §7.2): the ones that went in the
 * last 24 hours and the last 7 days, from this browser's own rows, against Orbit's limits. For an account the server
 * counts too and decides; without one this is the limit.
 */
import { type OutboundMessage, OVER_CAPS, type Person, SEND_CAPS } from '@orbit/core';
import { db } from '../db/schema';
import { messageableAmong } from './linkedinReach';

const DAY = 86_400_000;

export interface InvitesRoom {
  /** how many more fit now: the smaller of the two below */
  room: number;
  today: number;
  week: number;
}

/** `pastSafe`: against the most Orbit sends when the student chooses to go past the safe amount (OVER_CAPS). */
export async function invitesRoom(
  userId: string,
  now = new Date(),
  opts: { pastSafe?: boolean } = {},
): Promise<InvitesRoom> {
  const caps = opts.pastSafe ? OVER_CAPS : SEND_CAPS;
  const weekAgo = new Date(now.getTime() - 7 * DAY).toISOString();
  // when each person's request went: marked on their card, and a note sent to someone who was no connection
  const at = new Map<string, string>();
  const note = (personId: string, when: string | undefined) => {
    if (when && when > weekAgo && when > (at.get(personId) ?? '')) at.set(personId, when);
  };
  const [chats, sent] = await Promise.all([
    db.chats
      .where('userId')
      .equals(userId)
      .filter((c) => !!c.connectionRequestedAt)
      .toArray(),
    db.outbound
      .where('userId')
      .equals(userId)
      .filter(
        (o: OutboundMessage) =>
          o.channel === 'linkedin' &&
          (((o.status === 'sent' || o.status === 'sending') && (o.sentAt ?? o.sendAt ?? '') > weekAgo) ||
            // a message kept with its request: the same press sent both
            (o.afterAccept?.approvedAt ?? '') > weekAgo),
      )
      .toArray(),
  ]);
  for (const c of chats) note(c.personId, c.connectionRequestedAt);
  const people = (await db.people.bulkGet([...new Set(sent.map((o) => o.personId))])).filter(
    (p): p is Person => !!p,
  );
  const messageable = await messageableAmong(people);
  const known = new Set(people.map((p) => p.id));
  for (const o of sent)
    if (known.has(o.personId) && !messageable.has(o.personId) && !at.has(o.personId))
      note(o.personId, o.afterAccept?.approvedAt ?? o.sentAt ?? o.sendAt);
  const dayAgo = new Date(now.getTime() - DAY).toISOString();
  const times = [...at.values()];
  const today = Math.max(0, caps.linkedinInvitesPerDay - times.filter((t) => t > dayAgo).length);
  const week = Math.max(0, caps.linkedinInvitesPerWeek - times.length);
  return { room: Math.min(today, week), today, week };
}
