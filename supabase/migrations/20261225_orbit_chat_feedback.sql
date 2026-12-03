-- The thumbs up / thumbs down under a chat answer, kept so Orbit's answers can be improved. The browser writes through
-- POST /chat/feedback (orbit-api/routes/chatFeedback.ts); nothing reads it back to the app.
--
-- One row per student and answer: rating 1 (good) or -1 (bad), an optional short line for what was off, and the
-- context needed to look into it (the student's message, the answer's words as shown, the tools it called with the
-- kind of card each showed, the model and the system prompt's version; only what the student saw in that answer). A
-- new rating on the same answer replaces the row; taking it back deletes it. Chats live in the browser, so the
-- conversation and turn are the browser's ids, kept as text.
--
-- Additive only: one new table with its index, RLS (service role only, like every other table) and the updated_at
-- toucher. Not pulled by /sync/pull. The account export reads it with every other user_id table, and deleting the
-- account removes it (on delete cascade).

create table if not exists orbit.chat_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  conversation_id text not null check (char_length(conversation_id) between 1 and 200),
  turn_id text not null check (char_length(turn_id) between 1 and 200),
  rating smallint not null check (rating in (-1, 1)),
  comment text check (comment is null or char_length(comment) <= 500),
  context jsonb not null default '{}'::jsonb check (pg_column_size(context) <= 65536),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, conversation_id, turn_id)
);
comment on table orbit.chat_feedback is
  'Ratings the student gave chat answers, with the question, the answer and the tools, to improve them. Service role only.';

create index if not exists chat_feedback_recent_idx on orbit.chat_feedback (rating, created_at desc);

alter table orbit.chat_feedback enable row level security;
revoke all on table orbit.chat_feedback from public, anon, authenticated;
grant all on table orbit.chat_feedback to service_role;

drop trigger if exists touch_updated_at on orbit.chat_feedback;
create trigger touch_updated_at before update on orbit.chat_feedback
  for each row execute function orbit.touch_updated_at();
