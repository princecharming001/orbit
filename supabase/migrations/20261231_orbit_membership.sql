-- Membership: $30 once, paid on Stripe's page (a payment link), or a code. Everyone with an account before this is a
-- member already. The Stripe webhook (orbit-webhooks /stripe) writes 'paid'; the code route writes 'code'.
create table if not exists orbit.memberships (
  user_id uuid primary key references orbit.users (id) on delete cascade,
  status text not null check (status in ('paid', 'code', 'grandfathered')),
  stripe_session text unique,
  amount_cents int,
  created_at timestamptz not null default now()
);
alter table orbit.memberships enable row level security;
revoke all on orbit.memberships from public, anon, authenticated;

insert into orbit.memberships (user_id, status)
select id, 'grandfathered' from orbit.users where deleted_at is null
on conflict (user_id) do nothing;
