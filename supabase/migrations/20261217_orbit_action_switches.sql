-- Launch audit item 4: the owner's stop buttons for what Orbit does to the outside world, flipped from Settings,
-- Launch with no deploy. They are four more rows of orbit_private.provider_switches (20261111_orbit_cost_switches.sql),
-- read through the same public.orbit_providers_off(), so a row that is missing or enabled means on:
--   sends       any email, LinkedIn, Instagram or X message Orbit sends, by tap or on its own
--   auto_sends  what Orbit sends on its own (autopilot first messages, automatic replies, the trust ladder's kinds)
--   warmups     the automated LinkedIn warm-up steps (profile view, like, comment)
--   signups     new accounts (people who already have one still sign in)
-- All four start on, which is how Orbit behaves today. Additive only.
insert into orbit_private.provider_switches (provider) values
  ('sends'), ('auto_sends'), ('warmups'), ('signups')
on conflict (provider) do nothing;

-- Sets one switch and returns how it stood before (true when it had no row). Only the service role may call it; the
-- owner's route (PUT /admin/switches/:name) checks who is asking and writes the audit row.
create or replace function public.orbit_provider_switch_set(p_provider text, p_enabled boolean, p_note text default null)
returns boolean
language plpgsql
volatile
security definer
set search_path = orbit_private
as $$
declare
  was boolean;
begin
  if p_provider !~ '^[a-z][a-z_]{1,40}$' then
    raise exception 'orbit_provider_switch_set: % is not a switch name', p_provider;
  end if;
  select enabled into was from orbit_private.provider_switches where provider = p_provider for update;
  insert into orbit_private.provider_switches (provider, enabled, note, updated_at)
  values (p_provider, p_enabled, left(p_note, 200), now())
  on conflict (provider) do update set
    enabled = excluded.enabled, note = excluded.note, updated_at = excluded.updated_at;
  return coalesce(was, true);
end
$$;
revoke all on function public.orbit_provider_switch_set(text, boolean, text) from public, anon, authenticated;
grant execute on function public.orbit_provider_switch_set(text, boolean, text) to service_role;
