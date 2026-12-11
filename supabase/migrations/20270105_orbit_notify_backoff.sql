-- Audit S4 / C9: the "Orbit is ready" sweep backs off a student whose import is not moving.
--
-- orbit-notify-ready runs every 2 minutes and, while anyone who signed up in the last 7 days has not been told, calls
-- /notify/sweep, which works out readiness (three counts over the student's people, messages and ties) for each of
-- them. A student whose import had stopped (one Gmail import dead-lettered on 2026-12-08) was looked at 720 times a
-- day for a week with nothing new to find.
--
-- Now each look leaves a mark on the student's row: what readiness looked like (check_key: the state, each step's
-- state, Gmail's phase and count, whether jobs are queued), since when it has looked like that (check_since), and
-- when to look again (next_check_at). orbit-notify (sweepOne) sets next_check_at to now when anything moved, and
-- otherwise to now + the time it has stood still, between 2 minutes and 1 hour. So a running import is still looked at
-- every 2 minutes and "Orbit is ready" goes out as before, while one that stopped is looked at about once an hour.
-- A failed send (the student is ready but the email failed) backs off the same way instead of retrying every sweep.
--
-- The cron below makes no call at all while nobody is due.

alter table orbit.user_notify add column if not exists check_key text;
alter table orbit.user_notify add column if not exists check_since timestamptz;
alter table orbit.user_notify add column if not exists next_check_at timestamptz;

create or replace function orbit.cron_call_notify()
returns bigint
language plpgsql
security definer
set search_path to ''
as $$
declare
  base text;
  secret text;
  waiting boolean;
begin
  select exists (
    select 1 from orbit.users u
     where u.deleted_at is null and u.created_at > now() - interval '7 days'
       and not exists (select 1 from orbit.user_notify n
                        where n.user_id = u.id and (n.notified_at is not null or n.next_check_at > now()))
       and exists (select 1 from orbit.integration_accounts a
                    where a.user_id = u.id and a.status in ('active', 'needs_reauth', 'error')
                      and a.provider in ('google', 'linkedin'))
  ) into waiting;
  if not waiting then
    return null;
  end if;
  select decrypted_secret into base from vault.decrypted_secrets where name = 'orbit_functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'orbit_cron_secret';
  if coalesce(base, '') = '' or coalesce(secret, '') = '' then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/orbit-notify/notify/sweep',
    body := jsonb_build_object('tick', now()),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-orbit-cron', secret),
    timeout_milliseconds := 10000
  );
end
$$;
revoke all on function orbit.cron_call_notify() from public, anon, authenticated;
