-- Several Google accounts for one Orbit account (personal, school, ...). One stays the primary: the sign-in account
-- (users.email, users.google_sub) and the only one that sends. Every connected account syncs mail, calendar and contacts.
-- Safe to apply to a live database with rows: every statement is additive or a backfill, and existing Google rows
-- become the primary one.
--
-- 1. integration_accounts: the one-row-per-provider rule is dropped for Google only. Other providers keep it as a
--    partial unique index, so their upserts name it (`on conflict (user_id, provider) where provider <> 'google'`).
--    A Google row is told apart by external_account_id (Google's `sub`); exactly one per user is the primary.
-- 2. oauth_states.purpose: null is a sign-in; 'add_account' is a signed-in student adding another Google account.
-- 3. threads, messages and calendar_events say which Google account brought them in (null: the primary, or not known).
-- 4. The two crons that queue Google work now queue it per account, with the account id in the payload and the key.
-- 5. The backfill: every existing Google row becomes the primary one (last, see the note there).

-- 1. accounts ---------------------------------------------------------------------------------------------------------

alter table orbit.integration_accounts add column if not exists is_primary boolean not null default false;

do $$
declare
  c text;
begin
  -- the table's own unique (user_id, provider), whatever name the database gave it
  for c in
    select con.conname
      from pg_constraint con
      join pg_class cl on cl.oid = con.conrelid
      join pg_namespace ns on ns.oid = cl.relnamespace
     where ns.nspname = 'orbit' and cl.relname = 'integration_accounts' and con.contype = 'u'
       and (select array_agg(att.attname::text order by att.attname::text)
              from unnest(con.conkey) k join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k)
           = array['provider', 'user_id']
  loop
    execute format('alter table orbit.integration_accounts drop constraint %I', c);
  end loop;
end $$;

create unique index if not exists integration_accounts_user_provider_key
  on orbit.integration_accounts (user_id, provider) where provider <> 'google';
create unique index if not exists integration_accounts_google_primary_key
  on orbit.integration_accounts (user_id) where provider = 'google' and is_primary;
create unique index if not exists integration_accounts_google_external_key
  on orbit.integration_accounts (user_id, external_account_id)
  where provider = 'google' and external_account_id is not null;

-- A Google row written by code that does not know about accounts yet (a function not redeployed, a test) is the
-- user's first, so it is the primary, and it carries the sign-in account's id like the backfill above gives it.
create or replace function orbit.integration_google_first()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.provider = 'google' and not new.is_primary
     and not exists (select 1 from orbit.integration_accounts a
                      where a.user_id = new.user_id and a.provider = 'google') then
    new.is_primary := true;
  end if;
  if new.provider = 'google' and new.is_primary and new.external_account_id is null then
    select u.google_sub into new.external_account_id from orbit.users u where u.id = new.user_id;
  end if;
  return new;
end
$$;
drop trigger if exists integration_google_first on orbit.integration_accounts;
create trigger integration_google_first before insert on orbit.integration_accounts
  for each row execute function orbit.integration_google_first();

-- 2. oauth states -----------------------------------------------------------------------------------------------------

alter table orbit.oauth_states add column if not exists purpose text;

-- 3. which account brought a thread, a message, an event in -----------------------------------------------------------

alter table orbit.threads add column if not exists account_id uuid;
alter table orbit.messages add column if not exists account_id uuid;
alter table orbit.calendar_events add column if not exists account_id uuid;

-- the keys are added unchecked and then checked, so the check does not hold up writes on the big tables
do $$
declare
  t text;
begin
  foreach t in array array['threads', 'messages', 'calendar_events'] loop
    if not exists (select 1 from pg_constraint where conname = t || '_account_id_fkey') then
      execute format(
        'alter table orbit.%I add constraint %I foreign key (account_id)
           references orbit.integration_accounts(id) on delete set null not valid',
        t, t || '_account_id_fkey');
    end if;
    execute format('alter table orbit.%I validate constraint %I', t, t || '_account_id_fkey');
  end loop;
end $$;

-- a disconnected account's rows are set to null by the key above: it finds them by these
create index if not exists threads_account_idx on orbit.threads (account_id) where account_id is not null;
create index if not exists messages_account_idx on orbit.messages (account_id) where account_id is not null;
create index if not exists calendar_events_account_idx on orbit.calendar_events (account_id)
  where account_id is not null;

-- 4. the crons --------------------------------------------------------------------------------------------------------

-- orbit-incremental (every 10 minutes): Gmail and the calendar once per connected Google account, the account id in the
-- payload and in the dedupe key so a second account's job is never dropped as the first one's. LinkedIn as before.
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
    select a.id as account_id, a.user_id, a.scopes, a.watch_expires_at, a.last_synced_at, u.last_seen_at
      from orbit.integration_accounts a
      join orbit.users u on u.id = a.user_id
     where a.provider = 'google' and a.status = 'active' and u.deleted_at is null
       and orbit.follows_student(a.user_id)
  loop
    -- Gmail: pushed while a watch is active, polled otherwise
    if exists (select 1 from unnest(r.scopes) s where s like '%gmail.readonly')
       and (r.watch_expires_at is null or r.watch_expires_at <= now())
       and (r.last_synced_at is null or r.last_synced_at < now() - interval '10 minutes') then
      if orbit.enqueue('orbit_sync', jsonb_build_object(
        'kind', 'sync.gmail.incremental', 'userId', r.user_id,
        'payload', jsonb_build_object('reason', 'poll', 'accountId', r.account_id),
        'dedupeKey', 'gmail-poll:' || r.user_id || ':' || r.account_id || ':' || slot)) is not null then
        n := n + 1;
      end if;
    end if;
    -- the calendar: once a half hour for a student seen in the last day, once an hour for the rest (the key holds
    -- the slot: orbit.enqueue drops a key that ran in the last 24 hours, so the 10-minute cron cannot repeat it)
    if exists (select 1 from unnest(r.scopes) s where s like '%calendar.readonly' or s like '%calendar.events') then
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

-- orbit-nightly: the score job once per user, the Gmail renewal, the calendar and the Sunday contacts sync once per
-- connected Google account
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
      select g.id, g.scopes from orbit.integration_accounts g
       where g.user_id = r.id and g.provider = 'google' and g.status = 'active'
       order by g.is_primary desc, g.created_at
    loop
      if exists (select 1 from unnest(a.scopes) s where s like '%gmail.readonly') then
        if orbit.enqueue('orbit_sync', jsonb_build_object(
          'kind', 'sync.gmail.incremental', 'userId', r.id,
          'payload', jsonb_build_object('renewWatch', true, 'accountId', a.id),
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

-- 5. the backfill -----------------------------------------------------------------------------------------------------

-- every Google row there is today is the user's sign-in account. It runs last on purpose: the table's change-mark
-- triggers are deferred to commit, and a table with pending trigger events cannot be altered or indexed in the same
-- transaction, so every statement above that alters integration_accounts has to come before this one.
-- Only a user with no primary yet gets one, and only on their first Google row, so applying this again after a second
-- account was added changes nothing.
update orbit.integration_accounts a
   set external_account_id = coalesce(a.external_account_id, u.google_sub),
       is_primary = true
  from orbit.users u
 where u.id = a.user_id and a.provider = 'google'
   and not exists (select 1 from orbit.integration_accounts p
                    where p.user_id = a.user_id and p.provider = 'google' and p.is_primary)
   and a.id = (select g.id from orbit.integration_accounts g
                where g.user_id = a.user_id and g.provider = 'google' order by g.created_at, g.id limit 1);
