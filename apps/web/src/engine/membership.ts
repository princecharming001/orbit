/**
 * Membership: a plan paid on Stripe's page, or a code. Only an Orbit account has one: the server knows who paid (Stripe's
 * webhook) and checks codes, so nothing here can make someone a member on its own.
 */

import { callApi, isAccountMode, isSignedIn } from '../integrations/orbitApi';
import type { MembershipPlan } from './membershipPlans';
import { rememberTier } from './tier';

export type MembershipState = {
  member: boolean;
  payUrl?: string;
  plans?: MembershipPlan[];
  /** the plan they pay for now, and Stripe's page to change the card or cancel */
  plan?: { months: number; cents: number; manageUrl?: string };
  /** there is a free tier: the pay step offers to go on without paying */
  freeTier?: boolean;
  error?: string;
};

/** Whether the student is a member, and the Stripe page to pay on (their id rides along). */
/**
 * `paid`: Stripe's checkout session id, back from Stripe's page. The server may check that session with Stripe itself
 * instead of waiting for Stripe's webhook to arrive.
 */
export async function membershipStatus(paid?: string): Promise<MembershipState> {
  // no accounts in this build: there is nothing to pay for
  if (!isAccountMode()) return { member: true };
  // signed out is not paid: only the server knows who is a member
  if (!isSignedIn()) return { member: false, error: 'Sign in with Google first.' };
  const r = await callApi('/membership', paid ? { paid } : {});
  if (!r.ok) return { member: false, error: r.message };
  rememberTier(r.value);
  return r.value;
}

/** Stripe's page for a plan under Orbit's own logo, or the plan's plain link when the server cannot make one. */
export async function checkoutUrl(plan: MembershipPlan): Promise<string> {
  const r = await callApi('/membership/checkout', { plan: plan.id }).catch(() => undefined);
  return r?.ok ? r.value.url : plan.payUrl;
}

/** A code that waives the fee. The server says yes or no; a no is said plainly. */
export async function redeemMembershipCode(
  code: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = await callApi('/membership/code', { code: code.trim() });
  if (r.ok) {
    rememberTier({ member: true });
    return { ok: true };
  }
  if (r.status === 429 && r.code === 'too_many_tries')
    return { ok: false, message: 'Too many tries at a code. Wait an hour, then try again.' };
  return { ok: false, message: r.status === 400 ? 'That code did not work.' : r.message };
}
