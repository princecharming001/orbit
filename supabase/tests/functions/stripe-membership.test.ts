import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeHash } from '../../functions/orbit-api/routes/membership.ts';
import { MEMBERSHIP_LINK, stripeSigned } from '../../functions/orbit-webhooks/stripe.ts';
import { makeWebhookHandler } from '../../functions/orbit-webhooks/webhooks.ts';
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

  it('knows the waiver code only by its hash, in any case and spacing', async () => {
    expect(await codeHash(' eggnog99 ')).toBe(
      '78d07f0debe182ff0f56323699576a3a3cd209317b0738d058d5f4172ca0dee2',
    );
  });
});
