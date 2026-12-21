-- The Profile page (apps/web/src/pages/profile): what the student earned, pinned, reported and has seen. The medals
-- and levels are worked out in the browser from synced data (core profile/achievements.ts); this table keeps only what
-- that work cannot know again later: the day a medal was first seen earned, the three pinned to the trophy case, the
-- self-reported big moments (a referral, an interview, an offer) and the medals already shown, so the unlock toast and
-- the dot on the nav item come once, on every device.
--
-- A row is one mark under a medal's key: kind 'earned' (at = first seen earned, tier = the tier reached), 'pinned'
-- (rank 1 to 3), 'moment' (at = the day the student said it happened) or 'seen' (at = when the unlock was shown).
-- Unpinning or taking back a moment sets deleted_at, which /sync/pull sends as a deletion. The browser writes through
-- /sync/push (orbit-api/sync.ts PUSH.profile_marks) and reads through /sync/pull (orbit-api/tables.ts).
--
-- Additive only: one new table with its indexes, RLS, the updated_at toucher and the user_marks triggers every pulled
-- table has (20261121_orbit_user_marks).

create table if not exists orbit.profile_marks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  mark_key text not null check (char_length(mark_key) between 1 and 80),
  kind text not null check (kind in ('earned', 'pinned', 'moment', 'seen')),
  tier smallint check (tier between 0 and 3),
  rank smallint check (rank between 1 and 3),
  at timestamptz not null default now(),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.profile_marks is
  'Profile page: medals first seen earned, pins, self-reported moments and seen unlocks (deleted_at takes one back). Service role only.';

-- one live mark of each kind per medal
create unique index if not exists profile_marks_live_key
  on orbit.profile_marks (user_id, kind, mark_key) where deleted_at is null;
create index if not exists profile_marks_sync_idx on orbit.profile_marks (user_id, updated_at);

alter table orbit.profile_marks enable row level security;
revoke all on table orbit.profile_marks from public, anon, authenticated;
grant all on table orbit.profile_marks to service_role;

drop trigger if exists touch_updated_at on orbit.profile_marks;
create trigger touch_updated_at before update on orbit.profile_marks
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.profile_marks;
create constraint trigger user_marks_ins_del after insert or delete on orbit.profile_marks
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.profile_marks;
create constraint trigger user_marks_upd after update on orbit.profile_marks
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();
