-- The student's conversations with Orbit, in the browser alone until now, held here so they carry on on another device.
-- Private: service role only, in the account's export, and gone with the account. A conversation taken away loses its
-- words at once (orbit-api/ownRecords.ts), not only its place in the list.
--
-- A message is stored once and never changed. An action (a tool the chat ran, or a card waiting for Approve) keeps the
-- browser's own id in action_id, which is no uuid; the row's id is made from it. One left waiting or running belongs to the
-- device it was started on: every pull says 'expired' for it (orbit-api/tables.ts), so no other device can approve or run it.
--
-- Additive only: three new tables with their indexes, RLS and triggers.

create table if not exists orbit.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  title text not null default 'New chat',
  model text,
  archived_at timestamptz,
  pinned_at timestamptz,
  resolved jsonb,
  active_at timestamptz,          -- the last message, which the list is ordered by
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.chat_conversations is
  'A conversation with Orbit. Private to the student. Service role only.';

create index if not exists chat_conversations_sync_idx on orbit.chat_conversations (user_id, updated_at);

alter table orbit.chat_conversations enable row level security;
revoke all on table orbit.chat_conversations from public, anon, authenticated;
grant all on table orbit.chat_conversations to service_role;

drop trigger if exists touch_updated_at on orbit.chat_conversations;
create trigger touch_updated_at before update on orbit.chat_conversations
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.chat_conversations;
create constraint trigger user_marks_ins_del after insert or delete on orbit.chat_conversations
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.chat_conversations;
create constraint trigger user_marks_upd after update on orbit.chat_conversations
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

create table if not exists orbit.chat_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  conversation_id uuid not null references orbit.chat_conversations(id) on delete cascade,
  seq int not null,
  role text not null check (role in ('user', 'assistant', 'system')),
  content jsonb,
  meta text,
  model text,
  output_config jsonb,
  usage jsonb,
  stop_reason text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.chat_messages is
  'One stored message of a conversation, never changed. Private to the student. Service role only.';

create index if not exists chat_messages_conversation_idx on orbit.chat_messages (conversation_id, seq);
create index if not exists chat_messages_sync_idx on orbit.chat_messages (user_id, updated_at);

alter table orbit.chat_messages enable row level security;
revoke all on table orbit.chat_messages from public, anon, authenticated;
grant all on table orbit.chat_messages to service_role;

drop trigger if exists touch_updated_at on orbit.chat_messages;
create trigger touch_updated_at before update on orbit.chat_messages
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.chat_messages;
create constraint trigger user_marks_ins_del after insert or delete on orbit.chat_messages
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.chat_messages;
create constraint trigger user_marks_upd after update on orbit.chat_messages
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

create table if not exists orbit.chat_actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  action_id text not null,
  conversation_id uuid not null references orbit.chat_conversations(id) on delete cascade,
  message_id text,
  tool_name text not null,
  input jsonb,
  status text not null check (status in ('pending', 'running', 'done', 'cancelled', 'expired', 'error')),
  envelope jsonb,
  summary text,
  blocked_reason text,
  expires_at timestamptz,
  origin jsonb,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.chat_actions is
  'A tool the chat ran or a card it asked to approve. Private to the student. Service role only.';

create unique index if not exists chat_actions_action_key on orbit.chat_actions (user_id, action_id);
create index if not exists chat_actions_conversation_idx on orbit.chat_actions (conversation_id);
create index if not exists chat_actions_sync_idx on orbit.chat_actions (user_id, updated_at);

alter table orbit.chat_actions enable row level security;
revoke all on table orbit.chat_actions from public, anon, authenticated;
grant all on table orbit.chat_actions to service_role;

drop trigger if exists touch_updated_at on orbit.chat_actions;
create trigger touch_updated_at before update on orbit.chat_actions
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.chat_actions;
create constraint trigger user_marks_ins_del after insert or delete on orbit.chat_actions
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.chat_actions;
create constraint trigger user_marks_upd after update on orbit.chat_actions
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

-- the per-column forms of the triggers above (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
