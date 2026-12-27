-- Membership by the month: what the pay step offers, and the Stripe subscription behind a membership. A plan is a
-- Stripe payment link for a price that renews (membership_plans, one row each, filled in once the links exist: with no
-- active row the pay step offers the first payment link as before). orbit-webhooks makes a checkout on one of these
-- links a membership, and ends it when Stripe says the subscription is over ('ended') or no longer paid ('unpaid').
-- A row counts as a member the same way as ever: revoked_at is null.
create table if not exists orbit.membership_plans (
  id text primary key,
  months int not null check (months > 0),
  cents int not null check (cents > 0),
  -- Stripe's page, and its payment link's id (plink_...), which a completed checkout names
  pay_url text not null,
  payment_link text not null unique,
  -- Stripe's page where a member changes their card or cancels
  manage_url text,
  active boolean not null default true
);
alter table orbit.membership_plans enable row level security;
revoke all on orbit.membership_plans from public, anon, authenticated;

alter table orbit.memberships
  add column if not exists stripe_subscription text unique,
  add column if not exists plan text references orbit.membership_plans (id);
alter table orbit.memberships drop constraint if exists memberships_revoked_reason_check;
alter table orbit.memberships add constraint memberships_revoked_reason_check
  check (revoked_reason in ('refunded', 'disputed', 'ended', 'unpaid'));
