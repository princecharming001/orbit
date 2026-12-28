import { expect, type Page, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';

/**
 * Orbit reads LinkedIn, Gmail and Google Calendar only. No Instagram, X or Texts row in Settings, no step in setup,
 * nothing on a person's page; and a server that still lists Instagram as offered changes nothing. A Mac browser, so
 * Texts would show if they were ever offered. The owner's Admin section (/settings/admin) is in Settings for
 * the owner alone, and has no source switch.
 */
test.use({
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
});

const PERSON = '3b1f7c2e-5d4a-4e6b-9c8d-7a6b5c4d3e2f';

async function noOptional(page: Page) {
  for (const id of ['settings-instagram', 'settings-x', 'settings-texts'])
    await expect(page.getByTestId(id)).toHaveCount(0);
}

function seedPerson(api: Awaited<ReturnType<typeof withFakeApi>>, at: string) {
  api.state.pages.push({
    changes: {
      people: [
        {
          id: PERSON,
          userId: api.state.user.id,
          displayName: 'Priya Shah',
          currentTitle: 'Product Lead',
          currentOrganizationRaw: 'Stripe',
          emails: [],
          sources: ['gmail'],
          interactionCount: 3,
          createdAt: at,
          updatedAt: at,
        },
      ],
    },
  });
}

test('setup has no Instagram, X or Texts step', async ({ page }) => {
  test.setTimeout(120_000);
  await withFakeApi(page);
  // setup: no Instagram, X or Texts step between LinkedIn and the rest
  await page.goto('');
  await page
    .getByRole('button', { name: /^get started/i })
    .first()
    .click();
  // 18 or older, and the terms: setup does not go on without the tick
  await page.getByTestId('ob-age-terms').check();
  await page.getByTestId('ob-google-signin').click();
  await expect(page).toHaveURL(/\/onboarding\/1$/, { timeout: 20_000 });
  await expect(page.getByTestId('ob-school')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/Instagram|Texts/);
  for (const word of ['instagram', 'x', 'texts']) {
    await page.goto(`onboarding/${word}`);
    await expect(page.getByTestId(`ob-${word}`)).toHaveCount(0);
  }
});

test('no row, card or Admin section; a server that lists Instagram as offered changes nothing', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const api = await withFakeApi(page);
  const at = '2026-10-05T12:00:00.000Z';
  seedPerson(api, at);
  api.state.user.onboarding = { completed_at: at };
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  await page.goto('settings/integrations');
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('settings-linkedin').or(page.getByText('LinkedIn').first())).toBeVisible();
  await noOptional(page);
  // a student has no Admin section, and its addresses open the profile
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toContainText('Integrations');
  await expect(page.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);
  expect(await page.getByTestId('settings-section-select').locator('option').allTextContents()).not.toContain(
    'Admin',
  );
  await page.goto('settings/launch');
  await expect(page).toHaveURL(/\/settings\/profile$/, { timeout: 20_000 });
  await page.goto('settings/admin');
  await expect(page).toHaveURL(/\/settings\/profile$/, { timeout: 20_000 });
  await expect(page.getByTestId('settings-admin')).toHaveCount(0);
  expect(api.routes().filter((r) => r.startsWith('/admin/'))).toEqual([]);
  await page.goto(`people/${PERSON}`);
  await expect(page.getByTestId('person-header')).toContainText('Priya Shah', { timeout: 20_000 });
  await expect(page.getByTestId('person-social')).toHaveCount(0);
  await expect(page.getByTestId('check-instagram')).toHaveCount(0);
  await expect(page.getByTestId('person-texts')).toHaveCount(0);
  expect(api.routes().filter((r) => /^\/(instagram|x|social)\//.test(r))).toEqual([]);
  await page.screenshot({ path: 'test-results/social-off-person.png' });

  // a server that still lists Instagram as offered: nothing shows
  api.state.sources.offered = ['instagram'];
  await page.goto('settings/integrations');
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible({ timeout: 20_000 });
  await noOptional(page);
  await expect(page.locator('body')).not.toContainText(/Instagram|Texts/);
});

test('the owner has an Admin section in Settings, with its numbers, its stop switches and no source row', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const api = await withFakeApi(page);
  api.state.isOwner = true;
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  await page.goto('settings/profile');
  const link = page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('link', { name: 'Admin' });
  await expect(link).toBeVisible({ timeout: 20_000 });
  await link.click();
  await expect(page).toHaveURL(/\/settings\/admin$/);
  await expect(page.getByRole('heading', { name: 'Admin' })).toBeVisible();
  // six numbers, and the one pressed is the one drawn
  await expect(page.getByTestId('admin-day')).toHaveCount(30, { timeout: 20_000 });
  await page.getByTestId('admin-metric-signups').click();
  await expect(page.getByTestId('admin-bars')).toContainText('Got a reply');
  await page.getByTestId('admin-tab-controls').click();
  for (const name of ['sends', 'warmups', 'signups'])
    await expect(page.getByTestId(`launch-stop-${name}-switch`)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('settings-launch')).not.toContainText(/Instagram|Texts/);
  // its address opens it straight away too, and so does the one it had before
  await page.goto('settings/admin?tab=controls');
  // the switches come from the server: leaving before it has answered would drop the renewed sign-in
  await expect(page.getByTestId('launch-stop-sends-switch')).toBeVisible({ timeout: 20_000 });
  await page.goto('settings/launch');
  await expect(page.getByTestId('settings-admin')).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/settings\/admin$/);
  await expect(page.getByTestId('admin-chart')).toBeVisible({ timeout: 20_000 });
  api.state.sources.offered = ['instagram'];
  await page.goto('settings/integrations');
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible({ timeout: 20_000 });
  await noOptional(page);
});
