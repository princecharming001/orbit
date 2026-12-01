-- The warm-connector pool (core graph/connectors.ts): who may be asked for an introduction. Not everyone the student
-- is connected to on LinkedIn: only people with a real relationship to them (a conversation both ways in direct
-- messages, texts or email; a meeting held or an introduction made; a closeness rating of 4 or 5; frequent comments
-- on posts; the same employer at the same time). The entry is stored on the person and read by every warm path
-- (/paths/find, sourcing's reach, the browser's Map, Discover, company pages, the chat), never worked out per query.
--
--   people.connector_reason     the strongest reason that holds (dm, text, email, met, introduced, marked_close,
--                               engagement, coworker); null when they are not in the pool
--   people.connector_strength   0..1, every reason that holds counted
--   people.connector_at         the newest date of that evidence
--
-- Written by every score run (orbit-worker score.person, score.page) and by the connectors.build job, which builds the
-- whole pool when it was never built under the current rule (users.settings.connectors_rule) or the student's own
-- jobs changed. No backfill here: the rule reads each person's whole history, so the job fills the columns, queued by
-- the nightly score.user and by the first /paths/find of each user.
--
-- Additive only: three nullable columns and a partial index; nothing existing changes. The columns reach the browser
-- with the people pull (a change to them moves updated_at, through touch_updated_at).

alter table orbit.people add column if not exists connector_reason text;
alter table orbit.people add column if not exists connector_strength real;
alter table orbit.people add column if not exists connector_at timestamptz;

comment on column orbit.people.connector_reason is
  'Warm-connector pool (core graph/connectors.ts): why the student may ask them for an introduction, the strongest reason that holds; null when they are only a connection.';
comment on column orbit.people.connector_strength is
  'Warm-connector pool: 0..1, every reason that holds counted.';
comment on column orbit.people.connector_at is
  'Warm-connector pool: the newest date of the evidence.';

-- the pool of one user, read with the people of a route (and for counts)
create index if not exists people_connectors_idx on orbit.people (user_id) where connector_reason is not null;
