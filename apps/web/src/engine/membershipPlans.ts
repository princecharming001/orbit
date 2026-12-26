/**
 * What the pay step offers. The server names the plans, with the length, the price and the Stripe page of each; the app
 * only does the sums it shows (what a month comes to, what the longer one saves), so a price is never written twice.
 */
export interface MembershipPlan {
  id: string;
  /** how long one payment covers, before the plan renews */
  months: number;
  cents: number;
  payUrl: string;
}

/** "$30", "$4.17". */
export function dollars(cents: number): string {
  return cents % 100 ? `$${(cents / 100).toFixed(2)}` : `$${cents / 100}`;
}

/** "6 months", "1 year". */
export function planLength(months: number): string {
  if (months % 12 === 0) return months === 12 ? '1 year' : `${months / 12} years`;
  return `${months} ${months === 1 ? 'month' : 'months'}`;
}

/** What a plan costs and how often: "$30 a month", "$150 every 6 months". */
export function planPrice(p: { months: number; cents: number }): string {
  return p.months === 1 ? `${dollars(p.cents)} a month` : `${dollars(p.cents)} every ${planLength(p.months)}`;
}

export const perMonth = (p: MembershipPlan) => p.cents / p.months;

/** What a plan saves a month against the dearest one, in whole percent, rounded down so it is never overstated. */
export function savedPercent(p: MembershipPlan, plans: MembershipPlan[]): number {
  const most = Math.max(...plans.map(perMonth));
  return Math.floor((1 - perMonth(p) / most) * 100 + 1e-9);
}

/** The plan picked to begin with: the one that costs the least a month. */
export function bestPlan(plans: MembershipPlan[]): MembershipPlan | undefined {
  return [...plans].sort((a, b) => perMonth(a) - perMonth(b))[0];
}
