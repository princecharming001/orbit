-- Plan 48, Roles: a posting read by rule, and a company's roles found on demand. Additive only.
--
-- jobs.sections       the posting's own lists read from its text by rule (core `postingSections`): what it asks for,
--                     what is nice to have, what the person will do, its first paragraph. Read once per text and
--                     shared by every student, so the open role shows the posting's words and each student is matched
--                     against them in code, with no model call per student. A job read before this has none until
--                     its text is next read or the role is opened (parsed then, and kept).
-- jobs.sections_hash  the text's hash the sections were read from: a new text is read again.
alter table orbit_private.jobs add column if not exists sections jsonb;
alter table orbit_private.jobs add column if not exists sections_hash text;

-- role_company_fetches: a company a student searched for by name whose roles were looked for on demand (its board
-- probed by name on the public job-board APIs, or for a company with its own careers site, a web search of that
-- site). One row a company, shared by every student: it is not looked for again for a few hours, and a look under
-- way is not started twice. A board found is kept in job_boards, so its roles join the pool for everyone.
create table if not exists orbit_private.role_company_fetches (
  company_key text primary key,
  company_name text not null,
  state text not null default 'fetching' check (state in ('fetching', 'found', 'none', 'failed')),
  via text check (via in ('pool', 'board', 'web')),
  board_id uuid references orbit_private.job_boards(id) on delete set null,
  roles int not null default 0,
  started_at timestamptz not null default now(),
  fetched_at timestamptz
);

do $$
begin
  execute 'alter table orbit_private.role_company_fetches enable row level security';
  execute 'revoke all on orbit_private.role_company_fetches from public, anon, authenticated';
end
$$;
