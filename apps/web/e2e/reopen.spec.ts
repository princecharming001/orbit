import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * Opening Orbit again: the app's files come from this device (public/sw.js), so it opens with no connection at all.
 * The worker is off under automation unless a test asks for it, as this one does. (The page's clock is left alone: a
 * pinned one hides the list of what the page downloaded.)
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as { __ORBIT_KEEP_FILES__?: boolean }).__ORBIT_KEEP_FILES__ = true;
  });
});

const kept = (page: Page, part: string) =>
  page.evaluate(async (name) => {
    if (!navigator.serviceWorker.controller || !(await caches.has('orbit-files-1'))) return false;
    const files = await (await caches.open('orbit-files-1')).keys();
    return files.some((r) => r.url.includes(`/assets/${name}-`)) && (await caches.has('orbit-page-1'));
  }, part);

test('opens again from this device, on a page it was on, with no connection, and keeps nothing else', async ({
  page,
  context,
  baseURL,
}) => {
  await loadDemo(page, { clock: false });
  await expect.poll(() => kept(page, 'AppShellRoot'), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => kept(page, 'People'), { timeout: 60_000 }).toBe(true);
  const urls = await page.evaluate(async () => {
    const all: string[] = [];
    for (const name of await caches.keys())
      for (const r of await (await caches.open(name)).keys()) all.push(new URL(r.url).pathname);
    return all;
  });
  const base = new URL(baseURL!).pathname;
  expect(urls.filter((u) => u !== base && !u.startsWith(`${base}assets/`))).toEqual([]);

  await context.setOffline(true);
  await page.goto('people');
  await expect(page.getByRole('heading', { name: 'People', level: 1 })).toBeVisible({ timeout: 20_000 });
  await context.setOffline(false);
});
