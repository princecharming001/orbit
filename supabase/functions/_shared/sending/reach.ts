/**
 * The facts behind the one LinkedIn rule (core linkedin/reach.ts), read from the server's tables: the LinkedIn
 * conversations stored with a person, their chats in Orbit, and whether a request from the student is waiting.
 *
 *   linkedinFacts     what the rule looks at for one person
 *   linkedinReachOf   the rule's answer: write to them (into which chat), accept, wait, or ask to connect
 *
 * The send (sending/send.ts) and Connect (sourcing/connect.ts) both ask here, so a 2nd degree person the student
 * already writes with gets a message in that conversation and never a second connection request.
 */
import {
  type LinkedInChatFact,
  type LinkedInFacts,
  type LinkedInReach,
  type LinkedInThreadFact,
  linkedinReach,
} from '@orbit/core/linkedin/reach';
import type { Db } from '../db.ts';
import { requestOut } from './requests.ts';

export interface ReachPersonRow {
  id: string;
  linkedin_connected_on?: Date | string | null;
  linkedin_slug?: string | null;
  linkedin_member_id?: string | null;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** The LinkedIn conversations stored with this person, each with who wrote in it. */
export async function linkedinThreadFacts(
  db: Db,
  userId: string,
  personId: string,
): Promise<LinkedInThreadFact[]> {
  const rows = await db.sql<{
    external_id: string;
    content_type: string | null;
    last_at: Date | string | null;
    others: number;
    inbound: number;
    outbound: number;
    longest: number;
  }>`
    select t.external_id, t.content_type, t.last_at,
           coalesce(cardinality(t.participant_person_ids), 0)::int as others,
           (count(m.id) filter (where m.direction = 'in' and not m.is_automated))::int as inbound,
           (count(m.id) filter (where m.direction = 'out'))::int as outbound,
           coalesce(max(length(coalesce(m.body_text, m.snippet, ''))) filter (where m.direction = 'out'), 0)::int
             as longest
      from orbit.threads t
      left join orbit.messages m on m.thread_id = t.id
     where t.user_id = ${userId}::uuid and t.provider = 'linkedin'
       and t.participant_person_ids @> array[${personId}]::uuid[]
     group by t.id`;
  return rows.map((r) => ({
    chatId: r.external_id,
    inbound: Number(r.inbound),
    outbound: Number(r.outbound),
    longestOutbound: Number(r.longest),
    contentType: r.content_type,
    group: Number(r.others) > 1,
    ...(r.last_at ? { lastAt: new Date(r.last_at).toISOString() } : {}),
  }));
}

/** What Orbit knows about LinkedIn with this person. */
export async function linkedinFacts(db: Db, userId: string, person: ReachPersonRow): Promise<LinkedInFacts> {
  const [threads, chats, out] = await Promise.all([
    linkedinThreadFacts(db, userId, person.id),
    db.sql<{
      stage: string;
      data: Record<string, unknown> | null;
      archived_at: Date | null;
    }>`
      select stage, data, archived_at from orbit.chats
       where user_id = ${userId}::uuid and person_id = ${person.id}::uuid`,
    requestOut(db, userId, person),
  ]);
  return {
    threads,
    chats: chats.map((c): LinkedInChatFact => {
      const d = c.data ?? {};
      return {
        stage: c.stage as LinkedInChatFact['stage'],
        outreachChannel: text(d.outreachChannel) as LinkedInChatFact['outreachChannel'],
        lastInboundAt: text(d.lastInboundAt),
        completedAt: text(d.completedAt),
        followedUpAt: text(d.followedUpAt),
        connectionRequestedAt: text(d.connectionRequestedAt),
        ...(c.archived_at ? { archivedAt: new Date(c.archived_at).toISOString() } : {}),
      };
    }),
    requestOut: out,
  };
}

/** The right first LinkedIn move with this person, and the chat a message goes into (core linkedin/reach.ts). */
export async function linkedinReachOf(
  db: Db,
  userId: string,
  person: ReachPersonRow,
): Promise<LinkedInReach> {
  return linkedinReach(
    {
      ...(person.linkedin_connected_on
        ? { linkedinConnectedOn: new Date(person.linkedin_connected_on).toISOString() }
        : {}),
      ...(person.linkedin_slug ? { linkedinSlug: person.linkedin_slug } : {}),
      ...(person.linkedin_member_id ? { linkedinMemberId: person.linkedin_member_id } : {}),
    },
    await linkedinFacts(db, userId, person),
  );
}
