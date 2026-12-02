-- The suggestion strip on Drafts: one tile per exact next action ("Email Isa about product roles at Stealth Startup",
-- "LinkedIn connection request to Lena", "Follow up with Marcus on your Oct 12 email", "Thank Tom for the chat"),
-- derived in the browser from synced data (core suggestions/nextAction.ts). The X on a tile puts that one action away
-- in one click; this table keeps what was put away, so it stays away on every device of the student's.
--
-- A row is one dismissal of one action, under the action's key (stable while the situation lasts: "first:<person>",
-- "follow_up:<chat>:<day of the last message>", "thank_you:<chat>"). Undo sets deleted_at, which /sync/pull sends as a
-- deletion; dismissing the same action again makes a new row. The browser writes through /sync/push
-- (orbit-api/sync.ts PUSH.action_dismissals) and reads through /sync/pull (orbit-api/tables.ts).
--
-- Additive only: one new table with its indexes, RLS, the updated_at toucher and the user_marks triggers every pulled
-- table has (20261121_orbit_user_marks), so a dismissal on one device makes the others pull.

create table if not exists orbit.action_dismissals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  person_id uuid references orbit.people(id) on delete cascade,
  action_key text not null check (char_length(action_key) between 1 and 300),
  kind text not null
    check (kind in ('email', 'linkedin_connect', 'linkedin_message', 'follow_up', 'intro_ask', 'thank_you')),
  dismissed_at timestamptz not null default now(),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.action_dismissals is
  'Suggestion strip: next actions the student put away (one row per dismissal; Undo sets deleted_at). Service role only.';

-- one live dismissal per action
create unique index if not exists action_dismissals_live_key
  on orbit.action_dismissals (user_id, action_key) where deleted_at is null;
create index if not exists action_dismissals_sync_idx on orbit.action_dismissals (user_id, updated_at);
create index if not exists action_dismissals_person_idx on orbit.action_dismissals (person_id);

alter table orbit.action_dismissals enable row level security;
revoke all on table orbit.action_dismissals from public, anon, authenticated;
grant all on table orbit.action_dismissals to service_role;

drop trigger if exists touch_updated_at on orbit.action_dismissals;
create trigger touch_updated_at before update on orbit.action_dismissals
  for each row execute function orbit.touch_updated_at();

-- /sync/pull returns it: a change moves the student's "changed" mark, as on every pulled table
drop trigger if exists user_marks_ins_del on orbit.action_dismissals;
create constraint trigger user_marks_ins_del after insert or delete on orbit.action_dismissals
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.action_dismissals;
create constraint trigger user_marks_upd after update on orbit.action_dismissals
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();
