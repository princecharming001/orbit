/**
 * People with nothing on their LinkedIn profile, set aside (docs/plan/49: "they obviously won't respond to my outreach
 * and it dilutes the search results"). No photo, no headline, nothing under it: hidden the way a marketer is, out of
 * People, searches, Discover and suggestions, and listed under People, Hidden, where they can be brought back.
 *
 * What is missing is read by core `profileMark` from what is stored already: the connections sync, the profiles Orbit
 * has read for other reasons, and the counts those reads kept. Nothing here asks LinkedIn or a model.
 *
 * Never set aside: anyone the student wrote to, heard from or met, has on their pipeline, noted, tagged or rated, said
 * how they know, added by hand or warmed up; anyone with an address Orbit did not guess; anyone with an open "same
 * person?" question; and anyone the student brought back before.
 *
 * Off when users.settings.hide_empty_profiles is false; turning it off brings everyone set aside here back.
 */
import { lastPostOf, type ProfileFacts, profileMark, sameProfileMark } from '@orbit/core/linkedin/substance';
import type { LinkedinActivityMark, LinkedinProfileMark } from '@orbit/core/types';
import type { Db } from '../db.ts';

export async function hideEmptyOn(db: Db, userId: string): Promise<boolean> {
  const [u] = await db.sql<{ settings: Record<string, unknown> | null }>`
    select settings from orbit.users where id = ${userId}::uuid`;
  return u?.settings?.hide_empty_profiles !== false;
}

/** Everyone set aside here comes back (the setting was turned off). Returns how many. */
export async function bringEmptyBack(db: Db, userId: string): Promise<number> {
  const rows = await db.sql`
    update orbit.people set hidden_at = null, hidden_reason = null
     where user_id = ${userId}::uuid and hidden_reason = 'empty_profile' and hidden_at is not null
    returning id`;
  return rows.length;
}

type Row = {
  id: string;
  photo: boolean;
  headline: string | null;
  title: string | null;
  org: string | null;
  synced: boolean;
  connected: boolean;
  connections: number | null;
  activity: LinkedinActivityMark | null;
  mark: LinkedinProfileMark | null;
  aside: boolean;
  about: boolean | null;
  jobs: boolean | null;
  whole: boolean | null;
};

const factsOf = (r: Row): ProfileFacts => ({
  // a member id means LinkedIn itself listed them, so what it did not show was not there
  ...(r.synced ? { photo: r.photo, headline: r.headline, title: r.title, org: r.org } : {}),
  connected: r.connected,
  ...(r.about === null ? {} : { about: r.about }),
  ...(r.jobs === null ? {} : { jobs: r.jobs }),
  whole: r.whole === true,
  connections: r.connections,
  lastPost: lastPostOf(r.activity),
});

export interface EmptyProfilesResult {
  looked: number;
  setAside: number;
  broughtBack: number;
  /** rows whose stored mark changed */
  marked: number;
}

export async function setAsideEmptyProfiles(db: Db, userId: string, now: Date): Promise<EmptyProfilesResult> {
  if (!(await hideEmptyOn(db, userId))) return { looked: 0, setAside: 0, broughtBack: 0, marked: 0 };
  // someone Orbit hid whom the student has since unhidden: their call, kept for good
  await db.sql`
    update orbit.people set hidden_reason = 'kept'
     where user_id = ${userId}::uuid and hidden_reason = 'empty_profile' and hidden_at is null`;
  const rows = await db.sql<Row>`
    select p.id, coalesce(p.photo_url, '') <> '' as photo, p.headline, p.title, p.org_raw as org,
           p.linkedin_member_id is not null as synced, p.linkedin_connected_on is not null as connected,
           p.linkedin_connections_count as connections, p.linkedin_activity as activity, p.linkedin_profile as mark,
           coalesce(p.hidden_at is not null and p.hidden_reason = 'empty_profile', false) as aside,
           case when r.status = 'ok' and (coalesce(r.about, '') <> '' or r.whole is distinct from false)
                then coalesce(r.about, '') <> '' end as about,
           case when r.status = 'ok' and jsonb_typeof(r.experience) = 'array'
                 and (r.experience <> '[]'::jsonb or r.whole is distinct from false)
                then r.experience <> '[]'::jsonb end as jobs,
           r.whole
      from orbit.people p
      left join orbit.profile_reads r on r.user_id = p.user_id and r.person_id = p.id
     where p.user_id = ${userId}::uuid and not p.is_self and p.deleted_at is null and p.merged_into is null
       and (p.linkedin_member_id is not null or r.person_id is not null)
       and (p.hidden_at is null or p.hidden_reason = 'empty_profile')`;

  const marks = new Map<string, LinkedinProfileMark | null>();
  const bare: string[] = [];
  const aside: string[] = [];
  for (const r of rows) {
    const mark = profileMark(factsOf(r), now) ?? null;
    if (!sameProfileMark(mark, r.mark)) marks.set(r.id, mark);
    if (mark) bare.push(r.id);
    if (r.aside) aside.push(r.id);
  }
  // the guards are asked only of the few with nothing on their profile
  const mayHide = new Set(bare.length ? await strangersAmong(db, userId, bare) : []);
  const were = new Set(aside);
  const hide = bare.filter((id) => mayHide.has(id) && !were.has(id));
  const back = aside.filter((id) => !mayHide.has(id));
  if (marks.size) {
    const changed = [...marks].map(([id, mark]) => ({ id, mark }));
    await db.sql`
      update orbit.people p set linkedin_profile = nullif(x.mark, 'null'::jsonb)
        from jsonb_to_recordset(${JSON.stringify(changed)}::jsonb) as x(id uuid, mark jsonb)
       where p.user_id = ${userId}::uuid and p.id = x.id`;
  }
  if (hide.length)
    await db.sql`
      update orbit.people set hidden_at = ${now}::timestamptz, hidden_reason = 'empty_profile'
       where user_id = ${userId}::uuid and id = any(${hide}::uuid[]) and hidden_at is null`;
  if (back.length)
    await db.sql`
      update orbit.people set hidden_at = null, hidden_reason = null
       where user_id = ${userId}::uuid and id = any(${back}::uuid[]) and hidden_reason = 'empty_profile'`;
  return { looked: rows.length, setAside: hide.length, broughtBack: back.length, marked: marks.size };
}

/** Of these people, the ones the student has had nothing to do with: only they may be set aside. */
async function strangersAmong(db: Db, userId: string, ids: string[]): Promise<string[]> {
  const rows = await db.sql<{ id: string }>`
    with b as (select unnest(${ids}::uuid[]) as id),
    -- anyone in a message with the student, either way, on any line of it
    talked as (
      select m.from_person_id as id from orbit.messages m
       where m.user_id = ${userId}::uuid and m.from_person_id = any(${ids}::uuid[])
      union
      select t.id from orbit.messages m, unnest(m.to_person_ids || m.cc_person_ids) as t(id)
       where m.user_id = ${userId}::uuid and m.direction = 'out'
         and (m.to_person_ids && ${ids}::uuid[] or m.cc_person_ids && ${ids}::uuid[])
    ),
    met as (
      select t.id from orbit.calendar_events e, unnest(e.attendee_person_ids) as t(id)
       where e.user_id = ${userId}::uuid and e.attendee_person_ids && ${ids}::uuid[]
    ),
    noted as (
      select t.id from orbit.notes n, unnest(n.person_ids) as t(id)
       where n.user_id = ${userId}::uuid and n.person_ids && ${ids}::uuid[]
    )
    select p.id from orbit.people p join b on b.id = p.id
     where p.user_id = ${userId}::uuid and p.hidden_reason is distinct from 'kept'
       and p.cold_pitch->>'verdict' is distinct from 'not'
       -- the student said they have talked, somewhere Orbit cannot see (plan 48)
       and p.contact_mark->>'verdict' is distinct from 'talked'
       and cardinality(p.tags) = 0 and coalesce(p.notes, '') = ''
       and coalesce(p.relationship_type, 'unknown') = 'unknown'
       and not ('manual' = any(p.sources))
       -- an address that was read or verified is a way to reach them, whatever their profile looks like
       and (p.primary_email is null or coalesce(p.email_confidence, 'verified') not in ('verified', 'page'))
       and not exists (select 1 from talked t where t.id = p.id)
       and not exists (select 1 from met t where t.id = p.id)
       and not exists (select 1 from noted t where t.id = p.id)
       and not exists (select 1 from orbit.chats c where c.user_id = p.user_id and c.person_id = p.id)
       and not exists (select 1 from orbit.tie_labels l where l.user_id = p.user_id and l.person_id = p.id)
       and not exists (select 1 from orbit.warmups w
                        where w.user_id = p.user_id and w.person_id = p.id and w.status <> 'preview')
       and not exists (select 1 from orbit.merge_suggestions s
                        where s.user_id = p.user_id and s.status = 'open' and p.id in (s.person_a, s.person_b))`;
  return rows.map((r) => r.id);
}
