import { describe, expect, it } from 'vitest';
import { bestPlan, dollars, planLength, savedPercent } from './membershipPlans';

const half = { id: 'half', months: 6, cents: 3000, payUrl: 'a' };
const year = { id: 'year', months: 12, cents: 5000, payUrl: 'b' };

describe('membership plans', () => {
  it('works out the saving from the prices, to the nearest percent, and picks the cheaper a month', () => {
    expect(savedPercent(year, [half, year])).toBe(17);
    expect(savedPercent(half, [half, year])).toBe(0);
    expect(bestPlan([half, year])?.id).toBe('year');
    expect(bestPlan([])).toBeUndefined();
  });
  it('writes a price and a length the short way', () => {
    expect([dollars(3000), dollars(417)]).toEqual(['$30', '$4.17']);
    expect([1, 6, 12, 24].map(planLength)).toEqual(['1 month', '6 months', '1 year', '2 years']);
  });
});
