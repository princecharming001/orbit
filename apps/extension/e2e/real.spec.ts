/**
 * The whole way through with nothing of Orbit's made up: the built extension in Chrome against the real server
 * handler, the real worker jobs and a real database (realOrbit.ts). Only LinkedIn is a stand-in.
 */
import type { ExtensionLookupResponse } from '@orbit/core/extension';
import type { Result } from '../src/shared/bridge';
import { type Background, test as base, expect, type Sidebar } from './fixtures';
import { type RealOrbit, realOrbit } from './realOrbit';

const test = base.extend<{ member: boolean; real: RealOrbit }>({
  member: [false, { option: true }],
  real: async ({ member }, use) => use(await realOrbit({ member })),
  server: async ({ real }, use) => use(real),
});

const look = async (sidebar: Sidebar, opts = {}) => {
  const profile = (await sidebar.state())!.profile!;
  const got = (await sidebar.call('lookup', profile, opts)) as Result<ExtensionLookupResponse>;
  if (!got.ok) throw new Error(`lookup: ${got.error}`);
  return got.value;
};
const beside = (sidebar: Sidebar, slug: string) =>
  expect.poll(async () => (await sidebar.state())?.profile?.slug).toBe(slug);
const tokenOf = (worker: Background) =>
  worker.evaluate(async () => ((await chrome.storage.local.get('auth')).auth as { token: string }).token);
const network = async (sidebar: Sidebar) => (await sidebar.state())?.account?.network;

test.describe.configure({ timeout: 180_000 });

test('from signing in to asking a friend, against Orbit’s own server', async ({
  page,
  button,
  sidebar,
  signedIn,
  worker,
  linkedin,
  real,
  complaints,
}) => {
  linkedin.named = { 57: { firstName: 'Harris', lastName: 'Rao', slug: 'harris-rao' } };
  const to = (path: string) => real.calls.filter((c) => c.path === path);

  // a code for the student's own session, a token for the code
  await signedIn();
  expect(to('/extension/pair').map((c) => c.status)).toEqual([200]);
  expect(to('/extension/token').map((c) => c.status)).toEqual([200]);
  const token = await tokenOf(worker);
  expect(token).toMatch(/^oext_/);

  // where things stand: nobody yet, one friend
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await button.click();
  await expect
    .poll(async () => (await sidebar.state())?.account)
    .toMatchObject({
      user: { id: real.student.userId, firstName: 'Kim' },
      network: { connections: 0, from: null, waiting: 0, imported: false },
      friends: 1,
    });
  await beside(sidebar, 'ana-li');
  expect((await look(sidebar)).routes).toEqual([]);

  // the import, with Chrome stopping the background in the middle of it
  linkedin.hold = 80;
  await sidebar.call('startImport');
  await expect.poll(async () => (await sidebar.state())?.import).toMatchObject({ read: 80 });
  await sidebar.sleep();
  linkedin.hold = Number.POSITIVE_INFINITY;
  await expect
    .poll(async () => (await sidebar.state())?.import, { timeout: 60_000 })
    .toMatchObject({ phase: 'done', read: 230 });
  const posts = to('/extension/connections');
  expect(posts.map((p) => p.status)).toEqual(posts.map(() => 200));
  expect(posts.at(-1)!.body).toMatchObject({ done: true });
  await expect
    .poll(() => network(sidebar))
    .toMatchObject({ from: 'extension', waiting: 230, imported: true });

  // the worker files them; the sidebar hears of it by itself
  await real.work();
  await expect
    .poll(() => network(sidebar), { timeout: 30_000 })
    .toMatchObject({ connections: 230, from: 'extension', waiting: 0 });
  const failed = await real.sql(`select kind, status, error from orbit.job_runs where status <> 'ok'`);
  expect(failed).toEqual([]);

  // through the shared connection LinkedIn names on the page
  const harris = (
    await real.sql<{ id: string }>(
      `select id from orbit.people where user_id = $1::uuid and display_name = 'Harris Rao'`,
      [real.student.userId],
    )
  )[0]!.id;
  const ana = await look(sidebar);
  expect(ana.target).toMatchObject({ displayName: 'Ana Li', company: 'Beacon Partners', inOrbit: false });
  expect(ana.routes).toHaveLength(1);
  expect(ana.routes[0]).toMatchObject({
    via: 'linkedin_mutual',
    ask: { kind: 'person', personId: harris, linkedinUrl: 'https://www.linkedin.com/in/harris-rao' },
  });

  // through a friend on Orbit
  await page.goto('https://www.linkedin.com/in/bo-ek/');
  await beside(sidebar, 'bo-ek');
  const bo = await look(sidebar);
  const through = bo.routes.find((r) => r.via === 'friend_path')!;
  expect(through).toMatchObject({
    friend: { userId: real.friend.userId },
    ask: { kind: 'friend', friendUserId: real.friend.userId, targetPersonId: real.friend.bo },
  });

  // asked for: written down once, and the next answer says so
  const ask = {
    kind: 'friend',
    friendUserId: real.friend.userId,
    targetPersonId: real.friend.bo,
    note: 'Could you introduce me to Bo?',
    linkedin: false,
  };
  expect(await sidebar.call('ask', ask)).toMatchObject({ ok: true });
  expect(await sidebar.call('ask', ask)).toMatchObject({ ok: false, error: 'already_asked' });
  const asks = await real.sql(
    'select asker_user_id, friend_user_id, target_person_id, note, status from orbit.friend_intro_asks',
  );
  expect(asks).toEqual([
    {
      asker_user_id: real.student.userId,
      friend_user_id: real.friend.userId,
      target_person_id: real.friend.bo,
      note: 'Could you introduce me to Bo?',
      status: 'asked',
    },
  ]);
  const after = (await look(sidebar)).routes.find((r) => r.via === 'friend_path')!;
  expect(after.ask).toMatchObject({ asked: { sent: false } });

  // signed out: the token opens nothing
  expect(await real.opens(token)).toBe(200);
  await sidebar.call('signOut');
  await expect.poll(() => to('/extension/signout').map((c) => c.status)).toEqual([204]);
  expect(await real.opens(token)).toBe(401);
  await expect(button).toHaveText('Sign in');

  expect(real.outside).toEqual([]);
  // Chrome itself notes the two refusals this test asked for
  expect(complaints.filter((c) => !/status of (401|409)/.test(c))).toEqual([]);
});

test('taken out in Settings, connected again, and everyone comes back, a minute’s limit in the way', async ({
  page,
  sidebar,
  button,
  signedIn,
  worker,
  linkedin,
  real,
}) => {
  const people = async () =>
    (
      await real.sql<{ n: number }>(
        `select count(*)::int as n from orbit.people
          where user_id = $1::uuid and not is_self and deleted_at is null`,
        [real.student.userId],
      )
    )[0]!.n;
  const done = (read: number) =>
    expect
      .poll(async () => (await sidebar.state())?.import, { timeout: 60_000 })
      .toMatchObject({ phase: 'done', read });
  const ana = 'https://www.linkedin.com/in/ana-li/';

  const everyone = linkedin.people;
  linkedin.people = everyone.slice(0, 80);
  await signedIn();
  const first = await tokenOf(worker);
  await page.goto(ana);
  await button.click();
  await expect.poll(async () => (await sidebar.state())?.signedIn).toBe(true);
  await sidebar.call('startImport');
  await done(80);
  await real.work();
  expect(await people()).toBe(80);

  // Settings: Orbit lets go of them, and so does the extension
  await page.goto('http://orbit.test:4979/extension');
  await page.click('#remove');
  await expect(page.locator('#out')).toContainText('"signedIn":false');
  expect(real.calls.find((c) => c.path === '/extension/remove')).toMatchObject({ status: 200 });
  await real.work();
  expect(await people()).toBe(0);
  expect(await real.opens(first)).toBe(401);
  expect(await worker.evaluate(() => chrome.storage.local.get(null))).toEqual({});

  // the second time, with 29 of the 30 posts a minute already gone
  linkedin.people = everyone;
  linkedin.asked = [];
  await signedIn();
  const second = await tokenOf(worker);
  expect(second).not.toBe(first);
  await page.goto(ana);
  await expect.poll(() => network(sidebar)).toMatchObject({ connections: 0, imported: false });
  expect((await sidebar.state())?.import).toEqual({ phase: 'idle' });
  const before = real.calls.length;
  await real.spend(second, 29);
  await sidebar.call('startImport');
  await done(230);
  const posts = real.calls.slice(before).filter((c) => c.path === '/extension/connections');
  expect(posts.slice(0, 2).map((p) => [p.status, p.limit])).toEqual([
    [200, undefined],
    [429, 'minute'],
  ]);
  const refused = posts.filter((p) => p.status !== 200);
  expect(refused.length).toBeLessThanOrEqual(2);
  for (const p of refused) expect(p.body).toEqual(posts[1]!.body);
  expect(new Set(posts.map((p) => (p.body as { mode: string }).mode))).toEqual(new Set(['full']));
  // what LinkedIn was asked, it was asked once
  const asked = linkedin.lists().map((l) => l.path);
  expect(new Set(asked).size).toBe(asked.length);
  await real.work();
  expect(await people()).toBe(230);
  expect(real.outside).toEqual([]);
});

test.describe('a member', () => {
  test.use({ member: true });

  test('the quick answer says there is more, and the deep one finds the way through LinkedIn', async ({
    page,
    sidebar,
    button,
    signedIn,
    real,
  }) => {
    await signedIn();
    await page.goto('https://www.linkedin.com/in/dana-lee/');
    await button.click();
    await beside(sidebar, 'dana-lee');
    const quick = await look(sidebar);
    expect(quick).toMatchObject({ more: true, routes: [] });
    expect(real.outside).toEqual([]);

    const deep = await look(sidebar, { deep: true });
    expect(deep.more).toBeUndefined();
    expect(deep.routes).toHaveLength(1);
    const [route] = deep.routes;
    expect(route).toMatchObject({ via: 'linkedin_mutual', ask: { kind: 'person' } });
    expect(deep.people[route!.hops[0]!.toId]).toMatchObject({ displayName: 'Mia Chen' });
    expect(real.outside.some((u) => u.includes('/api/v1/linkedin/search'))).toBe(true);

    // kept: neither Orbit nor LinkedIn is asked again, whichever way it is asked
    const asked = real.calls.length;
    expect(await look(sidebar)).toEqual(deep);
    expect(await look(sidebar, { deep: true })).toEqual(deep);
    expect(real.calls).toHaveLength(asked);
  });
});
