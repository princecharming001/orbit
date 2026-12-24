-- Plan 50, the lanes' CPU guard. Calls to the worker that overlap are served by one isolate, and an isolate's CPU
-- allowance is shared by everything in it. On the lanes' first night (2026-12-24 07:12 UTC) the scoring lane ran 84
-- heavy jobs back to back, the isolate they shared with a mail import ran out of CPU, and the import's job died with it.
--
-- So a lane whose work is CPU (scoring, the LinkedIn sync) starts its next run at once only while no other lane is at
-- work. Otherwise it waits for the minute's call, one run a minute, which is what it had before the lanes: a long job
-- is never less safe than it was. A lane that waits on providers (imports, research, sends) is not held back.

alter table orbit_private.worker_lanes add column if not exists cpu boolean not null default false;
update orbit_private.worker_lanes set cpu = true where lane in ('score', 'sync');

create or replace function orbit.worker_chain(p_lane text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  qs text[];
  heavy boolean;
begin
  select w.queues, w.cpu into qs, heavy from orbit_private.worker_lanes w where w.lane = p_lane and w.slots > 0;
  if qs is null or not orbit.queue_waiting(qs) then
    return null;
  end if;
  if heavy and exists (
    select 1 from orbit_private.worker_ticks t
     where t.lane <> p_lane and t.started_at > clock_timestamp() - interval '150 seconds'
  ) then
    return null;
  end if;
  return orbit.call_worker('chain', p_lane);
exception when others then
  return null;
end
$$;
