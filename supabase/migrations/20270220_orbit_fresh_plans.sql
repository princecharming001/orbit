-- Every statement is planned for the values it is given, as it already was. The functions asked for this when they
-- connected; the pooler they now go through takes no settings from a client, so it is the login's own default instead.
-- Without it Postgres soon keeps one plan per statement for everybody, made for an average student: a page of 500 ties
-- then read all of the student's 20,000 (160,385 pages where 4,224 do, measured in scripts/loadtest).
-- Connections already open keep what they had. Undo: alter role postgres reset plan_cache_mode;
alter role postgres set plan_cache_mode = 'force_custom_plan';
