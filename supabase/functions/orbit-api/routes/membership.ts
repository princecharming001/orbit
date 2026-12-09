/**
 * Membership: $30 once on Stripe's page, or a code that waives it. Both POST.
 *
 *   /membership        {} → {member, payUrl}: payUrl carries the student's id, so Stripe's webhook knows who paid
 *   /membership/code   {code} → {member: true} or 400 `bad_code`
 *
 * The owner is always a member. The code is checked here, never in the browser: only its SHA-256 is in the code.
 */
import { HttpError, json } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';
import { body } from './body.ts';

/** Stripe's page for the $30 membership (Orbit membership, a one-time price). */
export const PAY_LINK = 'https://buy.stripe.com/dRmbJ1dMbeve9RHg2gbII0b';

/** SHA-256 of the codes that waive the fee, upper-cased and trimmed first. */
const CODE_HASHES = new Set(['78d07f0debe182ff0f56323699576a3a3cd209317b0738d058d5f4172ca0dee2']);

export async function codeHash(code: string): Promise<string> {
  const bytes = new TextEncoder().encode(code.trim().toUpperCase());
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function isMember(ctx: Ctx, userId: string): Promise<boolean> {
  if (isOwner(ctx)) return true;
  const rows = await ctx.db.sql<{ n: number }>`
    select count(*)::int as n from orbit.memberships where user_id = ${userId}::uuid`;
  return (rows[0]?.n ?? 0) > 0;
}

async function status(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const member = await isMember(ctx, userId);
  const email = (
    await ctx.db.sql<{ email: string }>`select email from orbit.users where id = ${userId}::uuid`
  )[0]?.email;
  const url = new URL(PAY_LINK);
  url.searchParams.set('client_reference_id', userId);
  if (email) url.searchParams.set('prefilled_email', email);
  return json(200, { member, payUrl: url.toString() });
}

async function redeem(ctx: Ctx): Promise<Response> {
  const userId = ctx.userId!;
  const b = await body(ctx);
  const code = typeof b.code === 'string' ? b.code : '';
  const bad = new HttpError(400, 'bad_code', 'That code did not work.');
  if (!code.trim() || code.length > 64) throw bad;
  if (!CODE_HASHES.has(await codeHash(code))) throw bad;
  await ctx.db.sql`
    insert into orbit.memberships (user_id, status) values (${userId}::uuid, 'code')
    on conflict (user_id) do nothing`;
  return json(200, { member: true });
}

export const membershipRoutes: Record<string, Route> = {
  '/membership': { method: 'POST', auth: true, run: status },
  '/membership/code': { method: 'POST', auth: true, run: redeem },
};
