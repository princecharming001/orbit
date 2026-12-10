-- Comments: the daily cap goes to 30 (plan 46, round 3). One number holds sends by hand and by autopilot together;
-- autopilot can be set lower. Comments are still spaced one at a time with random gaps in code.

alter table orbit.comment_settings drop constraint if exists comment_settings_daily_cap_check;
alter table orbit.comment_settings
  add constraint comment_settings_daily_cap_check check (daily_cap between 1 and 30);
alter table orbit.comment_settings alter column daily_cap set default 30;
update orbit.comment_settings set daily_cap = 30 where daily_cap = 5;
