-- A star the student puts on a draft (Drafts), so the ones that matter stay at the top of the list on every device.
-- Additive: a draft without one is not starred.
alter table orbit.drafts add column if not exists starred_at timestamptz;
-- drafts is a pulled table: its triggers must know the new column, or a star set on one device never reaches another.
select orbit.rebuild_change_triggers();
