-- The speed plan, the worker wakes when there is work. A job queued by a press waited for the next minute's tick: 30
-- seconds on average, up to 60, before anything started. Now queuing a job that is due within half a minute also calls
-- the worker, once the transaction commits (pg_net sends after commit), and at most once every two seconds: a worker that
-- finds nothing left looks again a moment later (orbit-worker/worker.ts), so a job queued just after a call is not left
-- for the minute tick either. The minute tick stays as the safety net.
--
-- The tick itself no longer counts six queues to learn whether one of them holds a message.

create or replace function orbit.queue_waiting()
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
  foreach q in array orbit.queue_names() loop
    execute format('select exists (select 1 from pgmq.%I where vt <= now())', 'q_' || q) into found_one;
    if found_one then
      return true;
    end if;
  end loop;
  return false;
end
$$;

-- Seconds until the next message is due (0 when one is), or null when none is within p_within seconds. A worker about to
-- stop asks this, so an email in its 10-second undo window goes out on time, not at the next minute.
create or replace function orbit.queue_next_sec(p_within int)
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
  foreach q in array orbit.queue_names() loop
    execute format('select min(vt) from pgmq.%I', 'q_' || q) into at;
    soonest := least(soonest, at);
  end loop;
  if soonest is null or soonest > clock_timestamp() + make_interval(secs => p_within) then
    return null;
  end if;
  return greatest(0, extract(epoch from soonest - clock_timestamp()))::real;
end
$$;

-- one row: when the worker was last called by a queued job
create table if not exists orbit_private.worker_wakes (
  one boolean primary key default true check (one),
  at timestamptz not null default '-infinity'
);
insert into orbit_private.worker_wakes (one) values (true) on conflict do nothing;
alter table orbit_private.worker_wakes enable row level security;
revoke all on table orbit_private.worker_wakes from public, anon, authenticated;
grant all on table orbit_private.worker_wakes to service_role;

-- The ticks running now. Jobs used to run strictly one after another, so a 100-second research job held up another
-- student's email; now a few ticks run side by side, and never more than Orbit's share of the database's connections
-- allows (orbit-worker/worker.ts says how many).
create table if not exists orbit_private.worker_ticks (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default clock_timestamp()
);
alter table orbit_private.worker_ticks enable row level security;
revoke all on table orbit_private.worker_ticks from public, anon, authenticated;
grant all on table orbit_private.worker_ticks to service_role;

create or replace function orbit.worker_tick_start(p_max int)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('orbit.worker_ticks', 0));
  -- a tick works for 110 seconds at most; one older than this died with its instance
  delete from orbit_private.worker_ticks where started_at < clock_timestamp() - interval '150 seconds';
  if (select count(*) from orbit_private.worker_ticks) >= p_max then
    return null;
  end if;
  insert into orbit_private.worker_ticks default values returning id into v;
  return v;
end
$$;

create or replace function orbit.worker_tick_end(p_id bigint)
returns void
language sql
security definer
set search_path = ''
as $$ delete from orbit_private.worker_ticks where id = p_id $$;

create or replace function orbit.call_worker(p_reason text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  base text;
  secret text;
begin
  select decrypted_secret into base from vault.decrypted_secrets where name = 'orbit_functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'orbit_cron_secret';
  if coalesce(base, '') = '' or coalesce(secret, '') = '' then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/orbit-worker',
    body := jsonb_build_object('tick', now(), 'reason', p_reason),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-orbit-cron', secret),
    timeout_milliseconds := 5000
  );
end
$$;

create or replace function orbit.cron_call_worker()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  waiting boolean := orbit.queue_waiting();
begin
  if not waiting and extract(minute from now())::int % 30 <> 0 then
    return null;
  end if;
  return orbit.call_worker(case when waiting then 'queue' else 'heartbeat' end);
end
$$;

-- Never waits for another transaction and never fails the write it rides on.
create or replace function orbit.wake_worker()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  due boolean;
begin
  if coalesce(current_setting('orbit.worker_woken', true), '') = txid_current()::text then
    return false;
  end if;
  if (select count(*) from orbit_private.worker_ticks t where t.started_at > clock_timestamp() - interval '150 seconds') >= 2 then
    return false;
  end if;
  select w.at < clock_timestamp() - interval '2 seconds' into due
    from orbit_private.worker_wakes w for update skip locked;
  if not coalesce(due, false) then
    return false;
  end if;
  update orbit_private.worker_wakes set at = clock_timestamp();
  perform orbit.call_worker('enqueue');
  perform set_config('orbit.worker_woken', txid_current()::text, true);
  return true;
exception when others then
  return false;
end
$$;

revoke all on function orbit.queue_waiting(), orbit.queue_next_sec(int), orbit.worker_tick_start(int),
  orbit.worker_tick_end(bigint), orbit.call_worker(text), orbit.cron_call_worker(), orbit.wake_worker()
  from public, anon, authenticated;
grant execute on function orbit.queue_waiting(), orbit.queue_next_sec(int), orbit.worker_tick_start(int),
  orbit.worker_tick_end(bigint), orbit.wake_worker() to service_role;

-- as before (20261014_orbit_core.sql), and a job due within 30 seconds calls the worker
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
    perform orbit.wake_worker();
  end if;
  return id;
end
$$;
