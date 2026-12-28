-- What students tell Orbit about the app: "/fb the map is slow" typed to Orbi (components/mascot) is kept here with
-- who said it, when, and the page they were on. The browser writes through POST /feedback; the owner reads the list
-- back through GET /admin/feedback (orbit-api/routes/feedback.ts). Nobody else can read it.
--
-- `id` is made by the browser, so a note that was sent twice (a lost answer, a retry when back online) is kept once.
--
-- Its screenshots are in orbit.feedback_shots, shrunk by the browser first (at most 1 MB each), and go with the note.
--
-- Additive only: two new tables with their indexes and RLS (service role only, like every other table). Not pulled by
-- /sync/pull. The account export reads it with every other user_id table, and deleting the account removes it.

create table if not exists orbit.feedback (
  id uuid primary key,
  user_id uuid not null references orbit.users(id) on delete cascade,
  text text not null check (char_length(btrim(text)) between 1 and 2000),
  page text check (page is null or char_length(page) <= 200),
  said_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
comment on table orbit.feedback is
  'What students told Orbi with /fb: their words, who, when and on which page. Service role only.';

create index if not exists feedback_recent_idx on orbit.feedback (said_at desc);
create index if not exists feedback_user_idx on orbit.feedback (user_id, said_at desc);

alter table orbit.feedback enable row level security;
revoke all on table orbit.feedback from public, anon, authenticated;
grant all on table orbit.feedback to service_role;

create table if not exists orbit.feedback_shots (
  id uuid primary key default gen_random_uuid(),
  feedback_id uuid not null references orbit.feedback(id) on delete cascade,
  user_id uuid not null references orbit.users(id) on delete cascade,
  place int not null,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  w int not null check (w > 0),
  h int not null check (h > 0),
  bytes bytea not null check (octet_length(bytes) between 1 and 1000000),
  created_at timestamptz not null default now(),
  unique (feedback_id, place)
);
comment on table orbit.feedback_shots is 'Screenshots sent with a /fb note. Service role only.';

create index if not exists feedback_shots_user_idx on orbit.feedback_shots (user_id, created_at desc);

alter table orbit.feedback_shots enable row level security;
revoke all on table orbit.feedback_shots from public, anon, authenticated;
grant all on table orbit.feedback_shots to service_role;
