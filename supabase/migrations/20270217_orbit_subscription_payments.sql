-- Refunds and disputes on a plan that renews. Stripe's checkout names no payment for a subscription, so a refund could
-- not be matched to its membership. What the two share is Stripe's customer: each checkout on a plan's link makes a new
-- one, kept here with the membership.
alter table orbit.memberships add column if not exists stripe_customer text;
create index if not exists memberships_stripe_customer on orbit.memberships (stripe_customer)
  where stripe_customer is not null;

-- One row for each payment Stripe tells of that names a customer (orbit-webhooks /stripe), ids and times only. It says
-- which payment is a member's latest: that one refunded or disputed ends the membership, an older month refunded does
-- not, and paying again gives it back. A dispute names the payment and not the customer, so it is found here too. The
-- Stripe account sells other things: a payment no membership's customer made is deleted after a week.
create table if not exists orbit.stripe_payments (
  payment_intent text primary key,
  customer text not null,
  paid_at timestamptz not null,
  refunded boolean not null default false,
  dispute text check (dispute in ('open', 'over')),
  seen_at timestamptz not null default now()
);
create index if not exists stripe_payments_customer on orbit.stripe_payments (customer, paid_at desc);
alter table orbit.stripe_payments enable row level security;
revoke all on orbit.stripe_payments from public, anon, authenticated;
