import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The Map's "Close ties" / "All connections" toggle: by default a route starts with someone in the warm-connector pool
 * (people the student messages, emails, met, comments with or worked with), and "All connections" lets a route start
 * with any first-degree connection. The choice is remembered for the student.
 */

/** The demo's people by name, with whether scoring stored them in the warm-connector pool. */
async function people(page: Page): Promise<Map<string, { id: string; close: boolean }>> {
  const rows: { id: string; displayName: string; connectorReason?: string }[] = await page.evaluate(
    async () => {
      const open = indexedDB.open('orbit');
      const idb: IDBDatabase = await new Promise((res, rej) => {
        open.onsuccess = () => res(open.result);
        open.onerror = () => rej(open.error);
      });
      const all: { id: string; displayName: string; connectorReason?: string }[] = await new Promise(
        (res) => {
          const r = idb.transaction('people').objectStore('people').getAll();
          r.onsuccess = () => res(r.result);
        },
      );
      idb.close();
      return all.map((p) => ({ id: p.id, displayName: p.displayName, connectorReason: p.connectorReason }));
    },
  );
  return new Map(rows.map((p) => [p.displayName, { id: p.id, close: !!p.connectorReason }]));
}

/** Who each route on the panel starts with (routes through someone only). */
async function firstHops(page: Page): Promise<string[]> {
  const out: string[] = [];
  const routes = page.getByTestId('reach-path');
  for (let i = 0; i < (await routes.count()); i++) {
    const hops = routes.nth(i).getByTestId('reach-hop');
    if ((await hops.count()) < 2) continue;
    out.push((await hops.first().getByTestId('reach-hop-name').getAttribute('data-name')) ?? '');
  }
  return out;
}

test('the Map routes through close ties by default, and through any connection when the student asks', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loadDemo(page);
  const byName = await people(page);
  // the demo's pool holds people of every kind of evidence, and leaves connections only out
  expect([...byName.values()].filter((p) => p.close).length).toBeGreaterThan(10);
  expect([...byName.values()].filter((p) => !p.close).length).toBeGreaterThan(30);
  // Daniel at Stripe: Maya (whom the student emails) knows him, and so do two connections the student never talked to
  const daniel = byName.get('Daniel Okafor')!;
  await page.goto(`map?reach=${daniel.id}`);
  const toggle = page.getByTestId('map-pool');
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('map-pool-close')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('reach-path').first()).toBeVisible({ timeout: 30_000 });
  const close = await firstHops(page);
  expect(close.length).toBeGreaterThan(0);
  for (const name of close) expect(byName.get(name)?.close, `${name} is a close tie`).toBe(true);
  // the routes it leaves out are counted under the routes, with a way to see them
  await expect(page.getByTestId('map-pool-more')).toContainText(/\d+ more routes? start/);

  // all connections: a route may start with someone the student has never been in touch with
  await page.getByTestId('map-pool-all').click();
  await expect(page.getByTestId('map-pool-all')).toHaveAttribute('aria-checked', 'true');
  await expect
    .poll(async () => (await firstHops(page)).some((n) => byName.get(n)?.close === false), {
      timeout: 30_000,
    })
    .toBe(true);
  await expect(page.getByTestId('map-pool-more')).toHaveCount(0);
  await test.info().attach('map-pool-all', { body: await page.screenshot(), contentType: 'image/png' });

  // remembered for the student: a reload keeps all connections
  await page.reload();
  await expect(page.getByTestId('map-pool-all')).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
  await expect
    .poll(async () => (await firstHops(page)).some((n) => byName.get(n)?.close === false), {
      timeout: 30_000,
    })
    .toBe(true);

  // and back to close ties with the toggle
  await page.getByTestId('map-pool-close').click();
  await expect(page.getByTestId('map-pool-more')).toBeVisible({ timeout: 30_000 });
  const again = await firstHops(page);
  expect(again.length).toBeGreaterThan(0);
  for (const name of again) expect(byName.get(name)?.close, `${name} is a close tie`).toBe(true);
  await test.info().attach('map-pool-close', { body: await page.screenshot(), contentType: 'image/png' });

  // "Show all connections" under the routes does the same as the toggle
  await page.getByTestId('map-pool-show-all').click();
  await expect(page.getByTestId('map-pool-all')).toHaveAttribute('aria-checked', 'true');
});
