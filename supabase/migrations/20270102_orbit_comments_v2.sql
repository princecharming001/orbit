-- Comments v2: Send posts a few seconds later behind the scenes ('queued'), posts keep their pictures and video covers,
-- a post is either someone hiring or someone at a target company talking about their work, and LinkedIn's company ids
-- (what its post search filters on) are looked up once and kept.

alter table orbit.comment_posts drop constraint if exists comment_posts_status_check;
alter table orbit.comment_posts
  add constraint comment_posts_status_check
  check (status in ('new', 'ready', 'queued', 'posting', 'posted', 'skipped', 'failed', 'expired'));

alter table orbit.comment_posts add column if not exists media jsonb;
alter table orbit.comment_posts add column if not exists kind text check (kind is null or kind in ('hiring', 'insider'));

-- the queued sends a worker picks up, oldest first
create index if not exists comment_posts_queued on orbit.comment_posts (user_id, due_at) where status = 'queued';

create table if not exists orbit.linkedin_ids (
  kind text not null check (kind in ('COMPANY', 'SCHOOL')),
  query text not null,
  li_id text,
  name text,
  fetched_at timestamptz not null default now(),
  primary key (kind, query)
);
alter table orbit.linkedin_ids enable row level security;
revoke all on orbit.linkedin_ids from anon, authenticated;
