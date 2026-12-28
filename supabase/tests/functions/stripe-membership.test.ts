import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { type ApiEnv, makeApiHandler } from '../../functions/orbit-api/api.ts';
import { acceptedWaivers, waiverHash } from '../../functions/orbit-api/routes/membership.ts';
import { MEMBERSHIP_LINK, stripeSigned } from '../../functions/orbit-webhooks/stripe.ts';
import { makeWebhookHandler } from '../../functions/orbit-webhooks/webhooks.ts';
import { BASE as API_BASE, SECRET as API_SECRET, APP, signedInUser } from '../helpers/agents.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-webhooks';
const SECRET = 'whsec_test_placeholder';
const NOW = new Date('2026-12-10T00:00:00Z');

async function sign(raw: string, t = Math.floor(NOW.getTime() / 1000), secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${raw}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `t=${t},v1=${hex}`;
}

const event = (userId: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: `cs_test_${Math.random()}`,
        client_reference_id: userId,
        payment_link: MEMBERSHIP_LINK,
        payment_status: 'paid',
        amount_total: 3000,
        ...over,
      },
    },
  });

let t: TestDb;
let handler: (r: Request) => Promise<Response>;
beforeAll(async () => {
  t = await freshDb();
  handler = makeWebhookHandler({
    db: t.db,
    pubsubToken: 'x',
    unipileSecret: 'y',
    stripeSecret: async () => SECRET,
    now: () => NOW,
  });
});
afterAll(async () => {
  await t.pg.close();
});

const call = async (raw: string, sig?: string) =>
  handler(
    new Request(`${BASE}/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(sig ? { 'stripe-signature': sig } : {}) },
      body: raw,
    }),
  );
const membership = async (userId: string) =>
  (
    await t.db.sql<{ status: string; amount_cents: number | null }>`
    select status, amount_cents from orbit.memberships where user_id = ${userId}::uuid`
  )[0];

describe('a membership paid on Stripe', () => {
  it('a signed, paid checkout on the membership link makes the student a member', async () => {
    // the migration made everyone already there a member: a new student comes after it
    const userId = await makeUser(t.db);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const raw = event(userId);
    const res = await call(raw, await sign(raw));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: 'member' });
    expect(await membership(userId)).toEqual({ status: 'paid', amount_cents: 3000 });
  });

  it('refuses a bad or stale signature, and leaves other checkouts on the account alone', async () => {
    const userId = await makeUser(t.db);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const raw = event(userId);
    expect((await call(raw)).status).toBe(401);
    expect((await call(raw, await sign(raw, undefined, 'whsec_other'))).status).toBe(401);
    expect((await call(raw, await sign(raw, Math.floor(NOW.getTime() / 1000) - 3600))).status).toBe(401);
    const other = event(userId, { payment_link: 'plink_someone_else' });
    expect(await (await call(other, await sign(other))).json()).toMatchObject({ result: 'not_orbit' });
    const unpaid = event(userId, { payment_status: 'unpaid' });
    expect(await (await call(unpaid, await sign(unpaid))).json()).toMatchObject({ result: 'unpaid' });
    expect(await membership(userId)).toBeUndefined();
  });

  it('a free checkout with the code counts too', async () => {
    const userId = await makeUser(t.db);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const raw = event(userId, { payment_status: 'no_payment_required', amount_total: 0 });
    await call(raw, await sign(raw));
    expect((await membership(userId))?.status).toBe('paid');
  });

  it('checks a signature exactly as Stripe documents it', async () => {
    const raw = '{"a":1}';
    expect(await stripeSigned(raw, await sign(raw), SECRET, NOW)).toBe(true);
    expect(await stripeSigned(`${raw} `, await sign(raw), SECRET, NOW)).toBe(false);
    expect(await stripeSigned(raw, null, SECRET, NOW)).toBe(false);
  });
});

// ---- refunds and disputes (trust T4) ------------------------------------------------------------------------------

const paymentEvent = (type: string, object: Record<string, unknown>) =>
  JSON.stringify({ type, data: { object } });
const revoked = async (userId: string) =>
  (
    await t.db.sql<{ revoked: boolean; reason: string | null }>`
    select revoked_at is not null as revoked, revoked_reason as reason from orbit.memberships
     where user_id = ${userId}::uuid`
  )[0];

/** A student who paid on the membership link, with the payment's PaymentIntent. */
async function payer(): Promise<{ userId: string; pi: string }> {
  const userId = await makeUser(t.db);
  await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
  const pi = `pi_test_${Math.random().toString(36).slice(2)}`;
  const raw = event(userId, { payment_intent: pi });
  expect(await (await call(raw, await sign(raw))).json()).toMatchObject({ result: 'member' });
  return { userId, pi };
}
const send = async (raw: string) => (await call(raw, await sign(raw))).json();

describe('a refund or a dispute takes the membership back', () => {
  it('a payment refunded in full revokes it; a part refunded does not', async () => {
    const { userId, pi } = await payer();
    expect(
      await send(paymentEvent('charge.refunded', { id: 'ch_1', payment_intent: pi, refunded: false })),
    ).toMatchObject({ result: 'partial_refund' });
    expect(await revoked(userId)).toEqual({ revoked: false, reason: null });
    expect(
      await send(paymentEvent('charge.refunded', { id: 'ch_1', payment_intent: pi, refunded: true })),
    ).toMatchObject({ result: 'revoked' });
    expect(await revoked(userId)).toEqual({ revoked: true, reason: 'refunded' });
    // a dispute won later never gives back what a refund took
    await send(paymentEvent('charge.dispute.closed', { id: 'dp_x', payment_intent: pi, status: 'won' }));
    expect(await revoked(userId)).toEqual({ revoked: true, reason: 'refunded' });
  });

  it('a dispute revokes it, and a dispute won gives it back', async () => {
    const { userId, pi } = await payer();
    expect(
      await send(
        paymentEvent('charge.dispute.created', { id: 'dp_1', payment_intent: pi, status: 'needs_response' }),
      ),
    ).toMatchObject({ result: 'revoked' });
    expect(await revoked(userId)).toEqual({ revoked: true, reason: 'disputed' });
    expect(
      await send(paymentEvent('charge.dispute.closed', { id: 'dp_1', payment_intent: pi, status: 'won' })),
    ).toMatchObject({ result: 'restored' });
    expect(await revoked(userId)).toEqual({ revoked: false, reason: null });
  });

  it('a dispute lost keeps it gone, and paying again brings it back', async () => {
    const { userId, pi } = await payer();
    await send(paymentEvent('charge.dispute.created', { id: 'dp_2', payment_intent: pi }));
    expect(
      await send(paymentEvent('charge.dispute.closed', { id: 'dp_2', payment_intent: pi, status: 'lost' })),
    ).toMatchObject({ result: 'dispute_closed' });
    expect(await revoked(userId)).toEqual({ revoked: true, reason: 'disputed' });
    const again = event(userId, { payment_intent: `${pi}_again` });
    expect(await send(again)).toMatchObject({ result: 'member' });
    expect(await revoked(userId)).toEqual({ revoked: false, reason: null });
  });

  it('leaves alone payments no membership names, and refuses unsigned refunds', async () => {
    const { userId, pi } = await payer();
    expect(
      await send(
        paymentEvent('charge.refunded', { id: 'ch_o', payment_intent: 'pi_something_else', refunded: true }),
      ),
    ).toMatchObject({ result: 'not_orbit' });
    expect(await send(paymentEvent('charge.refunded', { id: 'ch_n', refunded: true }))).toMatchObject({
      result: 'not_orbit',
    });
    const raw = paymentEvent('charge.refunded', { id: 'ch_1', payment_intent: pi, refunded: true });
    expect((await call(raw)).status).toBe(401);
    expect((await call(raw, await sign(raw, undefined, 'whsec_other'))).status).toBe(401);
    expect(await revoked(userId)).toEqual({ revoked: false, reason: null });
  });
});

// ---- plans that renew: a Stripe subscription ------------------------------------------------------------------------

describe('a plan paid by the month', () => {
  beforeAll(async () => {
    await t.db
      .sql`insert into orbit.membership_plans (id, months, cents, pay_url, payment_link, manage_url) values
      ('month', 1, 3000, 'https://buy.stripe.com/m', 'plink_m', 'https://billing.stripe.com/p/login/x'),
      ('half', 6, 15000, 'https://buy.stripe.com/h', 'plink_h', 'https://billing.stripe.com/p/login/x')`;
  });
  afterAll(async () => {
    await t.db.sql`update orbit.memberships set plan = null`;
    await t.db.sql`delete from orbit.membership_plans`;
  });
  const sub = (type: 'updated' | 'deleted', id: string, status: string) =>
    send(paymentEvent(`customer.subscription.${type}`, { id, object: 'subscription', status }));
  let n = 0;
  async function subscriber() {
    const userId = await makeUser(t.db);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const id = `sub_test_${++n}`;
    const raw = event(userId, { payment_link: 'plink_h', subscription: id, amount_total: 15000 });
    expect(await send(raw)).toMatchObject({ result: 'member' });
    return { userId, id, raw };
  }

  it('makes a member, and stays while Stripe is still trying the card', async () => {
    const { userId, id } = await subscriber();
    expect(
      (
        await t.db.sql`select plan, stripe_subscription as sub, amount_cents as cents from orbit.memberships
                        where user_id = ${userId}::uuid`
      )[0],
    ).toEqual({ plan: 'half', sub: id, cents: 15000 });
    await sub('updated', id, 'past_due');
    await sub('updated', id, 'active');
    expect(await revoked(userId)).toEqual({ revoked: false, reason: null });
  });

  it('ends with the subscription, and an older event or the same checkout told again does not bring it back', async () => {
    const { userId, id, raw } = await subscriber();
    expect(await sub('deleted', id, 'canceled')).toMatchObject({ result: 'revoked' });
    expect(await revoked(userId)).toEqual({ revoked: true, reason: 'ended' });
    expect(await sub('updated', id, 'active')).toMatchObject({ result: 'unchanged' });
    await send(raw);
    expect(await revoked(userId)).toEqual({ revoked: true, reason: 'ended' });
    // a new checkout starts it again, and the old subscription no longer has a say
    await send(event(userId, { payment_link: 'plink_m', subscription: `${id}_again` }));
    await sub('deleted', id, 'canceled');
    expect(await revoked(userId)).toEqual({ revoked: false, reason: null });
  });

  it('stops when a payment is given up on, and comes back when it is paid after all', async () => {
    const { userId, id } = await subscriber();
    expect(await sub('updated', id, 'unpaid')).toMatchObject({ result: 'revoked' });
    expect(await revoked(userId)).toEqual({ revoked: true, reason: 'unpaid' });
    expect(await sub('updated', id, 'active')).toMatchObject({ result: 'restored' });
    expect(await revoked(userId)).toEqual({ revoked: false, reason: null });
  });

  it('leaves alone a subscription to something else the account sells', async () => {
    expect(await sub('deleted', 'sub_other', 'canceled')).toMatchObject({ result: 'unchanged' });
  });

  // ---- refunds and disputes on a plan: the checkout names no payment, only Stripe's customer ----

  const secs = (day: number) => Math.floor(Date.UTC(2026, 11, day) / 1000);
  type Pay = { pi: string; customer: string; day: number };
  /** Payment n of a customer's plan, made on a day of December. */
  const pay = (customer: string, day: number): Pay => ({ pi: `pi_${customer}_${day}`, customer, day });
  const paid = (p: Pay) =>
    send(
      JSON.stringify({
        type: 'payment_intent.succeeded',
        created: secs(p.day),
        data: { object: { id: p.pi, customer: p.customer, created: secs(p.day) } },
      }),
    );
  const refund = (p: Pay, full = true) =>
    send(
      paymentEvent('charge.refunded', {
        id: `ch_${p.pi}`,
        payment_intent: p.pi,
        customer: p.customer,
        created: secs(p.day),
        refunded: full,
      }),
    );
  // a dispute names the payment, never the customer
  const dispute = (p: Pay, what: 'created' | 'closed', status = 'needs_response') =>
    send(paymentEvent(`charge.dispute.${what}`, { id: `dp_${p.pi}`, payment_intent: p.pi, status }));
  const checkout = (userId: string, customer: string, id = `sub_${customer}`) =>
    event(userId, { payment_link: 'plink_m', subscription: id, customer, payment_intent: null });

  /** A member on the monthly plan whose first payment, on the 1st, Stripe has told of. */
  async function planPayer() {
    const userId = await makeUser(t.db);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const customer = `cus_test_${++n}`;
    const first = pay(customer, 1);
    await paid(first);
    const raw = checkout(userId, customer);
    expect(await send(raw)).toMatchObject({ result: 'member' });
    return { userId, customer, first, id: `sub_${customer}`, raw };
  }
  const GOOD = { revoked: false, reason: null };
  const gone = (reason: string) => ({ revoked: true, reason });

  it('a full refund ends access; a part refunded does not, until the parts add up to all of it', async () => {
    const { userId, first, raw } = await planPayer();
    expect(await refund(first, false)).toMatchObject({ result: 'partial_refund' });
    expect(await revoked(userId)).toEqual(GOOD);
    expect(await refund(first)).toMatchObject({ result: 'revoked' });
    expect(await revoked(userId)).toEqual(gone('refunded'));
    // told again, in any order, it stays gone
    await refund(first);
    await paid(first);
    await send(raw);
    expect(await revoked(userId)).toEqual(gone('refunded'));
  });

  it('a refund ends access even when Stripe never told of the payment, or tells of the checkout last', async () => {
    const { userId, customer } = await planPayer();
    await refund(pay(customer, 9));
    expect(await revoked(userId)).toEqual(gone('refunded'));

    const late = await makeUser(t.db);
    await t.db.sql`delete from orbit.memberships where user_id = ${late}::uuid`;
    await refund(pay('cus_late', 2));
    expect(await send(checkout(late, 'cus_late'))).toMatchObject({ result: 'revoked' });
    expect(await revoked(late)).toEqual(gone('refunded'));
  });

  it('an older month refunded leaves the paid one alone, and paying again after a refund gives access back', async () => {
    const { userId, customer, first } = await planPayer();
    const second = pay(customer, 20);
    await paid(second);
    expect(await refund(first)).toMatchObject({ result: 'unchanged' });
    expect(await revoked(userId)).toEqual(GOOD);
    await refund(second);
    expect(await revoked(userId)).toEqual(gone('refunded'));
    expect(await paid(pay(customer, 28))).toMatchObject({ result: 'restored' });
    expect(await revoked(userId)).toEqual(GOOD);
  });

  it('a dispute ends access; won, or only a question from the bank, gives it back; lost does not', async () => {
    for (const [status, after] of [
      ['won', GOOD],
      ['warning_closed', GOOD],
      ['lost', gone('disputed')],
    ] as const) {
      const { userId, first } = await planPayer();
      expect(await dispute(first, 'created')).toMatchObject({ result: 'revoked' });
      expect(await revoked(userId)).toEqual(gone('disputed'));
      await dispute(first, 'closed', status);
      expect(await revoked(userId)).toEqual(after);
      // the opening told again after it closed changes nothing
      await dispute(first, 'created');
      expect(await revoked(userId)).toEqual(after);
    }
  });

  it('a dispute won does not give back what a refund took', async () => {
    const { userId, first } = await planPayer();
    await dispute(first, 'created');
    await refund(first);
    await dispute(first, 'closed', 'won');
    expect(await revoked(userId)).toEqual(gone('refunded'));
  });

  it('a plan that ended stays ended, whatever a payment or a dispute says after', async () => {
    const { userId, customer, first, id } = await planPayer();
    await dispute(first, 'created');
    await sub('deleted', id, 'canceled');
    expect(await revoked(userId)).toEqual(gone('ended'));
    await dispute(first, 'closed', 'won');
    await paid(pay(customer, 15));
    await sub('updated', id, 'unpaid');
    expect(await revoked(userId)).toEqual(gone('ended'));
  });

  it('a refunded plan does not come back only because its subscription is still active', async () => {
    const { userId, first, id } = await planPayer();
    await refund(first);
    await sub('updated', id, 'active');
    expect(await revoked(userId)).toEqual(gone('refunded'));
    await sub('updated', id, 'unpaid');
    await sub('updated', id, 'active');
    expect(await revoked(userId)).toEqual(gone('refunded'));
  });

  it('subscribing again after a refund starts over: the old payments have no say', async () => {
    const { userId, first, customer } = await planPayer();
    await refund(first);
    const again = `${customer}_again`;
    await paid(pay(again, 12));
    expect(await send(checkout(userId, again))).toMatchObject({ result: 'member' });
    await refund(first);
    await dispute(first, 'created');
    expect(await revoked(userId)).toEqual(GOOD);
  });

  it('a free code after a refund is not ended by that refund told again, on a plan or a one-time payment', async () => {
    const api = apiWith({ waiverCodeHash: `${FAKE_SALT}:${await waiverHash(FAKE_SALT, FAKE_CODE)}` });
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const first = pay('cus_code', 3);
    await paid(first);
    await send(checkout(userId, 'cus_code'));
    await refund(first);
    expect((await api('/membership/code', token, { code: FAKE_CODE })).status).toBe(200);
    await refund(first);
    expect(await revoked(userId)).toEqual(GOOD);

    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    await send(event(userId, { payment_intent: 'pi_once' }));
    const once = paymentEvent('charge.refunded', {
      id: 'ch_once',
      payment_intent: 'pi_once',
      refunded: true,
    });
    await send(once);
    expect(await revoked(userId)).toEqual(gone('refunded'));
    expect((await api('/membership/code', token, { code: FAKE_CODE })).status).toBe(200);
    await send(once);
    expect(await revoked(userId)).toEqual(GOOD);
  });

  it('payments for something else the account sells touch nobody, and are forgotten after a week', async () => {
    const { first } = await planPayer();
    const other = pay('cus_other_shop', 4);
    expect(await paid(other)).toMatchObject({ result: 'unchanged' });
    expect(await refund(other)).toMatchObject({ result: 'unchanged' });
    expect(await dispute(pay('cus_unknown', 4), 'created')).toMatchObject({ result: 'not_orbit' });
    await t.db.sql`update orbit.stripe_payments set seen_at = now() - interval '8 days'`;
    await paid(pay('cus_third_shop', 5));
    const kept = await t.db.sql<{ pi: string }>`select payment_intent as pi from orbit.stripe_payments`;
    expect(kept.map((k) => k.pi)).not.toContain(other.pi);
    // a member's payments are kept, however old
    expect(kept.map((k) => k.pi)).toContain(first.pi);
  });

  it('offers the plans with the student on each link, and tells a member which one they pay for', async () => {
    const api = apiWith({});
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    type Status = {
      member: boolean;
      payUrl: string;
      plans: { id: string; months: number; cents: number; payUrl: string }[];
      plan?: { months: number; cents: number; manageUrl?: string };
    };
    const before = (await api<Status>('/membership', token)).body;
    expect(before.member).toBe(false);
    expect(before.plan).toBeUndefined();
    expect(before.plans.map((p) => [p.id, p.months, p.cents])).toEqual([
      ['half', 6, 15000],
      ['month', 1, 3000],
    ]);
    for (const p of before.plans) expect(p.payUrl).toContain(`client_reference_id=${userId}`);
    await send(event(userId, { payment_link: 'plink_m', subscription: 'sub_mine' }));
    expect((await api<Status>('/membership', token)).body).toMatchObject({
      member: true,
      plan: { months: 1, cents: 3000, manageUrl: 'https://billing.stripe.com/p/login/x' },
    });
  });

  it('makes a checkout page under Orbit’s own logo, and a payment on it makes a member', async () => {
    const asked: { url: string; form: URLSearchParams; auth: string | null }[] = [];
    let cents = 3000;
    const stripe = (async (url: string | URL | Request, init?: RequestInit) => {
      asked.push({
        url: String(url),
        form: new URLSearchParams(String(init?.body ?? '')),
        auth: new Headers(init?.headers).get('authorization'),
      });
      return Response.json(
        String(url).includes('/prices?')
          ? { data: [{ id: 'price_month', unit_amount: cents }] }
          : { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' },
      );
    }) as typeof fetch;
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const api = apiWith({ stripeKey: 'sk_placeholder' }, stripe);
    expect(await api('/membership/checkout', token, { plan: 'month' })).toEqual({
      status: 200,
      body: { url: 'https://checkout.stripe.com/c/pay/cs_1' },
    });
    expect(asked[0]!.url).toContain('orbit_month');
    expect(asked[1]!.auth).toBe('Bearer sk_placeholder');
    expect(Object.fromEntries(asked[1]!.form)).toMatchObject({
      mode: 'subscription',
      'line_items[0][price]': 'price_month',
      client_reference_id: userId,
      allow_promotion_codes: 'true',
      'metadata[app]': 'orbit',
      'metadata[plan]': 'month',
      'branding_settings[display_name]': 'Orbit',
      'branding_settings[logo][url]': `${APP}/brand/orbit-checkout.png`,
      success_url: `${APP}/onboarding/pay?paid={CHECKOUT_SESSION_ID}`,
    });
    // another app's page on the same account, or a plan Orbit does not have, makes nobody a member
    for (const metadata of [{}, { app: 'other', plan: 'month' }, { app: 'orbit', plan: 'nope' }])
      expect(await send(event(userId, { payment_link: null, metadata }))).toMatchObject({
        result: 'not_orbit',
      });
    const paid = event(userId, {
      payment_link: null,
      metadata: { app: 'orbit', plan: 'month' },
      subscription: 'sub_own_page',
    });
    expect(await send(paid)).toMatchObject({ result: 'member' });
    expect((await api<{ plan: unknown }>('/membership', token)).body.plan).toMatchObject({ months: 1 });
    // a price that is not the one shown, no key, or an unknown plan: no page, and the app keeps to the plan's link
    cents = 9900;
    expect((await api('/membership/checkout', token, { plan: 'month' })).status).toBe(503);
    expect((await apiWith({})('/membership/checkout', token, { plan: 'month' })).status).toBe(503);
    expect((await api('/membership/checkout', token, { plan: 'nope' })).status).toBe(404);
  });
});

// ---- membership on the server (trust T1) and the waiver code (trust T5) -------------------------------------------

/** orbit-api over the test database, with `env` added to its environment. */
describe('back from Stripe with the session id', () => {
  it('reads the session at once and makes the student a member, only for their own completed session', async () => {
    const sessions: Record<string, Record<string, unknown>> = {};
    const stripe = (async (url: string | URL | Request) => {
      const id = String(url).split('/').pop()!;
      return sessions[id] ? Response.json(sessions[id]) : new Response('{}', { status: 404 });
    }) as typeof fetch;
    const { userId, token } = await signedInUser(t);
    const other = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id in (${userId}::uuid, ${other.userId}::uuid)`;
    const base = { payment_link: MEMBERSHIP_LINK, payment_status: 'paid', amount_total: 3000 };
    sessions.cs_someone_else_000 = {
      ...base,
      id: 'cs_someone_else_000',
      status: 'complete',
      client_reference_id: userId,
    };
    sessions.cs_open_session_0000 = {
      ...base,
      id: 'cs_open_session_0000',
      status: 'open',
      client_reference_id: other.userId,
    };
    sessions.cs_mine_complete_000 = {
      ...base,
      id: 'cs_mine_complete_000',
      status: 'complete',
      client_reference_id: other.userId,
    };
    const api = apiWith({ stripeKey: 'sk_placeholder' }, stripe);
    // another student's session, or one not finished, makes nobody a member
    expect(
      (await api<{ member: boolean }>('/membership', other.token, { paid: 'cs_someone_else_000' })).body
        .member,
    ).toBe(false);
    expect(
      (await api<{ member: boolean }>('/membership', other.token, { paid: 'cs_open_session_0000' })).body
        .member,
    ).toBe(false);
    expect(
      (await api<{ member: boolean }>('/membership', other.token, { paid: 'cs_mine_complete_000' })).body
        .member,
    ).toBe(true);
    expect((await api<{ member: boolean }>('/membership', token)).body.member).toBe(false);
  });
});

function apiWith(env: Partial<ApiEnv>, fetch?: typeof globalThis.fetch) {
  const handler = makeApiHandler({
    env: { sessionSecret: API_SECRET, appUrl: APP, ...env },
    db: t.db,
    take: memoryTake(),
    ...(fetch ? { fetch } : {}),
  });
  return async <T = Record<string, unknown>>(path: string, token: string, body: unknown = {}) => {
    const r = await handler(
      new Request(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: r.status, body: (await r.json()) as T };
  };
}

/** A made-up code for these tests only; the real one is never in the repository. */
const FAKE_CODE = 'test-waiver-not-real';
const FAKE_SALT = 'salt-for-tests';

describe('orbit-api refuses paid features to a non-member', () => {
  let call_: ReturnType<typeof apiWith>;
  beforeAll(async () => {
    // the made-up code's salted hash, injected in place of the ORBIT_WAIVER_CODE_HASH secret
    call_ = apiWith({ waiverCodeHash: `${FAKE_SALT}:${await waiverHash(FAKE_SALT, FAKE_CODE)}` });
  });

  it('a grandfathered member gets through to a paid route', async () => {
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    await t.db.sql`insert into orbit.memberships (user_id, status) values (${userId}::uuid, 'grandfathered')`;
    expect((await call_('/inbox/list', token)).status).toBe(200);
    expect((await call_('/membership', token)).body).toMatchObject({ member: true });
  });

  it('a non-member is refused with 402, and the free routes still answer', async () => {
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    const r = await call_<{ error: { code: string; message: string } }>('/inbox/list', token);
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('membership_required');
    expect(r.body.error.message).toMatch(/^Orbit needs a membership to do this\./);
    expect(r.body.error.message).not.toContain('—');
    expect((await call_('/drafts/compose', token)).status).toBe(402);
    expect((await call_('/goals/list', token)).status).toBe(200);
    const status = await call_<{ member: boolean; payUrl: string }>('/membership', token);
    expect(status.status).toBe(200);
    expect(status.body.member).toBe(false);
    expect(status.body.payUrl).toContain(`client_reference_id=${userId}`);
  });

  it('a membership a refund took back does not count', async () => {
    const { userId, token } = await signedInUser(t);
    await t.db.sql`update orbit.memberships set revoked_at = now(), revoked_reason = 'refunded'
                    where user_id = ${userId}::uuid`;
    expect((await call_('/inbox/list', token)).status).toBe(402);
  });

  it('the waiver code (from the secret) makes a member; a wrong one does not', async () => {
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    expect((await call_('/membership/code', token, { code: 'nope' })).status).toBe(400);
    expect((await call_('/inbox/list', token)).status).toBe(402);
    const ok = await call_('/membership/code', token, { code: `  ${FAKE_CODE.toUpperCase()} ` });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ member: true });
    expect((await membership(userId))?.status).toBe('code');
    expect((await call_('/inbox/list', token)).status).toBe(200);
  });

  it('stops after five tries in an hour, with a plain message', async () => {
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    for (let i = 0; i < 5; i++)
      expect((await call_('/membership/code', token, { code: `wrong-${i}` })).status).toBe(400);
    // the sixth is refused even when it is right
    const r = await call_<{ error: { code: string; message: string } }>('/membership/code', token, {
      code: FAKE_CODE,
    });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('too_many_tries');
    expect(r.body.error.message).toMatch(/wait an hour/i);
    expect(await membership(userId)).toBeUndefined();
  });

  it('accepts no code at all when the secret is missing', async () => {
    const bare = apiWith({});
    const { userId, token } = await signedInUser(t);
    await t.db.sql`delete from orbit.memberships where user_id = ${userId}::uuid`;
    expect((await bare('/membership/code', token, { code: FAKE_CODE })).status).toBe(400);
    expect(await membership(userId)).toBeUndefined();
  });

  it('reads salted entries, several split by commas, and ignores anything else', async () => {
    const h = await waiverHash(FAKE_SALT, FAKE_CODE);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    // salted: the same code under another salt is another hash
    expect(await waiverHash('other-salt', FAKE_CODE)).not.toBe(h);
    expect(await waiverHash(FAKE_SALT, ` ${FAKE_CODE.toUpperCase()}`)).toBe(h);
    expect(acceptedWaivers(` ${FAKE_SALT}:${h.toUpperCase()} , junk, :${h}, s2:abc`)).toEqual([
      { salt: FAKE_SALT, hash: h },
    ]);
    expect(acceptedWaivers(undefined)).toEqual([]);
  });
});
