-- Plan 50, worker lanes. Up to three runs could already work side by side, but all of them read the same six queues in
-- the same order, and a run does only one LinkedIn sync and one heavy scoring job before it stops: at 100 students that
-- is about 2.6 of each a minute against one certain run a minute. And a first mail import (30 to 200 jobs of about a
-- minute) sat in the queue of everyone's everyday mail check.
--
-- Now a run is called for a lane: a few queues with their own count of runs at once. The first import has its own
-- queue and lane. A run that stops with work still due in its lane starts the next one at once (orbit.worker_chain),
-- and a queued job wakes its own lane. Everything here is additive: the functions of before keep their signatures and
-- a call without a lane still reads every queue. Going back is one statement,
--   update orbit_private.worker_lanes set slots = 0;
-- after which the minute's call and a queued job's call name no lane, exactly as before.
--
-- Each run is its own isolate with at most two database connections (orbit-worker/main.ts), so the five slots below
-- are at most 10 connections (18 of the database's 60 were in use when this was written); a lane's slots are a row
-- here, changed with an update and never a deploy.

-- ---- the queue of first imports -----------------------------------------------------------------------------------

create or replace function orbit.queue_names()
returns text[]
language sql
immutable
security definer
set search_path = ''
as $$ select array['orbit_send','orbit_classify','orbit_sync','orbit_cadence','orbit_import','orbit_score','orbit_enrich'] $$;

select pgmq.create('orbit_import');

-- as 20261028_orbit_qa_indexes.sql gave the other queues: a user's pending jobs, and the dedupe key under its lock
create index if not exists q_orbit_import_user_idx on pgmq.q_orbit_import ((message->>'userId'));
create index if not exists q_orbit_import_dedupe_idx on pgmq.q_orbit_import ((message->>'dedupeKey'));

-- ---- the lanes ----------------------------------------------------------------------------------------------------

create table if not exists orbit_private.worker_lanes (
  lane text primary key check (lane ~ '^[a-z][a-z_]{0,23}$' and lane <> 'all'),
  -- in the order a run reads them
  queues text[] not null check (cardinality(queues) > 0),
  -- runs of this lane at once; 0 parks the lane (its queues then wait for a call without a lane)
  slots int not null default 1 check (slots between 0 and 4),
  pos int not null default 0,
  -- when a queued job last called this lane
  woken_at timestamptz not null default '-infinity'
);
alter table orbit_private.worker_lanes enable row level security;
revoke all on table orbit_private.worker_lanes from public, anon, authenticated;
grant all on table orbit_private.worker_lanes to service_role;

insert into orbit_private.worker_lanes (lane, queues, slots, pos) values
  -- something a student is waiting on: a send, a reply being read, a step whose time has come
  ('fast', array['orbit_send', 'orbit_classify', 'orbit_cadence'], 1, 1),
  -- everyday syncing
  ('sync', array['orbit_sync'], 1, 2),
  -- a mailbox's first import
  ('import', array['orbit_import'], 1, 3),
  -- scoring: one heavy job a run, so its runs follow each other back to back
  ('score', array['orbit_score'], 1, 4),
  -- research, logos, photos: long jobs that wait on providers
  ('enrich', array['orbit_enrich'], 1, 5)
on conflict (lane) do nothing;

alter table orbit_private.worker_ticks add column if not exists lane text not null default 'all';

-- ---- what is waiting, for some queues -------------------------------------------------------------------------------

create or replace function orbit.queue_waiting(p_queues text[])
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  q text;
  found_one boolean;
begin
  foreach q in array p_queues loop
    if q = any (orbit.queue_names()) then
      execute format('select exists (select 1 from pgmq.%I where vt <= now())', 'q_' || q) into found_one;
      if found_one then
        return true;
      end if;
    end if;
  end loop;
  return false;
end
$$;

create or replace function orbit.queue_next_sec(p_within int, p_queues text[])
returns real
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  q text;
  at timestamptz;
  soonest timestamptz;
begin
  foreach q in array p_queues loop
    if q = any (orbit.queue_names()) then
      execute format('select min(vt) from pgmq.%I', 'q_' || q) into at;
      soonest := least(soonest, at);
    end if;
  end loop;
  if soonest is null or soonest > clock_timestamp() + make_interval(secs => p_within) then
    return null;
  end if;
  return greatest(0, extract(epoch from soonest - clock_timestamp()))::real;
end
$$;

-- ---- runs at once, per lane -----------------------------------------------------------------------------------------

-- A run of p_lane starts when fewer than p_max of that lane are at work. 'all' is a call without a lane (the
-- heartbeat, or the calls of before): it counts every run, as it always did.
create or replace function orbit.worker_tick_start(p_max int, p_lane text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v bigint;
  l text := coalesce(nullif(p_lane, ''), 'all');
begin
  perform pg_advisory_xact_lock(hashtextextended('orbit.worker_ticks', 0));
  -- a tick works for 110 seconds at most; one older than this died with its instance
  delete from orbit_private.worker_ticks where started_at < clock_timestamp() - interval '150 seconds';
  if (select count(*) from orbit_private.worker_ticks t where l = 'all' or t.lane = l) >= p_max then
    return null;
  end if;
  -- never more than twelve runs in all, whatever the lanes say
  if (select count(*) from orbit_private.worker_ticks) >= 12 then
    return null;
  end if;
  insert into orbit_private.worker_ticks (lane) values (l) returning id into v;
  return v;
end
$$;

create or replace function orbit.worker_tick_start(p_max int)
returns bigint
language sql
security definer
set search_path = ''
as $$ select orbit.worker_tick_start(p_max, 'all') $$;

-- ---- calling the worker for a lane -----------------------------------------------------------------------------------

create or replace function orbit.call_worker(p_reason text, p_lane text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  base text;
  secret text;
  l orbit_private.worker_lanes%rowtype;
  body jsonb := jsonb_build_object('tick', now(), 'reason', p_reason);
begin
  if p_lane is not null then
    select * into l from orbit_private.worker_lanes w where w.lane = p_lane;
    if not found or l.slots < 1 then
      return null;
    end if;
    body := body || jsonb_build_object('lane', l.lane, 'queues', to_jsonb(l.queues), 'slots', l.slots);
  end if;
  select decrypted_secret into base from vault.decrypted_secrets where name = 'orbit_functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'orbit_cron_secret';
  if coalesce(base, '') = '' or coalesce(secret, '') = '' then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/orbit-worker',
    body := body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-orbit-cron', secret),
    timeout_milliseconds := 5000
  );
end
$$;

create or replace function orbit.call_worker(p_reason text)
returns bigint
language sql
security definer
set search_path = ''
as $$ select orbit.call_worker(p_reason, null) $$;

-- The minute's call: one for each lane with a job due. A queue no lane holds (or a parked lane's) gets a call without
-- a lane, which reads every queue; so does the half-hourly heartbeat. Returns the last request made.
create or replace function orbit.cron_call_worker()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  id bigint;
  got bigint;
  loose text[];
begin
  for r in select w.lane, w.queues from orbit_private.worker_lanes w where w.slots > 0 order by w.pos, w.lane loop
    if orbit.queue_waiting(r.queues) then
      got := orbit.call_worker('queue', r.lane);
      id := coalesce(got, id);
    end if;
  end loop;
  select array_agg(q) into loose
    from unnest(orbit.queue_names()) q
   where not exists (select 1 from orbit_private.worker_lanes w where w.slots > 0 and q = any (w.queues));
  if loose is not null and orbit.queue_waiting(loose) then
    got := orbit.call_worker('queue', null);
    id := coalesce(got, id);
  elsif id is null and extract(minute from now())::int % 30 = 0 then
    id := orbit.call_worker('heartbeat', null);
  end if;
  return id;
end
$$;

-- A queued job calls its own lane: at most once every two seconds a lane, and not while the lane's runs are all at
-- work (each looks again before it stops). Never waits for another transaction and never fails the write it rides on.
create or replace function orbit.wake_worker(p_queue text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  l orbit_private.worker_lanes%rowtype;
  mark text;
begin
  select * into l from orbit_private.worker_lanes w
   where p_queue = any (w.queues) and w.slots > 0
   order by w.pos, w.lane limit 1
   for update skip locked;
  if not found then
    -- no lane holds this queue (or its row is locked by another wake, which is calling it): the call of before
    if exists (select 1 from orbit_private.worker_lanes w where p_queue = any (w.queues) and w.slots > 0) then
      return false;
    end if;
    return orbit.wake_worker();
  end if;
  mark := 'orbit.woken_' || l.lane;
  if coalesce(current_setting(mark, true), '') = txid_current()::text then
    return false;
  end if;
  if l.woken_at >= clock_timestamp() - interval '2 seconds' then
    return false;
  end if;
  if (select count(*) from orbit_private.worker_ticks t
       where t.lane = l.lane and t.started_at > clock_timestamp() - interval '150 seconds') >= l.slots then
    return false;
  end if;
  update orbit_private.worker_lanes set woken_at = clock_timestamp() where lane = l.lane;
  perform orbit.call_worker('enqueue', l.lane);
  perform set_config(mark, txid_current()::text, true);
  return true;
exception when others then
  return false;
end
$$;

-- A run that ends with work still due in its lane calls the next one (orbit-worker/worker.ts asks after a run that did
-- something). The lane's slots still decide whether it starts.
create or replace function orbit.worker_chain(p_lane text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  qs text[];
begin
  select w.queues into qs from orbit_private.worker_lanes w where w.lane = p_lane and w.slots > 0;
  if qs is null or not orbit.queue_waiting(qs) then
    return null;
  end if;
  return orbit.call_worker('chain', p_lane);
exception when others then
  return null;
end
$$;

revoke all on function orbit.queue_waiting(text[]), orbit.queue_next_sec(int, text[]),
  orbit.worker_tick_start(int, text), orbit.worker_tick_start(int), orbit.call_worker(text, text),
  orbit.call_worker(text), orbit.cron_call_worker(), orbit.wake_worker(text), orbit.worker_chain(text)
  from public, anon, authenticated;
grant execute on function orbit.queue_waiting(text[]), orbit.queue_next_sec(int, text[]),
  orbit.worker_tick_start(int, text), orbit.worker_tick_start(int), orbit.wake_worker(text),
  orbit.worker_chain(text) to service_role;

-- as 20270116_orbit_speed_worker_wake.sql, and the call goes to the lane of the queue
create or replace function orbit.enqueue(queue text, msg jsonb, delay int default 0)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  k text := msg->>'dedupeKey';
  dup boolean;
  id bigint;
begin
  if not (queue = any (orbit.queue_names())) then
    raise exception 'orbit.enqueue: unknown queue %', queue;
  end if;
  if msg is null or jsonb_typeof(msg) <> 'object' or coalesce(msg->>'kind', '') = '' then
    raise exception 'orbit.enqueue: a message needs a kind';
  end if;
  if k is not null then
    perform pg_advisory_xact_lock(hashtextextended('orbit.enqueue:' || k, 0));
    if exists (
      select 1 from orbit.job_runs
      where dedupe_key = k and status = 'ok' and finished_at > now() - interval '24 hours'
    ) then
      return null;
    end if;
    execute format('select exists (select 1 from pgmq.%I where message->>''dedupeKey'' = $1)', 'q_' || queue)
      into dup using k;
    if dup then
      return null;
    end if;
  end if;
  select s into id from pgmq.send(queue, msg, greatest(coalesce(delay, 0), 0)) as s;
  if greatest(coalesce(delay, 0), 0) <= 30 then
    perform orbit.wake_worker(queue);
  end if;
  return id;
end
$$;
