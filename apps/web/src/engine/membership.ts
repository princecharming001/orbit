/**
 * Membership: a plan paid on Stripe's page, or a code. Only an Orbit account has one: the server knows who paid (Stripe's
 * webhook) and checks codes, so nothing here can make someone a member on its own.
 */

import { callApi, isAccountMode, isSignedIn } from '../integrations/orbitApi';
import type { MembershipPlan } from './membershipPlans';

export type MembershipState = {
  member: boolean;
  payUrl?: string;
  plans?: MembershipPlan[];
  /** the plan they pay for now, and Stripe's page to change the card or cancel */
  plan?: { months: number; cents: number; manageUrl?: string };
  error?: string;
};

/** Whether the student is a member, and the Stripe page to pay on (their id rides along). */
export async function membershipStatus(): Promise<MembershipState> {
  // no accounts in this build: there is nothing to pay for
  if (!isAccountMode()) return { member: true };
  // signed out is not paid: only the server knows who is a member
  if (!isSignedIn()) return { member: false, error: 'Sign in with Google first.' };
  const r = await callApi('/membership', {});
  return r.ok ? r.value : { member: false, error: r.message };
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
  if (r.ok) return { ok: true };
  if (r.status === 429 && r.code === 'too_many_tries')
    return { ok: false, message: 'Too many tries at a code. Wait an hour, then try again.' };
  return { ok: false, message: r.status === 400 ? 'That code did not work.' : r.message };
}
