-- Plan 46: Comments. Fresh LinkedIn posts where people announce internships and early-career roles, one drafted comment
-- for each, posted from the student's own LinkedIn. Owner only until the owner launches it (feature 'comments').
-- Additive only. Per student, in orbit (cleared and exported with the account, like every table with user_id), service
-- role only (the browser reads and acts through /comments/*):
--
--   comment_settings  one row a student: review or auto, the daily cap, paused, when posts were last looked for
--   comment_posts     one post found for a student, why it was kept, the drafted comment and what became of it
--   comment_runs      one look for posts: what was searched and kept (so a quiet day can be told from a broken one)

create table if not exists orbit.comment_settings (
  user_id uuid primary key references orbit.users(id) on delete cascade,
  -- review: nothing posts without the student's tap. auto: Orbit posts the drafts that pass every check, within the cap
  mode text not null default 'review' check (mode in ('review', 'auto')),
  daily_cap smallint not null default 5 check (daily_cap between 1 and 5),
  paused boolean not null default false,
  -- the student's own words for what to look for, added to the built-in searches ('' when none)
  focus text not null default '' check (char_length(focus) <= 200),
  last_sourced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists orbit.comment_posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  -- Unipile's social_id for the post (what a comment is sent to) and LinkedIn's numeric activity id (the dedupe key)
  post_id text not null,
  activity_id text,
  url text,
  author_id text,
  author_name text not null default '',
  author_headline text,
  author_company text,
  author_url text,
  body text not null default '',
  posted_at timestamptz,
  reactions int,
  comment_count int,
  -- which search found it
  query text,
  -- the free score out of 100, and what made it (hiring signal, early career, fresh, author, size)
  score smallint not null default 0,
  signals jsonb not null default '{}'::jsonb,
  -- one line the card shows: what the post is asking for
  summary text,
  status text not null default 'new' check (status in ('new', 'ready', 'posting', 'posted', 'skipped', 'failed', 'expired')),
  draft text,
  -- why there is no draft: no_writer, writer_failed, not_usable
  draft_note text,
  -- the exact words posted, and LinkedIn's id for the comment
  final text,
  comment_id text,
  skip_reason text,
  error text,
  attempts smallint not null default 0,
  -- auto mode: when the post job is due
  due_at timestamptz,
  posted_at_ts timestamptz,
  seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, post_id)
);
create unique index if not exists comment_posts_activity_idx on orbit.comment_posts (user_id, activity_id) where activity_id is not null;
create index if not exists comment_posts_list_idx on orbit.comment_posts (user_id, status, score desc, posted_at desc);
create index if not exists comment_posts_posted_idx on orbit.comment_posts (user_id, posted_at_ts) where status = 'posted';
create index if not exists comment_posts_author_idx on orbit.comment_posts (user_id, author_id, created_at desc);
create index if not exists comment_posts_due_idx on orbit.comment_posts (due_at) where status = 'ready' and due_at is not null;

create table if not exists orbit.comment_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  searched int not null default 0,
  found int not null default 0,
  kept int not null default 0,
  drafted int not null default 0,
  -- what stopped it early: account, budget, switch, rate_limited, error
  stopped text,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists comment_runs_user_idx on orbit.comment_runs (user_id, created_at desc);

do $$
declare
  t text;
begin
  foreach t in array array['comment_settings', 'comment_posts'] loop
    execute format('drop trigger if exists touch_updated_at on orbit.%I', t);
    execute format(
      'create trigger touch_updated_at before update on orbit.%I for each row execute function orbit.touch_updated_at()',
      t
    );
  end loop;
  foreach t in array array['comment_settings', 'comment_posts', 'comment_runs'] loop
    execute format('alter table orbit.%I enable row level security', t);
    execute format('revoke all on orbit.%I from public, anon, authenticated', t);
  end loop;
end
$$;

-- ---- the background work: one tick every half hour ---------------------------------------------------------------
-- orbit-worker comments.tick looks for posts for each student whose Comments is on and whose last look is due, drafts
-- the best, and (auto mode only) posts the due ones. A student who never opened the tab has no settings row, so the
-- tick does nothing for them.

create or replace function orbit.enqueue_comments_tick()
returns bigint
language sql
security definer
set search_path = ''
as $$
  select orbit.enqueue('orbit_score', jsonb_build_object(
    'kind', 'comments.tick', 'payload', '{}'::jsonb,
    'dedupeKey', 'comments.tick:' || to_char(date_trunc('minute', now() at time zone 'utc'), 'YYYY-MM-DD"T"HH24:MI')))
$$;
revoke all on function orbit.enqueue_comments_tick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'orbit-comments') then
    perform cron.unschedule('orbit-comments');
  end if;
  perform cron.schedule('orbit-comments', '*/15 * * * *', $cron$select orbit.enqueue_comments_tick()$cron$);
end
$$;
