/**
 * /email and /linkedin in the demo, from the typed command to the replies (docs/plan/47-outreach-commands.md §0.3).
 * With SHOTS set, each step is also saved as a picture there.
 */
import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

const shots = process.env.SHOTS;
const snap = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const shot = snap;
const card = (page: Page) => page.getByTestId('result-outreach');
const ask = async (page: Page, text: string) => {
  const box = page.getByTestId('composer-input');
  await box.fill(text);
  await box.press('Enter');
  await expect(card(page)).toHaveAttribute('data-step', 'people', { timeout: 30_000 });
};
/** The sample student's email goes out through Orbit, as an account's does (send-many.spec.ts). */
const demoSendsItself = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(window, '__ORBIT_DEMO_HANDOFF__', {
      get: () => undefined,
      set: () => {},
      configurable: true,
    });
  });
/** Nothing in the card is wider than the card: on a phone every line fits or wraps. */
const fits = async (page: Page) =>
  expect(await card(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

/** The sample student with LinkedIn connected: the row the connection leaves, without the minute its first sync takes. */
const connectLinkedIn = (page: Page) =>
  page.evaluate(async () => {
    const db = (
      window as unknown as {
        __orbitDb: {
          kv: { get(key: string): Promise<{ value: string } | undefined> };
          integrations: { put(row: unknown): Promise<unknown> };
        };
      }
    ).__orbitDb;
    const now = new Date().toISOString();
    await db.integrations.put({
      id: 'int_linkedin_e2e',
      userId: (await db.kv.get('currentUserId'))!.value,
      provider: 'linkedin_live',
      externalAccountId: 'mock_linkedin',
      status: 'active',
      syncState: { rows: 500, lastSyncedAt: now },
      connectedAt: now,
    });
  });
const group = (page: Page, name: string) =>
  page.locator(`[data-testid="outreach-group"][data-group="${name}"]`);

for (const [size, viewport] of [
  ['desktop', { width: 1280, height: 860 }],
  ['phone', { width: 390, height: 844 }],
] as const)
  test(`/email on a ${size}: people, groups, samples, send`, async ({ page }) => {
    const shot = (p: Page, name: string) => snap(p, `${size === 'phone' ? 'p-' : ''}${name}`);
    await page.setViewportSize(viewport);
    await demoSendsItself(page);
    await loadDemo(page);
    await ask(page, '/email 10 people at Stripe');
    await expect(page.getByTestId('outreach-picked')).toContainText('picked');
    await fits(page);
    await shot(page, 'e2-people');
    await page.getByTestId('outreach-choose').click();
    await expect(card(page)).toHaveAttribute('data-step', 'groups');
    await shot(page, 'e3-groups');

    // nothing is written until every group has the student's words
    await expect(page.getByTestId('outreach-write')).toBeDisabled();
    const says = page.getByTestId('outreach-say');
    await says.first().click();
    await expect(page.getByText('Ask for 15 minutes')).toBeVisible();
    await shot(page, 'e3-focus');
    await page.getByText('Ask for 15 minutes').click();
    await expect(says.first()).toHaveValue('Ask for 15 minutes');
    const n = await says.count();
    for (let i = 1; i < n; i++) await says.nth(i).fill('Ask how they got into product');
    await expect(page.getByTestId('outreach-write')).toBeEnabled();
    await fits(page);
    await shot(page, 'e3-filled');
    await page.getByTestId('outreach-write').click();

    await expect(card(page)).toHaveAttribute('data-step', 'samples');
    for (let i = 0; i < n; i++) {
      await expect(page.getByTestId('outreach-letter')).toBeVisible({ timeout: 20_000 });
      if (i === 0) {
        await shot(page, 'e4-sample');
        for (const c of ['Say Hey instead of Hi', 'Mention that I start in June']) {
          await page.getByTestId('outreach-change-field').fill(c);
          await page.getByTestId('outreach-change-field').press('Enter');
          await expect(page.getByTestId('outreach-change').filter({ hasText: c })).toBeVisible();
          await expect(page.getByTestId('outreach-approve')).toBeEnabled({ timeout: 20_000 });
        }
        await fits(page);
        await shot(page, 'e4-changed');
      }
      await page.getByTestId('outreach-approve').click();
    }
    await expect(card(page)).toHaveAttribute('data-step', 'send');
    const press = page.getByTestId('outreach-send');
    await expect(press).toBeEnabled({ timeout: 20_000 });
    await expect(press).toHaveText(/Send \d+/);
    // the names at the top open any step that is ready, back and then ahead again
    const step = (name: string) => page.getByTestId(`outreach-step-${name}`);
    if (size === 'desktop') {
      await step('people').click();
      await expect(card(page)).toHaveAttribute('data-step', 'people');
      await step('send').click();
      await expect(card(page)).toHaveAttribute('data-step', 'send');
      await step('groups').click();
      await expect(card(page)).toHaveAttribute('data-step', 'groups');
    } else {
      // a phone shows the steps either side
      await step('samples').click();
      await expect(card(page)).toHaveAttribute('data-step', 'samples');
      await step('groups').click();
      await expect(card(page)).toHaveAttribute('data-step', 'groups');
    }
    await step('samples').click();
    await expect(card(page)).toHaveAttribute('data-step', 'samples');
    await fits(page);
    await shot(page, 'e4-back');
    await step('send').click();
    await expect(card(page)).toHaveAttribute('data-step', 'send');
    await expect(press).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId('outreach-open').first().click();
    await shot(page, 'e5-open');
    await page.getByTestId('outreach-open').first().click();
    await fits(page);
    await shot(page, 'e5-send');
    await press.click();
    await expect(card(page)).toHaveAttribute('data-step', 'replies', { timeout: 15_000 });
    await fits(page);
    await shot(page, 'e6-after');
    // opened again from History, the card is where it was left
    await page.reload();
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
    if (size === 'phone') await page.getByTestId('mobile-history').click();
    await page
      .getByTestId('recent-item')
      .filter({ hasText: 'Email outreach', visible: true })
      .first()
      .click();
    await expect(card(page)).toHaveAttribute('data-step', 'replies', { timeout: 30_000 });
  });

test('/email: a group added says who moved, and Undo puts everyone back', async ({ page }) => {
  await loadDemo(page);
  await ask(page, '/email 10 people at Stripe');
  await page.getByTestId('outreach-choose').click();
  await expect(card(page)).toHaveAttribute('data-step', 'groups');
  const counts = () =>
    page
      .getByTestId('outreach-group')
      .evaluateAll((els) =>
        els.map(
          (el) =>
            `${el.getAttribute('data-group')} ${el.querySelector('[data-testid="outreach-count"]')?.textContent}`,
        ),
      );
  const before = await counts();
  await page.getByTestId('outreach-add-group').click();
  await page.getByTestId('outreach-add-words').fill('Product managers');
  await shot(page, 'm1-adding');
  await page.getByTestId('outreach-add').click();
  const line = page.getByTestId('outreach-moved');
  await expect(line).toContainText(/\d+ from /, { timeout: 20_000 });
  await expect(group(page, 'Product managers')).toBeVisible();
  await shot(page, 'm2-moved');
  await line.getByTestId('outreach-undo').click();
  await expect(line).toHaveCount(0);
  await expect.poll(counts).toEqual(before);

  // a split, and back
  await page.getByTestId('outreach-split').click();
  await shot(page, 'm3-split');
  await page.getByRole('menuitemradio', { name: 'One group' }).click();
  await expect(page.getByTestId('outreach-group')).toHaveCount(1);
  await page.getByTestId('outreach-undo').click();
  await expect.poll(counts).toEqual(before);

  // two people moved by hand
  await page.getByTestId('outreach-open-group').first().click();
  await page.getByTestId('outreach-pick-member').first().click();
  await shot(page, 'm4-open');
  await page.getByTestId('outreach-move').click();
  await page.getByRole('menuitem', { name: 'New group' }).click();
  await expect(group(page, 'New group')).toBeVisible();
  await page.getByTestId('outreach-undo').click();
  await expect.poll(counts).toEqual(before);
});

test('/linkedin: who is connected gets a message, the others a request first', async ({ page }) => {
  await loadDemo(page);
  await connectLinkedIn(page);
  await ask(page, '/linkedin 10 product managers at Stripe');
  await shot(page, 'l2-people');
  await page.getByTestId('outreach-choose').click();
  await expect(page.getByText('Sent once they accept')).toBeVisible();
  await shot(page, 'l3-groups');
  const says = page.getByTestId('outreach-say');
  const n = await says.count();
  for (let i = 0; i < n; i++) await says.nth(i).fill('Ask how they got into product at Stripe');
  await page.getByTestId('outreach-write').click();
  for (let i = 0; i < n; i++) {
    await expect(page.getByTestId('outreach-letter')).toBeVisible({ timeout: 20_000 });
    if (i === 0) await shot(page, 'l4-sample');
    await page.getByTestId('outreach-approve').click();
  }
  await expect(page.getByTestId('outreach-send')).toHaveText(/request/, { timeout: 20_000 });
  await shot(page, 'l5-send');
  await page.getByTestId('outreach-send').click();
  await expect(card(page)).toHaveAttribute('data-step', 'replies', { timeout: 15_000 });
  await shot(page, 'l6-after');
});
