-- Schools that LinkedIn was never asked for. The logo job read profiles without the education section and saved them
-- as "no schools", and those people then counted as read for 180 days. And the school pass over a student's
-- connections (20270108) was only queued while the older company pass was unfinished: one short step a week at most.
--
--   profile_reads.schools_at / profile_pages.schools_at   when LinkedIn last gave the schools; null when it never has,
--       which is every read made before this. An empty list with no time is "not asked", never "went nowhere"
--   orbit.reading_candidates      a read without the schools stops counting as read after 7 days (reading.ts
--       SCHOOLS_RETRY_DAYS): only for people someone asked about this week and the 50 closest, as before
--   orbit.enqueue_search_census   also while a school's pass is unfinished
-- Additive: two nullable columns, two functions replaced. No row changes here.

alter table orbit.profile_reads add column if not exists schools_at timestamptz;
comment on column orbit.profile_reads.schools_at is
  'when LinkedIn last gave this person''s schools; null when it never has, so an empty education says nothing';

alter table orbit_private.profile_pages add column if not exists schools_at timestamptz;
comment on column orbit_private.profile_pages.schools_at is
  'when LinkedIn last gave this person''s schools; null when it never has, so an empty education says nothing';

create or replace function orbit.reading_candidates(p_user uuid, p_limit int default 50)
returns table (person_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from orbit.people p
    join orbit.profile_requests q on q.user_id = p.user_id and q.person_id = p.id
   where p.user_id = p_user and q.requested_at > now() - interval '7 days'
     and p.deleted_at is null and p.merged_into is null and p.hidden_at is null and not p.is_self
     and coalesce(p.linkedin_member_id, p.linkedin_slug) is not null
     and not exists (select 1 from orbit.profile_reads r
                      where r.user_id = p.user_id and r.person_id = p.id and r.read_at > now() - interval '180 days'
                        and (r.status <> 'ok' or r.schools_at is not null or r.education <> '[]'::jsonb
                             or r.read_at > now() - interval '7 days'))
  union
  select top.id from (
    select p.id from orbit.people p
     where p.user_id = p_user and p.deleted_at is null and p.merged_into is null and p.hidden_at is null
       and not p.is_self and coalesce(p.linkedin_member_id, p.linkedin_slug) is not null
     order by p.strength desc, p.id
     limit p_limit) top
   where not exists (select 1 from orbit.profile_reads r
                      where r.user_id = p_user and r.person_id = top.id
                        and (r.status <> 'ok' or r.schools_at is not null or r.education <> '[]'::jsonb
                             or r.read_at > now() - interval '7 days'))
$$;
revoke all on function orbit.reading_candidates(uuid, int) from public, anon, authenticated;

create or replace function orbit.enqueue_search_census()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  n int := 0;
  slot text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24');
  -- the week's one step for a student whose first pass is done: Monday's first run (00:00 to 05:59 UTC)
  weekly boolean := extract(dow from now() at time zone 'utc') = 1 and extract(hour from now() at time zone 'utc') < 6;
begin
  for r in
    select distinct a.user_id as id
      from orbit.integration_accounts a
      join orbit.users u on u.id = a.user_id and u.deleted_at is null
      left join orbit.search_census c on c.user_id = a.user_id
     where a.provider = 'linkedin' and a.status = 'active'
       and (c.pass_done_at is null
         or (weekly and (c.cursor is not null or c.pass_done_at < now() - interval '30 days'))
         -- the school passes (functions/_shared/search/schoolCensus.ts keeps a row for each school it walks)
         or not exists (select 1 from orbit.search_census_schools s where s.user_id = a.user_id)
         or exists (select 1 from orbit.search_census_schools s
                     where s.user_id = a.user_id
                       and (s.pass_done_at is null
                         or (weekly and (s.cursor is not null or s.pass_done_at < now() - interval '30 days')))))
  loop
    -- spread over 5.5 of the 6 hours to the next run, plus up to 10 minutes
    if orbit.enqueue('orbit_enrich', jsonb_build_object(
      'kind', 'search_census', 'userId', r.id, 'payload', '{}'::jsonb,
      'dedupeKey', 'cron:search_census:' || r.id || ':' || slot),
      orbit.spread_delay('li-census:' || r.id, 19800, 600)) is not null then
      n := n + 1;
    end if;
  end loop;
  return n;
end
$$;
revoke all on function orbit.enqueue_search_census() from public, anon, authenticated;
grant execute on function orbit.enqueue_search_census() to service_role;

-- a column added to a pulled table: the "only when something changed" triggers read it too (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
