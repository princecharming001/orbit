-- Comments (plan 46) is switched off for good (functions/_shared/features.ts, `isRetired`): its routes answer
-- not_offered and its jobs do nothing, so the 15-minute timer has nothing left to queue. Unscheduled here, so the
-- worker is no longer woken for it. orbit.enqueue_comments_tick() and the comment tables stay as they are; scheduling
-- 'orbit-comments' again (20261230_orbit_comments.sql) and taking the name off the retired list brings it back.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'orbit-comments') then
    perform cron.unschedule('orbit-comments');
  end if;
end
$$;
