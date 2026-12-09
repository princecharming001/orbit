-- A new friend sees the whole network by default, and nothing in the app turns that off before the first friend any more.
-- Rows that only held the old starting value of "no one" move to "everyone"; the account default follows, so the
-- next friend starts the same way. A friend's own row can still be changed on the friend's row in the app.
alter table orbit.friend_share_settings alter column mode set default 'all';

update orbit.friend_share_settings set mode = 'all', company_domains = '{}', updated_at = now() where mode = 'none';

update orbit.users
   set settings = jsonb_set(settings, '{friend_share_mode}', '"all"'::jsonb, true)
 where settings ->> 'friend_share_mode' = 'none';
