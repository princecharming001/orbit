import { expect, test } from '@playwright/test';
import { loadDemo } from './helpers';

test.describe('Next steps on Drafts', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('opens on its first tile once its people have landed, and the arrows still move it', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('inbox');
    const strip = page.getByTestId('drafts-to-write');
    const cards = strip.getByTestId('strip-card');
    await expect(cards.first()).toBeVisible({ timeout: 30_000 });
    // the people land in batches in front of the end tile: wait until the end tile has its last word
    await expect(strip.getByTestId('strip-end')).not.toContainText('Finding more people', {
      timeout: 30_000,
    });
    const track = strip.locator('[data-testid="strip-card"]').first().locator('..');
    const left = () => track.evaluate((t) => Math.round(t.scrollLeft));
    expect(await cards.count()).toBeGreaterThan(4);
    // the first tile rests on the track's 2px inner edge
    expect(await left()).toBeLessThanOrEqual(2);
    // the first tile is wholly in view, and there is nothing before it to go back to
    const box = await track.boundingBox();
    const first = await cards.first().boundingBox();
    expect(first!.x).toBeGreaterThanOrEqual(box!.x - 1);
    await expect(strip.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await expect(strip.getByRole('button', { name: 'Next' })).toBeEnabled();
    // moved by the student, it stays where they put it
    await strip.getByRole('button', { name: 'Next' }).click();
    await expect.poll(left).toBeGreaterThan(200);
    const there = await left();
    await page.waitForTimeout(1500);
    expect(await left()).toBeGreaterThanOrEqual(there - 2);
  });

  for (const [name, viewport] of [
    ['beside the list', { width: 1680, height: 950 }],
    ['in the list', { width: 1200, height: 900 }],
    ['on a phone', { width: 390, height: 844 }],
  ] as const)
    test(`a press opens the draft ${name}, on this same page`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await loadDemo(page);
      await page.goto('inbox');
      const strip = page.getByTestId('drafts-to-write');
      // the first two in turn: the second takes the place of a draft that is already open
      for (let i = 0; i < 2; i++) {
        const card = strip.getByTestId('strip-card').filter({ has: page.getByTestId('strip-do') });
        const press = card.getByRole('button', { name: /^(Write to|Email) / }).first();
        await expect(press).toBeVisible({ timeout: 30_000 });
        const first = (await press.getAttribute('aria-label'))!
          .replace(/^(Write to|Email) /, '')
          .split(' ')[0]!;
        await press.click();
        const beside = page.getByTestId('drafts-reading');
        const open = (await beside.count())
          ? beside
          : page.locator('[data-testid="started-draft"][data-open]');
        await expect(open).toContainText(first, { timeout: 20_000 });
        await expect(open.getByLabel('Message body')).toBeInViewport({ timeout: 20_000 });
        await expect(page).toHaveURL(/\/inbox$/);
      }
    });
});
