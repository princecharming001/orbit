/**
 * What is not a person, set aside (the owner asked: "dont include non person, company accounts stuff like this",
 * about a debate tournament's notification address that Orbit kept as two people and then asked whether they were
 * the same person).
 *
 * New mail is judged as it arrives (ingest/people.ts `notAPerson`). This is the same rule, core `storedPersonVerdict`
 * (entity/notPerson.ts), read over the people a user already has: an organisation, an event, a team or a system that
 * an older version let in is hidden the way a person hidden by hand is, with the reason kept (`not_person`). Out of
 * People, the map, Discover, searches, suggestions and scores; listed under People, Hidden, where the student can
 * bring it back. Nothing is deleted.
 *
 * Who is looked at: people known only from mail and invitations, with an address and no LinkedIn profile or phone
 * number. The student's own action wins: someone they wrote to, put on their pipeline, noted, tagged or rated is a
 * person unless the address itself is a shared or no-reply inbox, and someone they brought back is never set aside
 * again (`kept`). It works both ways: something set aside that the student has since written to, or that turned out
 * to have a LinkedIn profile, comes back on the next run.
 *
 * Every open "are these the same person?" question with a side that is not a person is closed with it.
 */
import { storedPersonVerdict } from '@orbit/core/entity/notPerson';
import type { PersonSource } from '@orbit/core/types';
import type { Db } from '../db.ts';

/** people looked at in one run */
const SWEEP_PEOPLE = 5000;

export interface NotPeopleResult {
  looked: number;
  setAside: number;
  /** set aside before, a person by today's evidence (the student wrote to them since): shown again */
  broughtBack: number;
  /** open "same person?" questions closed because a side is not a person */
  questionsClosed: number;
}

type Row = {
  id: string;
  display_name: string;
  primary_email: string | null;
  emails: string[] | null;
  sources: string[];
  inbound: number;
  /** the student wrote to them */
  wrote: boolean;
  acted: boolean;
  set_aside: boolean;
};

export async function setAsideNonPeople(db: Db, userId: string, now: Date): Promise<NotPeopleResult> {
  return db.begin(async (tx) => {
    // something Orbit set aside that the student has since unhidden: their call, kept for good
    await tx.sql`
      update orbit.people set hidden_reason = 'kept'
       where user_id = ${userId}::uuid and hidden_reason = 'not_person' and hidden_at is null`;
    // set aside before, and now with a profile or a phone number: a person after all
    const profiled = await tx.sql`
      update orbit.people p set hidden_at = null, hidden_reason = null
       where p.user_id = ${userId}::uuid and p.hidden_reason = 'not_person' and p.hidden_at is not null
         and (p.linkedin_member_id is not null or p.linkedin_slug is not null or p.linkedin_url is not null
              or exists (select 1 from orbit.person_identities pi where pi.person_id = p.id and pi.kind = 'phone'))
      returning p.id`;
    const rows = await tx.sql<Row>`
      select p.id, p.display_name, p.primary_email, p.sources,
             (p.hidden_at is not null) as set_aside,
             (select array_agg(pi.value_norm) from orbit.person_identities pi
               where pi.person_id = p.id and pi.kind = 'email') as emails,
             (select count(*) from orbit.messages m
               where m.user_id = p.user_id and m.direction = 'in' and m.from_person_id = p.id)::int as inbound,
             exists (select 1 from orbit.messages o
                      where o.user_id = p.user_id and o.direction = 'out'
                        and (o.to_person_ids @> array[p.id] or o.cc_person_ids @> array[p.id])) as wrote,
             (cardinality(p.tags) > 0 or coalesce(p.notes, '') <> ''
               or p.cold_pitch->>'by' = 'student'
               or exists (select 1 from orbit.chats c where c.user_id = p.user_id and c.person_id = p.id)
               or exists (select 1 from orbit.notes n where n.user_id = p.user_id and n.person_ids @> array[p.id])
               or exists (select 1 from orbit.tie_labels l where l.user_id = p.user_id and l.person_id = p.id)
             ) as acted
        from orbit.people p
       where p.user_id = ${userId}::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
         and (p.hidden_at is null or p.hidden_reason = 'not_person') and p.hidden_reason is distinct from 'kept'
         and p.linkedin_member_id is null and p.linkedin_slug is null and p.linkedin_url is null
         and (p.primary_email is not null
              or exists (select 1 from orbit.person_identities pi where pi.person_id = p.id and pi.kind = 'email'))
         and not exists (select 1 from orbit.person_identities pi where pi.person_id = p.id and pi.kind = 'phone')
       order by p.created_at
       limit ${SWEEP_PEOPLE}`;
    const ids: string[] = [];
    const back: string[] = [];
    for (const r of rows) {
      const v = storedPersonVerdict(
        {
          displayName: r.display_name,
          primaryEmail: r.primary_email ?? undefined,
          emails: r.emails ?? [],
          // the server's own source names: 'contacts' and 'linkedin' are the student's doing or a profile
          sources: r.sources as PersonSource[],
        },
        { inbound: r.inbound, outbound: r.wrote ? 1 : 0, acted: r.acted },
      );
      if (v.notPerson && !r.set_aside) ids.push(r.id);
      if (!v.notPerson && r.set_aside) back.push(r.id);
    }
    if (ids.length)
      await tx.sql`
        update orbit.people set hidden_at = ${now}::timestamptz, hidden_reason = 'not_person'
         where user_id = ${userId}::uuid and id = any(${ids}::uuid[]) and hidden_at is null`;
    if (back.length)
      await tx.sql`
        update orbit.people set hidden_at = null, hidden_reason = null
         where user_id = ${userId}::uuid and id = any(${back}::uuid[]) and hidden_reason = 'not_person'`;
    // a question about something that is not a person is not a question: closed, never asked again for this pair
    const closed = await tx.sql`
      update orbit.merge_suggestions m set status = 'rejected', decided_at = ${now}::timestamptz, updated_at = now()
       where m.user_id = ${userId}::uuid and m.status = 'open'
         and exists (select 1 from orbit.people p
                      where p.user_id = m.user_id and p.id in (m.person_a, m.person_b)
                        and p.hidden_reason = 'not_person' and p.hidden_at is not null)
      returning m.id`;
    return {
      looked: rows.length,
      setAside: ids.length,
      broughtBack: back.length + profiled.length,
      questionsClosed: closed.length,
    };
  });
}
