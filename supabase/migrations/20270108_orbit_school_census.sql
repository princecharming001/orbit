-- School census: a slow pass over each student's 1st-degree LinkedIn connections, filtered by one school at a time
-- (the school groups' schools and the student's own), so people get a school without a profile read each.
create table if not exists orbit.search_census_schools (
  user_id uuid not null references orbit.users(id) on delete cascade,
  school text not null,
  li_id text,
  cursor text,
  seen integer not null default 0,
  matched integer not null default 0,
  pass_started_at timestamptz,
  pass_done_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now(),
  primary key (user_id, school)
);
alter table orbit.search_census_schools enable row level security;
revoke all on orbit.search_census_schools from anon, authenticated;
