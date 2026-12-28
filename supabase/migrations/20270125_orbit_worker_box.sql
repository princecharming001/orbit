-- Plan 51, the always-on worker ("the box"). An Edge Function worker has 2 seconds of CPU in all, shared by every
-- call it is serving, so a lane is safe with one run at a time and no more (plan 50 §11). At 1,000 students the
-- background work is about 8 runs busy around the clock. The box is the same worker code (orbit-worker/box.ts) as a
-- process that stays up: no CPU allowance, many jobs side by side, and scoring on a thread of its own.
--
-- The box says it is alive every 15 seconds (orbit.worker_box_beat). While one is, a lane with box_slots > 0 is the
-- box's: the minute's call, a queued job's call and a run's hand-over all skip the Edge worker for it. When no box
-- has been heard for a minute the calls go out again, so the Edge worker is the fallback with nothing to switch.
-- A box that holds fewer settings than the Edge worker (a secret missing or mistyped) is told so and runs nothing.
--
-- Everything here is additive, and nothing changes until a box runs: with no box heard, every function below
-- behaves as in 20270123. Going back while a box runs is one statement:
--   update orbit_private.worker_lanes set box_slots = 0;

alter table orbit_private.worker_lanes
  -- jobs of this lane a box runs side by side; 0 leaves the lane to the Edge worker
  add column if not exists box_slots int not null default 0 check (box_slots between 0 and 16),
  -- the lane's work is JavaScript CPU: each of its slots is a thread of its own in the box
  add column if not exists box_thread boolean not null default false;

-- sized for 1,000 students from the week to 2026-12-24 (minutes of work a student a day: sync 5.1, enrich 4.8,
-- score 1.6, fast 0.2): the runs busy on average, and about as many again for the busy hours
update orbit_private.worker_lanes set box_slots = 2 where lane = 'fast';
update orbit_private.worker_lanes set box_slots = 6 where lane = 'sync';
update orbit_private.worker_lanes set box_slots = 3 where lane = 'import';
update orbit_private.worker_lanes set box_slots = 2, box_thread = true where lane = 'score';
update orbit_private.worker_lanes set box_slots = 5 where lane = 'enrich';
-- only there when 20270225_orbit_linkedin_extension.sql was applied first
update orbit_private.worker_lanes set box_slots = 1 where lane = 'extension';

-- One row a box, and the row 'edge': the names of the settings the Edge worker holds, each with the first 8 hex
-- digits of sha256(name:value). Never a value. A box is checked against it before it may run anything.
create table if not exists orbit_private.worker_boxes (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
  started_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  build text,
  settings jsonb not null default '{}'::jsonb,
  -- jobs at work when it last said so
  running int not null default 0,
  -- the settings it lacks or holds differently, when it last asked
  missing text[] not null default '{}'
);
alter table orbit_private.worker_boxes enable row level security;
revoke all on table orbit_private.worker_boxes from public, anon, authenticated;
grant all on table orbit_private.worker_boxes to service_role;

-- a box was heard in the last minute and holds every setting the Edge worker does
create or replace function orbit.worker_box_alive()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from orbit_private.worker_boxes b
     where b.id <> 'edge' and b.seen_at > clock_timestamp() - interval '60 seconds'
       and cardinality(b.missing) = 0)
$$;

-- The Edge worker's settings, written when an isolate starts and they differ from the row (or the row is an hour old).
create or replace function orbit.worker_edge_settings(p_settings jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into orbit_private.worker_boxes as b (id, settings) values ('edge', coalesce(p_settings, '{}'::jsonb))
  on conflict (id) do update set settings = excluded.settings, seen_at = now()
   where b.settings is distinct from excluded.settings or b.seen_at < now() - interval '1 hour'
$$;

-- A box says it is alive, and is told what to run: {"ok", "missing", "lanes": [{"lane","queues","slots","thread"}]}.
-- `missing` names the settings the Edge worker holds that this box lacks or holds with another value. The address of
-- the database and the keys Supabase gives its own functions (SUPABASE_*) are compared by presence only, since a box
-- reaches the database by another address; the scheduler's secret is the Edge worker's alone.
create or replace function orbit.worker_box_beat(p_id text, p_build text, p_settings jsonb, p_running int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  edge jsonb;
  lack text[];
  lanes jsonb;
begin
  if p_id is null or p_id = 'edge' or p_id !~ '^[a-z0-9][a-z0-9_.-]{0,63}$' then
    return jsonb_build_object('ok', false, 'missing', '[]'::jsonb, 'lanes', '[]'::jsonb);
  end if;
  select b.settings into edge from orbit_private.worker_boxes b where b.id = 'edge';
  select coalesce(array_agg(e.key order by e.key), '{}') into lack
    from jsonb_each_text(coalesce(edge, '{}'::jsonb)) e
   where e.key <> 'ORBIT_CRON_SECRET'
     and (not (coalesce(p_settings, '{}'::jsonb) ? e.key)
          or (e.key not like 'SUPABASE\_%' and p_settings ->> e.key <> e.value));
  -- the Edge worker has not said what it holds yet (it is older than this migration): nothing to compare, so no box
  if edge is null then
    lack := array['(the Edge worker has not reported its settings: deploy orbit-worker first)'];
  end if;
  insert into orbit_private.worker_boxes as b (id, build, settings, running, missing)
  values (p_id, p_build, coalesce(p_settings, '{}'::jsonb), greatest(0, coalesce(p_running, 0)), lack)
  on conflict (id) do update
     set seen_at = now(), build = excluded.build, settings = excluded.settings, running = excluded.running,
         missing = excluded.missing;
  delete from orbit_private.worker_boxes b where b.id <> 'edge' and b.seen_at < now() - interval '1 day';
  select coalesce(jsonb_agg(jsonb_build_object(
           'lane', w.lane, 'queues', to_jsonb(w.queues), 'slots', w.box_slots, 'thread', w.box_thread)
           order by w.pos, w.lane), '[]'::jsonb)
    into lanes
    from orbit_private.worker_lanes w where w.box_slots > 0;
  return jsonb_build_object('ok', cardinality(lack) = 0, 'missing', to_jsonb(lack),
    'lanes', case when cardinality(lack) = 0 then lanes else '[]'::jsonb end);
end
$$;

-- a box that is stopping: its lanes go back to the Edge worker now, not a minute from now
create or replace function orbit.worker_box_bye(p_id text)
returns void
language sql
security definer
set search_path = ''
as $$ delete from orbit_private.worker_boxes b where b.id = p_id and b.id <> 'edge' $$;

-- as 20270123, and a lane a box runs is not called while a box is alive. `late` is the one call that still goes out:
-- the lane's work has been due ten minutes, so whatever the box is doing, the Edge worker gives it a run as well.
create or replace function orbit.call_worker(p_reason text, p_lane text, p_fn text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  base text;
  secret text;
  l orbit_private.worker_lanes%rowtype;
  fn text := 'orbit-worker';
  body jsonb := jsonb_build_object('tick', now(), 'reason', p_reason);
begin
  if p_lane is not null then
    select * into l from orbit_private.worker_lanes w where w.lane = p_lane;
    if not found or l.slots < 1 then
      return null;
    end if;
    if l.box_slots > 0 and p_reason is distinct from 'late' and orbit.worker_box_alive() then
      return null;
    end if;
    body := body || jsonb_build_object('lane', l.lane, 'queues', to_jsonb(l.queues), 'slots', l.slots);
    fn := l.fn;
  end if;
  if p_fn is not null then
    if p_fn !~ '^orbit-worker(-[a-z]{1,16})?$' then
      return null;
    end if;
    fn := p_fn;
  end if;
  select decrypted_secret into base from vault.decrypted_secrets where name = 'orbit_functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'orbit_cron_secret';
  if coalesce(base, '') = '' or coalesce(secret, '') = '' then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/' || fn,
    body := body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-orbit-cron', secret),
    timeout_milliseconds := 5000
  );
end
$$;

-- as 20270123, and a lane the box runs whose work has been due ten minutes is called on its own function too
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
  boxed boolean := orbit.worker_box_alive();
begin
  for r in
    select w.lane, w.queues, w.fn, w.box_slots from orbit_private.worker_lanes w where w.slots > 0 order by w.pos, w.lane
  loop
    if orbit.queue_waiting(r.queues) then
      got := orbit.call_worker('queue', r.lane);
      id := coalesce(got, id);
      if (r.fn <> 'orbit-worker' or (boxed and r.box_slots > 0)) and orbit.queue_due_sec(r.queues) > 600 then
        if boxed and r.box_slots > 0 then
          got := orbit.call_worker('late', r.lane, r.fn);
          id := coalesce(got, id);
        end if;
        if r.fn <> 'orbit-worker' then
          perform orbit.call_worker('late', r.lane, 'orbit-worker');
        end if;
      end if;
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

revoke all on function orbit.worker_box_alive(), orbit.worker_edge_settings(jsonb),
  orbit.worker_box_beat(text, text, jsonb, int), orbit.worker_box_bye(text),
  orbit.call_worker(text, text, text), orbit.cron_call_worker() from public, anon, authenticated;
grant execute on function orbit.worker_box_alive(), orbit.worker_edge_settings(jsonb),
  orbit.worker_box_beat(text, text, jsonb, int), orbit.worker_box_bye(text) to service_role;
