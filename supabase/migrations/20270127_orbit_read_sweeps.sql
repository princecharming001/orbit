-- Reading a list no longer sweeps it.
--
-- Two reads closed what had run out before they answered, on every call:
--   * the Friends page (/friends) and the asks card (/friends/asks) ran orbit.expire_friend_asks();
--   * the bounties of a school group (/friends/groups/bounties) ran its own update.
-- Both now work out "ran out" as they read (routes/friends.ts askNow, routes/community.ts bountyNow), so an ask, an
-- invite or a bounty past its time reads as expired from that moment, and the rows are closed once a night here:
-- orbit.enqueue_friend_refresh (cron orbit-friends-nightly, 07:43 UTC) already calls orbit.expire_friend_asks(),
-- which now closes the bounties too. No new cron job. Additive only: one index, one new function, one function with
-- one more line. Safe to run twice.

-- the few bounties still open, by when they run out (the table had no index on it)
create index if not exists group_bounties_open_idx
  on orbit.group_bounties (expires_at) where status in ('open', 'claimed');

-- Bounties end on their own when their time is up (BOUNTY_DAYS in packages/core). Returns how many closed.
create or replace function orbit.expire_group_bounties()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int := 0;
begin
  update orbit.group_bounties set status = 'expired'
   where status in ('open', 'claimed') and expires_at < now();
  get diagnostics n = row_count;
  return n;
end
$$;

-- Asks and invites end on their own after 14 days (plan 29 §A3). Called nightly; no read calls it any more. The
-- number it returns is still the asks and invites it closed.
create or replace function orbit.expire_friend_asks()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int := 0;
  m int := 0;
begin
  update orbit.friend_intro_asks set status = 'expired', answered_at = now()
   where status = 'asked' and created_at < now() - interval '14 days';
  get diagnostics n = row_count;
  update orbit.friend_invites set status = 'expired', answered_at = now()
   where status = 'pending' and expires_at < now();
  get diagnostics m = row_count;
  perform orbit.expire_group_bounties();
  return n + m;
end
$$;

revoke all on function orbit.expire_group_bounties(), orbit.expire_friend_asks() from public, anon, authenticated;
grant execute on function orbit.expire_group_bounties(), orbit.expire_friend_asks() to service_role;
