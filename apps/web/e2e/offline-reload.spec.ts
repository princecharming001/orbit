import { expect, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The wifi drops while Orbit is open: the pages it was still fetching in the background fail to load, and that must
 * not read as a deploy. A reload then would swap the whole app for the browser's own offline page.
 */
test('going offline leaves the app on screen instead of reloading it away', async ({ page, context }) => {
  // a fresh page, so the background fetch of the other pages is still under way when the network goes
  await loadDemo(page);
  await page.goto('people');
  await expect(page.getByRole('heading', { name: 'People', level: 1 })).toBeVisible();
  const navigations: string[] = [];
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) navigations.push(f.url());
  });
  await context.setOffline(true);
  // long enough for every page left in the background queue to have been tried
  await page.waitForTimeout(4_000);
  expect(navigations).toEqual([]);
  await expect(page.getByRole('heading', { name: 'People', level: 1 })).toBeVisible();
  await context.setOffline(false);
});
