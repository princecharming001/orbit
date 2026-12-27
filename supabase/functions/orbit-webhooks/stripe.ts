/**
 * Stripe: a paid membership. Stripe calls /stripe when a checkout on the membership payment link completes; the
 * student's id rides in `client_reference_id` (the app puts it on the link). A checkout on one of the plans' links
 * (orbit.membership_plans) starts a subscription: the membership lasts until Stripe says it is over
 * (`customer.subscription.deleted`) or that it stopped trying to charge for it (`customer.subscription.updated`,
 * `unpaid`), and comes back if that is paid after all. While Stripe is still retrying a card (`past_due`) nothing
 * changes.
 *
 * A payment refunded in full (`charge.refunded`) or disputed (`charge.dispute.created`) takes the membership back; a
 * dispute that closes without the money going back (`charge.dispute.closed`, `won` or `warning_closed`) returns it. A
 * one-time payment is found by the PaymentIntent its checkout named. A plan's checkout names none, so its payments
 * (`payment_intent.succeeded`, the first and every renewal) are kept by customer in orbit.stripe_payments, and the
 * membership follows the latest of them (`settle`): events may come twice or in any order and end the same way.
 *
 * The signature is checked the way Stripe documents it: HMAC-SHA256 of "<t>.<raw body>" with the endpoint's secret,
 * compared with each v1 value, and a timestamp no more than five minutes off.
 */
import type { Db } from '../_shared/db.ts';
import { queueFirstImport } from '../_shared/firstImport.ts';

/** The membership's payment link: the Stripe account sells other things too, and those checkouts are not Orbit's. */
export const MEMBERSHIP_LINK = 'plink_1UkuMkI5fNe0X1aoNm5dhu6P';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOLERANCE_S = 300;

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Whether `header` (Stripe-Signature) signs `raw` with `secret`, within five minutes of `now`. */
export async function stripeSigned(
  raw: string,
  header: string | null,
  secret: string,
  now: Date,
): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!t || !/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(now.getTime() / 1000 - Number(t)) > TOLERANCE_S) return false;
  const want = await hmacHex(secret, `${t}.${raw}`);
  return sigs.some((s) => sameText(s, want));
}

interface CheckoutSession {
  id?: string;
  client_reference_id?: string | null;
  payment_link?: string | null;
  payment_status?: string;
  payment_intent?: string | null;
  /** Stripe's customer: a checkout on a plan's link makes a new one */
  customer?: string | null;
  /** the subscription a checkout on a plan's link started */
  subscription?: string | { id?: string } | null;
  amount_total?: number | null;
  metadata?: Record<string, string>;
}

/** The parts of a Charge, a Dispute, a PaymentIntent (payment_intent.succeeded) and a Subscription read here. */
interface ChargeOrDispute {
  id?: string;
  object?: string;
  payment_intent?: string | null;
  customer?: string | null;
  /** when Stripe made it, in seconds */
  created?: number;
  /** a Charge: refunded in full */
  refunded?: boolean;
  /** a Dispute: needs_response, under_review, won, lost, ...; a Subscription: active, past_due, unpaid, canceled, ... */
  status?: string;
}

type StripeEvent = { type?: string; created?: number; data?: { object?: CheckoutSession & ChargeOrDispute } };

type Outcome = { userId: string | null; result: string };

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const at = (seconds: number | undefined): string =>
  new Date(typeof seconds === 'number' ? seconds * 1000 : Date.now()).toISOString();

/**
 * Put a plan's membership where its customer's latest payment says: taken back while that one is refunded or disputed,
 * good again once it is not (a dispute won, or a renewal paid since). A membership that ended with its subscription, or
 * that Stripe gave up charging for, is left as it is: only a new checkout, or that payment made, changes those.
 */
async function settle(db: Db, customer: string | null): Promise<Outcome> {
  if (!customer) return { userId: null, result: 'unchanged' };
  const taken = await db.sql<{ user_id: string }>`
    with latest as (select refunded, dispute from orbit.stripe_payments
                     where customer = ${customer} order by paid_at desc limit 1)
    update orbit.memberships m
       set revoked_at = coalesce(m.revoked_at, now()),
           revoked_reason = case when latest.refunded then 'refunded' else 'disputed' end
      from latest
     where m.stripe_customer = ${customer} and (latest.refunded or latest.dispute = 'open')
       and (m.revoked_at is null or m.revoked_reason in ('refunded', 'disputed'))
    returning m.user_id::text`;
  if (taken[0]) return { userId: taken[0].user_id, result: 'revoked' };
  const back = await db.sql<{ user_id: string }>`
    with latest as (select refunded, dispute from orbit.stripe_payments
                     where customer = ${customer} order by paid_at desc limit 1)
    update orbit.memberships m set revoked_at = null, revoked_reason = null
      from latest
     where m.stripe_customer = ${customer} and not latest.refunded and latest.dispute is distinct from 'open'
       and m.revoked_reason in ('refunded', 'disputed')
    returning m.user_id::text`;
  if (!back[0]) return { userId: null, result: 'unchanged' };
  // a member again: the first import of their mail, if it never ran (the job does nothing once it is complete)
  await queueFirstImport(db, back[0].user_id);
  return { userId: back[0].user_id, result: 'restored' };
}

/**
 * A payment went through. The first one of a plan may be told before its checkout is, so it is kept whoever made it;
 * one no membership's customer made is something else the account sold, and goes after a week (Stripe retries an event
 * for three days).
 */
async function paid(db: Db, event: StripeEvent): Promise<Outcome> {
  const o = event.data?.object ?? {};
  const pi = text(o.id);
  const customer = text(o.customer);
  if (!pi || !customer) return { userId: null, result: 'not_orbit' };
  await db.sql`
    insert into orbit.stripe_payments (payment_intent, customer, paid_at)
    values (${pi}, ${customer}, ${at(event.created ?? o.created)}::timestamptz)
    on conflict (payment_intent) do nothing`;
  await db.sql`
    delete from orbit.stripe_payments p
     where p.seen_at < now() - interval '7 days'
       and not exists (select 1 from orbit.memberships m where m.stripe_customer = p.customer)`;
  return settle(db, customer);
}

/**
 * A refund or a dispute. A payment no membership names, and no plan's customer made, is something else the account
 * sold, and is left alone.
 */
async function paymentEvent(db: Db, event: StripeEvent): Promise<Outcome> {
  const o = event.data?.object ?? {};
  const pi = text(o.payment_intent);
  if (!pi) return { userId: null, result: 'not_orbit' };
  if (event.type === 'charge.refunded') {
    // a part refunded is a goodwill gesture; only the whole payment back (at once or in parts) ends the membership
    if (o.refunded !== true) return { userId: null, result: 'partial_refund' };
    const rows = await db.sql<{ user_id: string }>`
      update orbit.memberships set revoked_at = coalesce(revoked_at, now()), revoked_reason = 'refunded'
       where stripe_payment_intent = ${pi} returning user_id::text`;
    if (rows[0]) return { userId: rows[0].user_id, result: 'revoked' };
    const customer = text(o.customer);
    if (!customer) return { userId: null, result: 'not_orbit' };
    await db.sql`
      insert into orbit.stripe_payments (payment_intent, customer, paid_at, refunded)
      values (${pi}, ${customer}, ${at(o.created)}::timestamptz, true)
      on conflict (payment_intent) do update set refunded = true`;
    return settle(db, customer);
  }
  if (event.type === 'charge.dispute.created') {
    const rows = await db.sql<{ user_id: string }>`
      update orbit.memberships set revoked_at = coalesce(revoked_at, now()),
             revoked_reason = case when revoked_reason = 'refunded' then 'refunded' else 'disputed' end
       where stripe_payment_intent = ${pi} returning user_id::text`;
    if (rows[0]) return { userId: rows[0].user_id, result: 'revoked' };
    // told again after the dispute closed, it does not open it again
    const known = await db.sql<{ customer: string }>`
      update orbit.stripe_payments set dispute = coalesce(dispute, 'open')
       where payment_intent = ${pi} returning customer`;
    return known[0] ? settle(db, known[0].customer) : { userId: null, result: 'not_orbit' };
  }
  // charge.dispute.closed: won, or a bank's question that went no further, gives back what the dispute took (never what
  // a refund took); lost keeps it gone
  if (o.status !== 'won' && o.status !== 'warning_closed') return { userId: null, result: 'dispute_closed' };
  const rows = await db.sql<{ user_id: string }>`
    update orbit.memberships set revoked_at = null, revoked_reason = null
     where stripe_payment_intent = ${pi} and revoked_reason = 'disputed' returning user_id::text`;
  if (rows[0]) {
    // a member again: the first import of their mail, if it never ran (the job does nothing once it is complete)
    await queueFirstImport(db, rows[0].user_id);
    return { userId: rows[0].user_id, result: 'restored' };
  }
  const known = await db.sql<{ customer: string }>`
    update orbit.stripe_payments set dispute = 'over' where payment_intent = ${pi} returning customer`;
  return settle(db, known[0]?.customer ?? null);
}

/**
 * A subscription changed or ended: its membership ends with it. One that was only unpaid comes back when it is paid; one
 * that ended does not, whatever is told after it (an older event, a dispute won): a new checkout starts it again.
 */
async function subscriptionEvent(db: Db, event: StripeEvent): Promise<Outcome> {
  const { id, status } = event.data?.object ?? {};
  if (!id) return { userId: null, result: 'not_orbit' };
  const over =
    event.type === 'customer.subscription.deleted' ||
    status === 'canceled' ||
    status === 'incomplete_expired';
  if (over || status === 'unpaid' || status === 'paused') {
    const reason = over ? 'ended' : 'unpaid';
    const rows = await db.sql<{ user_id: string }>`
      update orbit.memberships set revoked_at = coalesce(revoked_at, now()), revoked_reason = ${reason}
       where stripe_subscription = ${id} and revoked_reason is distinct from 'ended'
      returning user_id::text`;
    return rows[0] ? { userId: rows[0].user_id, result: 'revoked' } : { userId: null, result: 'unchanged' };
  }
  if (status !== 'active' && status !== 'trialing') return { userId: null, result: 'unchanged' };
  const rows = await db.sql<{ user_id: string; customer: string | null }>`
    update orbit.memberships set revoked_at = null, revoked_reason = null
     where stripe_subscription = ${id} and revoked_reason = 'unpaid'
    returning user_id::text, stripe_customer as customer`;
  if (!rows[0]) return { userId: null, result: 'unchanged' };
  // paid up, but the latest payment may itself have been refunded since
  if ((await settle(db, rows[0].customer)).result === 'revoked')
    return { userId: rows[0].user_id, result: 'unchanged' };
  await queueFirstImport(db, rows[0].user_id);
  return { userId: rows[0].user_id, result: 'restored' };
}

/**
 * A completed checkout makes its student a member; a refund or a dispute on that payment takes it back (above), and so
 * does the end of the subscription it started.
 * Anything else is acknowledged and left alone.
 */
export async function stripeEvent(db: Db, event: StripeEvent): Promise<Outcome> {
  if (event.type === 'payment_intent.succeeded') return paid(db, event);
  if (
    event.type === 'charge.refunded' ||
    event.type === 'charge.dispute.created' ||
    event.type === 'charge.dispute.closed'
  )
    return paymentEvent(db, event);
  if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted')
    return subscriptionEvent(db, event);
  if (
    event.type !== 'checkout.session.completed' &&
    event.type !== 'checkout.session.async_payment_succeeded'
  )
    return { userId: null, result: 'ignored' };
  const s = event.data?.object ?? {};
  const [plan] = s.payment_link
    ? await db.sql<{
        id: string;
      }>`select id from orbit.membership_plans where payment_link = ${s.payment_link}`
    : s.metadata?.app === 'orbit' && s.metadata.plan
      ? // a page orbit-api made (routes/membership.ts): it comes from no link, and carries Orbit's name and the plan
        await db.sql<{ id: string }>`select id from orbit.membership_plans where id = ${s.metadata.plan}`
      : [];
  if (!plan && s.payment_link !== MEMBERSHIP_LINK) return { userId: null, result: 'not_orbit' };
  const userId = s.client_reference_id && UUID.test(s.client_reference_id) ? s.client_reference_id : null;
  if (!userId) return { userId: null, result: 'no_user' };
  // 'no_payment_required' is a checkout the free code brought to $0
  if (s.payment_status !== 'paid' && s.payment_status !== 'no_payment_required')
    return { userId, result: 'unpaid' };
  const known = await db.sql<{ id: string }>`select id from orbit.users where id = ${userId}::uuid`;
  if (!known.length) return { userId: null, result: 'unknown_user' };
  const subscription = (typeof s.subscription === 'string' ? s.subscription : s.subscription?.id) || null;
  // a membership that was taken back or ended is bought again by a new payment; a new subscription replaces the one
  // before it. The same checkout told twice changes nothing, so an old one cannot bring back what has ended since.
  await db.sql`
    insert into orbit.memberships
      (user_id, status, stripe_session, stripe_payment_intent, amount_cents, stripe_subscription, stripe_customer, plan)
    values (${userId}::uuid, 'paid', ${s.id ?? null}, ${s.payment_intent ?? null}, ${s.amount_total ?? null},
            ${subscription}, ${subscription ? text(s.customer) : null}, ${plan?.id ?? null})
    on conflict (user_id) do update
      set status = 'paid', stripe_session = excluded.stripe_session,
          stripe_payment_intent = excluded.stripe_payment_intent, amount_cents = excluded.amount_cents,
          stripe_subscription = excluded.stripe_subscription, stripe_customer = excluded.stripe_customer,
          plan = excluded.plan,
          revoked_at = null, revoked_reason = null
      where orbit.memberships.stripe_session is distinct from excluded.stripe_session
        and (orbit.memberships.status <> 'paid' or orbit.memberships.revoked_at is not null
             or excluded.stripe_subscription is not null)`;
  // the payment may have been refunded or disputed before this was told
  if (subscription && (await settle(db, text(s.customer))).result === 'revoked')
    return { userId, result: 'revoked' };
  // the first import of their mail starts now that they are a member, not when they signed in
  await queueFirstImport(db, userId);
  return { userId, result: 'member' };
}
