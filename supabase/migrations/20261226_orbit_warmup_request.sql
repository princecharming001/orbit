-- The warm-up Orbit runs ends with the connection request (packages/core/src/warmup/auto.ts). One press of Warm up
-- starts the run: day 1 a profile view and a like on one recent post, day 2 the connection request with its note, sent
-- by the server from the student's own LinkedIn inside WARMUP_AUTO_CAPS. For someone the student can already message
-- the last step is `message`: nothing is sent, the run ends there and their message waits in Drafts for their tap.
--
-- Additive and re-runnable:
--   * two more step kinds (`connect`, `message`), and `connect` in the daily counts (orbit.warmup_actions), so the
--     existing counter (orbit.warmup_take) holds the request to its daily number and to the spacing between actions;
--   * the words on the run: `note` is the note the request carries (at most 200 characters, empty for none) and
--     `follow_up` the message that goes 5 to 15 minutes after they accept. Both are written when the warm-up starts
--     and may be changed by the student until the request goes (`words_at` is when they last were). The press of
--     Warm up is the student's approval of them; the follow-up still goes through the after-accept path and its checks;
--   * `needs_request`: false when the person could be messaged already, so the run ends with `message`.
--
-- orbit.warmup_stop_reason is unchanged: a request sent some other way since the start still stops the run
-- (`connect_sent`), and the run's own request is its last step, after which the run is done and is not asked again.

alter table orbit.warmup_steps drop constraint if exists warmup_steps_kind_check;
alter table orbit.warmup_steps add constraint warmup_steps_kind_check
  check (kind in ('view_profile', 'react_post', 'comment_post', 'connect', 'message'));

alter table orbit.warmup_actions drop constraint if exists warmup_actions_kind_check;
alter table orbit.warmup_actions add constraint warmup_actions_kind_check
  check (kind in ('view_profile', 'react_post', 'comment_post', 'connect'));

alter table orbit.warmups
  add column if not exists note text,
  add column if not exists follow_up text,
  add column if not exists words_at timestamptz,
  add column if not exists needs_request boolean not null default true;

-- Who gets a warm-up at all (packages/core/src/warmup/activity.ts): only someone active on LinkedIn. The run reads
-- their posts once when it starts, as before, and that read decides: `active` runs the two days, `quiet` (or
-- `unknown`, when the posts could not be read) is one profile view and the request the same day. The verdict is kept
-- on the person for about two weeks, so every surface agrees without reading LinkedIn again; it reaches the browser
-- with the person, like any other column.
alter table orbit.warmups add column if not exists activity text;
alter table orbit.warmups drop constraint if exists warmups_activity_check;
alter table orbit.warmups add constraint warmups_activity_check
  check (activity is null or activity in ('active', 'quiet', 'unknown'));
alter table orbit.people add column if not exists linkedin_activity jsonb;
comment on column orbit.people.linkedin_activity is
  'How active they are on LinkedIn, from the last read of their posts: {verdict: active|quiet, at, posts, newestAt}.';

comment on column orbit.warmups.note is
  'The note the run''s connection request carries (at most 200 characters; null or empty: no note).';
comment on column orbit.warmups.follow_up is
  'The message kept for after they accept the run''s request; sent by the after-accept path, never by the warm-up.';
