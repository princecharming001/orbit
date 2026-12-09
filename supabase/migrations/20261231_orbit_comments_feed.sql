-- Comments as one feed (plan 46, the redesign). Additive only, on the tables 20261230_orbit_comments.sql made:
--
--   comment_posts      the author's photo; a private message to the author drafted with the comment, and what became of
--                      it (sent from the student's own LinkedIn through orbit.drafts, like any message they send); the
--                      person and pipeline card the author became; when the author wrote to the student after a
--                      comment (they join the pipeline then too)
--   comment_settings   whether the student has set their focus themselves (Orbit fills it in from setup only before)
--
-- The daily cap keeps its range (1 to 5): COMMENT_CAPS.perDay holds it in code as well.

alter table orbit.comment_posts
  add column if not exists author_photo text,
  add column if not exists dm_draft text check (dm_draft is null or char_length(dm_draft) <= 300),
  add column if not exists dm_text text,
  -- sent | queued (LinkedIn was busy: the send job tries again) | failed
  add column if not exists dm_status text check (dm_status is null or dm_status in ('sent', 'queued', 'failed')),
  add column if not exists dm_error text,
  add column if not exists dm_draft_id uuid,
  add column if not exists dm_sent_at timestamptz,
  add column if not exists person_id uuid references orbit.people(id) on delete set null,
  add column if not exists chat_id uuid references orbit.chats(id) on delete set null,
  add column if not exists author_reached_at timestamptz;

alter table orbit.comment_settings
  add column if not exists focus_set_at timestamptz;

-- the feed: drafted posts still waiting, best first, a page at a time (keyset on score, created_at, id)
create index if not exists comment_posts_feed_idx on orbit.comment_posts (user_id, score desc, created_at desc, id desc)
  where status in ('ready', 'posting', 'failed') and draft is not null;
-- an author who writes to the student: was a comment of theirs on that author's post lately
create index if not exists comment_posts_posted_author_idx on orbit.comment_posts (user_id, author_id)
  where status = 'posted' and author_id is not null;
