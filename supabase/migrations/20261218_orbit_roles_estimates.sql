-- Plan 47, Roles: a number for every listed role, and places matched by metro. Additive only.
--
-- jobs.features       what the estimate reads from a listing (core `JobFeatures`): the skills its title, team and text
--                     name, its commonest words that say something about the work, how long it is, the degree and
--                     fields it asks for. Small (under a kilobyte), so a list of thousands is estimated with no
--                     posting text read again and no model call.
-- jobs.place_keys     the role's places as keys from the place index: 'm:sf_bay' (the metro), 'r:california' (the
--                     region), 'c:US' (the country). "SF", "San Francisco, CA" and "San Jose" share 'm:sf_bay', so a
--                     student who wants San Francisco finds all three.
-- jobs.features_hash  what the two were read from (the text's hash and the places): the nightly worker fills rows
--                     where it is null or stale, a few hundred a tick (_shared/roles/features.ts).
alter table orbit_private.jobs add column if not exists features jsonb;
alter table orbit_private.jobs add column if not exists place_keys text[] not null default '{}';
alter table orbit_private.jobs add column if not exists features_hash text;

create index if not exists jobs_place_keys_idx on orbit_private.jobs using gin (place_keys)
  where closed_at is null and dupe_of is null;

-- role_stats: small tables of numbers about the open roles, kept by the worker. 'idf' is how many open roles name
-- each of the commonest words ({"n": roles, "df": {word: roles naming it}}), read by the estimate's word closeness.
create table if not exists orbit_private.role_stats (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

do $$
begin
  execute 'alter table orbit_private.role_stats enable row level security';
  execute 'revoke all on orbit_private.role_stats from public, anon, authenticated';
end
$$;
