-- "Bring your friends": the one email that asks a student to invite people, sent after the first big win of their first
-- week (supabase/functions/orbit-notify/friendsEmail.ts says what a win is and when it goes).
--
-- user_notify keeps that it went and for which win, so it goes once ever. The cron calls orbit-notify hourly, and only
-- while someone in their first week has not been asked; the function sends nothing until FRIENDS_EMAIL is "on".
--
-- Additive only: two columns, one function, one cron entry.

alter table orbit.user_notify add column if not exists friends_asked_at timestamptz;
alter table orbit.user_notify add column if not exists friends_win text;
comment on column orbit.user_notify.friends_asked_at is
  'When "Bring your friends" went out (once ever); friends_win is the win it named: chat, intro or reply.';

create or replace function orbit.cron_call_friends_email()
returns bigint
language plpgsql
security definer
set search_path to ''
as $$
declare
  base text;
  secret text;
begin
  if not exists (
    select 1 from orbit.users u
     where u.deleted_at is null and u.created_at > now() - interval '7 days'
       and not exists (select 1 from orbit.user_notify n where n.user_id = u.id and n.friends_asked_at is not null)
  ) then
    return null;
  end if;
  select decrypted_secret into base from vault.decrypted_secrets where name = 'orbit_functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'orbit_cron_secret';
  if coalesce(base, '') = '' or coalesce(secret, '') = '' then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/orbit-notify/notify/friends',
    body := jsonb_build_object('tick', now()),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-orbit-cron', secret),
    timeout_milliseconds := 10000
  );
end
$$;
revoke all on function orbit.cron_call_friends_email() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'orbit-friends-email') then
    perform cron.unschedule('orbit-friends-email');
  end if;
  perform cron.schedule('orbit-friends-email', '27 * * * *', $cron$select orbit.cron_call_friends_email()$cron$);
end
$$;
