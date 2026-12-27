-- Orbit inside other assistants (apps/mcp): what the connector keeps.
--
--   orbit.connected_apps             each app a student connected, listed in Settings with a Disconnect button
--   orbit_private.connect_oauth      the sign-in library's own records (clients, codes, tokens). Ids are kept as
--                                    SHA-256 hashes, so nothing here can be used to sign in
--   orbit_private.connect_requests   one "Connect to Orbit" page: who asks, for what, and the student's answer
--   orbit_private.connect_sends      one Send box: the exact drafts it shows and the hash of its one-time code
--   orbit_private.connect_calls      one row per tool call: which, how long, how big, did it work. Never any text
--   orbit_private.connect_switches   off switches that need no deploy
--
-- To switch something off, for example every send:
--   update orbit_private.connect_switches set enabled = false where name = 'sending';
-- One tool, one app or one student has no row until it is switched off:
--   insert into orbit_private.connect_switches (name, enabled) values ('tool:search_linkedin', false);
create schema if not exists orbit_private;

-- ---- connected apps ------------------------------------------------------------------------------------------------

create table if not exists orbit.connected_apps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  grant_id text not null unique,
  client_id text not null,
  client_name text not null,
  host text not null default 'other' check (host in ('claude', 'chatgpt', 'other')),
  redirect_uri text not null,
  scopes text[] not null default '{}',
  connected_at timestamptz not null default now(),
  last_used_at timestamptz,
  disconnected_at timestamptz
);
create index if not exists connected_apps_user_idx on orbit.connected_apps (user_id, connected_at desc);
alter table orbit.connected_apps enable row level security;
revoke all on orbit.connected_apps from public, anon, authenticated;

-- ---- sign-in -------------------------------------------------------------------------------------------------------

create table if not exists orbit_private.connect_oauth (
  model text not null,
  id_hash text not null,
  user_id uuid references orbit.users(id) on delete cascade,
  grant_id text,
  uid text,
  payload jsonb not null,
  expires_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (model, id_hash)
);
create index if not exists connect_oauth_grant_idx on orbit_private.connect_oauth (grant_id) where grant_id is not null;
create index if not exists connect_oauth_uid_idx on orbit_private.connect_oauth (uid) where uid is not null;
create index if not exists connect_oauth_user_idx on orbit_private.connect_oauth (user_id) where user_id is not null;
create index if not exists connect_oauth_expires_idx on orbit_private.connect_oauth (expires_at);

create table if not exists orbit_private.connect_requests (
  uid text primary key,
  client_id text not null,
  client_name text not null,
  redirect_uri text not null,
  scopes text[] not null default '{}',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- the student's answer, given on Orbit's own page
  user_id uuid references orbit.users(id) on delete cascade,
  decision text check (decision in ('allowed', 'denied')),
  -- carries the answer back to the browser that asked: single use, two minutes
  ticket_hash text unique,
  ticket_expires_at timestamptz,
  ticket_used_at timestamptz
);
create index if not exists connect_requests_expires_idx on orbit_private.connect_requests (expires_at);

-- ---- sending -------------------------------------------------------------------------------------------------------

create table if not exists orbit_private.connect_sends (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  app_id uuid references orbit.connected_apps(id) on delete cascade,
  code_hash text not null unique,
  -- [{draftId, hash}]: the drafts in the box and the hash of the exact words each one showed
  items jsonb not null,
  send_at timestamptz,
  state text not null default 'open' check (state in ('open', 'sending', 'done', 'cancelled')),
  via text check (via in ('chat', 'page')),
  -- [{draftId, status, error}], filled in as each one goes
  results jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  approved_at timestamptz,
  -- the student pressed the separate button that goes past today's safe amount
  past_safe boolean not null default false,
  -- when the last message was dealt with: a batch whose server stopped is picked up again from here
  progress_at timestamptz,
  finished_at timestamptz
);
create index if not exists connect_sends_user_idx on orbit_private.connect_sends (user_id, created_at desc);

-- ---- the log and the switches --------------------------------------------------------------------------------------

create table if not exists orbit_private.connect_calls (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid references orbit.users(id) on delete cascade,
  app_id uuid references orbit.connected_apps(id) on delete set null,
  host text,
  tool text not null,
  ms int not null,
  result_bytes int not null default 0,
  ok boolean not null,
  error_code text
);
create index if not exists connect_calls_at_idx on orbit_private.connect_calls (at desc);
create index if not exists connect_calls_user_idx on orbit_private.connect_calls (user_id, at desc);

create table if not exists orbit_private.connect_switches (
  name text primary key check (
    name in ('all', 'sending', 'reading_email', 'linkedin') or name ~ '^(tool|app|user):.+$'
  ),
  enabled boolean not null default true,
  note text,
  updated_at timestamptz not null default now()
);
insert into orbit_private.connect_switches (name) values ('all'), ('sending'), ('reading_email'), ('linkedin')
on conflict (name) do nothing;

alter table orbit_private.connect_oauth enable row level security;
alter table orbit_private.connect_requests enable row level security;
alter table orbit_private.connect_sends enable row level security;
alter table orbit_private.connect_calls enable row level security;
alter table orbit_private.connect_switches enable row level security;
revoke all on orbit_private.connect_oauth, orbit_private.connect_requests, orbit_private.connect_sends,
  orbit_private.connect_calls, orbit_private.connect_switches from public, anon, authenticated;

-- ---- cleanup -------------------------------------------------------------------------------------------------------

-- Expired sign-in records go after a day, answered pages after a day, Send boxes and the call log after 30 days.
create or replace function orbit.clean_connect()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from orbit_private.connect_oauth where expires_at < now() - interval '1 day';
  -- apps register themselves before anyone signs in: the ones nobody is connected through go after a month
  delete from orbit_private.connect_oauth o
   where o.model = 'Client' and o.created_at < now() - interval '30 days'
     and not exists (select 1 from orbit.connected_apps a
                      where a.client_id = o.payload->>'client_id' and a.disconnected_at is null);
  delete from orbit_private.connect_requests where expires_at < now() - interval '1 day';
  delete from orbit_private.connect_sends where created_at < now() - interval '30 days';
  delete from orbit_private.connect_calls where at < now() - interval '30 days';
end
$$;
revoke all on function orbit.clean_connect() from public, anon, authenticated;
grant execute on function orbit.clean_connect() to service_role;

-- once a night (02:20 in California)
select cron.schedule('orbit-connect-clean', '20 10 * * *', $$select orbit.clean_connect()$$);
