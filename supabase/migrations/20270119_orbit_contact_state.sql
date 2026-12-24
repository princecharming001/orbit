-- Whether the student has talked to someone, as one value per person (docs/plan/48, packages/core/src/scoring/contact.ts),
-- so "investors I haven't talked to" is a filter and not a guess. It is worked out where the tie score is, from the same
-- messages and meetings, so nothing new runs.
--
--   tie_scores.contact_state    talked, group, reached_out, they_wrote or none; null until the person is next scored
--   tie_scores.last_contact_at  the last direct message either way, counted meeting or request
--   tie_scores.contact_via      what that rests on: email, linkedin, meeting, request or close
--   people.contact_mark         the student's own word for a call or a meeting Orbit cannot see:
--                               {verdict: 'talked'|'not', by: 'student', at}; pushed from the app
--
-- The nightly run fills everyone the first time it finds a score without a state (ingest/score.ts fullRescoreDue).
-- The student's own rows only: friends never receive any of these. Additive: four nullable columns.

alter table orbit.tie_scores add column if not exists contact_state text
  check (contact_state in ('talked', 'group', 'reached_out', 'they_wrote', 'none'));
alter table orbit.tie_scores add column if not exists last_contact_at timestamptz;
alter table orbit.tie_scores add column if not exists contact_via text;
comment on column orbit.tie_scores.contact_state is
  'whether the student has talked to them, from what Orbit read: talked, group, reached_out, they_wrote, none; null until scored';
comment on column orbit.tie_scores.last_contact_at is
  'the last direct message either way, counted meeting or connection request; never a CC or a LinkedIn connection';

alter table orbit.people add column if not exists contact_mark jsonb
  check (contact_mark is null or (contact_mark->>'verdict' in ('talked', 'not') and contact_mark->>'by' = 'student'));
comment on column orbit.people.contact_mark is
  'the student''s own word on whether they have talked: {verdict talked|not, by student, at}';

-- a column added to a pulled table: the "only when something changed" triggers read the new columns too
-- (20270115_orbit_speed_marks), or a state that changed on its own would never reach the browser
select orbit.rebuild_change_triggers();
