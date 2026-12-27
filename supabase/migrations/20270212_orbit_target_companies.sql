-- The companies a student is going for, with the plan built for each posting: in the browser alone until now, held here
-- too so they reach the student's other devices. Written through /sync/push (orbit-api/ownRecords.ts), read through
-- /sync/pull (orbit-api/tables.ts).
--
-- Two target companies are the same when their names are the same company to core's normalizeCompany ("Stripe, Inc." and
-- "stripe"), as the browser has always judged it; the push joins them (ownRecords.ts), so there is no rule here for it.
--
-- A plan may be for a company that is only being looked at and is not a target, so target_company_id names no table. Its
-- id in the browser is a phrase (the company and the role); plan_key holds it, and the row's id is made from it.
--
-- Additive only: two new tables with their indexes, RLS and triggers.

create table if not exists orbit.target_companies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  org_id uuid references orbit.organizations(id) on delete set null,
  name_raw text not null,
  priority smallint not null default 2 check (priority between 1 and 3),
  status text not null default 'researching'
    check (status in ('researching', 'applied', 'interviewing', 'offer', 'closed')),
  status_changed_at timestamptz,
  deadline text,
  notes text,
  role text,
  team text,
  posting_url text,
  posting_seen_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.target_companies is
  'The companies a student is going for (deleted_at takes one off the list). Service role only.';

create index if not exists target_companies_org_idx on orbit.target_companies (org_id);
create index if not exists target_companies_sync_idx on orbit.target_companies (user_id, updated_at);

alter table orbit.target_companies enable row level security;
revoke all on table orbit.target_companies from public, anon, authenticated;
grant all on table orbit.target_companies to service_role;

drop trigger if exists touch_updated_at on orbit.target_companies;
create trigger touch_updated_at before update on orbit.target_companies
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.target_companies;
create constraint trigger user_marks_ins_del after insert or delete on orbit.target_companies
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.target_companies;
create constraint trigger user_marks_upd after update on orbit.target_companies
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

create table if not exists orbit.target_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references orbit.users(id) on delete cascade,
  target_company_id uuid not null,
  plan_key text,
  built_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table orbit.target_plans is
  'The plan built for one posting at one company: who to write to, and when. Service role only.';

create index if not exists target_plans_company_idx on orbit.target_plans (user_id, target_company_id);
create index if not exists target_plans_sync_idx on orbit.target_plans (user_id, updated_at);

alter table orbit.target_plans enable row level security;
revoke all on table orbit.target_plans from public, anon, authenticated;
grant all on table orbit.target_plans to service_role;

drop trigger if exists touch_updated_at on orbit.target_plans;
create trigger touch_updated_at before update on orbit.target_plans
  for each row execute function orbit.touch_updated_at();

drop trigger if exists user_marks_ins_del on orbit.target_plans;
create constraint trigger user_marks_ins_del after insert or delete on orbit.target_plans
  deferrable initially deferred for each row execute function orbit.mark_user_change();
drop trigger if exists user_marks_upd on orbit.target_plans;
create constraint trigger user_marks_upd after update on orbit.target_plans
  deferrable initially deferred for each row
  when ((to_jsonb(old) - 'updated_at') is distinct from (to_jsonb(new) - 'updated_at'))
  execute function orbit.mark_user_change();

-- the per-column forms of the triggers above (20270115_orbit_speed_marks)
select orbit.rebuild_change_triggers();
