import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The finding half of the chat in a real browser (router mode, the sample student): the table of people that fits the
 * chat column, the company card with names that open profiles, a company-level way in, someone the student already
 * knows, a name Orbit has never heard of, and Back from the Map keeping the company. Screenshots are written only when
 * CHAT_FIND_SHOTS names a folder.
 */
const SHOTS = process.env.CHAT_FIND_SHOTS;
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const composer = (page: Page) => page.getByTestId('composer-input');
async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await composer(page).fill(text);
  await page.keyboard.press('Enter');
}
async function home(page: Page) {
  await loadDemo(page);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
}

test.describe('the people table in the chat column (CA-17)', () => {
  test('fits the column at 1280 with the match and the button in view', async ({ page }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'Cornell alumni at Stripe');
    const table = page.getByTestId('find-results');
    await expect(table).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    // no sideways scroll: everything is already in the box
    const fit = await table.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(fit.scroll, `table scrolls: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(fit.client + 1);
    await expect(table).not.toHaveAttribute('data-more', /.*/);
    // the match and the button are inside the box, on the first row
    const box = (await table.boundingBox())!;
    const first = page.getByTestId('find-result').first();
    // (a match that is 100% for everyone says nothing, so a search with nothing checked has no such column)
    const matchCell = first.getByTestId('find-match');
    if (await matchCell.count()) {
      const match = (await matchCell.boundingBox())!;
      expect(match.x + match.width).toBeLessThanOrEqual(box.x + box.width + 1);
    }
    const button = first
      .getByTestId('find-add')
      .or(first.getByTestId('find-open'))
      .or(first.getByTestId('find-requested'));
    if (await button.count()) {
      const b = (await button.first().boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
    }
    await shot(page, 'table-1280');
    // the job and company sit under the name
    await expect(first.getByTestId('find-role')).toBeVisible();
    // the whole page does not scroll sideways
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  });

  // (changed on purpose: the card used to scroll sideways on a phone and fade its right edge to say so; it now lays
  // its columns out for the room it has, so nothing is cut off and nothing scrolls)
  for (const [width, height, layout] of [
    [700, 800, 'column'],
    [390, 844, 'under'],
  ] as const)
    test(`at ${width} every column fits the card: nothing is cut off and nothing scrolls sideways`, async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width, height });
      await home(page);
      await ask(page, 'Cornell alumni at Stripe');
      const table = page.getByTestId('find-results');
      await expect(table).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('composer-stop')).toHaveCount(0);
      await expect(table).toHaveAttribute('data-layout', new RegExp(`^${layout}`));
      const fit = await table.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(fit.scroll, `table scrolls: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(fit.client + 1);
      await expect(table).not.toHaveAttribute('data-more', /.*/);
      // every cell of the first row that is shown ends inside the box
      const box = (await table.boundingBox())!;
      const ends = await page
        .getByTestId('find-result')
        .first()
        .evaluate((tr) =>
          [...tr.children]
            .map((c) => c.getBoundingClientRect())
            .filter((r) => r.width > 0)
            .map((r) => r.right),
        );
      for (const right of ends) expect(right).toBeLessThanOrEqual(box.x + box.width + 1);
      const first = page.getByTestId('find-result').first();
      // the way in is still said: in its column, or under the job when the card is narrow
      const path =
        layout === 'under'
          ? first.getByTestId('find-path-under').getByTestId('result-path')
          : first.getByTestId('result-path');
      await expect(path).toBeVisible();
      await expect(first.getByTestId('find-name')).toBeVisible();
      await shot(page, `table-${width}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
});

test.describe('company cards', () => {
  test('who do I know at a company: names open profiles, a small link opens the ways in', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'who do I know at Jane Street');
    const card = page.getByTestId('result-company').last();
    await expect(card).toBeVisible({ timeout: 60_000 });
    const names = card.getByTestId('company-person-link');
    await expect(names.first()).toHaveAttribute('href', /\/people\/[^/?]+$/);
    await expect(card.getByTestId('company-ways-in').first()).toHaveAttribute('href', /\/map\?reach=/);
    await shot(page, 'company-1280');
    // the name opens the profile in the side panel
    await names.first().click();
    await expect(page.getByTestId('panel')).toBeVisible();
    await expect(page.getByTestId('panel-title')).not.toHaveText('Map');
  });

  test('warm intro to a company: its ways in, not the same card as who do I know', async ({ page }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'warm intro to jane street');
    const card = page.getByTestId('result-company').last();
    await expect(card.getByTestId('company-intro-line')).toBeVisible({ timeout: 60_000 });
    await expect(card.getByTestId('company-stats')).toHaveCount(0);
    await expect(card.getByTestId('company-ways').locator('li').first()).toBeVisible();
    await shot(page, 'intro-1280');
  });

  test('a name Orbit has never heard of is not looked up as a company', async ({ page }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'who do I know at Zorptech');
    const turn = page.getByTestId('turn-assistant').last();
    await expect(turn).toContainText("I don't know a company called Zorptech", { timeout: 60_000 });
    await expect(turn.getByRole('button', { name: 'Look it up anyway' })).toBeVisible();
    await expect(page.getByTestId('result-company')).toHaveCount(0);
    await shot(page, 'unknown-1280');
    await turn.getByRole('button', { name: 'Look it up anyway' }).click();
    const card = page.getByTestId('result-company').last();
    await expect(card.getByTestId('company-unknown')).toContainText(
      'does not know a company called Zorptech',
      {
        timeout: 60_000,
      },
    );
    // nothing to add as a target
    await expect(card.getByRole('button', { name: /targets/i })).toHaveCount(0);
  });
});

test.describe('someone the student already knows', () => {
  test('who can introduce me to Daniel Okafor says so first', async ({ page }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'who can introduce me to Daniel Okafor');
    const turn = page.getByTestId('turn-assistant').last();
    await expect(turn).toContainText('You already know Daniel Okafor', { timeout: 60_000 });
    await expect(turn).toContainText('have not heard back');
    // every name on a route opens that person's profile: the open route by full names, the others by first names
    const routes = page.getByTestId('result-routes').last();
    await expect(routes.getByRole('link', { name: 'Maya Chen' }).first()).toHaveAttribute(
      'href',
      /\/people\//,
    );
    await expect(routes.getByRole('link', { name: /^Amara/ }).first()).toHaveAttribute('href', /\/people\//);
    await shot(page, 'already-know-1280');
  });
});

test.describe('Back from the Map keeps the company (CA-26)', () => {
  test('the address and the Map still say Jane Street after Back', async ({ page }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'who do I know at Jane Street');
    const card = page.getByTestId('result-company').last();
    await expect(card).toBeVisible({ timeout: 60_000 });
    await card.getByTestId('company-see-all').click();
    const panel = page.getByTestId('panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('panel-title')).toHaveText('Map');
    const opened = page.url();
    // the address names the Map page once, with the company in it once (one level of encoding inside the panel's own)
    const inner = new URL(opened).searchParams.get('panel')!;
    expect(inner).toBe('/map?reach=1&company=Jane%20Street');
    // open a person from the Map's company list, then go back
    await card.getByTestId('company-person-link').first().click();
    await expect(page.getByTestId('panel-title')).not.toHaveText('Map');
    await page.goBack();
    await expect(page.getByTestId('panel-title')).toHaveText('Map');
    const back = new URL(page.url()).searchParams.get('panel')!;
    expect(back).toBe(inner);
    await shot(page, 'back-from-map-1280');
    // the Map was one step, not two: Back from it closes the panel and leaves the chat
    await page.goBack();
    await expect(page.getByTestId('panel')).toHaveCount(0);
    await expect(page.getByTestId('result-company').last()).toBeVisible();
  });
});
