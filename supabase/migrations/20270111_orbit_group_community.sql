-- The community inside a school group: forums by recruiting track with a thread per company, intro bounties, and the
-- reputation (ELO) that both feed. Only members of a group read or write any of it (the API checks the membership on
-- every call); nothing here is visible to anyone outside the group, and nothing here touches the people a member
-- shares (orbit.friend_shares): a bounty's intro still goes through the normal forward flow, where the friend always
-- forwards (orbit.friend_intro_asks).
--
-- Reputation is a ledger, not a column: a member's ELO is 1000 plus the sum of their events. A helpful vote on a post
-- mints a little; a bounty moves its reward from the one who asked to the one who helped (staked when posted, paid
-- when the intro is made, handed back when it is cancelled or runs out), so a bounty never makes points from nothing.
-- Points are reputation, never money.
--
-- Additive only: six new tables with their indexes, RLS and the updated_at toucher where a table has one.

-- ---- forums ---------------------------------------------------------------------------------------------------------

create table if not exists orbit.group_threads (
  id uuid primary key default gen_random_uuid(),
  group_slug text not null,
  user_id uuid not null references orbit.users(id) on delete cascade,
  track text not null check (track in ('banking', 'consulting', 'pm', 'software', 'vc', 'startups', 'research')),
  company text not null check (char_length(company) between 1 and 80),
  company_key text not null check (char_length(company_key) between 1 and 80),
  title text not null check (char_length(title) between 1 and 120),
  posts int not null default 0,
  last_post_at timestamptz not null default now(),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- one thread per company in a track of a group ("Stripe 2027 recruiting")
create unique index if not exists group_threads_company_uniq
  on orbit.group_threads (group_slug, track, company_key) where deleted_at is null;
create index if not exists group_threads_track_idx on orbit.group_threads (group_slug, track, last_post_at desc)
  where deleted_at is null;
create index if not exists group_threads_sync_idx on orbit.group_threads (user_id, updated_at);

create table if not exists orbit.group_posts (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references orbit.group_threads(id) on delete cascade,
  group_slug text not null,
  user_id uuid not null references orbit.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1500),
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists group_posts_thread_idx on orbit.group_posts (thread_id, created_at) where deleted_at is null;
create index if not exists group_posts_user_idx on orbit.group_posts (user_id, created_at);

-- a "helpful" mark on a post: one per member, never on their own
create table if not exists orbit.group_post_votes (
  post_id uuid not null references orbit.group_posts(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

-- ---- bounties ---------------------------------------------------------------------------------------------------------

create table if not exists orbit.group_bounties (
  id uuid primary key default gen_random_uuid(),
  group_slug text not null,
  user_id uuid not null references orbit.users(id) on delete cascade,
  ask text not null check (char_length(ask) between 1 and 200),
  company text check (char_length(company) <= 80),
  reward int not null check (reward between 10 and 100),
  status text not null default 'open' check (status in ('open', 'claimed', 'done', 'cancelled', 'expired')),
  helper_user_id uuid references orbit.users(id) on delete set null,
  claimed_at timestamptz,
  done_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists group_bounties_group_idx on orbit.group_bounties (group_slug, status, created_at desc);
create index if not exists group_bounties_helper_idx on orbit.group_bounties (helper_user_id) where status = 'claimed';
create index if not exists group_bounties_sync_idx on orbit.group_bounties (user_id, updated_at);

-- a member who says they can help, with a line on how
create table if not exists orbit.group_bounty_offers (
  bounty_id uuid not null references orbit.group_bounties(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,
  note text not null default '' check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  primary key (bounty_id, user_id)
);

-- ---- reputation -------------------------------------------------------------------------------------------------------

create table if not exists orbit.reputation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  group_slug text,
  delta int not null,
  kind text not null check (kind in ('post_helpful', 'bounty_stake', 'bounty_refund', 'bounty_paid')),
  -- the post, or the bounty, the points are for
  ref uuid not null,
  -- who gave them, for a helpful vote
  from_user_id uuid references orbit.users(id) on delete set null,
  created_at timestamptz not null default now()
);
-- a vote, a stake, a payment and a refund each count once
create unique index if not exists reputation_events_once
  on orbit.reputation_events (kind, ref, user_id, coalesce(from_user_id, user_id));
create index if not exists reputation_events_user_idx on orbit.reputation_events (user_id, created_at);


-- ---- every table: RLS on, service role only, updated_at touched -----------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'group_threads', 'group_posts', 'group_post_votes', 'group_bounties', 'group_bounty_offers', 'reputation_events'
  ]
  loop
    execute format('alter table orbit.%I enable row level security', t);
    execute format('revoke all on table orbit.%I from public, anon, authenticated', t);
    execute format('grant all on table orbit.%I to service_role', t);
  end loop;
  foreach t in array array['group_threads', 'group_bounties']
  loop
    execute format('drop trigger if exists touch_updated_at on orbit.%I', t);
    execute format(
      'create trigger touch_updated_at before update on orbit.%I for each row execute function orbit.touch_updated_at()', t);
  end loop;
end
$$;
