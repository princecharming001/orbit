-- Shelve the Roles tab's background job search (owner's call, 2026-12-11): Roles is not offered to users now.
--
-- The orbit-roles cron job stays defined but paused, so no roles.tick or roles.topup is queued for anyone, the owner
-- included. Opening the Roles tab still works for the owner (it is hidden from everyone else, feature_launch 'roles'
-- off), but nothing runs behind it.
--
-- To bring it back: select cron.alter_job(jobid, active := true) from cron.job where jobname = 'orbit-roles';
do $$
declare
  j bigint;
begin
  select jobid into j from cron.job where jobname = 'orbit-roles';
  if j is not null then
    perform cron.alter_job(j, active := false);
  end if;
end
$$;
