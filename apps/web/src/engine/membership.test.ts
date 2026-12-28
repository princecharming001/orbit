import { beforeEach, expect, it, vi } from 'vitest';

const callApi = vi.hoisted(() => vi.fn());
vi.mock('../integrations/orbitApi', () => ({
  callApi,
  isAccountMode: () => true,
  isSignedIn: () => true,
}));

import { checkoutUrl } from './membership';

const plan = { id: 'month', months: 1, cents: 3000, payUrl: 'https://buy.stripe.com/month' };
beforeEach(() => {
  callApi.mockReset();
});

it('goes to the page the server makes for the plan', async () => {
  callApi.mockResolvedValue({ ok: true, value: { url: 'https://checkout.stripe.com/c/pay/1' } });
  expect(await checkoutUrl(plan)).toBe('https://checkout.stripe.com/c/pay/1');
  expect(callApi).toHaveBeenCalledWith('/membership/checkout', { plan: 'month' });
});

it('keeps to the plan’s own link when the server cannot make one, or cannot be reached', async () => {
  callApi.mockResolvedValue({ ok: false, status: 503, code: 'unavailable', message: 'x' });
  expect(await checkoutUrl(plan)).toBe(plan.payUrl);
  callApi.mockImplementation(async () => {
    throw new Error('offline');
  });
  expect(await checkoutUrl(plan)).toBe(plan.payUrl);
});
