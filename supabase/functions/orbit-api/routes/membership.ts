/**
 * Membership: a plan paid on Stripe's page, or a code that waives it. All POST.
 *
 *   /membership        {} → {member, payUrl, plans?, plan?}: each payUrl carries the student's id, so Stripe's webhook
 *                      knows who paid. `plans` is what is offered (orbit.membership_plans), and `plan` the one a member
 *                      pays for now, with Stripe's page to change or cancel it
 *   /membership/checkout {plan} → {url}: a page of Stripe's made for this student and plan, under Orbit's own logo. The
 *                      Stripe account is shared, so the payment links carry another name; the app goes to the plan's
 *                      link when this route cannot make a page
 *   /membership/code   {code} → {member: true}, 400 `bad_code`, or 429 `too_many_tries` after five tries in an hour
 *
 * The owner is always a member. A membership a refund or a dispute took back (revoked_at, set by the Stripe webhook)
 * does not count. orbit-api refuses its paid routes to anyone else (api.ts, FREE_ROUTES), and the other functions and
 * the worker do the same (_shared/membership.ts). A code accepted starts the first import of the student's mail
 * (_shared/firstImport.ts), which sign-in no longer starts for someone who is not a member.
 *
 * The code is checked here, never in the browser, and nothing about it is in the source: the codes accepted are the
 * ORBIT_WAIVER_CODE_HASH secret (a function secret, else the Vault entry orbit_waiver_code_hash), one or more
 * "<salt>:<hash>" entries split by commas, where hash is the hex HMAC-SHA256 of the code (trimmed, upper-cased) keyed
 * with the salt. scripts/waiver-code-hash.mjs makes an entry for a new code. With no secret, no code is accepted.
 */
import { queueFirstImport } from '../../_shared/firstImport.ts';
import { HttpError, json } from '../../_shared/http.ts';
import { isMember as memberInDb } from '../../_shared/membership.ts';
import { resolveSecret } from '../../_shared/secrets.ts';
import { stripeEvent } from '../../orbit-webhooks/stripe.ts';
import type { Ctx, Route } from '../api.ts';
import { body } from './body.ts';

/** Stripe's page for the first $30 membership, paid once: offered only while orbit.membership_plans names no plan. */
export const PAY_LINK = 'https://buy.stripe.com/dRmbJ1dMbeve9RHg2gbII0b';

/** Where the accepted codes are kept: the function secret's name, and the Vault entry's. */
export const WAIVER_SECRET = 'ORBIT_WAIVER_CODE_HASH';
const WAIVER_VAULT = 'orbit_waiver_code_hash';
/** Tries at a code per student per hour, right or wrong (a right one ends it). */
export const WAIVER_TRIES_PER_HOUR = 5;

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** The hex HMAC-SHA256 of a code, trimmed and upper-cased, keyed with `salt`. */
export async function waiverHash(salt: string, code: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(salt),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(code.trim().toUpperCase())));
}

/** The "<salt>:<hash>" entries in the secret; anything else in it is ignored. */
export function acceptedWaivers(secret: string | undefined): { salt: string; hash: string }[] {
  return (secret ?? '')
    .split(',')
    .map((e) => e.trim().split(':'))
    .filter((p): p is [string, string] => p.length === 2 && !!p[0] && /^[0-9a-f]{64}$/i.test(p[1] ?? ''))
    .map(([salt, hash]) => ({ salt, hash: hash.toLowerCase() }));
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function codeAccepted(ctx: Ctx, code: string): Promise<boolean> {
  const secret = await resolveSecret(
    (name) => (name === WAIVER_SECRET ? ctx.env.waiverCodeHash : undefined),
    ctx.db,
    WAIVER_SECRET,
    WAIVER_VAULT,
  );
  let ok = false;
  for (const w of acceptedWaivers(secret)) if (sameText(await waiverHash(w.salt, code), w.hash)) ok = true;
  return ok;
}

/** Whether the student is a member (_shared/membership.ts: a membership not taken back, or the owner). */
export function isMember(ctx: Pick<Ctx, 'db' | 'env'>, userId: string): Promise<boolean> {
  return memberInDb(ctx.db, userId, ctx.env.ownerId);
}

/**
 * Back from Stripe with `{paid: <checkout session id>}`: the session is read from Stripe at once and kept as the
 * webhook would keep it, so the student moves on without waiting for the webhook. Only this student's own session
 * (client_reference_id) counts; anything else, or Stripe failing, leaves it to the webhook.
 */
async function confirmPaid(ctx: Ctx, userId: string, sessionId: string): Promise<void> {
  const key = ctx.env.stripeKey;
  if (!key || !/^cs_[A-Za-z0-9_]{10,200}$/.test(sessionId)) return;
  try {
    const r = await ctx.fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      {
        headers: { authorization: `Bearer ${key}` },
      },
    );
    if (!r.ok) {
      await r.body?.cancel();
      return;
    }
    const s = (await r.json()) as { client_reference_id?: string | null; status?: string };
    if (s.client_reference_id !== userId || s.status !== 'complete') return;
    await stripeEvent(ctx.db, { type: 'checkout.session.completed', data: { object: s } } as never);
  } catch (e) {
    console.error('[membership] confirm', e instanceof Error ? e.message : 'failed');
  }
}

async function status(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const b = await body(ctx, true).catch(() => ({}) as Record<string, unknown>);
  if (typeof b.paid === 'string' && !(await isMember(ctx, userId))) await confirmPaid(ctx, userId, b.paid);
  const member = await isMember(ctx, userId);
  const email = (
    await ctx.db.sql<{ email: string }>`select email from orbit.users where id = ${userId}::uuid`
  )[0]?.email;
  const forStudent = (link: string) => {
    const url = new URL(link);
    url.searchParams.set('client_reference_id', userId);
    if (email) url.searchParams.set('prefilled_email', email);
    return url.toString();
  };
  const rows = await ctx.db.sql<{
    id: string;
    months: number;
    cents: number;
    pay_url: string;
    manage_url: string | null;
    active: boolean;
    mine: boolean;
  }>`
    select p.id, p.months, p.cents, p.pay_url, p.manage_url, p.active,
           exists (select 1 from orbit.memberships m
                    where m.user_id = ${userId}::uuid and m.plan = p.id and m.revoked_at is null) as mine
      from orbit.membership_plans p order by p.months desc`;
  const plans = rows
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, months: p.months, cents: p.cents, payUrl: forStudent(p.pay_url) }));
  const mine = rows.find((p) => p.mine);
  return json(200, {
    member,
    // the app may offer to go on without paying
    ...(ctx.env.freeTier ? { freeTier: true } : {}),
    payUrl: plans[0]?.payUrl ?? forStudent(PAY_LINK),
    ...(plans.length ? { plans } : {}),
    ...(mine
      ? { plan: { months: mine.months, cents: mine.cents, manageUrl: mine.manage_url ?? undefined } }
      : {}),
  });
}

/** Stripe's version that knows a page's own branding. */
const STRIPE_VERSION = '2025-09-30.clover';

/** Orbit's name and look on Stripe's page. The picture is the mark and the word, white on nothing, for the dark side. */
export const checkoutBranding = (appUrl: string): Record<string, string> => ({
  'branding_settings[display_name]': 'Orbit',
  'branding_settings[logo][type]': 'url',
  'branding_settings[logo][url]': `${appUrl}/brand/orbit-checkout.png`,
  'branding_settings[icon][type]': 'url',
  'branding_settings[icon][url]': `${appUrl}/icon-192.png`,
  'branding_settings[background_color]': '#0a0a0a',
  'branding_settings[button_color]': '#0a0a0a',
  'branding_settings[border_style]': 'rounded',
  'branding_settings[font_family]': 'inter',
});

async function checkout(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const b = await body(ctx);
  const planId = typeof b.plan === 'string' ? b.plan : '';
  const [plan] = await ctx.db.sql<{ id: string; cents: number }>`
    select id, cents from orbit.membership_plans where id = ${planId} and active`;
  if (!plan) throw new HttpError(404, 'not_found', 'That plan is not offered.');
  const unavailable = new HttpError(503, 'unavailable', 'unavailable right now');
  const { stripeKey, appUrl } = ctx.env;
  if (!stripeKey || !appUrl) throw unavailable;
  const [user] = await ctx.db.sql<{
    email: string;
  }>`select email from orbit.users where id = ${userId}::uuid`;
  const ask = async (path: string, form?: Record<string, string>) => {
    const res = await ctx.fetch(`https://api.stripe.com/v1/${path}`, {
      method: form ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${stripeKey}`, 'stripe-version': STRIPE_VERSION },
      ...(form ? { body: new URLSearchParams(form) } : {}),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      // Stripe's code for what went wrong, never its message, which can name the student
      const said = (await res.json().catch(() => ({}))) as { error?: { code?: string; param?: string } };
      console.error('[membership] checkout', res.status, said.error?.code ?? '', said.error?.param ?? '');
      throw unavailable;
    }
    return (await res.json()) as Record<string, unknown>;
  };
  try {
    // a plan's price is named after it in Stripe (lookup key orbit_<plan>), and must be what the student was shown
    const found = (await ask(`prices?active=true&lookup_keys[]=orbit_${encodeURIComponent(plan.id)}`)).data as
      | { id: string; unit_amount?: number }[]
      | undefined;
    const price = found?.[0];
    if (!price || price.unit_amount !== plan.cents) throw unavailable;
    const page = await ask('checkout/sessions', {
      mode: 'subscription',
      'line_items[0][price]': price.id,
      'line_items[0][quantity]': '1',
      client_reference_id: userId,
      ...(user?.email ? { customer_email: user.email } : {}),
      'metadata[app]': 'orbit',
      'metadata[plan]': plan.id,
      'subscription_data[metadata][app]': 'orbit',
      'payment_method_types[0]': 'card',
      payment_method_collection: 'if_required',
      allow_promotion_codes: 'true',
      success_url: `${appUrl}/onboarding/pay?paid={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/onboarding/pay`,
      ...checkoutBranding(appUrl),
    });
    if (typeof page.url !== 'string') throw unavailable;
    return json(200, { url: page.url });
  } catch {
    throw unavailable;
  }
}

/** The hour's counter of tries at a code, for this student. */
function triesBucket(ctx: Ctx) {
  const hour = ctx.now().toISOString().slice(0, 13);
  const end = new Date(`${hour}:00:00Z`);
  end.setUTCHours(end.getUTCHours() + 1);
  return {
    key: `waiver:hour:${hour}:u:${ctx.who ?? ctx.userId}`,
    limit: WAIVER_TRIES_PER_HOUR,
    expires: end.toISOString(),
  };
}

async function redeem(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const b = await body(ctx);
  const code = typeof b.code === 'string' ? b.code : '';
  const bad = new HttpError(400, 'bad_code', 'That code did not work.');
  if (!code.trim() || code.length > 64) throw bad;
  let verdict: { allowed: boolean };
  try {
    verdict = await ctx.take([triesBucket(ctx)]);
  } catch {
    throw new HttpError(503, 'unavailable', 'unavailable right now');
  }
  if (!verdict.allowed)
    throw new HttpError(429, 'too_many_tries', 'Too many tries at a code. Wait an hour, then try again.');
  if (!(await codeAccepted(ctx, code))) throw bad;
  // a membership a refund took back comes back with a code; one that is already good stays as it is. It has nothing to
  // do with the old payment any more, so that refund told again does not end it
  await ctx.db.sql`
    insert into orbit.memberships (user_id, status) values (${userId}::uuid, 'code')
    on conflict (user_id) do update set status = 'code', revoked_at = null, revoked_reason = null,
        stripe_subscription = null, stripe_customer = null, stripe_payment_intent = null, plan = null
      where orbit.memberships.revoked_at is not null`;
  // the first import of their mail starts now that they are a member, not when they signed in
  await queueFirstImport(ctx.db, userId).catch(() => false);
  return json(200, { member: true });
}

export const membershipRoutes: Record<string, Route> = {
  '/membership': { method: 'POST', auth: true, run: status },
  '/membership/checkout': { method: 'POST', auth: true, run: checkout },
  '/membership/code': { method: 'POST', auth: true, run: redeem },
};
