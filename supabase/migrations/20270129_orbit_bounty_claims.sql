-- Intro bounties, claims (docs/plan/52-bounty-claims.md): any number of members may help with one bounty, each in a
-- private chat with the one who asked, and a bounty may say the day it is needed by.
--
-- A claim is one helper on one bounty; its messages are read by its two people alone. orbit.bounty_chats is each
-- person's own line for each chat they are in (the newest words, how many they have not read), pulled by the browser
-- like any other table; one server function writes both lines (orbit-api routes/bountyInbox.ts touchInbox).
--
-- What stands already is carried over: every offer becomes a claim, the helper chosen under the old rules keeps their
-- place, and nobody starts with anything unread. orbit.group_bounties.status and orbit.group_bounty_offers are left as
-- they are, since the server before this one still runs while this applies; the new one brings its rows over with the
-- next move in their group (community.ts tidyBounties).
--
-- Reading a bounty writes nothing (20270127_orbit_read_sweeps.sql): one that ran out reads as expired from that moment,
-- and the nightly sweep closes its row. That sweep now closes what hangs on the bounty too: the claims still open on
-- it, and both people's lines for each of its chats.
--
-- A block is each person's own: orbit.friendships.status 'blocked' says there is one between two people, as every read
-- of it already asks, and a_blocked and b_blocked say whose, so one undone leaves the other standing.
--
-- Additive only: six columns, four tables with their indexes, RLS and triggers, one trigger function, and the nightly
-- sweep's function with more in it. Safe to run twice.

alter table orbit.group_bounties add column if not exists needed_by date;
alter table orbit.group_bounties add column if not exists hidden_at timestamptz;
alter table orbit.group_bounties add column if not exists closed_at timestamptz;
alter table orbit.group_bounties add column if not exists extended smallint not null default 0;

alter table orbit.friendships add column if not exists a_blocked boolean not null default false;
alter table orbit.friendships add column if not exists b_blocked boolean not null default false;
update orbit.friendships set a_blocked = (ended_by = a), b_blocked = (ended_by = b)
 where status = 'blocked' and ended_by in (a, b) and not a_blocked and not b_blocked;

create table if not exists orbit.group_bounty_claims (
  id uuid primary key default gen_random_uuid(),
  bounty_id uuid not null references orbit.group_bounties(id) on delete cascade,
  group_slug text not null,
  asker_user_id uuid not null references orbit.users(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,          -- the helper
  status text not null default 'active' check (status in ('active','withdrawn','passed','helped','closed')),
  closed_reason text check (closed_reason in ('resolved','cancelled','expired','left','blocked','reported')),
  note text not null default '' check (char_length(note) <= 200),
  picked_at timestamptz,            -- an old client's "Choose"
  helped_at timestamptz,
  ended_at timestamptz,
  messages int not null default 0,
  last_message_at timestamptz,
  asker_read_at timestamptz, helper_read_at timestamptz,
  asker_mailed_at timestamptz, helper_mailed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bounty_id, user_id),
  check (user_id <> asker_user_id)
);
create index if not exists group_bounty_claims_helper_idx on orbit.group_bounty_claims (user_id, status);
create index if not exists group_bounty_claims_asker_idx on orbit.group_bounty_claims (asker_user_id, status);
-- the sync-shaped index every table with updated_at carries
create index if not exists group_bounty_claims_sync_idx on orbit.group_bounty_claims (user_id, updated_at);

create table if not exists orbit.group_bounty_messages (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references orbit.group_bounty_claims(id) on delete cascade,
  user_id uuid references orbit.users(id) on delete cascade,                   -- null for a system line
  kind text not null default 'text' check (kind in ('note','text','thanks','system')),
  body text not null check (char_length(body) between 1 and 1000),
  client_id uuid,                                                               -- the id the sender's browser gave it
  ask_id uuid,                                                                  -- a system line about an intro ask: which one
  created_at timestamptz not null default now()
);
create unique index if not exists group_bounty_messages_once
  on orbit.group_bounty_messages (claim_id, client_id) where client_id is not null;
create index if not exists group_bounty_messages_claim_idx on orbit.group_bounty_messages (claim_id, created_at, id);
create index if not exists group_bounty_messages_user_idx on orbit.group_bounty_messages (user_id, created_at);
create index if not exists group_bounty_messages_ask_idx on orbit.group_bounty_messages (ask_id) where ask_id is not null;

create table if not exists orbit.group_bounty_reports (
  id uuid primary key default gen_random_uuid(),
  bounty_id uuid not null references orbit.group_bounties(id) on delete cascade,
  claim_id uuid references orbit.group_bounty_claims(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,
  reason text check (char_length(reason) <= 200),
  created_at timestamptz not null default now()
);
create unique index if not exists group_bounty_reports_once on orbit.group_bounty_reports
  (bounty_id, coalesce(claim_id, '00000000-0000-0000-0000-000000000000'::uuid), user_id);
create index if not exists group_bounty_reports_claim_idx on orbit.group_bounty_reports (claim_id);
create index if not exists group_bounty_reports_user_idx on orbit.group_bounty_reports (user_id);

-- the pulled one: each person's own line for each chat they are in (list, unread, badge, deep link)
create table if not exists orbit.bounty_chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  claim_id uuid not null,                       -- no FK: the row outlives the claim as a deletion the browser pulls
  bounty_id uuid not null,
  group_slug text not null,
  role text not null check (role in ('asker','helper')),
  other_user_id uuid,
  other_name text not null default '',
  other_avatar_url text,
  ask text not null default '',
  company text,
  last_text text check (char_length(last_text) <= 140),
  last_at timestamptz,
  last_mine boolean not null default false,
  unread int not null default 0,
  state text not null default 'active',         -- the claim's status
  bounty_state text not null default 'open',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, claim_id)
);
create index if not exists bounty_chats_sync_idx on orbit.bounty_chats (user_id, updated_at);

-- a claim that goes (either account deleted, the bounty deleted) takes the other person's line with it, as a deletion
create or replace function orbit.bounty_claim_gone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update orbit.bounty_chats set deleted_at = now(), other_user_id = null, other_name = '', other_avatar_url = null,
         last_text = null, ask = '', company = null, unread = 0
   where claim_id = old.id and deleted_at is null;
  return old;
end $$;
revoke all on function orbit.bounty_claim_gone() from public, anon, authenticated;
grant execute on function orbit.bounty_claim_gone() to service_role;
drop trigger if exists bounty_claim_gone on orbit.group_bounty_claims;
create trigger bounty_claim_gone before delete on orbit.group_bounty_claims
  for each row execute function orbit.bounty_claim_gone();

do $$ declare t text; begin
  foreach t in array array['group_bounty_claims','group_bounty_messages','group_bounty_reports','bounty_chats'] loop
    execute format('alter table orbit.%I enable row level security', t);
    execute format('revoke all on table orbit.%I from public, anon, authenticated', t);
    execute format('grant all on table orbit.%I to service_role', t);
  end loop;
  foreach t in array array['group_bounty_claims','bounty_chats'] loop
    execute format('drop trigger if exists touch_updated_at on orbit.%I', t);
    execute format('create trigger touch_updated_at before update on orbit.%I for each row execute function orbit.touch_updated_at()', t);
  end loop;
end $$;

drop trigger if exists user_marks_ins_del on orbit.bounty_chats;
create constraint trigger user_marks_ins_del after insert or delete on orbit.bounty_chats
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.bounty_chats;
create constraint trigger user_marks_upd after update on orbit.bounty_chats
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

-- existing rows: every offer becomes a claim; the chosen helper keeps their place
insert into orbit.group_bounty_claims
  (bounty_id, group_slug, asker_user_id, user_id, status, closed_reason, note, picked_at, helped_at, ended_at, created_at)
select b.id, b.group_slug, b.user_id, o.user_id,
  case when b.status in ('open','claimed') then 'active'
       when b.status = 'done' and b.helper_user_id = o.user_id then 'helped' else 'closed' end,
  case when b.status in ('open','claimed') or (b.status = 'done' and b.helper_user_id = o.user_id) then null
       when b.status = 'done' then 'resolved' when b.status = 'cancelled' then 'cancelled' else 'expired' end,
  o.note,
  case when b.helper_user_id = o.user_id then coalesce(b.claimed_at, o.created_at) end,
  case when b.status = 'done' and b.helper_user_id = o.user_id then b.done_at end,
  case when b.status in ('done','cancelled','expired') then coalesce(b.done_at, b.updated_at) end,
  o.created_at
from orbit.group_bounty_offers o join orbit.group_bounties b on b.id = o.bounty_id
where o.user_id <> b.user_id
on conflict (bounty_id, user_id) do nothing;

insert into orbit.group_bounty_claims (bounty_id, group_slug, asker_user_id, user_id, status, closed_reason, picked_at,
                                       helped_at, ended_at)
select b.id, b.group_slug, b.user_id, b.helper_user_id,
  case when b.status = 'claimed' then 'active' when b.status = 'done' then 'helped' else 'closed' end,
  case when b.status in ('claimed', 'done') then null when b.status = 'cancelled' then 'cancelled' else 'expired' end,
  b.claimed_at, case when b.status = 'done' then b.done_at end,
  case when b.status <> 'claimed' then coalesce(b.done_at, b.updated_at) end
from orbit.group_bounties b
where b.helper_user_id is not null and b.helper_user_id <> b.user_id
on conflict (bounty_id, user_id) do nothing;

insert into orbit.group_bounty_messages (claim_id, user_id, kind, body, created_at)
select c.id, c.user_id, 'note', c.note, c.created_at from orbit.group_bounty_claims c
where c.note <> '' and not exists (select 1 from orbit.group_bounty_messages m where m.claim_id = c.id);
update orbit.group_bounty_claims c set messages = 1, last_message_at = c.created_at where c.note <> '' and c.messages = 0;

-- a line for each side of each live chat, nothing unread, so nobody gets a badge from the deploy
insert into orbit.bounty_chats (user_id, claim_id, bounty_id, group_slug, role, other_user_id, other_name,
                                other_avatar_url, ask, company, last_text, last_at, last_mine)
select x.me, c.id, b.id, b.group_slug, x.role, u.id,
       coalesce(nullif(trim(u.full_name), ''), nullif(trim(u.first_name), ''), split_part(u.email, '@', 1)),
       u.avatar_url, b.ask, b.company, nullif(left(c.note, 140), ''), c.created_at, x.role = 'helper'
from orbit.group_bounty_claims c
join orbit.group_bounties b on b.id = c.bounty_id and b.status in ('open','claimed')
cross join lateral (values (c.asker_user_id, 'asker', c.user_id), (c.user_id, 'helper', c.asker_user_id)) as x(me, role, other)
join orbit.users u on u.id = x.other
where c.status = 'active'
on conflict (user_id, claim_id) do nothing;

-- Bounties end on their own when their time is up (BOUNTY_DAYS in packages/core). Returns how many closed. Called
-- nightly by orbit.expire_friend_asks(); no read calls it. With claims, a bounty that runs out takes its open chats
-- with it: each claim still active closes as 'expired', and both people's lines say so, with nothing new to read
-- (what orbit-api's endClaims does when a move finds the bounty first).
create or replace function orbit.expire_group_bounties()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int := 0;
begin
  update orbit.group_bounties set status = 'expired', closed_at = expires_at
   where status in ('open', 'claimed') and expires_at < now();
  get diagnostics n = row_count;
  -- the claims still open on a bounty that is over; a line still saying 'active' is how the next statement knows them
  update orbit.group_bounty_claims c
     set status = 'closed', closed_reason = 'expired', ended_at = now()
    from orbit.group_bounties b
   where b.id = c.bounty_id and b.status = 'expired' and c.status = 'active';
  update orbit.bounty_chats i
     set bounty_state = 'expired', state = c.status,
         last_text = case when i.state = 'active' and c.status = 'closed' then 'This bounty ran out' else i.last_text end,
         last_at = case when i.state = 'active' and c.status = 'closed' then now() else i.last_at end,
         last_mine = case when i.state = 'active' and c.status = 'closed' then false else i.last_mine end
    from orbit.group_bounty_claims c
    join orbit.group_bounties b on b.id = c.bounty_id
   where i.claim_id = c.id and i.deleted_at is null and b.status = 'expired'
     and (i.bounty_state <> 'expired' or i.state <> c.status);
  return n;
end
$$;

revoke all on function orbit.expire_group_bounties() from public, anon, authenticated;
grant execute on function orbit.expire_group_bounties() to service_role;

select orbit.rebuild_change_triggers();
