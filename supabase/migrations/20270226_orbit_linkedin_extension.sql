-- Orbit's Chrome extension (orbit-api/routes/extension.ts): it reads the student's LinkedIn connections in their own
-- browser and shows who can introduce them, beside a profile.
--
--   orbit.extension_codes    the one-time code the web app hands the extension, traded once for a token within two
--                            minutes. A table of its own, never orbit.login_codes: a code made for the extension can
--                            never sign in to the web app, and a sign-in code can never become an extension token
--   orbit.extension_tokens   what the extension holds afterwards: only the token's hash is kept. It opens
--                            /extension/* and nothing else, and stops working when unused for 90 days
--   orbit.extension_people   the people an extension import made, so "remove what the extension brought" can tell them
--                            from the ones Unipile, a file or mail brought
--
-- integration_accounts.provider may be 'linkedin_extension': where an import stands (sync_state.linkedin, the same keys
-- a connected LinkedIn uses). Never 'linkedin', which everywhere means a LinkedIn that can send and read messages.
--
-- The posts wait in a queue and a lane of their own (orbit_extension): a big network is a hundred jobs, which would
-- hold up everyone's daily syncing in orbit_sync, and wait behind other students' first mailboxes in orbit_import.
--
-- Additive only: three new tables with RLS (service role only), one queue with its lane, and one more allowed value. The account export reads the
-- two tables that hold more than a hash, and deleting the account removes all three (every one has a user_id).

create table if not exists orbit.extension_codes (
  code_hash text primary key,
  user_id uuid not null references orbit.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
comment on table orbit.extension_codes is
  'One-time codes the Chrome extension signs in with, by hash. Service role only.';
create index if not exists extension_codes_user_idx on orbit.extension_codes (user_id);
create index if not exists extension_codes_expires_idx on orbit.extension_codes (expires_at);

create table if not exists orbit.extension_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  token_hash text not null unique,
  version text check (version is null or char_length(version) <= 40),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
comment on table orbit.extension_tokens is
  'The Chrome extension''s own tokens, by hash: they open /extension/* and nothing else. Service role only.';
create index if not exists extension_tokens_user_idx on orbit.extension_tokens (user_id, created_at desc);

create table if not exists orbit.extension_people (
  user_id uuid not null references orbit.users(id) on delete cascade,
  person_id uuid not null references orbit.people(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, person_id)
);
comment on table orbit.extension_people is
  'People an import through the Chrome extension made (removing the import reads it). Service role only.';
create index if not exists extension_people_person_idx on orbit.extension_people (person_id);

alter table orbit.extension_codes enable row level security;
alter table orbit.extension_tokens enable row level security;
alter table orbit.extension_people enable row level security;
revoke all on table orbit.extension_codes, orbit.extension_tokens, orbit.extension_people
  from public, anon, authenticated;
grant all on table orbit.extension_codes, orbit.extension_tokens, orbit.extension_people to service_role;

alter table orbit.integration_accounts drop constraint if exists integration_accounts_provider_check;
alter table orbit.integration_accounts add constraint integration_accounts_provider_check
  check (provider in ('google', 'linkedin', 'village', 'instagram', 'x', 'zoom', 'google_meet', 'linkedin_extension'));

-- ---- the queue and its lane (20270121_orbit_worker_lanes.sql) ----------------------------------------------------------

create or replace function orbit.queue_names()
returns text[]
language sql
immutable
security definer
set search_path = ''
as $$ select array['orbit_send','orbit_classify','orbit_sync','orbit_cadence','orbit_import','orbit_extension','orbit_score','orbit_enrich'] $$;

select pgmq.create('orbit_extension');
create index if not exists q_orbit_extension_user_idx on pgmq.q_orbit_extension ((message->>'userId'));
create index if not exists q_orbit_extension_dedupe_idx on pgmq.q_orbit_extension ((message->>'dedupeKey'));

-- Filing connections is JavaScript CPU, as a LinkedIn sync's is, so its runs do not chain while another lane shares the
-- worker's isolate.
insert into orbit_private.worker_lanes (lane, queues, slots, pos, cpu) values
  ('extension', array['orbit_extension'], 1, 6, true)
on conflict (lane) do nothing;

-- One at a time in the always-on worker too: two jobs of one student would wait for each other. A database without that
-- worker (20270125_orbit_worker_box.sql) has no such column, and that migration sets it when it comes.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'orbit_private' and table_name = 'worker_lanes' and column_name = 'box_slots') then
    update orbit_private.worker_lanes set box_slots = 1 where lane = 'extension';
  end if;
end $$;
