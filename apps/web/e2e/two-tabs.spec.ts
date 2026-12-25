import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { createFakeOrbitApi, type FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { prep } from './helpers';

/**
 * Orbit open in two tabs of one browser (engine/tabLeader.ts): the background work is one tab's, not each tab's. The
 * requests to the server are counted: what a second tab adds when it opens, what five quiet minutes cost with both
 * open, that a change made in one tab goes up once, and that the tab left over carries on when the first is closed.
 *
 * Both pages share one in-memory orbit-api (context.route), as two tabs share one server.
 */

const BASE = `http://localhost:${process.env.E2E_PORT ?? 4173}/__fake-orbit-api`;

async function sharedFakeApi(context: BrowserContext): Promise<FakeOrbitApi> {
  const api = createFakeOrbitApi({ base: BASE });
  await context.addInitScript((b) => {
    (window as unknown as { __ORBIT_API__: string }).__ORBIT_API__ = b;
  }, BASE);
  await context.route(`${BASE}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith('/auth/google/start')) {
      const back = url.searchParams.get('redirect')!;
      await route.fulfill({ status: 302, headers: { location: `${back}/auth/done#code=${api.code}` } });
      return;
    }
    const res = await api.fetch(req.url(), {
      method: req.method(),
      headers: req.headers(),
      body: req.method() === 'POST' || req.method() === 'PUT' ? (req.postData() ?? '') : undefined,
    });
    await route.fulfill({
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      body: await res.text(),
    });
  });
  return api;
}

const count = (api: FakeOrbitApi, route: string) => api.calls.filter((c) => c.route === route).length;
const sync = (api: FakeOrbitApi) => ({
  status: count(api, '/sync/status'),
  pull: count(api, '/sync/pull'),
  push: count(api, '/sync/push'),
});

/** Let what a page started settle: nothing new asked of the server for a second. */
async function quiet(api: FakeOrbitApi, page: Page) {
  let last = -1;
  for (let i = 0; i < 20 && api.calls.length !== last; i++) {
    last = api.calls.length;
    await page.waitForTimeout(1000);
  }
}

async function openOrbit(page: Page) {
  await prep(page);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
}

test('two tabs: the second adds no sync of its own, and one tab does the background work', async ({
  context,
}) => {
  test.setTimeout(120_000);
  const api = await sharedFakeApi(context);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.status.marks = { changed: '2026-10-06T09:00:00.000000Z', linkedin: null };
  api.state.status.counts = { people: 0, messages: 0, threads: 0, ties: 0, goals: 0, chats: 0, drafts: 0 };

  // the first tab signs in and syncs
  const a = await context.newPage();
  await prep(a);
  await a.goto('');
  await a.getByTestId('landing-login').click();
  await expect(a.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  await quiet(api, a);
  const one = sync(api);
  expect(one.status).toBeGreaterThan(0);
  expect(one.pull).toBeGreaterThan(0);

  // a second tab opens beside it, with nothing new on the server
  const b = await context.newPage();
  await openOrbit(b);
  await quiet(api, b);
  const two = sync(api);
  const opened = { status: two.status - one.status, pull: two.pull - one.pull };
  console.log('TWO-TABS second tab opened:', JSON.stringify(opened));
  // the tab already open looks once for it; nothing is pulled again
  expect.soft(opened.status).toBeLessThanOrEqual(1);
  expect.soft(opened.pull).toBe(0);

  // five quiet minutes with both open: one look at the server, not one from each tab
  const who: string[] = [];
  a.on('request', (r) => r.url().endsWith('/sync/status') && who.push('first'));
  b.on('request', (r) => r.url().endsWith('/sync/status') && who.push('second'));
  // the clock is the browser's: one move of it is every tab's
  await context.clock.fastForward('05:05');
  await quiet(api, a);
  const idle = sync(api);
  const tick = { status: idle.status - two.status, pull: idle.pull - two.pull };
  console.log('TWO-TABS five minutes idle:', JSON.stringify(tick), who.join(' '));
  // and it is the tab that leads that looked
  expect.soft(who).toEqual(['first']);
  expect.soft(tick.status).toBe(1);
  expect.soft(tick.pull).toBe(0);

  // a change made in the second tab goes up once, whichever tab sends it
  const id = '0b8f6a0e-2222-4c2e-8d1a-00000000000a';
  await b.evaluate(
    async ([userId, rowId]) => {
      const db = (
        window as unknown as { __orbitDb: { notes: { put(row: Record<string, unknown>): Promise<unknown> } } }
      ).__orbitDb;
      const at = new Date().toISOString();
      await db.notes.put({
        id: rowId,
        userId,
        personIds: [],
        source: 'manual',
        title: 'A note',
        occurredAt: at,
        rawText: 'Written in the second tab.',
        createdAt: at,
        updatedAt: at,
      });
    },
    [api.state.user.id, id] as const,
  );
  await context.clock.fastForward(11_000);
  await expect.poll(() => api.state.pushed.filter((c) => c.id === id).length).toBeGreaterThan(0);
  await quiet(api, b);
  const sent = api.state.pushed.filter((c) => c.id === id).length;
  console.log('TWO-TABS one change pushed:', sent);
  expect.soft(sent).toBe(1);

  // the first tab closes: the second takes the work over, looks at once, and keeps the five-minute poll going
  const before = sync(api);
  await a.close();
  await expect.poll(() => sync(api).status - before.status, { timeout: 15_000 }).toBe(1);
  await quiet(api, b);
  await context.clock.fastForward('05:05');
  await expect.poll(() => sync(api).status - before.status, { timeout: 15_000 }).toBe(2);
  await quiet(api, b);
  expect(sync(api).status - before.status).toBe(2);
});

test('opening Orbit again with nothing new: the status is read, nothing is pulled', async ({ context }) => {
  test.setTimeout(120_000);
  const api = await sharedFakeApi(context);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.status.marks = { changed: '2026-10-06T09:00:00.000000Z', linkedin: null };
  const a = await context.newPage();
  await prep(a);
  await a.goto('');
  await a.getByTestId('landing-login').click();
  await expect(a.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  await quiet(api, a);
  await a.close();
  const before = sync(api);

  const again = await context.newPage();
  await openOrbit(again);
  await quiet(api, again);
  const after = sync(api);
  const reopened = { status: after.status - before.status, pull: after.pull - before.pull };
  console.log('TWO-TABS reopened with nothing new:', JSON.stringify(reopened));
  expect.soft(reopened.status).toBe(1);
  expect.soft(reopened.pull).toBe(0);

  // something changed on the server while Orbit was closed: the next opening pulls it
  await again.close();
  api.state.pages.push({ changes: {} });
  api.state.status.marks = { changed: '2026-10-06T10:00:00.000000Z', linkedin: null };
  const mid = sync(api);
  const third = await context.newPage();
  await openOrbit(third);
  await quiet(api, third);
  expect(sync(api).pull - mid.pull).toBeGreaterThanOrEqual(1);
});
