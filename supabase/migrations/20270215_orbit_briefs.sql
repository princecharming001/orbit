-- The day's brief, the welcome brief and the week's recap, in the browser alone until now. One live row per student, kind
-- and day; the newest one built stands (orbit-api/ownRecords.ts joins a second device's onto it).
--
-- Additive only: one new table with its indexes, RLS and triggers.

create table if not exists orbit.briefs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  kind text not null check (kind in ('welcome', 'daily', 'recap')),
  brief_date date not null,
  generated_at timestamptz not null default now(),
  opened_at timestamptz,
  data jsonb not null default '{}'::jsonb,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.briefs is
  'The brief of one day, the welcome one, or the recap of a week. Service role only.';

create unique index if not exists briefs_live_key
  on orbit.briefs (user_id, kind, brief_date) where deleted_at is null;
create index if not exists briefs_sync_idx on orbit.briefs (user_id, updated_at);

alter table orbit.briefs enable row level security;
revoke all on table orbit.briefs from public, anon, authenticated;
grant all on table orbit.briefs to service_role;

drop trigger if exists touch_updated_at on orbit.briefs;
create trigger touch_updated_at before update on orbit.briefs
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.briefs;
create constraint trigger user_marks_ins_del after insert or delete on orbit.briefs
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.briefs;
create constraint trigger user_marks_upd after update on orbit.briefs
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

-- the per-column forms of the triggers above (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
