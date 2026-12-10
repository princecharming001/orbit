-- The intro box lists who a friend knows with a photo, a name and a tagline: the projection carries the person's
-- public LinkedIn photo link (the same one the owner's People tab shows). Filled on the next refresh.
alter table orbit.friend_shares add column if not exists photo_url text;
comment on column orbit.friend_shares.photo_url is
  'The person''s public profile photo link, copied from orbit.people.photo_url when the owner''s projection is rebuilt.';
