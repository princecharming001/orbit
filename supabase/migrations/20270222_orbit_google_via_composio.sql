-- Google through Composio (supabase/functions/_shared/composio.ts). Some students connect Gmail and Calendar through
-- Composio's Google app instead of Orbit's. Additive only: nothing here changes an account connected with Orbit's app,
-- and until the owner turns `google_via_composio` on nobody else can connect the other way.
--
-- 1. integration_accounts: how the account is connected, and Composio's connection for its mail and its calendar.
-- 2. oauth_states.details: which connection a student was sent to make.
-- 3. composio_calls: the calls made for each student a day. Every one is billed, so background work stops at a cap.
-- 4. The two Google crons ask less often for a Composio account.

-- 1, 2 ----------------------------------------------------------------------------------------------------------------

alter table orbit.integration_accounts add column if not exists via text not null default 'google';
alter table orbit.integration_accounts add column if not exists connection_ids jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'integration_accounts_via_check') then
    alter table orbit.integration_accounts
      add constraint integration_accounts_via_check check (via in ('google', 'composio')) not valid;
  end if;
end $$;
alter table orbit.integration_accounts validate constraint integration_accounts_via_check;
alter table orbit.oauth_states add column if not exists details jsonb;
-- the marks triggers name every column, so they are written again for the two new ones
select orbit.rebuild_change_triggers();

-- 3 -------------------------------------------------------------------------------------------------------------------

create table if not exists orbit.composio_calls (
  user_id uuid not null references orbit.users(id) on delete cascade,
  day date not null,
  calls int not null default 0,
  primary key (user_id, day)
);
create index if not exists composio_calls_day_idx on orbit.composio_calls (day);
alter table orbit.composio_calls enable row level security;
revoke all on table orbit.composio_calls from public, anon, authenticated;
grant all on table orbit.composio_calls to service_role;

-- 4 -------------------------------------------------------------------------------------------------------------------

-- orbit-incremental (every 10 minutes), as 20270202_orbit_fewer_calls.sql wrote it, and for a Composio account: its mail
-- every 6 hours (the app also asks when the student opens it), its calendar once a day with the nightly jobs.
create or replace function orbit.enqueue_incremental_syncs()
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  r record;
  n int := 0;
  utc timestamp := now() at time zone 'utc';
  slot text := to_char(date_trunc('hour', utc) + floor(extract(minute from utc) / 10) * interval '10 minutes',
    'YYYY-MM-DD-HH24-MI');
  half text := to_char(date_trunc('hour', utc) + floor(extract(minute from utc) / 30) * interval '30 minutes',
    'YYYY-MM-DD-HH24-MI');
  hour text := to_char(utc, 'YYYY-MM-DD-HH24');
  hour_began timestamptz := date_trunc('hour', utc) at time zone 'utc';
  hour_left int := greatest(0, 3599 - floor(extract(epoch from utc - date_trunc('hour', utc)))::int);
begin
  for r in
    select a.id as account_id, a.user_id, a.scopes, a.via, a.watch_expires_at, a.last_synced_at, u.last_seen_at,
           -- mail read every 10 minutes: seen lately, or a send planned (nothing goes out over an unread reply)
           (u.last_seen_at > now() - interval '14 days'
             or exists (select 1 from orbit.drafts d
                         where d.user_id = a.user_id and d.status in ('approved', 'scheduled', 'sending')))
             and (a.watch_expires_at is null or a.watch_expires_at <= now()) as often
      from orbit.integration_accounts a
      join orbit.users u on u.id = a.user_id
     where a.provider = 'google' and a.status = 'active' and u.deleted_at is null
       and orbit.follows_student(a.user_id)
  loop
    -- Gmail: every 10 minutes, or once an hour when Google pushes new mail (a net, in case a push is lost) and for an
    -- away student who only waits for a reply. The key holds the slot, so the 10-minute cron cannot repeat the hour's
    if exists (select 1 from unnest(r.scopes) s where s like '%gmail.readonly')
       and (r.last_synced_at is null or r.last_synced_at < now()
         - case when r.via = 'composio' then interval '6 hours' else interval '10 minutes' end) then
      if orbit.enqueue('orbit_sync', jsonb_build_object(
        'kind', 'sync.gmail.incremental', 'userId', r.user_id,
        'payload', jsonb_build_object('reason', 'poll', 'accountId', r.account_id),
        'dedupeKey', 'gmail-poll:' || r.user_id || ':' || r.account_id || ':'
          || case when r.often then slot else hour end)) is not null then
        n := n + 1;
      end if;
    end if;
    -- the calendar: once a half hour for a student seen in the last day, once an hour for the rest (the key holds
    -- the slot: orbit.enqueue drops a key that ran in the last 24 hours, so the 10-minute cron cannot repeat it)
    if r.via <> 'composio'
       and exists (select 1 from unnest(r.scopes) s where s like '%calendar.readonly' or s like '%calendar.events') then
      if orbit.enqueue('orbit_sync', jsonb_build_object(
        'kind', 'sync.calendar', 'userId', r.user_id,
        'payload', jsonb_build_object('reason', 'poll', 'accountId', r.account_id),
        'dedupeKey', 'calendar-poll:' || r.user_id || ':' || r.account_id || ':'
          || case when r.last_seen_at > now() - interval '1 day' then half else hour end)) is not null then
        n := n + 1;
      end if;
    end if;
  end loop;

  -- LinkedIn: hourly; the webhooks carry what happens in between. Each account waits its own minute of the hour
  -- (orbit.spread_delay), cut so the job still runs inside this hour; the hour's key stops a second one
  for r in
    select a.user_id from orbit.integration_accounts a
    join orbit.users u on u.id = a.user_id
    where a.provider = 'linkedin' and a.status = 'active' and a.external_account_id is not null
      and u.deleted_at is null
      and u.last_seen_at > now() - interval '14 days'
      and (a.last_synced_at is null or a.last_synced_at < hour_began)
  loop
    if orbit.enqueue('orbit_sync', jsonb_build_object(
      'kind', 'sync.linkedin', 'userId', r.user_id, 'payload', jsonb_build_object('mode', 'sync', 'reason', 'poll'),
      'dedupeKey', 'linkedin-poll:' || r.user_id || ':' || hour),
      least(orbit.spread_delay('li-poll:' || r.user_id, 3000, 300), hour_left)) is not null then
      n := n + 1;
    end if;
  end loop;
  return n;
end
$function$;
revoke all on function orbit.enqueue_incremental_syncs() from public, anon, authenticated;
grant execute on function orbit.enqueue_incremental_syncs() to service_role;

-- orbit-nightly, as the same migration wrote it. A Composio account has no watch to renew, and is left alone while its
-- student is away.
create or replace function orbit.enqueue_nightly()
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  r record;
  a record;
  n int := 0;
  day text := to_char(now() at time zone 'utc', 'YYYY-MM-DD');
  sunday boolean := extract(dow from now() at time zone 'utc') = 0;
  scored timestamptz;
  stale boolean;
begin
  for r in
    select u.id from orbit.users u where u.deleted_at is null
  loop
    -- scores are rebuilt when a message, meeting or person arrived after the last scoring, and at least weekly so
    -- recency decay still moves them; the run itself rescores only the people with something new (plan 35 B1)
    select greatest((select max(p.scored_at) from orbit.people p where p.user_id = r.id),
                    (select max(s.computed_at) from orbit.tie_scores s where s.user_id = r.id))
      into scored;
    stale := scored is null
      or scored < now() - interval '7 days'
      or exists (select 1 from orbit.messages m where m.user_id = r.id and m.created_at > scored)
      or exists (select 1 from orbit.calendar_events e where e.user_id = r.id and e.created_at > scored)
      or exists (select 1 from orbit.people p where p.user_id = r.id and p.created_at > scored);
    if stale and orbit.enqueue('orbit_score', jsonb_build_object(
      'kind', 'score.user', 'userId', r.id, 'payload', '{}'::jsonb,
      'dedupeKey', 'nightly:score.user:' || r.id || ':' || day)) is not null then
      n := n + 1;
    end if;
    for a in
      select g.id, g.scopes, g.via from orbit.integration_accounts g
       where g.user_id = r.id and g.provider = 'google' and g.status = 'active'
         and (g.via <> 'composio' or orbit.follows_student(r.id))
       order by g.is_primary desc, g.created_at
    loop
      if a.via <> 'composio' and exists (select 1 from unnest(a.scopes) s where s like '%gmail.readonly') then
        if orbit.enqueue('orbit_sync', jsonb_build_object(
          'kind', 'sync.gmail.incremental', 'userId', r.id,
          'payload', jsonb_build_object('renewWatch', orbit.follows_student(r.id), 'accountId', a.id),
          'dedupeKey', 'nightly:gmail:' || r.id || ':' || a.id || ':' || day)) is not null then
          n := n + 1;
        end if;
      end if;
      if exists (select 1 from unnest(a.scopes) s where s like '%calendar.readonly' or s like '%calendar.events') then
        if orbit.enqueue('orbit_sync', jsonb_build_object(
          'kind', 'sync.calendar', 'userId', r.id,
          'payload', case when sunday then jsonb_build_object('resync', true, 'accountId', a.id)
                          else jsonb_build_object('accountId', a.id) end,
          'dedupeKey', 'nightly:calendar:' || r.id || ':' || a.id || ':' || day)) is not null then
          n := n + 1;
        end if;
      end if;
      if sunday and exists (select 1 from unnest(a.scopes) s where s like '%contacts%') then
        if orbit.enqueue('orbit_sync', jsonb_build_object(
          'kind', 'sync.contacts', 'userId', r.id, 'payload', jsonb_build_object('accountId', a.id),
          'dedupeKey', 'weekly:contacts:' || r.id || ':' || a.id || ':' || day)) is not null then
          n := n + 1;
        end if;
      end if;
    end loop;
  end loop;
  return n;
end
$$;
revoke all on function orbit.enqueue_nightly() from public, anon, authenticated;
