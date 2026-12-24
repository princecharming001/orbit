-- Plan 50 D3, a lane in a function of its own. Calls to one Edge Function that overlap are served by one isolate,
-- whose CPU allowance is shared (20270122): that is why scoring ran back to back only while no other lane was at
-- work. At 100 students the other lanes are at work most of the day, so scoring would be back near one job a minute
-- against the 2.6 a minute it needs.
--
-- So a lane names the function it is called on. `orbit-worker-score` is the worker's own bundle deployed under a
-- second name (supabase/functions/orbit-worker-score), and the scoring lane is called there: its isolates hold
-- scoring only, so it runs back to back whatever the other lanes do. Deploy that function before this migration.
--
-- Going back is one statement, and no deploy:
--   update orbit_private.worker_lanes set fn = 'orbit-worker' where lane = 'score';
-- A lane whose own function does not answer is not left waiting: after ten minutes the minute's call goes to the
-- shared worker too (below), one run a minute, which is what the lane had before.

alter table orbit_private.worker_lanes
  add column if not exists fn text not null default 'orbit-worker' check (fn ~ '^orbit-worker(-[a-z]{1,16})?$');
update orbit_private.worker_lanes set fn = 'orbit-worker-score' where lane = 'score';

-- how long the oldest job due in these queues has been due, in seconds (0 when none is)
create or replace function orbit.queue_due_sec(p_queues text[])
returns real
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  q text;
  at timestamptz;
  oldest timestamptz;
begin
  foreach q in array p_queues loop
    if q = any (orbit.queue_names()) then
      execute format('select min(vt) from pgmq.%I where vt <= now()', 'q_' || q) into at;
      oldest := least(oldest, at);
    end if;
  end loop;
  return coalesce(extract(epoch from now() - oldest), 0)::real;
end
$$;

-- p_fn: the function to call instead of the lane's own (the shared worker, for a lane whose own does not answer)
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

create or replace function orbit.call_worker(p_reason text, p_lane text)
returns bigint
language sql
security definer
set search_path = ''
as $$ select orbit.call_worker(p_reason, p_lane, null) $$;

-- as 20270121, and a lane with a function of its own whose work has been due for ten minutes is called on the shared
-- worker as well: if its own function is at work the lane's slots turn that call away, and if it is not answering the
-- lane still gets a run a minute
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
  for r in select w.lane, w.queues, w.fn from orbit_private.worker_lanes w where w.slots > 0 order by w.pos, w.lane loop
    if orbit.queue_waiting(r.queues) then
      got := orbit.call_worker('queue', r.lane);
      id := coalesce(got, id);
      if r.fn <> 'orbit-worker' and orbit.queue_due_sec(r.queues) > 600 then
        perform orbit.call_worker('late', r.lane, 'orbit-worker');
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

-- as 20270122, and only the lanes called on the same function share its isolates: a lane alone in its function is
-- never held back. A call without a lane ('all') is always on the shared worker.
create or replace function orbit.worker_chain(p_lane text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  qs text[];
  heavy boolean;
  mine text;
begin
  select w.queues, w.cpu, w.fn into qs, heavy, mine
    from orbit_private.worker_lanes w where w.lane = p_lane and w.slots > 0;
  if qs is null or not orbit.queue_waiting(qs) then
    return null;
  end if;
  if heavy and exists (
    select 1 from orbit_private.worker_ticks t
      left join orbit_private.worker_lanes o on o.lane = t.lane
     where t.lane <> p_lane
       and coalesce(o.fn, 'orbit-worker') = mine
       and t.started_at > clock_timestamp() - interval '150 seconds'
  ) then
    return null;
  end if;
  return orbit.call_worker('chain', p_lane);
exception when others then
  return null;
end
$$;

revoke all on function orbit.queue_due_sec(text[]), orbit.call_worker(text, text, text), orbit.call_worker(text, text),
  orbit.cron_call_worker(), orbit.worker_chain(text) from public, anon, authenticated;
grant execute on function orbit.queue_due_sec(text[]), orbit.worker_chain(text) to service_role;
