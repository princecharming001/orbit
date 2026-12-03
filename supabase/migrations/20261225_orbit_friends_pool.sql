-- Friends, the pooled network at size. Additive only: five indexes and one trigger; no column, row or existing
-- function changes.
--
-- 1. Indexes for the reads that are now narrowed in the database (functions/_shared/friends/shares.ts). Until they
--    exist the same statements run on the projection's primary key (owner_user_id first), reading one owner's rows.
--
--      friend_shares_page_idx      a page of one friend's people, the ones they are closest to first, in index order
--                                  (sharesPage: order by closeness desc, display_name, person_id limit 50)
--      friend_shares_company_name_idx
--                                  the people of a few friends at one company by its name (sharesAtCompany,
--                                  shareCounts); friend_shares_company_idx already serves the domain
--      friend_shares_name_idx      the rows that carry one person's name, for the name-and-company join of a route
--                                  to a person (sharesByKeys)
--      friend_intro_asks_open_idx, friend_invites_open_idx
--                                  orbit.expire_friend_asks runs before every read of the lists and looked at every
--                                  ask and every invite on Orbit to find the few still open
--
-- 2. A person Orbit knows only from Gmail or Calendar is never projected (the privacy page: nothing derived from
--    Gmail, Calendar or Meet is in what a friend sees). The job leaves them out (refreshFriendShares); this holds the
--    rule in the database too. It skips the row and raises nothing, so a job from before this migration keeps
--    working: its other rows are still written.

create index if not exists friend_shares_page_idx
  on orbit.friend_shares (owner_user_id, closeness desc, display_name, person_id);
create index if not exists friend_shares_company_name_idx
  on orbit.friend_shares (owner_user_id, lower(btrim(company))) where company is not null;
create index if not exists friend_shares_name_idx
  on orbit.friend_shares (owner_user_id, lower(btrim(display_name)));

create index if not exists friend_intro_asks_open_idx
  on orbit.friend_intro_asks (created_at) where status = 'asked';
create index if not exists friend_invites_open_idx
  on orbit.friend_invites (expires_at) where status = 'pending';

create or replace function orbit.friend_shares_google_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  src text[];
begin
  select sources into src from orbit.people where id = new.person_id;
  if src is not null and src <> '{}'
     and src <@ array['gmail', 'calendar', 'contacts', 'meet', 'google_meet']::text[] then
    return null;
  end if;
  return new;
end
$$;
drop trigger if exists friend_shares_google_guard on orbit.friend_shares;
create trigger friend_shares_google_guard before insert or update on orbit.friend_shares
  for each row execute function orbit.friend_shares_google_guard();

revoke all on function orbit.friend_shares_google_guard() from public, anon, authenticated;
grant execute on function orbit.friend_shares_google_guard() to service_role;
