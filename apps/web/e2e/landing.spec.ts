import { expect, test } from '@playwright/test';
import { prep } from './helpers';

test.describe('Landing page', () => {
  test('the Prep deck works: Next, Back, a card from the list, the arrow keys and a swipe', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const deck = page.getByTestId('lp-prep');
    await deck.scrollIntoViewIfNeeded();
    await expect(deck).toHaveAttribute('data-step', '5');
    await expect(deck).toContainText('Your 30-second intro');
    await page.getByTestId('lp-prep-next').click();
    await expect(deck).toHaveAttribute('data-step', '6');
    await expect(deck).toContainText('Openers');
    await page.getByTestId('lp-prep-back').click();
    await page.getByTestId('lp-prep-back').click();
    await expect(deck).toHaveAttribute('data-step', '4');
    await page.getByTestId('lp-prep-jump').filter({ hasText: 'Questions' }).click();
    await expect(deck).toHaveAttribute('data-step', '7');
    // up to three questions tick
    const boxes = deck.getByRole('checkbox');
    for (let i = 0; i < 3; i++) await boxes.nth(i).check();
    await expect(boxes.nth(3)).toBeDisabled();
    await deck.focus();
    await page.keyboard.press('ArrowRight');
    await expect(deck).toHaveAttribute('data-step', '8');
    await deck.dispatchEvent('pointerdown', {
      pointerType: 'touch',
      clientX: 300,
      clientY: 300,
      bubbles: true,
    });
    await deck.dispatchEvent('pointerup', {
      pointerType: 'touch',
      clientX: 100,
      clientY: 305,
      bubbles: true,
    });
    await expect(deck).toHaveAttribute('data-step', '9');
    await expect(page.getByTestId('lp-prep-next')).toHaveText(/start over/i);
    await expect(deck).not.toHaveText(/[–—]/);
  });

  test('the hero says only what is true: two labelled columns, no Live, no student count, no placeholder', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const hero = page.getByTestId('trusted-by');
    await expect(hero).toContainText('Studying at');
    await expect(hero).toContainText('Students recruit for roles at');
    await expect(hero).not.toContainText(/\bLive\b|With offers/);
    await expect(hero.getByTestId('trusted-schools')).toBeVisible();
    await expect(hero.getByTestId('trusted-companies')).toBeVisible();
    await expect(page.getByTestId('trusted-count')).toHaveCount(0);
    await expect(hero).not.toContainText(/\d{1,3},\d{3}\s+students/);
    // nothing on the page claims a number of students, and no real person's photo or credit is shown
    await expect(page.getByTestId('lp-students-line')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/XXX|Altman|Musk/);
    await expect(page.getByTestId('photo-credit')).toHaveCount(0);
    // the moving logos can be stopped
    const pause = hero.getByTestId('trusted-pause');
    await expect(pause).toHaveAttribute('aria-pressed', 'false');
    await pause.click();
    await expect(pause).toHaveAttribute('aria-pressed', 'true');
    await expect(hero.locator('.trusted-climb').first()).toHaveCSS('animation-play-state', 'paused');
  });

  test('at 320 px the page does not scroll sideways and Get started is whole', async ({ page }) => {
    await prep(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('');
    const actions = page.getByTestId('landing-actions');
    await expect(actions.getByRole('button', { name: /get started/i })).toBeVisible();
    const box = await actions.getByRole('button', { name: /get started/i }).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // the hero still offers the demo
    await expect(page.getByRole('button', { name: /try the demo/i }).first()).toBeVisible();
  });
});
