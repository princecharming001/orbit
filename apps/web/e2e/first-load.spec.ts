import { expect, type Page, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';

/**
 * The first load (components/sync/FirstLoad.tsx): from the end of setup until everything connected is in, one cover
 * over Orbit says how many minutes are left, with Orbi saying how they will hear; then Orbi's walkthrough opens.
 */
const SHOTS = process.env.FIRST_LOAD_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

async function signUp(page: Page) {
  await page.goto('');
  await page
    .getByRole('button', { name: /^get started/i })
    .first()
    .click();
  await page.getByTestId('ob-age-terms').check();
  await page.getByTestId('ob-google-signin').click();
  await expect(page).toHaveURL(/\/onboarding\/1$/, { timeout: 20_000 });
  await page.getByTestId('ob-year').selectOption('2027');
  await page.getByRole('button', { name: /^continue$/i }).click();
  await page.getByTestId('ob-fn-pm').click();
  await page.getByRole('button', { name: /^continue$/i }).click();
  await page.getByRole('button', { name: /^continue$/i }).click(); // companies
  await page.getByTestId('ob-skip').click();
  await page.getByTestId('ob-phone-skip').click();
  await page.getByTestId('ob-ready-open').click();
}

async function start(page: Page, tour = false) {
  const api = await withFakeApi(page);
  await page.addInitScript((t) => {
    const w = window as unknown as Record<string, string>;
    w.__ORBIT_FIRST_LOAD__ = 'on';
    if (t) w.__ORBIT_TOUR__ = 'on';
  }, tour);
  api.state.linkedin.status = 'active';
  api.state.notify.linkedinStage = 'relations';
  api.state.notify.pending = 5;
  api.state.status.counts = { ...api.state.status.counts, people: 812, threads: 0 };
  api.state.status.google.backfill = { phase: 'recent', done: 140, total: null };
  return api;
}

test.describe('the first load (fake orbit-api)', () => {
  test('covers Orbit with the minutes left until all is in, then the walkthrough opens', async ({ page }) => {
    test.setTimeout(240_000);
    const api = await start(page, true);
    await signUp(page);

    const cover = page.getByTestId('first-load');
    await expect(cover).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('first-load-min')).toHaveText(/^\d+ min$/);
    await expect(cover).not.toContainText(/about/i);
    await expect(cover).toContainText('812 people');
    await expect(cover).toContainText('140 emails');
    await expect(page.getByTestId('first-load-orbi')).toHaveText(
      "I'm syncing all your contacts, so it'll take a bit. You'll get an email when we're done.",
    );
    // an ordinary wait: no way round it, and nothing under it can be reached
    await expect(page.getByTestId('first-load-in')).toHaveCount(0);
    await expect(page.locator('#root')).toHaveAttribute('inert', '');
    await expect(page.getByTestId('walk-host')).toHaveCount(0);
    await page.waitForTimeout(3500);
    await shot(page, 'desktop-people');

    // opened again part way: still there, at once
    await page.goto('');
    await expect(cover).toBeVisible();

    api.state.notify.linkedinStage = 'chats';
    api.state.status.counts = { ...api.state.status.counts, people: 1180, threads: 260 };
    api.state.status.google.backfill = { phase: 'complete', done: 240, total: 240 };
    // asked every 15 seconds on the page's clock, which is installed (helpers.ts prep) and runs behind on a busy machine
    await expect(cover).toContainText('1,180 people', { timeout: 60_000 });
    await expect(cover).toContainText('240 emails');
    await page.waitForTimeout(6000);
    await shot(page, 'desktop-messages');

    api.state.notify.linkedinStage = 'done';
    api.state.notify.pending = 0;
    await expect(cover).toContainText('Orbit isready', { timeout: 60_000 });
    await shot(page, 'desktop-ready');
    await expect(cover).toHaveCount(0, { timeout: 45_000 });
    await expect(page.getByTestId('walk-host')).toHaveAttribute('data-is', 'open', { timeout: 20_000 });
    await page.waitForTimeout(600);
    await shot(page, 'desktop-walk');
    // said once, by the cover
    await expect(page.getByText('Your network is in and your first suggestions')).toHaveCount(0);

    // over for good
    await page.goto('');
    await page.waitForTimeout(4000);
    await expect(cover).toHaveCount(0);
  });

  test('on a phone, with a text on the way too', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const api = await start(page);
    api.state.notify.phone = '+14155550123';
    api.state.notify.smsOn = true;
    await signUp(page);
    await expect(page.getByTestId('first-load-orbi')).toHaveText(
      "I'm syncing all your contacts, so it'll take a bit. You'll get an email and a text when we're done.",
      { timeout: 20_000 },
    );
    await page.waitForTimeout(4000);
    await shot(page, 'phone-people');
    // Orbi's words are clear of the counts
    const words = (await page.getByTestId('first-load-orbi').boundingBox())!;
    const counts = (await page.locator('.fl-counts').boundingBox())!;
    expect(words.y).toBeGreaterThan(counts.y + counts.height);
    expect(words.x).toBeGreaterThanOrEqual(0);
    // nor on a short laptop screen
    for (const [width, height] of [
      [1280, 620],
      [1024, 640],
    ] as const) {
      await page.setViewportSize({ width, height });
      const w = (await page.getByTestId('first-load-orbi').boundingBox())!;
      const c = (await page.locator('.fl-counts').boundingBox())!;
      expect(w.y > c.y + c.height || w.x > c.x + c.width).toBe(true);
      await shot(page, `short-${width}`);
    }
  });

  test('a source that needs them says so, with the way to fix it and a way in', async ({ page }) => {
    test.setTimeout(90_000);
    const api = await start(page);
    api.state.status.google.status = 'needs_reauth';
    await signUp(page);
    const cover = page.getByTestId('first-load');
    await expect(cover).toContainText('Gmail needs you to sign in', { timeout: 20_000 });
    // no email is coming while it waits on them
    await expect(page.getByTestId('first-load-orbi')).toHaveCount(0);
    await page.waitForTimeout(2500);
    await shot(page, 'desktop-problem');
    // out of the way in Settings, where signing in is
    await page.getByTestId('first-load-fix').click();
    await expect(page).toHaveURL(/\/settings\/integrations/);
    await expect(cover).toHaveCount(0);
    await expect(page.locator('#root')).not.toHaveAttribute('inert', '');
    // still waiting on the next opening of the home page, and they can go in as it is
    await page.goto('');
    await page.getByTestId('first-load-in').click();
    await expect(cover).toHaveCount(0);
    await page.goto('');
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(3000);
    await expect(cover).toHaveCount(0);
  });

  test('nothing to wait for: no cover', async ({ page }) => {
    const api = await start(page);
    api.state.notify.linkedinStage = 'done';
    api.state.status.google.backfill = { phase: 'complete', done: 240, total: 240 };
    await signUp(page);
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(3000);
    await expect(page.getByTestId('first-load')).toHaveCount(0);
  });
});
