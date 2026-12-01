-- Cold pitches kept out of suggestions (packages/core/src/text/coldPitch.ts). People who wrote to the student to sell
-- something are never suggested: no follow-up, no draft, no Needs you, no Discover pick, no warm path. They stay in
-- People, findable by name.
--
--   people.cold_pitch     {verdict: 'pitch'|'not', by: 'orbit'|'student', reasons?: text[], at}; null when nobody
--                         said. Orbit sets and clears its own ('orbit'); the student's word ('student') is final.
--                         Pushed from the app (the person page's "Not a cold pitch" and "This is a cold pitch").
--   threads.content_type  LinkedIn's kind of conversation as Unipile reports it: 'inmail', 'sponsored' (an ad) or
--                         'linkedin_offer'; null for an ordinary chat and for mail.
-- Additive: two nullable columns.

alter table orbit.people add column if not exists cold_pitch jsonb
  check (cold_pitch is null or (cold_pitch->>'verdict' in ('pitch', 'not') and cold_pitch->>'by' in ('orbit', 'student')));
comment on column orbit.people.cold_pitch is
  'whether they cold-pitched the student: {verdict pitch|not, by orbit|student, reasons, at}; the student''s word is final';

alter table orbit.threads add column if not exists content_type text;
comment on column orbit.threads.content_type is
  'a LinkedIn conversation''s kind from Unipile (inmail, sponsored, linkedin_offer); null for an ordinary chat or mail';
