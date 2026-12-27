-- The cards on Today, two ways. orbit.suggestions held only the cards the server's reply funnel raised (20261101); the
-- browser's own now go up too, and all of them come down.
--
-- One card per student and dedupe_key, as before: when both raise the same one it is the same row. `origin` says who made
-- it: the words of a card the server raised stay the server's, and the student's decision goes on either
-- (orbit-api/ownRecords.ts). draft_ref names a draft that may be in one browser only, so it references no table; draft_id
-- stays for the server's own.
--
-- Additive only: seven columns.

alter table orbit.suggestions add column if not exists origin text not null default 'server'
  check (origin in ('server', 'browser'));
alter table orbit.suggestions add column if not exists snoozed_until timestamptz;
alter table orbit.suggestions add column if not exists expired_reason text;
alter table orbit.suggestions add column if not exists deferred boolean;
alter table orbit.suggestions add column if not exists brief_id uuid;
alter table orbit.suggestions add column if not exists draft_ref uuid;
alter table orbit.suggestions add column if not exists deleted_at timestamptz;
comment on column orbit.suggestions.origin is
  'server: raised by a job, its words are the server''s. browser: made in the student''s browser and pushed.';

-- the per-column forms of the triggers above (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
