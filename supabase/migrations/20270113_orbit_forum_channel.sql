-- One channel for the whole group while Orbit is small: a post no longer needs a recruiting track or a company.
--
-- A post in the channel is a thread on the 'general' track. Its company is optional (empty when none), and the rule of
-- one thread per company applies only to the old tracks, so two posts about the same company can both stand.
-- Widening only: no row changes, and every thread already written stays valid.

alter table orbit.group_threads drop constraint if exists group_threads_track_check;
alter table orbit.group_threads add constraint group_threads_track_check
  check (track in ('general', 'banking', 'consulting', 'pm', 'software', 'vc', 'startups', 'research'));

alter table orbit.group_threads drop constraint if exists group_threads_company_check;
alter table orbit.group_threads add constraint group_threads_company_check check (char_length(company) <= 80);
alter table orbit.group_threads drop constraint if exists group_threads_company_key_check;
alter table orbit.group_threads add constraint group_threads_company_key_check check (char_length(company_key) <= 80);

drop index if exists orbit.group_threads_company_uniq;
create unique index if not exists group_threads_company_uniq
  on orbit.group_threads (group_slug, track, company_key) where deleted_at is null and track <> 'general';
create index if not exists group_threads_group_idx on orbit.group_threads (group_slug, last_post_at desc)
  where deleted_at is null;
