-- The emails Orbit writes to a student (supabase/functions/orbit-notify/letters): a first note, a streak, the week, a
-- new level and the rest. At most one a day, picked by the hour.
--
--   orbit.emails_sent   what went, when, and what it was about, so nothing is said twice; one row a day per student is
--                       the claim that keeps two runs from sending two
--   orbit.seen_hours    the hours a student had Orbit open (a session keeps only its last), which is how the run knows
--                       their usual hour and whether an email brought them back
--
-- The cron calls orbit-notify every hour; the function sends nothing until ORBIT_EMAILS is "on".
-- Additive only: two tables, one function, one cron entry.

create table if not exists orbit.emails_sent (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users (id) on delete cascade,
  day date not null,
  lane text not null check (lane in ('person', 'idea')),
  kind text not null,
  item_ids text[] not null default '{}',
  people uuid[] not null default '{}',
  at timestamptz not null default now(),
  unique (user_id, day)
);
alter table orbit.emails_sent enable row level security;
revoke all on orbit.emails_sent from public, anon, authenticated;

create table if not exists orbit.seen_hours (
  user_id uuid not null references orbit.users (id) on delete cascade,
  hour timestamptz not null,
  primary key (user_id, hour)
);
alter table orbit.seen_hours enable row level security;
revoke all on orbit.seen_hours from public, anon, authenticated;

create or replace function orbit.cron_call_emails()
returns bigint
language plpgsql
security definer
set search_path to ''
as $$
declare
  base text;
  secret text;
begin
  delete from orbit.seen_hours where hour < now() - interval '100 days';
  select decrypted_secret into base from vault.decrypted_secrets where name = 'orbit_functions_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'orbit_cron_secret';
  if coalesce(base, '') = '' or coalesce(secret, '') = '' then
    return null;
  end if;
  return net.http_post(
    url := rtrim(base, '/') || '/orbit-notify/notify/emails',
    body := jsonb_build_object('tick', now()),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-orbit-cron', secret),
    timeout_milliseconds := 120000
  );
end
$$;
revoke all on function orbit.cron_call_emails() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'orbit-emails') then
    perform cron.unschedule('orbit-emails');
  end if;
  perform cron.schedule('orbit-emails', '8 * * * *', $cron$select orbit.cron_call_emails()$cron$);
end
$$;
