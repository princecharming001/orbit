-- Warm-ups are gone from Orbit. Nothing starts one and nothing runs one, so the five-minute tick that looked for their
-- next step stops, and the chats that stood in "Warming up" stand in "To contact" again, where a connection request
-- that is out shows as sent (chats.data.connectionRequestedAt, untouched here).
--
-- Apply it once no run is under way (select count(*) from orbit.warmups where status = 'running'), together with the
-- deploy of orbit-api and orbit-worker. Nothing is dropped: orbit.warmups, warmup_steps and warmup_actions keep what
-- ran as history, and stage_events keeps what happened.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'orbit-warmup') then
    perform cron.unschedule('orbit-warmup');
  end if;
end
$$;

update orbit.chats set stage = 'identified' where stage = 'warming';
