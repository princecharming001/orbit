-- The student's reminders ("Send Dana the deck by Friday"), kept in the browser alone until now: the server holds them
-- too, so they reach the student's other devices. The browser writes through /sync/push (orbit-api/ownRecords.ts) and
-- reads through /sync/pull (orbit-api/tables.ts); a reminder removed sets deleted_at, which pull sends as a deletion.
--
-- match_key is set only on a reminder that was in a browser before this table was: what it came from, who it is about
-- and its words. A second device holding the same reminder finds the first one's row by it instead of adding another.
--
-- Additive only: one new table with its indexes, RLS and triggers.

create table if not exists orbit.action_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  person_id uuid references orbit.people(id) on delete set null,
  chat_id uuid references orbit.chats(id) on delete set null,
  text text not null,
  due_at timestamptz,
  status text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  source_table text,
  source_id text,
  match_key text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.action_items is
  'The reminders a student has, open and done (deleted_at takes one away). Service role only.';

create unique index if not exists action_items_match_key
  on orbit.action_items (user_id, match_key) where deleted_at is null and match_key is not null;
create index if not exists action_items_person_idx on orbit.action_items (person_id);
create index if not exists action_items_chat_idx on orbit.action_items (chat_id);
create index if not exists action_items_sync_idx on orbit.action_items (user_id, updated_at);

alter table orbit.action_items enable row level security;
revoke all on table orbit.action_items from public, anon, authenticated;
grant all on table orbit.action_items to service_role;

drop trigger if exists touch_updated_at on orbit.action_items;
create trigger touch_updated_at before update on orbit.action_items
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.action_items;
create constraint trigger user_marks_ins_del after insert or delete on orbit.action_items
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.action_items;
create constraint trigger user_marks_upd after update on orbit.action_items
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

-- the per-column forms of the triggers above (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
