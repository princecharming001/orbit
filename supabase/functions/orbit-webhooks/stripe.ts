/**
 * Stripe: a paid membership. Stripe calls /stripe when a checkout on the membership payment link completes; the
 * student's id rides in `client_reference_id` (the app puts it on the link). The signature is checked the way Stripe
 * documents it: HMAC-SHA256 of "<t>.<raw body>" with the endpoint's secret, compared with each v1 value, and a
 * timestamp no more than five minutes off.
 */
import type { Db } from '../_shared/db.ts';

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
  amount_total?: number | null;
  metadata?: Record<string, string>;
}

/** A completed checkout makes its student a member. Anything else is acknowledged and left alone. */
export async function stripeEvent(
  db: Db,
  event: { type?: string; data?: { object?: CheckoutSession } },
): Promise<{ userId: string | null; result: string }> {
  if (
    event.type !== 'checkout.session.completed' &&
    event.type !== 'checkout.session.async_payment_succeeded'
  )
    return { userId: null, result: 'ignored' };
  const s = event.data?.object ?? {};
  if (s.payment_link !== MEMBERSHIP_LINK) return { userId: null, result: 'not_orbit' };
  const userId = s.client_reference_id && UUID.test(s.client_reference_id) ? s.client_reference_id : null;
  if (!userId) return { userId: null, result: 'no_user' };
  // 'no_payment_required' is a checkout the free code brought to $0
  if (s.payment_status !== 'paid' && s.payment_status !== 'no_payment_required')
    return { userId, result: 'unpaid' };
  const known = await db.sql<{ id: string }>`select id from orbit.users where id = ${userId}::uuid`;
  if (!known.length) return { userId: null, result: 'unknown_user' };
  await db.sql`
    insert into orbit.memberships (user_id, status, stripe_session, amount_cents)
    values (${userId}::uuid, 'paid', ${s.id ?? null}, ${s.amount_total ?? null})
    on conflict (user_id) do update
      set status = 'paid', stripe_session = excluded.stripe_session, amount_cents = excluded.amount_cents
      where orbit.memberships.status <> 'paid'`;
  return { userId, result: 'member' };
}
