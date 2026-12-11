-- Audit C1: the roles tick runs only when someone uses roles.
--
-- orbit-roles queued roles.tick every 10 minutes for everyone, with no check: about 62% of all background worker
-- time and at least 47% of recorded database time, for a feature that is not launched (feature_launch roles
-- offered = false) and so is shown only to the owner (_shared/features.ts, featuresShownTo).
--
-- Now the tick is queued only:
--   * every 10 minutes (as before) once the owner has launched roles to everyone (feature_launch 'roles' offered);
--   * every 30 minutes while it is not launched, and only if someone searched roles in the last 14 days (the same
--     window as the nightly top-up, TOPUP_ACTIVE_MS in _shared/roles/tick.ts). Opening the Roles tab on a new day
--     writes a role_searches row (roles/search.ts startSearch), so the owner using roles keeps it running;
--   * never otherwise: no job, no worker wake-up, no board reads.
-- Returns the queued message id, or null when nothing was queued. `p_now` is for tests; the cron passes nothing.
-- The old no-argument function is dropped first, or `select orbit.enqueue_roles_tick()` would match two functions.
drop function if exists orbit.enqueue_roles_tick();
create or replace function orbit.enqueue_roles_tick(p_now timestamptz default now())
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  launched boolean;
begin
  select coalesce(bool_or(offered), false) into launched
    from orbit_private.feature_launch where feature = 'roles';
  if not launched then
    -- owner-only: on the ticks at :00 and :30 (cron fires at */10), and only while someone uses it
    if extract(minute from p_now)::int % 30 >= 10 then
      return null;
    end if;
    if not exists (
      select 1 from orbit.role_searches s
        join orbit.users u on u.id = s.user_id and u.deleted_at is null
       where s.created_at > p_now - interval '14 days'
    ) then
      return null;
    end if;
  end if;
  return orbit.enqueue('orbit_score', jsonb_build_object(
    'kind', 'roles.tick', 'payload', '{}'::jsonb,
    'dedupeKey', 'roles.tick:' || to_char(date_trunc('minute', p_now at time zone 'utc'), 'YYYY-MM-DD"T"HH24:MI')));
end
$$;
revoke all on function orbit.enqueue_roles_tick(timestamptz) from public, anon, authenticated;
