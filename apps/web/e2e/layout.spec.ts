import { expect, test } from '@playwright/test';
import { clippedLabels, loadDemo, openDrafts, prep } from './helpers';

/**
 * No name, title or status line is ever cut off or spills out of its card: the demo's board, Drafts and person page
 * at a wide screen, a laptop, a small laptop and a phone. A card too narrow for its labels wraps them instead.
 */
const WIDTHS = [
  { name: 'wide', width: 1680, height: 1000 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'small laptop', width: 1024, height: 768 },
  { name: 'phone', width: 390, height: 844 },
];

test.describe('Layout', () => {
  test('no card label is clipped, at any width', async ({ page }) => {
    test.setTimeout(240_000);
    await loadDemo(page);
    for (const size of WIDTHS) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto('people');
      await expect(page.locator('[data-testid^="chat-card-"]').first()).toBeVisible();
      expect(await clippedLabels(page, '[data-testid^="chat-card-"]'), `People board, ${size.name}`).toEqual(
        [],
      );
      await openDrafts(page);
      await expect(page.locator('[data-testid^="suggestion-"]').first()).toBeVisible();
      expect(await clippedLabels(page, '[data-testid^="suggestion-"]'), `Drafts, ${size.name}`).toEqual([]);
    }
  });

  test('no label on the landing page is clipped, at a wide screen, a small laptop and a phone', async ({
    page,
  }) => {
    await prep(page, { clock: false });
    const cards = [
      '[data-testid="lp-step"]',
      '[data-testid="lp-drafts"]',
      '[data-testid="lp-board-card"]',
      '[data-testid="lp-prep"]',
      '[data-testid="lp-promise"]',
    ].join(', ');
    for (const size of [
      { name: 'wide', width: 1440, height: 900 },
      { name: 'small laptop', width: 1024, height: 768 },
      { name: 'phone', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto('');
      await expect(page.getByTestId('lp-drafts')).toBeAttached();
      // every section fades in on first sight: scroll through the page so each one is laid out as a visitor sees it
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 400) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 20));
        }
      });
      await expect(page.getByTestId('lp-board-card').first()).toBeVisible();
      expect(await clippedLabels(page, cards), `Landing, ${size.name}`).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `Landing, ${size.name}`,
      ).toBeLessThanOrEqual(size.width);
    }
  });

  test('Roles: no card label is clipped and nothing scrolls sideways, from a laptop down to a 330px phone', async ({
    page,
  }) => {
    // the demo and the first read of the roles take a while on a slow machine
    const slow = Number(process.env.ROLES_SHOTS_SLOW ?? 1);
    test.setTimeout(300_000 * slow);
    await loadDemo(page, { timeout: 90_000 * slow });
    await page.goto('roles');
    await page.getByTestId('profile-read').click();
    await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 * slow });
    await page.getByTestId('profile-find').click();
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 * slow });
    await expect(page.getByTestId('roles-reading')).toHaveCount(0, { timeout: 60_000 * slow });
    for (const width of [1280, 390, 370, 350, 330]) {
      await page.setViewportSize({ width, height: width > 800 ? 800 : 844 });
      await page.waitForTimeout(300);
      // the role opened at a wider width opens as a sheet once the window is a phone's: back to the list first
      if (await page.getByTestId('role-drawer').isVisible()) {
        await page.getByTestId('role-drawer-close').click();
        await expect(page.getByTestId('role-drawer')).toHaveCount(0);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `Roles, ${width}`,
      ).toBeLessThanOrEqual(width);
      expect(await clippedLabels(page, '[data-testid="role-row"]'), `Roles cards, ${width}`).toEqual([]);
      // the open role: its sections, at the same width
      await page.getByTestId('role-row').first().getByTestId('role-title').click();
      await expect(page.getByTestId('role-panel')).toBeVisible();
      await page.waitForTimeout(300);
      expect(
        await clippedLabels(page, '[data-testid="role-panel"] section, [data-testid="role-panel"] header'),
        `Open role, ${width}`,
      ).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `Open role, ${width}`,
      ).toBeLessThanOrEqual(width);
      if (width < 800) await page.getByTestId('role-drawer-close').click();
    }
  });
});
