import { expect, type Page, test } from '@playwright/test';
import { clippedLabels, loadDemo, mapCanvas, mapSettled } from './helpers';

/** The Map's layout at a phone's width and at 1024 (audit MP-13, MP-19, MP-20). */

async function openMap(page: Page) {
  await page.goto('map');
  await expect(mapCanvas(page)).toBeVisible();
  await mapSettled(page);
}

async function search(page: Page, q: string) {
  await page.getByTestId('reach-input').fill(q);
  await page.getByTestId('reach-input').press('Enter');
}

const noXScroll = (page: Page, w: number) =>
  page.evaluate(() => document.documentElement.scrollWidth).then((sw) => expect(sw).toBeLessThanOrEqual(w));

test.describe('Map at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the search is on the first screen, above the map, and the controls are thumb-sized', async ({
    page,
  }) => {
    await loadDemo(page);
    await openMap(page);
    const input = page.getByTestId('reach-input');
    await expect(input).toBeInViewport();
    const box = (await input.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    expect(box.height).toBeGreaterThanOrEqual(44);
    // the search sits above the map, not under it
    const map = (await mapCanvas(page).boundingBox())!;
    expect(box.y).toBeLessThan(map.y);
    await noXScroll(page, 390);
    // every control in the header is at least 44 px each way
    for (const id of ['map-help', 'map-filter-all', 'map-filter-targets', 'map-pool-close']) {
      const el = page.getByTestId(id);
      if (!(await el.count())) continue;
      await el.first().scrollIntoViewIfNeeded();
      const b = (await el.first().boundingBox())!;
      expect(b.height, id).toBeGreaterThanOrEqual(43.5);
      expect(b.width, id).toBeGreaterThanOrEqual(43.5);
    }
  });

  test('the lenses are one row to swipe, not rows that push the search down', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    const tops = await page
      .locator('[role="group"][aria-label="Show"] button')
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
  });

  test('the lens row shows it goes on: the right edge fades while there is more to swipe to (audit F-16)', async ({
    page,
  }) => {
    await loadDemo(page);
    await openMap(page);
    const row = page.locator('[role="group"][aria-label="Show"]');
    const m = await row.evaluate((el) => {
      return {
        scrolls: el.scrollWidth > el.clientWidth + 1,
        mask: getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage,
      };
    });
    expect(m.scrolls).toBe(true);
    expect(m.mask).toContain('linear-gradient');
    // swiped to the end there is nothing more to the right, so no fade there
    await row.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect
      .poll(() => row.evaluate((el) => getComputedStyle(el).maskImage || ''))
      .not.toContain('calc(100% - 32px), rgba(0, 0, 0, 0) 100%');
    await noXScroll(page, 390);
  });

  test('Discover suggestions fit the phone: no label cut inside a card, the row fades where it goes on (audit F-16)', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('discover');
    const cards = page.getByTestId('suggest-card');
    await expect(cards.first()).toBeVisible({ timeout: 30_000 });
    const first = (await cards.first().boundingBox())!;
    expect(first.x).toBeGreaterThanOrEqual(0);
    expect(first.x + first.width).toBeLessThanOrEqual(390);
    expect(await clippedLabels(page, '[data-testid="suggest-card"]')).toEqual([]);
    if ((await cards.count()) > 1) {
      const list = page.getByTestId('discover-suggestions').locator('ul').first();
      expect(await list.evaluate((el) => getComputedStyle(el).maskImage || '')).toContain('linear-gradient');
    }
    await noXScroll(page, 390);
  });

  test('with a route open the map stays at the top while the routes scroll, with a way back', async ({
    page,
  }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Felix Garcia');
    await expect(page.getByTestId('reach-path').first()).toBeVisible({ timeout: 15_000 });
    const exit = page.getByTestId('reach-exit');
    await expect(exit).toBeVisible();
    const b = (await exit.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(43.5);
    expect(b.height).toBeGreaterThanOrEqual(43.5);
    // scroll the page down to the routes
    await page.evaluate(() => document.querySelector('main')?.scrollTo({ top: 600 }));
    await page.waitForTimeout(300);
    await expect(exit).toBeInViewport();
    await expect(mapCanvas(page)).toBeInViewport({ ratio: 0.6 });
    // picking another route from down there never leaves the student looking at the wrong map
    const routes = page.getByTestId('reach-path');
    if ((await routes.count()) > 1) {
      await routes.nth(1).locator('[data-route-pick]').click();
      await expect(mapCanvas(page)).toBeInViewport({ ratio: 0.6 });
      await expect(page.getByTestId('map-legend-line')).toContainText(/Route 2/);
    }
    // the way back goes home
    await exit.click();
    await expect(page.getByTestId('reach-path')).toHaveCount(0);
    await expect(page.getByTestId('reach-input')).toBeVisible();
    await noXScroll(page, 390);
  });

  test('a company with no one known fits the phone, with the search box still reachable', async ({
    page,
  }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Airbnb');
    const card = page.getByTestId('map-no-match');
    await expect(card).toBeVisible();
    // the answer is on the first screen, not below the map
    const first = (await card.boundingBox())!;
    expect(first.y).toBeLessThan(844 - 160);
    await card.scrollIntoViewIfNeeded();
    const b = (await card.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(390);
    for (const id of ['map-no-match-target', 'map-no-match-alumni']) {
      const el = page.getByTestId(id);
      expect((await el.boundingBox())!.height, id).toBeGreaterThanOrEqual(43.5);
    }
    await noXScroll(page, 390);
  });
});

test.describe('Map at 1024 px', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('the map and the panel sit side by side, the panel about 320 wide', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    const map = (await mapCanvas(page).boundingBox())!;
    const panel = (await page.getByTestId('map-panel').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(map.x + map.width - 2);
    expect(panel.width).toBeGreaterThanOrEqual(300);
    expect(panel.width).toBeLessThanOrEqual(340);
    // two columns: they start at the same height
    expect(Math.abs(panel.y - map.y)).toBeLessThan(8);
    await noXScroll(page, 1024);
    // and the same with a route open
    await search(page, 'Felix Garcia');
    await expect(page.getByTestId('reach-path').first()).toBeVisible({ timeout: 15_000 });
    const map2 = (await mapCanvas(page).boundingBox())!;
    const panel2 = (await page.getByTestId('map-panel').boundingBox())!;
    expect(panel2.x).toBeGreaterThanOrEqual(map2.x + map2.width - 2);
    expect(Math.abs(panel2.width - panel.width)).toBeLessThan(4);
  });
});

test.describe('Map: one count of warm people (audit F-7)', () => {
  test('the line under the map, the panel and the rows all say the same number', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Stripe');
    const line = page.getByTestId('map-legend-line');
    await expect(line).toContainText(/\d+ warm/, { timeout: 15_000 });
    const legend = Number((await line.innerText()).match(/(\d+) warm/)![1]);
    expect(legend).toBeGreaterThan(0);
    // the panel's heading for the same people
    await expect(page.getByTestId('panel-label-note')).toHaveText(`${legend} warm`);
    // and each of them is marked Warm in the list, once it is all showing
    const more = page.getByRole('button', { name: /^Show all \d+$/ }).first();
    if (await more.count()) await more.click();
    await expect(page.getByTestId('company-person-warm')).toHaveCount(legend);
    // "Warm-intro service" is one name, with no certainty in it
    await expect(page.getByTestId('map-warm-intros-source')).toHaveText('From the Warm-intro service');
    await expect(page.getByTestId('map-panel')).not.toContainText(/Village|good chance|will intro/i);
  });
});

test.describe('Map in a large, tall window', () => {
  test.use({ viewport: { width: 2000, height: 1158 } });

  test('the map fills the window beside the panel, with no empty band under it', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    const map = (await page.getByTestId('orbit-stage').boundingBox())!;
    const panel = (await page.getByTestId('map-panel').boundingBox())!;
    // it is not stopped at a fixed height: it is as tall as the panel beside it, and reaches the bottom of the window
    expect(map.height).toBeGreaterThan(700);
    expect(Math.abs(map.height - panel.height)).toBeLessThan(8);
    expect(map.y + map.height).toBeGreaterThan(1158 - 40);
    await noXScroll(page, 2000);
  });
});
