import { expect, type Page, test } from '@playwright/test';
import { DEMO_TIME, openDemo } from './helpers';

/**
 * A draft opens where the student is. "Ask X for an intro" and "Write to X" on the Map, a company's page, Chats,
 * Discover and the People list open the draft in a panel over that page; it is sent there, the panel closes itself,
 * the student is still on the page they pressed the button on, and the row says where the ask stands.
 */

/** The demo as a visitor has it: a send goes through Orbit (with its Undo), not the mail-app hand-off. */
async function demo(page: Page) {
  await page.clock.install({ time: new Date(DEMO_TIME) });
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await openDemo(page);
}

const stepPanel = (page: Page) => page.getByTestId('next-panel');
const draftPanel = (page: Page) => page.getByTestId('draft-panel');

test.describe('Drafts open over the page you are on', () => {
  // each test loads the demo and waits on drafts being written
  test.setTimeout(150_000);
  test('the Map: an intro request is read and sent over the map, and the button says Asked', async ({
    page,
  }) => {
    await demo(page);
    await page.goto('map?reach=1&company=Stripe');
    // the way to Elena through Maya, wherever it stands among the ways to a referral
    const row = page.getByTestId('best-ways-list').getByTestId('way-in').filter({ hasText: 'Elena' });
    const more = page.getByTestId('ways-more');
    await expect(page.getByTestId('way-in').first()).toBeVisible({ timeout: 20_000 });
    for (let i = 0; i < 8 && !(await row.count()) && (await more.count()); i++) await more.click();
    if (!(await row.getByTestId('way-in-action').count())) await row.locator('[data-route-pick]').click();
    const ask = row.getByTestId('way-in-action');
    await expect(ask).toHaveText('Ask Maya for an intro', { timeout: 20_000 });
    await ask.click();
    await expect(stepPanel(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('next-panel-title')).toHaveText('Ask Maya for an intro');
    // still on the map, with the company the student was looking at
    await expect(page).toHaveURL(/\/map\?reach=1&company=Stripe&next=/);
    await expect(page.getByTestId('map-page')).toBeVisible();
    await expect(stepPanel(page).getByLabel('Message body')).toHaveValue(/Elena/);
    // closed without sending, the request waits and the button offers it again
    await page.keyboard.press('Escape');
    await expect(stepPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/map\?reach=1&company=Stripe$/);
    await expect(ask).toHaveText('Review your ask to Maya');
    await ask.click();
    await expect(stepPanel(page)).toBeVisible();
    await stepPanel(page).getByRole('button', { name: 'Send to Maya' }).click();
    // sent: the panel gets out of the way, the map is as it was, and the button says so
    await expect(stepPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/map\?reach=1&company=Stripe$/);
    await expect(ask).toHaveText('Asked Maya', { timeout: 30_000 });
  });

  test('a company page: Write to and Ask both open over the list, and closing keeps the place', async ({
    page,
  }) => {
    await demo(page);
    await page.goto('companies/org_stripe');
    const write = page
      .getByTestId('company-person-action')
      .filter({ hasText: /^Write to / })
      .first();
    await expect(write).toBeVisible({ timeout: 20_000 });
    await write.click();
    await expect(draftPanel(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/companies\/org_stripe\?compose=/);
    await expect(draftPanel(page).getByLabel('Message body')).toHaveValue(/\S/);
    await page.getByTestId('draft-panel-close').click();
    await expect(draftPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/companies\/org_stripe$/);

    const ask = page.getByTestId('company-person-action').filter({ hasText: /^Ask / }).first();
    await ask.click();
    await expect(stepPanel(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/companies\/org_stripe\?next=/);
    await page.goBack();
    await expect(stepPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/companies\/org_stripe$/);
    await expect(
      page
        .getByTestId('company-person-action')
        .filter({ hasText: /^Review your ask to / })
        .first(),
    ).toBeVisible();
  });

  test('Chats: the thank-you and Propose times open over Chats and close when sent', async ({ page }) => {
    await demo(page);
    await page.goto('chats');
    await page
      .locator('[data-testid="chats-row"]', { hasText: 'Lena' })
      .getByTestId('chats-row-open')
      .click();
    await page.getByTestId('chats-thank-you').click();
    await expect(stepPanel(page)).toBeVisible();
    await expect(page).toHaveURL(/\/chats\?call=[^&]+&next=/);
    await expect(page.getByTestId('next-panel-title')).toContainText('Lena');
    await expect(stepPanel(page).getByLabel('Message body')).toHaveValue(/Hi Lena/);
    // closed, the student is on Chats as they left it
    await page.getByTestId('next-panel-close').click();
    await expect(stepPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/chats\?call=[^&]+$/);

    // the row's own button does what the open call's does
    await page.getByTestId('chats-row-propose').click();
    // Omar suggested a time: the button confirms it, in the step panel, not a blank draft (PP-03)
    await expect(stepPanel(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/chats\?call=[^&]+&next=/);
    await expect(page.getByTestId('next-panel-title')).toHaveText('Confirm a time with Omar');
    await stepPanel(page).getByRole('button', { name: 'Send to Omar' }).click();
    await expect(stepPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/chats\?call=[^&]+$/);
    await expect(page.getByTestId('chats-page')).toBeVisible();
  });

  test('Chats: the thank-you opens over Chats even when pressed the moment it shows', async ({ page }) => {
    await demo(page);
    await page.addInitScript(() => {
      const watch = new MutationObserver(() => {
        const thanks = document.querySelector<HTMLElement>('[data-testid="chats-thank-you"]');
        if (!thanks) return;
        watch.disconnect();
        thanks.click();
      });
      watch.observe(document, { childList: true, subtree: true });
    });
    await page.goto('chats');
    await page
      .locator('[data-testid="chats-row"]', { hasText: 'Lena' })
      .getByTestId('chats-row-open')
      .click();
    await expect(stepPanel(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/chats\?call=[^&]+&next=/);
  });

  test('Discover and the People list: the first message opens over the list', async ({ page }) => {
    await demo(page);
    await page.goto('discover');
    await page.getByTestId('suggest-action').first().click();
    await expect(draftPanel(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/discover\?compose=/);
    await page.keyboard.press('Escape');
    await expect(draftPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/discover$/);

    await page.goto('people?view=list');
    const start = page.getByTestId('list-start-chat').first();
    await start.scrollIntoViewIfNeeded();
    await start.click();
    await expect(draftPanel(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/people\?view=list&compose=/);
    await page.getByTestId('draft-panel-close').click();
    await expect(page).toHaveURL(/\/people\?view=list$/);
  });
});
