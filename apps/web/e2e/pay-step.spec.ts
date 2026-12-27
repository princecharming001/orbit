import { expect, type Page, test } from '@playwright/test';
import { STEP } from '../src/pages/onboardingSteps';
import { withFakeApi } from './fakeApi';

/** The pay step: what is offered and the plans, clear of the star, which keeps the size it has beside the other steps. */
const PLANS = [
  { id: 'half', months: 6, cents: 15000, payUrl: 'https://buy.stripe.com/half' },
  { id: 'month', months: 1, cents: 3000, payUrl: 'https://buy.stripe.com/month' },
];

async function openPay(page: Page, state: Record<string, unknown>) {
  const api = await withFakeApi(page);
  Object.assign(api.state, { member: false, ...state });
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page).toHaveURL(/onboarding/, { timeout: 20_000 });
  // the steps before it are answered: setup is not skipped by typing an address
  await page.evaluate(async (at) => {
    type Users = { toCollection(): { modify(changes: Record<string, unknown>): Promise<number> } };
    await (window as unknown as { __orbitDb: { users: Users } }).__orbitDb.users
      .toCollection()
      .modify({ onboardingStep: at });
  }, STEP.pay);
  await page.goto('onboarding/pay');
  await expect(page.getByTestId('ob-pay')).toBeVisible({ timeout: 20_000 });
  // the words have risen into place and every star's picture is in
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLImageElement>('[data-testid="ob-pay-features"] img')].every(
      (i) => i.complete && i.naturalWidth > 0,
    ),
  );
  await page.waitForTimeout(1200);
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const box = (e: Element) => e.getBoundingClientRect();
    const pay = document.querySelector('[data-testid="ob-pay"]')!;
    const slot = box(
      document.querySelector('[data-testid="ob-layout"] > div:not([aria-hidden]) > div[aria-hidden]')!,
    );
    const rows = [...pay.querySelectorAll('li')].map((r) => box(r).height);
    return {
      wide: document.documentElement.scrollWidth,
      tall: document.documentElement.scrollHeight,
      slot: { top: slot.top, bottom: slot.bottom, left: slot.left, height: slot.height },
      pay: { top: box(pay).top, bottom: box(pay).bottom, right: box(pay).right },
      button: box(pay.querySelector('[data-testid="ob-pay-go"]')!).bottom,
      rows,
    };
  });

test.describe('the pay step', () => {
  for (const [name, width, height] of [
    ['phone', 390, 844],
    ['small phone', 360, 640],
  ] as const)
    test(`on a ${name} everything is under the star, one line a feature, with nothing cut off`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await openPay(page, { plans: PLANS });
      const m = await measure(page);
      await page.screenshot({ path: test.info().outputPath(`pay-${width}.png`) });
      expect(m.wide).toBeLessThanOrEqual(width);
      expect(m.pay.top).toBeGreaterThanOrEqual(m.slot.bottom);
      expect(m.slot.height).toBeGreaterThanOrEqual(220);
      if (height === 844) {
        // the room the star has beside the other steps, and still the whole step on one screen
        expect(m.slot.height).toBe(360);
        expect(m.tall).toBeLessThanOrEqual(height);
      }
      expect(Math.max(...m.rows)).toBeLessThan(40);
    });

  test('on a laptop it keeps to its own half, beside the star, and the terms follow the plan', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPay(page, { plans: PLANS });
    const m = await measure(page);
    expect(m.slot).toEqual({ top: 0, bottom: 900, left: 720, height: 900 });
    expect(m.pay.right).toBeLessThanOrEqual(720);
    expect(m.button).toBeLessThan(900);
    await expect(page.getByTestId('ob-pay')).toContainText('$150 every 6 months, until you cancel');
    await page.screenshot({ path: test.info().outputPath('pay-1440.png') });
    await page.getByTestId('ob-pay-plan-month').click();
    await expect(page.getByTestId('ob-pay')).toContainText('$30 a month, until you cancel');
    await page.getByTestId('ob-pay-have-code').click();
    await expect(page.getByTestId('ob-pay-code')).toBeFocused();
    await page.waitForTimeout(500);
    await page.screenshot({ path: test.info().outputPath('pay-1440-month-code.png') });
  });

  test('with no plans named it asks the one price', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPay(page, {});
    await expect(page.getByTestId('ob-pay-price')).toHaveText('$30 once');
    await expect(page.getByTestId('ob-pay-plans')).toHaveCount(0);
    expect((await measure(page)).tall).toBeLessThanOrEqual(844);
    await page.screenshot({ path: test.info().outputPath('pay-once.png') });
  });
});
