-- A star the student puts on a draft (Drafts), so the ones that matter stay at the top of the list on every device.
-- Additive: a draft without one is not starred.
alter table orbit.drafts add column if not exists starred_at timestamptz;
