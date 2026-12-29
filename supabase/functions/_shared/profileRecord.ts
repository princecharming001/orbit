/**
 * The student's whole record of messages and meetings, times only: what the Profile page counts from (orbit-api,
 * POST /profile/history) and what the emails about their score count from (orbit-notify, letters/score.ts), so both
 * say the same number.
 */
import type { Db } from './db.ts';
import type { SourcesInUse } from './sources/states.ts';

/** The most rows of messages and meetings one answer carries, newest first. */
export const PROFILE_TOUCHES = 60_000;
/** Touch codes, short because there are thousands of them; the browser's engine/profile.ts reads them back. */
const CODE = {
  gmailin: 0,
  gmailout: 1,
  linkedinin: 2,
  linkedinout: 3,
  meeting: 4,
  note: 5,
  maybenote: 6,
} as const;

/** A calendar event `e` that was a small meeting the student had (see below). */
const MET = `e.status <> 'cancelled' and coalesce(e.end_at, e.start_at) < now()
          and cardinality(e.attendee_person_ids) between 1 and 3
          and not exists (select 1 from jsonb_array_elements(coalesce(e.attendees, '[]'::jsonb)) a
                           where a->>'self' = 'true' and a->>'responseStatus' = 'declined')
          and (jsonb_array_length(coalesce(e.attendees, '[]'::jsonb)) = 0
               or exists (select 1 from jsonb_array_elements(e.attendees) a
                           where coalesce(a->>'self', 'false') <> 'true'
                             and coalesce(a->>'responseStatus', '') <> 'declined'))`;

export interface ProfileRecord {
  self: string[];
  people: [string, number][];
  touches: [number, number, number][];
  activity: [number, number][];
}

/**
 * {self, people: [id, firstContactSec][], touches: [person index, code, sec][],
 *                          activity: [0 message | 1 meeting, sec][]}
 *
 * What the Profile page counts, over everything Orbit has read: when each networking message went or came and when
 * each small meeting was, with no text. The browser's own copy is 180 days of networking threads, so counted from
 * that, a conversation already running looked like a first message and most of the year was missing.
 *
 * - Automated mail and threads with more than three other people are left out: neither is a relationship.
 * - `firstContactSec` is the first message either way in any thread, networking or not, so an old correspondent is
 *   never counted as someone newly reached out to.
 * - The student's own other addresses (a contact under their own name) are left out and named in `self`.
 * - LinkedIn dates the note on a connection request by its acceptance. The first message of a LinkedIn thread within
 *   two minutes of the connection is coded `note`; one with no connection date to compare, `maybenote`.
 * - `activity` is the year grid: each message the student wrote and each meeting they had, once however many people
 *   were in it. Mail they wrote counts whatever its thread is about, except receipts and the like (`transactional`).
 *   The note on a connection request is left out: its date is the day it was accepted.
 * - A meeting is a calendar event that is over, with one to three people, that the student did not decline and at
 *   least one other person did not either.
 */
export async function profileRecord(db: Db, userId: string, src: SourcesInUse): Promise<ProfileRecord> {
  const self = await db.sql<{ id: string }>`
    select p.id from orbit.people p join orbit.users u on u.id = p.user_id
     where p.user_id = ${userId}::uuid
       and (p.is_self or lower(p.primary_email) = lower(u.email)
            or (position(' ' in btrim(coalesce(u.full_name, ''))) > 0
                and lower(btrim(p.display_name)) = lower(btrim(u.full_name))))`;
  const selfIds = self.map((r) => r.id);
  type T = { pid: string; code: string; at: number; counts: boolean };
  const rows = await db.query<T>(
    `with m as (
       select m.provider, m.direction,
              m.provider = 'linkedin' and m.direction = 'out'
                and row_number() over (partition by m.thread_id order by m.sent_at) = 1 as opens, m.from_person_id, m.to_person_ids, m.sent_at,
              coalesce(t.is_networking, false) and coalesce(cardinality(t.participant_person_ids), 0) <= 3 as counts
         from orbit.messages m join orbit.threads t on t.id = m.thread_id
        where m.user_id = $1::uuid and not coalesce(m.is_automated, false) and m.sent_at is not null
          and m.provider in ('gmail', 'linkedin') and m.provider <> all($3::text[])
     ), x as (
       select from_person_id as pid, provider || 'in' as code, sent_at, counts, false as opens from m
        where direction = 'in' and from_person_id is not null
       union all
       select unnest(to_person_ids), provider || 'out', sent_at, counts, opens from m where direction = 'out'
       union all
       select unnest(e.attendee_person_ids), 'meeting', e.start_at, true, false
         from orbit.calendar_events e
        where e.user_id = $1::uuid and ${MET}
     )
     select x.pid,
            case when x.opens and p.linkedin_connected_on is null then 'maybenote'
                 when x.opens and abs(extract(epoch from x.sent_at - p.linkedin_connected_on)) <= 120 then 'note'
                 else x.code end as code,
            extract(epoch from x.sent_at)::float8 as at, x.counts
       from x join orbit.people p on p.id = x.pid
      where p.user_id = $1::uuid and p.deleted_at is null and p.id <> all($2::uuid[])
        and orbit.person_in_use(p.sources, p.source_account, $4::text[])
      order by x.sent_at desc limit $5`,
    [userId, selfIds, src.excluded.providers, src.hidden, PROFILE_TOUCHES],
  );
  const activity = await db.query<{ meeting: boolean; at: number }>(
    `with m as (
       select m.provider, m.to_person_ids, m.sent_at, t.category,
              row_number() over (partition by m.thread_id order by m.sent_at) = 1 as opens
         from orbit.messages m join orbit.threads t on t.id = m.thread_id
        where m.user_id = $1::uuid and m.direction = 'out' and not coalesce(m.is_automated, false)
          and m.sent_at is not null and m.provider in ('gmail', 'linkedin') and m.provider <> all($3::text[])
     )
     select false as meeting, extract(epoch from m.sent_at)::float8 as at from m
      where m.sent_at > now() - interval '366 days' and coalesce(m.category, '') <> 'transactional'
        and exists (select 1 from unnest(m.to_person_ids) x where x <> all($2::uuid[]))
        and not (m.provider = 'linkedin' and m.opens and exists (
              select 1 from orbit.people p where p.id = any(m.to_person_ids)
                 and abs(extract(epoch from m.sent_at - p.linkedin_connected_on)) <= 120))
     union all
     select true, extract(epoch from e.start_at)::float8 from orbit.calendar_events e
      where e.user_id = $1::uuid and e.start_at > now() - interval '366 days' and ${MET}
        and exists (select 1 from unnest(e.attendee_person_ids) x where x <> all($2::uuid[]))
      order by 2 desc limit $4`,
    [userId, selfIds, src.excluded.providers, PROFILE_TOUCHES],
  );
  const index = new Map<string, number>();
  const people: [string, number][] = [];
  const touches: [number, number, number][] = [];
  for (const r of rows) {
    const at = Math.floor(Number(r.at));
    let i = index.get(r.pid);
    if (i === undefined) {
      i = people.length;
      index.set(r.pid, i);
      people.push([r.pid, at]);
    }
    if (r.code !== 'meeting') people[i]![1] = Math.min(people[i]![1], at);
    if (r.counts) touches.push([i, CODE[r.code as keyof typeof CODE], at]);
  }
  return {
    self: selfIds,
    people,
    touches,
    activity: activity.map((a) => [a.meeting ? 1 : 0, Math.floor(Number(a.at))]),
  };
}
