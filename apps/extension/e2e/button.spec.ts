import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { EXTENSION_ID } from './standins';

const SHOTS = process.env.EXT_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.locator('#card').screenshot({ path: `${SHOTS}/${name}.png` });
};
const HOSTS = '[data-orbit-button]';
const go = (page: Page, path: string) =>
  page.evaluate((p) => (window as unknown as { go(p: string): void }).go(p), path);

test('stands right after More, as tall as it, and moves nothing', async ({ page, button }) => {
  await page.goto('https://www.linkedin.com/in/ana-li/');
  const more = page.locator('#card .drop > button');
  await more.waitFor();
  const before = await page
    .locator('#card .pill')
    .evaluateAll((l) => l.map((b) => b.getBoundingClientRect().toJSON()));
  await expect(button).toBeVisible();
  await expect(button).toHaveText('Sign in');
  await expect(button).toHaveAccessibleName('Sign in to Orbit');
  const after = await page
    .locator('#card .pill')
    .evaluateAll((l) => l.map((b) => b.getBoundingClientRect().toJSON()));
  expect(after).toEqual(before);

  const m = (await more.boundingBox())!;
  const b = (await button.boundingBox())!;
  expect(b.height).toBe(m.height);
  expect(b.y).toBe(m.y);
  expect(b.x - (m.x + m.width)).toBe(8);
  await expect(button).toHaveCSS('background-color', 'rgb(10, 10, 10)');
  await shot(page, 'light');
});

test('keyboard: reached by Tab after More, with a ring', async ({ page, button }) => {
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect(button).toBeVisible();
  await page.locator('#card .drop > button').focus();
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-style', 'solid');
  await shot(page, 'focus');
});

test('signed in it says Warm paths, and is plain to see in the dark', async ({ page, button, signedIn }) => {
  await signedIn();
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect(button).toHaveText('Warm paths');
  await shot(page, 'light-signed-in');
  await page.goto('https://www.linkedin.com/in/ana-li/?theme=dark');
  await expect(button).toHaveText('Warm paths');
  await expect(page.locator(HOSTS)).toHaveAttribute('data-dark', '');
  await shot(page, 'dark-signed-in');
});

test('there is only ever one, through redraws, other profiles, the feed, and back', async ({
  page,
  button,
  complaints,
}) => {
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect(button).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => (window as unknown as { redraw(): void }).redraw());
    await expect(button).toBeVisible();
    await expect(page.locator(HOSTS)).toHaveCount(1);
  }
  await go(page, '/in/bo-ek/');
  await expect(page.locator('h1')).toHaveText('Bo Ek');
  await expect(page.locator('#card .drop + [data-orbit-button]')).toHaveCount(1);
  await expect(page.locator(HOSTS)).toHaveCount(1);
  await go(page, '/feed/');
  await expect(page.locator(HOSTS)).toHaveCount(0);
  await page.goBack();
  await expect(button).toBeVisible();
  await page.evaluate(() => scrollTo(0, 900));
  await expect(page.locator('.stuck')).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page.locator(HOSTS)).toHaveCount(1);
  await expect(page.locator('.stuck [data-orbit-button]')).toHaveCount(0);
  expect(complaints).toEqual([]);
});

test("not on the student's own profile", async ({ page, button }) => {
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect(button).toBeVisible();
  await go(page, '/in/kim-oh/');
  await expect(page.locator('h1')).toHaveText('Kim Oh');
  await expect(page.locator(HOSTS)).toHaveCount(0);
  await page.waitForTimeout(4500);
  await expect(page.locator(HOSTS)).toHaveCount(0);
});

test('a narrow window: the mark alone when the words do not fit', async ({ page, button }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect(button).toBeVisible();
  const row = await page
    .locator('#card .pill')
    .evaluateAll((l) => l.map((b) => Math.round(b.getBoundingClientRect().width)));
  const b = (await button.boundingBox())!;
  const card = (await page.locator('#card').boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width);
  await shot(page, 'narrow');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator(`${HOSTS}[data-compact]`)).toHaveCount(0);
  await expect(button).toHaveText('Sign in');
  const wide = await page
    .locator('#card .pill')
    .evaluateAll((l) => l.map((x) => Math.round(x.getBoundingClientRect().width)));
  expect(wide).toEqual(row);
});

test('a card with no buttons gets the pill at the edge of the page', async ({ page, button }) => {
  await page.goto('https://www.linkedin.com/in/no-row/');
  await page.locator('h1').waitFor();
  await expect(page.locator(HOSTS)).toHaveCount(0);
  await expect(button).toBeVisible({ timeout: 8000 });
  await expect(page.locator(HOSTS)).toHaveAttribute('data-edge', '');
  const b = (await button.boundingBox())!;
  expect(b.x + b.width).toBeGreaterThan(1240);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/edge.png` });
});

test('an updated extension replaces the button it left behind, quietly', async ({
  page,
  button,
  worker,
  context,
  complaints,
}) => {
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect(button).toBeVisible();
  // Chrome only starts an unpacked extension again when its developer mode is on
  const settings = await context.newPage();
  await settings.goto('chrome://extensions');
  await settings.evaluate(() => {
    const dev = (
      chrome as unknown as { developerPrivate: { updateProfileConfiguration(o: object): unknown } }
    ).developerPrivate;
    return dev.updateProfileConfiguration({ inDeveloperMode: true });
  });
  await settings.close();
  await page.locator(HOSTS).evaluate((e) => e.setAttribute('data-old', ''));
  void worker.evaluate(() => chrome.runtime.reload()).catch(() => undefined);
  await expect(page.locator(`${HOSTS}:not([data-old])`)).toHaveCount(1, { timeout: 10_000 });
  // the old copy may still be asked to look, by a page that goes on drawing
  await page.evaluate(() => (window as unknown as { redraw(): void }).redraw());
  await expect(button).toBeVisible();
  await page.evaluate(() => (window as unknown as { redraw(): void }).redraw());
  await expect(button).toBeVisible();
  await expect(page.locator(HOSTS)).toHaveCount(1);
  await button.click();
  await page.waitForTimeout(300);
  expect(complaints).toEqual([]);
});

test('switched off and on again: the tab that stayed open gets its button back, once, and it works', async ({
  page,
  button,
  sidebar,
  context,
}) => {
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await expect(button).toBeVisible();
  await page.locator(HOSTS).evaluate((e) => e.setAttribute('data-old', ''));
  const settings = await context.newPage();
  await settings.goto('chrome://extensions');
  for (const on of [false, true]) {
    await settings.evaluate(
      ([id, enabled]) => chrome.management.setEnabled(id as string, enabled as boolean),
      [EXTENSION_ID, on] as const,
    );
  }
  await settings.close();
  await expect(page.locator(`${HOSTS}:not([data-old])`)).toHaveCount(1, { timeout: 15_000 });
  await page.evaluate(() => (window as unknown as { redraw(): void }).redraw());
  await expect(page.locator(HOSTS)).toHaveCount(1);
  await button.click();
  await expect.poll(async () => (await sidebar.state())?.profile?.slug).toBe('ana-li');
});
