-- School groups on the Friends tab: everyone at one school who joined pools who they know, the way two friends do.
-- A member reads the other members' projections (orbit.friend_shares, the same rows a friend reads: name, title,
-- company, public LinkedIn, a closeness word; never an address, a note or anything from Gmail), and may ask one of
-- them for an intro. Nothing new is projected and nothing a friend could not see is shown.
--
-- The groups themselves are a short list in code (packages/core text/schoolGroups.ts: berkeley, stanford); the
-- database holds who is in which. A student joins only once Orbit has seen proof they are at the school: an address at
-- the school on their account (`email`), or the school in the education of their own LinkedIn profile (`linkedin`).
-- A refusal is kept for a short while (`refused`, checked_at) so a second press does not ask LinkedIn again.
--
-- Additive: one table, one nullable column, two functions replaced with a wider answer. No row is changed.

create table if not exists orbit.group_members (
  group_slug text not null,
  user_id uuid not null references orbit.users(id) on delete cascade,
  status text not null check (status in ('member', 'left', 'refused')),
  verified_by text check (verified_by in ('email', 'linkedin')),
  joined_at timestamptz,
  left_at timestamptz,
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (group_slug, user_id),
  -- nobody is a member without a proof on record
  constraint group_members_proved check (status <> 'member' or verified_by is not null)
);
create index if not exists group_members_user_idx on orbit.group_members (user_id) where status = 'member';
create index if not exists group_members_group_idx on orbit.group_members (group_slug, joined_at)
  where status = 'member';
-- the sync-shaped index every table with updated_at carries
create index if not exists group_members_sync_idx on orbit.group_members (user_id, updated_at);

alter table orbit.group_members enable row level security;
drop trigger if exists touch_updated_at on orbit.group_members;
create trigger touch_updated_at before update on orbit.group_members
  for each row execute function orbit.touch_updated_at();
revoke all on table orbit.group_members from public, anon, authenticated;
grant all on table orbit.group_members to service_role;

-- ---- an intro asked of a classmate: no friendship to hang it on, so it names the group -----------------------------

alter table orbit.friend_intro_asks alter column friendship_id drop not null;
alter table orbit.friend_intro_asks add column if not exists group_slug text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'friend_intro_asks_through') then
    alter table orbit.friend_intro_asks add constraint friend_intro_asks_through
      check (friendship_id is not null or group_slug is not null);
  end if;
end
$$;
create index if not exists friend_intro_asks_group_idx on orbit.friend_intro_asks (group_slug, status)
  where group_slug is not null;

-- ---- the one cross-tenant predicate, now with groups ---------------------------------------------------------------

-- May `viewer` read `owner`'s projection: an active friendship where the owner shares something, or both of them
-- members of the same school group (unless one has blocked the other).
create or replace function orbit.friend_visible(viewer uuid, owner uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from orbit.friendships f
    join orbit.friend_share_settings s on s.friendship_id = f.id and s.owner_user_id = owner
    where f.status = 'active' and ((f.a = viewer and f.b = owner) or (f.a = owner and f.b = viewer))
      and s.mode <> 'none'
  ) or (viewer <> owner and exists (
    select 1 from orbit.group_members a
    join orbit.group_members b on b.group_slug = a.group_slug
    where a.user_id = viewer and b.user_id = owner and a.status = 'member' and b.status = 'member'
  ) and not exists (
    select 1 from orbit.friendships x
    where x.status = 'blocked' and ((x.a = viewer and x.b = owner) or (x.a = owner and x.b = viewer))
  ));
$$;
revoke all on function orbit.friend_visible(uuid, uuid) from public, anon, authenticated;
grant execute on function orbit.friend_visible(uuid, uuid) to service_role;

-- Nightly: an owner in a school group has readers too, so their projection is kept up like a friend's. Otherwise as
-- 20261120_orbit_cron_follow.sql: only an owner whose people changed since the projection was built is queued.
create or replace function orbit.enqueue_friend_refresh()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  n int := 0;
  day text := to_char(now() at time zone 'utc', 'YYYY-MM-DD');
  built timestamptz;
begin
  perform orbit.expire_friend_asks();
  for r in
    select distinct u.id from orbit.users u
     where u.deleted_at is null
       and (exists (select 1 from orbit.friendships f where f.status = 'active' and (f.a = u.id or f.b = u.id))
            or exists (select 1 from orbit.group_members g where g.user_id = u.id and g.status = 'member'))
  loop
    select max(fs.updated_at) into built from orbit.friend_shares fs where fs.owner_user_id = r.id;
    continue when built is not null
      and not exists (select 1 from orbit.people p where p.user_id = r.id and p.updated_at > built)
      and not exists (select 1 from orbit.tie_scores s where s.user_id = r.id and s.updated_at > built)
      and not exists (select 1 from orbit.tie_labels l where l.user_id = r.id and l.updated_at > built)
      and not exists (select 1 from orbit.organizations o where o.user_id = r.id and o.updated_at > built)
      and not exists (select 1 from orbit.person_identities i where i.user_id = r.id and i.created_at > built);
    if orbit.enqueue('orbit_score', jsonb_build_object(
      'kind', 'friend_shares_refresh', 'userId', r.id, 'payload', '{}'::jsonb,
      'dedupeKey', 'nightly:friend_shares_refresh:' || r.id || ':' || day)) is not null then
      n := n + 1;
    end if;
  end loop;
  return n;
end
$$;
revoke all on function orbit.enqueue_friend_refresh() from public, anon, authenticated;
grant execute on function orbit.enqueue_friend_refresh() to service_role;
