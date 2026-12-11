-- Membership taken back: a payment refunded in full, or disputed (a chargeback), ends the membership it bought. The
-- Stripe webhook (orbit-webhooks /stripe) sets revoked_at and why; a dispute the owner wins clears it again. orbit-api
-- counts a row as a member only while revoked_at is null. The payment's PaymentIntent is kept with the row, because a
-- refund or a dispute names the payment, not the checkout.
alter table orbit.memberships
  add column if not exists stripe_payment_intent text unique,
  add column if not exists revoked_at timestamptz,
  add column if not exists revoked_reason text check (revoked_reason in ('refunded', 'disputed'));
