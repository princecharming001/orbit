-- Send to many: the people picked, the drafts written for them and how they are split into groups. In the browser alone
-- until now, held here too. The two lists of ids name rows that may be in one browser only (a draft not sent yet), so
-- they reference no table; `data` holds every other field of the browser's row.
--
-- Additive only: one new table with its index, RLS and triggers.

create table if not exists orbit.send_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  name text not null default '',
  person_ids uuid[] not null default '{}',
  draft_ids uuid[] not null default '{}',
  data jsonb not null default '{}'::jsonb,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.send_batches is
  'Send to many: one batch of people and their drafts (deleted_at when it is thrown away). Service role only.';

create index if not exists send_batches_sync_idx on orbit.send_batches (user_id, updated_at);

alter table orbit.send_batches enable row level security;
revoke all on table orbit.send_batches from public, anon, authenticated;
grant all on table orbit.send_batches to service_role;

drop trigger if exists touch_updated_at on orbit.send_batches;
create trigger touch_updated_at before update on orbit.send_batches
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.send_batches;
create constraint trigger user_marks_ins_del after insert or delete on orbit.send_batches
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.send_batches;
create constraint trigger user_marks_upd after update on orbit.send_batches
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

-- the per-column forms of the triggers above (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
