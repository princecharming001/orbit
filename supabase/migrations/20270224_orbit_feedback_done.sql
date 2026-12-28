-- The owner ticks a "/fb" note off once it is dealt with (Settings, Admin; POST /admin/feedback/done). Null: still open.
-- Additive only.
alter table orbit.feedback add column if not exists done_at timestamptz;
create index if not exists feedback_open_idx on orbit.feedback (said_at desc) where done_at is null;
