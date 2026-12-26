import { expect, type Page, test } from '@playwright/test';
import { prep } from './helpers';

// the test browser draws with the processor: these switches let it draw at all
test.use({
  launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
});

/** What the browser says about drawing: none at all, only with the processor (as it is here), or with a graphics card. */
async function drawing(page: Page, can: 'none' | 'slow' | 'fast') {
  await page.addInitScript((can) => {
    if (can === 'fast') {
      const ask = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (name) {
        return name === 37446 ? 'A graphics card' : ask.call(this, name);
      };
    }
    const real = HTMLCanvasElement.prototype.getContext as (k: string, o?: object) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, o?: object) {
      if (kind === 'webgl2' && can === 'none') return null;
      return real.call(this, kind, can === 'fast' && o ? { ...o, failIfMajorPerformanceCaveat: false } : o);
    } as typeof HTMLCanvasElement.prototype.getContext;
  }, can);
}
const spots = (page: Page) =>
  page
    .getByTestId('lp-circles')
    .locator('img')
    .evaluateAll((all) => all.map((el) => (el.parentElement as HTMLElement).style.transform).join('|'));

test.describe('The circles round the headline', () => {
  test('people go round the words, never over them, and step back when the answers open', async ({
    page,
  }) => {
    await prep(page, { clock: false });
    await drawing(page, 'fast');
    await page.goto('');
    const circles = page.getByTestId('lp-circles');
    await expect(circles.locator('img')).toHaveCount(19);
    await expect(circles).toHaveAttribute('aria-hidden', 'true');
    const before = await spots(page);
    await expect.poll(() => spots(page)).not.toBe(before);
    // once it has opened, every face is clear of the words, the box and the button
    await page.waitForTimeout(3000);
    const over = await page.evaluate(() => {
      const box = (e: Element) => e.getBoundingClientRect();
      const words = [...document.querySelectorAll('[data-around]')].map(box);
      return [...document.querySelectorAll('[data-testid="lp-circles"] img')]
        .map(box)
        .filter((f) => f.right > 0 && f.left < innerWidth)
        .filter((f) => {
          const [x, y, r] = [(f.left + f.right) / 2, (f.top + f.bottom) / 2, f.width / 2];
          return words.some(
            (w) =>
              Math.hypot(
                x - Math.max(w.left, Math.min(w.right, x)),
                y - Math.max(w.top, Math.min(w.bottom, y)),
              ) < r,
          );
        }).length;
    });
    expect(over).toBe(0);
    // a press goes through them, and the answers stand in front
    await page.getByTestId('lp-search').click();
    await page.getByTestId('lp-search').fill('investors in fintech');
    await expect(page.getByTestId('lp-peek-row').first()).toBeVisible();
    await expect(circles).toHaveCSS('opacity', '0.4');
    await page.getByTestId('lp-search').press('Escape');
    await expect(circles).toHaveCSS('opacity', '1');
  });

  for (const [name, can, reducedMotion] of [
    ['someone who asked for less motion', 'fast', 'reduce'],
    ['a device that would struggle', 'slow', 'no-preference'],
  ] as const)
    test(`one still picture for ${name}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await prep(page, { clock: false });
      await drawing(page, can);
      await page.goto('');
      await expect(page.getByTestId('lp-circles').locator('img')).toHaveCount(19);
      await page.waitForTimeout(500);
      const before = await spots(page);
      expect(before).toContain('scale(1)');
      await page.waitForTimeout(700);
      expect(await spots(page)).toBe(before);
    });

  test('a browser that cannot draw them shows the headline alone, with no error', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await prep(page, { clock: false });
    await drawing(page, 'none');
    await page.goto('');
    await expect(page.getByTestId('lp-circles')).toBeHidden();
    await expect(page.getByTestId('lp-next-word')).toContainText('investor');
    await page.getByTestId('lp-search').fill('designers at figma');
    await expect(page.getByTestId('lp-peek-row').first()).toContainText('Figma');
    await expect(page.getByTestId('lp-circles').locator('img')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
