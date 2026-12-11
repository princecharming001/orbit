-- Members only: someone signed in who has not paid (or used a code, or been grandfathered) gets nothing that costs
-- money or does work for them. orbit-api checks orbit.memberships over SQL; orbit-claude, orbit-connectors and
-- orbit-research reach the database over PostgREST, so they ask through this function (service role only). A row
-- counts while no refund or dispute took it back. The owner is a member without a row; the functions check that
-- themselves (_shared/membership.ts).
create or replace function public.orbit_is_member(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from orbit.memberships where user_id = p_user and revoked_at is null)
$$;
revoke all on function public.orbit_is_member(uuid) from public, anon, authenticated;
grant execute on function public.orbit_is_member(uuid) to service_role;
