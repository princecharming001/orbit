import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';

/**
 * "Investors I haven't talked to" (plan 48), signed in against the fake api: in the chat and on Discover, someone the
 * student has talked to or written to is never listed (no message either way is what "haven't talked to" means), the
 * line under the table says how many were left out, and the filter is a chip that comes off without a second outside
 * search. Screenshots only when CONTACT_SHOTS names a folder.
 */
const SHOTS = process.env.CONTACT_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const at = '2026-10-05T12:00:00.000Z';

async function signedIn(page: Page) {
  const api = await withFakeApi(page);
  const person = (n: number, name: string, org: string, contact: Record<string, unknown>) => ({
    id: `0b8f6a0e-1111-4c2e-8d1a-00000000000${n}`,
    userId: api.state.user.id,
    displayName: name,
    currentTitle: 'Investor',
    headline: `Investor at ${org}`,
    currentOrganizationRaw: org,
    primaryEmail: `${name.split(' ')[0]!.toLowerCase()}@${org.toLowerCase()}.com`,
    emails: [`${name.split(' ')[0]!.toLowerCase()}@${org.toLowerCase()}.com`],
    sources: ['linkedin'],
    tieScore: 40,
    tieBand: 'warm',
    interactionCount: 2,
    createdAt: at,
    updatedAt: at,
    contact,
  });
  api.state.status.counts = { people: 3, messages: 9, threads: 3, ties: 3, goals: 0, chats: 0, drafts: 0 };
  api.state.pages.push({
    changes: {
      people: [
        person(1, 'Tara Talked', 'Accel', { state: 'talked', lastAt: at, via: 'email' }),
        person(2, 'Wren Wrote', 'Benchmark', { state: 'reached_out', lastAt: at, via: 'email' }),
        person(3, 'Nora New', 'Index', { state: 'none' }),
      ],
    },
  } as never);
  api.state.sourced = ['Olga Outside', 'Pete Outside'].map((name, i) => ({
    id: `rec_${i}`,
    name,
    title: 'Investor',
    org: 'Sequoia',
    headline: 'Investor at Sequoia',
    linkedinUrl: `https://www.linkedin.com/in/out${i}`,
    source: 'unipile' as const,
    rank: 0.8,
    fit: 0.9,
    reach: 0.3,
    responsiveness: 0.5,
    reasons: [],
    emailStatus: 'not looked up' as const,
  })) as unknown as typeof api.state.sourced;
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
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  return api;
}
const names = (page: Page) => page.getByTestId('find-name').allTextContents();

test('investors I haven’t talked to: on Discover and in the chat', async ({ page }) => {
  test.setTimeout(120_000);
  const api = await signedIn(page);
  const outside = () => api.calls.filter((c) => c.route === '/source/search');

  await page.goto('discover?tab=find');
  await page.getByTestId('find-query').fill('investors at good firms i havent talked to');
  await page.getByTestId('find-search').click();
  await expect(page.getByTestId('find-contact-chip')).toContainText('Haven’t talked to', { timeout: 60_000 });
  await expect(page.getByTestId('find-result')).toHaveCount(3, { timeout: 60_000 });
  const listed = await names(page);
  expect(listed).toContain('Nora New');
  expect(listed).not.toContain('Tara Talked');
  // written to with no reply: a message went out, so not someone they have not talked to
  expect(listed).not.toContain('Wren Wrote');
  await expect(page.getByTestId('find-contact').first()).toContainText('No direct contact found');
  await expect(page.getByTestId('find-talked-note')).toContainText('Left out 2 people');
  // nothing about who they have talked to leaves with the outside search
  expect(JSON.stringify(outside().map((c) => c.body))).not.toMatch(/talked/i);
  await shot(page, 'discover');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, 'discover-phone');
  await page.setViewportSize({ width: 1280, height: 800 });

  const before = outside().length;
  await page.getByTestId('find-contact-remove').click();
  await expect(page.getByTestId('find-result')).toHaveCount(5, { timeout: 30_000 });
  expect(await names(page)).toContain('Tara Talked');
  expect(await names(page)).toContain('Wren Wrote');
  expect(outside().length).toBe(before);

  await page.goto('');
  await page.getByTestId('composer-input').fill('find investors i havent talked to');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('find-results').last()).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('composer-stop')).toHaveCount(0, { timeout: 60_000 });
  const inChat = await names(page);
  expect(inChat).toContain('Nora New');
  expect(inChat).not.toContain('Tara Talked');
  expect(inChat).not.toContain('Wren Wrote');
  await shot(page, 'chat');
});
