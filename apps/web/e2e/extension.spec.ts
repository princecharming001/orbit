import { EXTENSION_IDS } from '@orbit/core/extension';
import { expect, type Page, test } from '@playwright/test';
import { STEP, stepAddress } from '../src/pages/onboardingSteps';
import { withFakeApi } from './fakeApi';

/**
 * Orbit's Chrome extension beside the web app: the page it signs in on, the import it offers, its line in Settings and
 * going on without paying. Chrome gives a page `chrome.runtime` only with the extension installed, so it is faked.
 */
const SHOTS = process.env.EXTENSION_SHOTS;
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: SHOTS ? `${SHOTS}/${name}.png` : test.info().outputPath(`${name}.png`) });
};

type Api = Awaited<ReturnType<typeof withFakeApi>>;
type Fake = { signedIn?: boolean; userId?: string; importing?: boolean; error?: string };
async function withExtension(
  page: Page,
  api: Api,
  state: Fake = { signedIn: true, userId: api.state.user.id },
) {
  await page.addInitScript(
    ({ ids, state, me }) => {
      const w = window as unknown as { chrome?: { runtime?: unknown }; __heard: unknown[]; __ext: Fake };
      w.__heard = [];
      w.__ext = state;
      type Message = { type: string; code?: string };
      const runtime = {
        lastError: undefined,
        sendMessage(id: string, m: Message, answer: (r?: unknown) => void) {
          if (!ids.includes(id)) return answer();
          w.__heard.push(m);
          const s = w.__ext;
          if (m.type === 'orbit:connect') {
            if (s.error) return answer({ ok: false, error: s.error });
            Object.assign(s, { signedIn: true, userId: me });
          }
          if (m.type === 'orbit:import') s.importing = true;
          answer({
            ok: true,
            version: '0.1.0',
            signedIn: !!s.signedIn,
            userId: s.userId,
            importing: !!s.importing,
          });
        },
      };
      w.chrome = { ...w.chrome, runtime };
    },
    { ids: [...EXTENSION_IDS], state, me: api.state.user.id },
  );
}
const heard = (page: Page) =>
  page.evaluate(() => (window as unknown as { __heard: { type: string }[] }).__heard.map((m) => m.type));

const SETUP_DONE = { completed_at: '2026-10-05T12:00:00.000Z' };
const signIn = (page: Page) => page.getByRole('button', { name: 'Continue with Google' }).click();
const connect = (page: Page) => page.getByRole('button', { name: 'Connect', exact: true });

for (const [size, width, height] of [
  ['laptop', 1280, 800],
  ['phone', 390, 844],
] as const) {
  test.describe(`on a ${size}`, () => {
    test.use({ viewport: { width, height } });

    test('connecting: sign in, come back, press Connect', async ({ page }) => {
      const api = await withFakeApi(page);
      // not a member, and setup not done: the page is theirs all the same
      Object.assign(api.state, { member: false });
      await withExtension(page, api, { error: 'bad_code' });
      await page.goto('extension');
      await expect(page.getByRole('heading', { name: 'Sign in to connect Orbit' })).toBeVisible();
      await signIn(page);
      await expect(page.getByRole('heading', { name: 'Connect Orbit to LinkedIn' })).toBeVisible();
      await expect(page).toHaveURL(/\/extension$/);
      expect(await heard(page)).not.toContain('orbit:connect');
      // new here: the terms first, the same box setup shows
      await page.getByTestId('ob-age-terms').check();
      await expect(connect(page)).toBeEnabled();
      await shot(page, `connect-${size}`);
      await connect(page).click();
      await expect(page.getByRole('alert')).toContainText('That took too long');
      await shot(page, `connect-expired-${size}`);
      await page.evaluate(() => {
        (window as unknown as { __ext: Fake }).__ext.error = undefined;
      });
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByRole('heading', { name: 'Orbit is connected to LinkedIn' })).toBeVisible();
      await shot(page, `connect-done-${size}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });

    test('without the extension there is no dead link', async ({ page }) => {
      await withFakeApi(page);
      await page.goto('extension');
      await signIn(page);
      await expect(
        page.getByRole('heading', { name: 'The Orbit extension is not in this browser' }),
      ).toBeVisible();
      await expect(page.getByText('It is not in the Chrome Web Store yet.')).toBeVisible();
      // the mark at the top is the only link
      await expect(page.getByRole('main').getByRole('link')).toHaveText(['Orbit']);
      await shot(page, `connect-missing-${size}`);
    });

    test('Settings: importing with it, its line, and Remove in two presses', async ({ page }) => {
      const api = await withFakeApi(page);
      api.state.user.onboarding = SETUP_DONE;
      api.state.extension = { connections: 1204, lastImportAt: '2026-10-05T12:00:00.000Z' };
      await withExtension(page, api);
      await page.goto('');
      await page.getByTestId('landing-login').click();
      await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
      await page.goto('settings/integrations');
      const row = page.getByTestId('settings-extension');
      await expect(row.getByTestId('settings-extension-state')).toHaveText('Connected', { timeout: 20_000 });
      await row.scrollIntoViewIfNeeded();
      await shot(page, `settings-${size}`);
      await page.getByTestId('settings-extension-manage').click();
      await expect(page.getByTestId('settings-extension-panel')).toContainText('1,204 connections, updated');
      await shot(page, `settings-panel-${size}`);
      await page.getByTestId('extension-import').first().click();
      await expect.poll(() => heard(page)).toContain('orbit:import');
      await page.getByTestId('settings-extension-remove').click();
      await expect(page.getByTestId('settings-extension-confirm')).toBeVisible();
      await shot(page, `settings-remove-${size}`);
      expect(api.calls.some((c) => c.route === '/extension/remove')).toBe(false);
      await page.getByTestId('settings-extension-confirm-remove').click();
      await expect.poll(() => api.calls.some((c) => c.route === '/extension/remove')).toBe(true);
    });

    test('the LinkedIn row and People offer the import', async ({ page }) => {
      const api = await withFakeApi(page);
      api.state.user.onboarding = SETUP_DONE;
      await withExtension(page, api);
      await page.goto('');
      await page.getByTestId('landing-login').click();
      await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
      await page.goto('settings/integrations');
      await page.getByTestId('settings-linkedin-live').getByRole('button').click();
      await expect(page.getByTestId('extension-import').first()).toBeVisible();
      await shot(page, `import-${size}`);
      await page.goto('people');
      await page.waitForTimeout(2500);
      await shot(page, `people-${size}`);
    });

    test('setup: going on free, then the extension brings the network', async ({ page }) => {
      const api = await withFakeApi(page);
      Object.assign(api.state, { member: false, freeTier: true });
      await withExtension(page, api);
      await page.goto('');
      await page.getByTestId('landing-login').click();
      await expect(page).toHaveURL(/onboarding/, { timeout: 20_000 });
      await page.evaluate(async (at) => {
        type Users = { toCollection(): { modify(changes: Record<string, unknown>): Promise<number> } };
        await (window as unknown as { __orbitDb: { users: Users } }).__orbitDb.users
          .toCollection()
          .modify({ onboardingStep: at });
      }, STEP.pay);
      await page.goto('onboarding/pay');
      const free = page.getByTestId('ob-pay-free');
      await expect(free).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1000);
      await shot(page, `pay-free-${size}`);
      await free.click();
      const bring = page.getByTestId('ob-linkedin-extension');
      await expect(bring).toBeVisible();
      await page.waitForTimeout(1000);
      await shot(page, `setup-linkedin-free-${size}`);
      await bring.click();
      // the first time, what it does and what LinkedIn says about it come before anything is read
      await expect(page.getByTestId('extension-import-notice')).toBeVisible();
      expect(await heard(page)).not.toContain('orbit:import');
      await shot(page, `import-notice-${size}`);
      await page.getByTestId('extension-import-start').click();
      await expect(page.getByText('Your connections are coming in from LinkedIn.')).toBeVisible();
      await shot(page, `setup-linkedin-importing-${size}`);
      expect(await heard(page)).toContain('orbit:import');
    });
  });
}

test('setup for a member: the extension is the second way in', async ({ page }) => {
  const api = await withFakeApi(page);
  await withExtension(page, api);
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page).toHaveURL(/onboarding/, { timeout: 20_000 });
  // setup writes its own first step as it opens: set again until the address holds
  await expect(async () => {
    await page.evaluate(async (at) => {
      type Users = { toCollection(): { modify(changes: Record<string, unknown>): Promise<number> } };
      await (window as unknown as { __orbitDb: { users: Users } }).__orbitDb.users
        .toCollection()
        .modify({ onboardingStep: at });
    }, STEP.linkedin);
    await page.goto(`onboarding/${stepAddress(STEP.linkedin)}`);
    await expect(page.getByTestId('ob-linkedin-extension')).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 40_000 });
  await expect(page.getByTestId('ob-linkedin-live')).toBeVisible();
  await page.waitForTimeout(1000);
  await shot(page, 'setup-linkedin-member');
});
