-- Forum v2: votes go both ways, replies can answer a post, a post can be edited, deleted and reported.
--
-- A vote is now +1 (helpful) or -1 (not helpful). Only +1 mints reputation (the post_helpful event, unchanged); a -1
-- only moves the post down. Every vote already in the table was a helpful mark, so the column defaults to 1.
-- A reply may answer one post in the thread (parent_id), one level deep. An edit is marked with edited_at; a post that
-- three members report is hidden (hidden_at) until someone looks at it.
--
-- Additive only: three columns on group_posts, one on group_post_votes, one new table with RLS on.

alter table orbit.group_post_votes
  add column if not exists value smallint not null default 1 check (value in (-1, 1));

alter table orbit.group_posts add column if not exists parent_id uuid references orbit.group_posts(id) on delete set null;
alter table orbit.group_posts add column if not exists edited_at timestamptz;
alter table orbit.group_posts add column if not exists hidden_at timestamptz;
create index if not exists group_posts_parent_idx on orbit.group_posts (parent_id) where parent_id is not null;

-- a member flags a post as off-topic, unkind or breaking a company's rules: once each, never their own
create table if not exists orbit.group_post_reports (
  post_id uuid not null references orbit.group_posts(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,
  reason text check (char_length(reason) <= 200),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

alter table orbit.group_post_reports enable row level security;
revoke all on table orbit.group_post_reports from public, anon, authenticated;
grant all on table orbit.group_post_reports to service_role;
