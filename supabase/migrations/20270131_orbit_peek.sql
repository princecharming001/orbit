-- The landing page's live search: "investors in fintech" answered from the networks of the students who said it may.
--
-- Off for everyone until a student turns it on (users.settings.public_search, Settings, "Count my network in Orbit's
-- public search"). For those who did, each person already cleared for sharing with friends (orbit.friend_shares: never
-- a private, hidden, do-not-contact or Google-only person) gets a row here with a job, a company and search tags.
-- There is no name, link, address or photo in this table, and the reader (orbit.peek) answers with a job, a company
-- and how many students know someone there. It never says who the students are.
create table if not exists orbit.peek_people (
  owner_user_id uuid not null,
  person_id uuid not null,
  who text not null,                -- one human under several students: a hash, never returned
  title text not null check (length(title) <= 60),
  company text not null check (length(company) <= 80),
  company_domain text,
  tags tsvector not null,           -- core search/peek.ts peekTags
  opt_out_keys text[] not null default '{}',
  primary key (owner_user_id, person_id),
  -- leaving the friends' list (a person made private, hidden, deleted, merged) is leaving this one, in the same moment
  foreign key (owner_user_id, person_id) references orbit.friend_shares (owner_user_id, person_id) on delete cascade
);
create index if not exists peek_people_tags_idx on orbit.peek_people using gin (tags);
create index if not exists peek_people_opt_out_idx on orbit.peek_people using gin (opt_out_keys);
alter table orbit.peek_people enable row level security;
revoke all on table orbit.peek_people from public, anon, authenticated;
grant select, insert, update, delete on table orbit.peek_people to service_role;
comment on table orbit.peek_people is
  'The landing page''s live search: job, company and tags of people known to students who turned it on. No names. Service role only.';

-- Whether a student lets the public search count the people they know.
create or replace function orbit.peek_shared(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from orbit.users u
                  where u.id = p_user and u.deleted_at is null and u.settings ->> 'public_search' = 'true')
$$;
revoke all on function orbit.peek_shared(uuid) from public, anon, authenticated;
grant execute on function orbit.peek_shared(uuid) to service_role;

-- Someone who asks to be left out (the "Remove me" page) is gone from the search at once.
create or replace function orbit.peek_opt_out()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from orbit.peek_people where opt_out_keys @> array[new.key];
  return new;
end
$$;
drop trigger if exists orbit_peek_opt_out on public.orbit_research_suppressions;
create trigger orbit_peek_opt_out after insert on public.orbit_research_suppressions
  for each row execute function orbit.peek_opt_out();
revoke all on function orbit.peek_opt_out() from public, anon, authenticated;

-- One question. `p_groups` are its parts, each a tsquery of the tags that will do; `p_words` its own words, which put
-- the people whose job says them first. Everyone who fits every part, or failing that those who fit the most.
create or replace function orbit.peek(p_groups text[], p_words text, p_limit int default 6, p_count int default 100)
returns table (title text, company text, company_domain text, ways int, total int, exact boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  q_all tsquery;
  q_any tsquery;
  whole boolean := true;
begin
  select string_agg('(' || g || ')', ' & ')::tsquery, string_agg('(' || g || ')', ' | ')::tsquery
    into q_all, q_any from unnest(p_groups) g;
  if q_all is null then return; end if;
  whole := exists (select 1 from orbit.peek_people p where p.tags @@ q_all and orbit.peek_shared(p.owner_user_id));
  return query
    with hit as (
      select p.who, p.owner_user_id, p.title, p.company, p.company_domain,
             case when whole then 0
                  else (select sum((p.tags @@ g::tsquery)::int) from unnest(p_groups) g)::int end as fits,
             case when p_words = '' then 0 else ts_rank(p.tags, p_words::tsquery) end as said
        from orbit.peek_people p
       where p.tags @@ (case when whole then q_all else q_any end)
         and p.owner_user_id in (select u.id from orbit.users u
                                  where u.deleted_at is null and u.settings ->> 'public_search' = 'true')
    ), best as (
      select h.* from hit h where h.fits = (select max(fits) from hit)
    ), humans as (
      select b.who, (array_agg(b.title order by b.said desc, b.owner_user_id))[1] as title,
             (array_agg(b.company order by b.said desc, b.owner_user_id))[1] as company,
             (array_agg(b.company_domain order by b.said desc, b.owner_user_id))[1] as company_domain,
             count(distinct b.owner_user_id)::int as ways, max(b.said) as said
        from best b group by b.who
    )
    select h.title, h.company, h.company_domain, h.ways, least(count(*) over (), p_count)::int, whole
      from humans h
     order by h.said desc, h.ways desc, h.who
     limit least(p_limit, 12);
end
$$;
revoke all on function orbit.peek(text[], text, int, int) from public, anon, authenticated;
grant execute on function orbit.peek(text[], text, int, int) to service_role;

-- The nightly rebuild takes the students who turned the search on as well as those with a friend or a group.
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
            or exists (select 1 from orbit.group_members g where g.user_id = u.id and g.status = 'member')
            or u.settings ->> 'public_search' = 'true')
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
