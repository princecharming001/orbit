-- Empty LinkedIn profiles out of the way (docs/plan/49). Someone with no photo, no headline and nothing under it does
-- not answer outreach and pushes real people down a list, so they are set aside like a marketer or a system: hidden,
-- with the reason kept, and brought back in one tap (functions/_shared/ingest/emptyProfiles.ts, the nightly score.user).
--
--   people.linkedin_profile   {verdict: 'empty'|'thin', signs, at}, core linkedin/substance.ts; null for a profile that
--                             is fine or that nobody looked at, so a full profile never causes a write or a sync
--   people.hidden_reason      one more value, 'empty_profile'
--   profile_reads.whole       true when LinkedIn left no section out of the read, false when it did, null for a read
--                             made before this was kept: a blank answer is only believed when the read was whole
-- Additive: two nullable columns and one more value a column may hold. No row changes here.

alter table orbit.people add column if not exists linkedin_profile jsonb
  check (linkedin_profile is null or linkedin_profile->>'verdict' in ('empty', 'thin'));
comment on column orbit.people.linkedin_profile is
  'what is missing from their LinkedIn profile, when that is most of it: {verdict empty|thin, signs, at}';

alter table orbit.people drop constraint if exists people_hidden_reason_check;
alter table orbit.people add constraint people_hidden_reason_check
  check (hidden_reason is null or hidden_reason in ('marketer', 'kept', 'not_person', 'empty_profile'));
comment on column orbit.people.hidden_reason is
  'why Orbit hid this person (marketer, not_person, empty_profile), or that the student brought them back (kept); null when hidden by hand';

alter table orbit.profile_reads add column if not exists whole boolean;
comment on column orbit.profile_reads.whole is
  'whether LinkedIn returned every section asked for; null when the read did not keep it';

-- a column added to a pulled table: the "only when something changed" triggers read it too (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
