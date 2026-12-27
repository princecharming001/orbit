import { expect, type FrameLocator, type Page, test } from '@playwright/test';
import { openDemo, prep } from './helpers';

/**
 * The guided walkthrough, played to the end the way a student plays it: it lies over their own page in a frame with a
 * made-up student of its own, and what they keep in this browser is the same afterwards, to the row.
 */
async function open(page: Page) {
  await prep(page, { clock: false });
  // the made-up student's mail goes out through Orbit, as it does for a visitor
  await page.addInitScript(() => {
    (window as unknown as { __ORBIT_DEMO_HANDOFF__?: boolean }).__ORBIT_DEMO_HANDOFF__ = false;
  });
  await openDemo(page, { fresh: true });
}

/** Someone who finished setup, with one person of their own, and nothing else in this browser. */
async function asStudent(page: Page) {
  await page.evaluate(async () => {
    type Table = {
      clear(): Promise<void>;
      get(k: string): Promise<Record<string, unknown>>;
      put(row: unknown): Promise<unknown>;
      toCollection(): { first(): Promise<Record<string, unknown>> };
    };
    const db = (window as unknown as { __orbitDb: Record<string, Table> & { tables: Table[] } }).__orbitDb;
    const user = await db.users!.toCollection().first();
    const person = await db.people!.toCollection().first();
    for (const t of db.tables) await t.clear();
    await db.users!.put({ ...user, id: 'student-1', firstName: 'Robin', fullName: 'Robin Field' });
    await db.people!.put({ ...person, id: 'person-1', userId: 'student-1' });
    await db.kv!.put({ key: 'currentUserId', value: 'student-1' });
    localStorage.setItem('mine', 'kept');
    sessionStorage.setItem('mine', 'kept');
  });
}
/** Everything the student keeps in this browser, but for the note that they have seen this. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    type Table = { name: string; toArray(): Promise<{ key?: string }[]> };
    const db = (window as unknown as { __orbitDb: { tables: Table[] } }).__orbitDb;
    const rows: Record<string, string> = {};
    for (const t of db.tables)
      if (t.name === 'people' || t.name === 'users' || t.name === 'chats' || t.name === 'outbound')
        rows[t.name] = JSON.stringify(await t.toArray());
    const kv = await db.tables.find((t) => t.name === 'kv')!.toArray();
    rows.who = JSON.stringify(kv.filter((r) => r.key === 'currentUserId'));
    rows.local = JSON.stringify(localStorage.getItem('mine'));
    rows.session = JSON.stringify([sessionStorage.getItem('mine'), sessionStorage.getItem('orbit:walk')]);
    return rows;
  });
const seen = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const db = (
      window as unknown as { __orbitDb: { kv: { get(k: string): Promise<{ value?: { how: string } }> } } }
    ).__orbitDb;
    return (await db.kv.get(`tour:${id}`))?.value?.how;
  }, id);

/** Does what each step asks until the lesson is over: the lit button where there is one, Next where there is not. */
async function play(page: Page, walk: FrameLocator, lesson: number, shot: string) {
  const root = walk.getByTestId('walk');
  const at = () => root.getAttribute('data-at');
  for (let i = 0; i < 14; i++) {
    const now = await at();
    if (!now?.startsWith(`${lesson}.`)) return;
    await expect(walk.getByTestId('walk-say')).toBeVisible({ timeout: 20_000 });
    await expect(root).toHaveAttribute('data-ready', '', { timeout: 20_000 });
    const next = walk.getByTestId('walk-next');
    const press = walk.locator('[data-walk-press]');
    await expect(next.or(press).first()).toBeVisible({ timeout: 20_000 });
    // the words typed for the student are there before they can be sent
    await page.waitForTimeout(now === '2.0' ? 2600 : 500);
    await page.screenshot({ path: `test-results/walk-${shot}-${now}.png` });
    if (await next.isVisible()) await next.click();
    else await press.first().click();
    await expect.poll(at, { timeout: 40_000, message: `on from ${now}` }).not.toBe(now);
  }
}

for (const [w, h] of [
  [1280, 800],
  [390, 844],
] as const)
  test(`comes up by itself after setup and is played to the end at ${w}x${h}`, async ({ page }) => {
    test.setTimeout(180_000);
    const asked: string[] = [];
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    await asStudent(page);
    await page.addInitScript(() => {
      (window as unknown as { __ORBIT_TOUR__?: string }).__ORBIT_TOUR__ = 'on';
      // what the student's other tabs would hear about the made-up one
      if (window.parent !== window) return;
      const heard: string[] = [];
      (window as unknown as { __heard: string[] }).__heard = heard;
      new BroadcastChannel('x-storagemutated-1').onmessage = (e) => {
        for (const k of Object.keys(e.data ?? {})) if (k === 'all' || k.includes('orbit-walk')) heard.push(k);
      };
    });
    await page.goto('');
    page.on('request', (r) => {
      if (
        !r.url().startsWith('http://localhost') &&
        r.frame() !== page.mainFrame() &&
        r.resourceType() === 'fetch'
      )
        asked.push(r.url());
    });
    await expect(page.getByTestId('walk-host')).toHaveAttribute('data-is', 'open', { timeout: 60_000 });
    const walk = page.frameLocator('[data-testid="walk-frame"]');
    await expect(walk.getByTestId('walk-hello')).toBeVisible();
    // Orbi in one piece: its styles came with it
    expect((await walk.locator('.mascot-shown').boundingBox())!.width).toBeLessThan(200);
    // the page under it has done its own work on what the student has by now
    await page.waitForTimeout(4000);
    const before = await kept(page);
    await page.screenshot({ path: `test-results/walk-${w}-hello.png` });
    await walk.getByTestId('walk-start').click();
    await play(page, walk, 0, String(w));
    await expect(walk.getByTestId('walk-list')).toBeVisible();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `test-results/walk-${w}-list.png` });
    await walk.getByTestId('walk-item-map').click();
    await play(page, walk, 1, String(w));
    await walk.getByTestId('walk-item-chat').click();
    await play(page, walk, 2, String(w));
    await expect(walk.getByTestId('walk-end')).toBeVisible();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `test-results/walk-${w}-end.png` });
    await walk.getByTestId('walk-leave').click();
    await expect(page.getByTestId('walk-host')).toHaveCount(0);
    // nothing of it is left, and the student's own is as it was
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await indexedDB.databases()).map((d) => d.name).filter((n) => /walk/.test(n ?? '')),
        ),
      )
      .toEqual([]);
    expect(await kept(page)).toEqual(before);
    expect(await seen(page, 'student-1')).toBe('done');
    expect(asked).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __heard: string[] }).__heard)).toEqual([]);
    // the page under it can be used again, and it does not come back
    await expect(page.locator('#root')).not.toHaveAttribute('inert', /.*/);
    await page.goto('');
    await page.waitForTimeout(4000);
    await expect(page.getByTestId('walk-host')).toHaveCount(0);
  });

test('asked for from the account menu, put away with Escape, and played again after the emails went out', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await asStudent(page);
  await page.goto('');
  const ask = async () => {
    await page.getByTestId('account-row').click();
    await page.getByTestId('take-tour').click();
  };
  await ask();
  let walk = page.frameLocator('[data-testid="walk-frame"]');
  await expect(walk.getByTestId('walk-hello')).toBeVisible({ timeout: 60_000 });
  await walk.getByTestId('walk-start').click();
  await expect(walk.getByTestId('walk')).toHaveAttribute('data-at', '0.0');
  await page.keyboard.press('Escape');
  await expect(walk.getByTestId('walk-list')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('walk-host')).toHaveCount(0);
  expect(await seen(page, 'student-1')).toBe('skipped');

  await ask();
  walk = page.frameLocator('[data-testid="walk-frame"]');
  await expect(walk.getByTestId('walk-hello')).toBeVisible({ timeout: 60_000 });
  await walk.getByTestId('walk-start').click();
  await expect(walk.getByTestId('walk')).toHaveAttribute('data-at', '0.0');
  // (the bar with the list steps aside on the first one, where it would cover the board)
  await walk.getByTestId('walk').getByRole('button', { name: 'Next' }).click();
  await expect(walk.getByTestId('walk')).toHaveAttribute('data-at', '0.1');
  await walk.getByTestId('walk-list-open').click();
  for (let round = 0; round < 2; round++) {
    await walk.getByTestId('walk-item-chat').click();
    // the second time the made-up people are put back first
    await expect(walk.getByTestId('walk')).toHaveAttribute('data-at', '2.0', { timeout: 60_000 });
    await play(page, walk, 2, `again${round}`);
    await expect(walk.getByTestId('walk-list')).toBeVisible();
  }
  await walk.getByTestId('walk-away').click();
  await expect(page.getByTestId('walk-host')).toHaveCount(0);
});

test('setup has no Orbi in it', async ({ page }) => {
  await page.goto('');
  await page
    .getByRole('button', { name: /^get started/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/onboarding\/0$/);
  await page.getByTestId('ob-age-terms').check();
  await page
    .getByTestId('ob-welcome')
    .getByRole('button', { name: /get started/i })
    .click();
  await expect(page).toHaveURL(/\/onboarding\/1$/);
  await expect(page.locator('[data-mascot]')).toHaveCount(0);
});
