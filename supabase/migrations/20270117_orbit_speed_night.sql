-- The speed plan, the heavy nightly work moves to the night. It ran from 07:10 to 10:23 UTC, which is 11 pm to 3 am in
-- California: the hours students are on Orbit. It now runs from 11:05 to 12:53 UTC, 3 to 5 am there (4 to 6 in summer),
-- in the same order.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('orbit-linkedin-park', '10 11 * * *'),
      ('orbit-nightly', '13 11 * * *'),
      ('orbit-company-facts-nightly', '29 11 * * *'),
      ('orbit-unipile-reconcile', '30 11 * * *'),
      ('orbit-friends-nightly', '43 11 * * *'),
      ('orbit-voice', '47 11 * * *'),
      ('orbit-cost-digest', '50 11 * * *'),
      ('orbit-research-cleanup', '17 12 * * *'),
      ('orbit-retention', '23 12 * * *'),
      ('orbit-search-reading', '41 12 * * *'),
      ('orbit-logos-users', '53 12 * * *'),
      ('orbit-logos-weekly', '5 11 * * 0')
    ) v(jobname, schedule)
  loop
    perform cron.alter_job(j.jobid, schedule := r.schedule) from cron.job j where j.jobname = r.jobname;
  end loop;
end
$$;
