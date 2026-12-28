import type { Page } from '@playwright/test';
import type { PanelState } from '../src/shared/bridge';
import { type Background, expect, type Sidebar, test } from './fixtures';
import { member } from './standins';

const ANA = 'https://www.linkedin.com/in/ana-li/';
const CONNECTIONS = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';
const go = (page: Page, path: string) =>
  page.evaluate((p) => (window as unknown as { go(p: string): void }).go(p), path);
const sees = (sidebar: Sidebar, want: Partial<PanelState>) =>
  expect.poll(() => sidebar.state()).toMatchObject(want as Record<string, unknown>);
const importing = (sidebar: Sidebar, want: Record<string, unknown>) =>
  expect.poll(async () => (await sidebar.state())?.import).toMatchObject(want);
/** everything Chrome keeps for the extension, as the background sees it */
const stored = (worker: Background) =>
  worker.evaluate(async () => ({
    local: await chrome.storage.local.get(null),
    session: await chrome.storage.session.get(null),
  }));

test('a press opens the sidebar on that person, and it follows the page beside it', async ({
  page,
  button,
  sidebar,
}) => {
  await page.goto(ANA);
  await expect(button).toBeVisible();
  expect(await sidebar.open()).toBe(false);
  await button.click();
  await sees(sidebar, {
    ready: true,
    signedIn: false,
    onLinkedIn: true,
    profile: {
      slug: 'ana-li',
      name: 'Ana Li',
      headline: 'Investment Banking Analyst at Beacon Partners',
      degree: 2,
      mutuals: [{ name: 'Harris Rao' }, { name: 'Mia Chen' }],
    },
  });
  await go(page, '/in/bo-ek/');
  await sees(sidebar, {
    profile: {
      slug: 'bo-ek',
      name: 'Bo Ek',
      headline: 'Software Engineer at Harbor',
      degree: 2,
      mutuals: [{ name: 'Harris Rao' }],
    },
  });
  // at no moment did it show one person's name on another's address
  for (const s of await sidebar.seen()) {
    if (s.profile) expect(s.profile.name).toBe(s.profile.slug === 'ana-li' ? 'Ana Li' : 'Bo Ek');
  }
  await go(page, '/in/kim-oh/');
  await sees(sidebar, { ownProfile: true });
  await go(page, '/feed/');
  await expect.poll(async () => (await sidebar.state())?.profile).toBeUndefined();
  expect((await sidebar.state())?.onLinkedIn).toBe(true);
});

test('a second press closes it', async ({ page, button, sidebar }) => {
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { ready: true });
  await button.click();
  await expect.poll(() => sidebar.open()).toBe(false);
});

test('follows the tab in front', async ({ page, button, sidebar, context }) => {
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { onLinkedIn: true });
  const other = await context.newPage();
  await other.goto('http://orbit.test:4979/');
  await other.bringToFront();
  await sees(sidebar, { onLinkedIn: false });
  expect((await sidebar.state())?.profile).toBeUndefined();
  await page.bringToFront();
  await sees(sidebar, { onLinkedIn: true, profile: { slug: 'ana-li', name: 'Ana Li' } });
});

test('signing in: to Orbit’s page and back to the same tab, and the token stays in the background', async ({
  page,
  button,
  sidebar,
  context,
  orbit,
  worker,
  complaints,
}) => {
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { ready: true, signedIn: false });
  const opened = context.waitForEvent('page');
  await sidebar.call('signIn');
  const connect = await opened;
  await connect.waitForURL('http://orbit.test:4979/extension');
  await expect(connect.locator('#out')).toContainText('"signedIn":false');
  await connect.click('#connect');
  await sees(sidebar, {
    signedIn: true,
    account: { user: { id: 'u1', name: 'Kim Oh', firstName: 'Kim' } } as PanelState['account'],
    profile: { slug: 'ana-li', name: 'Ana Li' },
  });
  // back on LinkedIn, and the button knows
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
  await expect(button).toHaveText('Warm paths');

  expect(orbit.to('/extension/token')).toEqual([
    { route: '/extension/token', auth: undefined, body: { code: 'code-good', version: '0.1.0' } },
  ]);
  expect((await stored(worker)).local.auth).toEqual({ token: 'oext_test-token', userId: 'u1' });
  for (const s of await sidebar.seen()) expect(JSON.stringify(s)).not.toContain('oext_');
  expect(complaints).toEqual([]);
});

test('LinkedIn’s page cannot read the token, nor ask for what the sidebar may', async ({
  page,
  button,
  signedIn,
  worker,
  context,
}) => {
  await signedIn();
  await page.goto(ANA);
  await expect(button).toBeVisible();
  // inside the extension's own script on the page, as if it had been taken over
  const cdp = await context.newCDPSession(page);
  const worlds: { id: number; origin: string }[] = [];
  cdp.on('Runtime.executionContextCreated', (e) => worlds.push(e.context));
  await cdp.send('Runtime.enable');
  await expect.poll(() => worlds.some((w) => w.origin.startsWith('chrome-extension://'))).toBe(true);
  const contextId = worlds.find((w) => w.origin.startsWith('chrome-extension://'))!.id;
  const run = async (expression: string) =>
    (await cdp.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true }))
      .result.value;
  expect(await run(`chrome.storage.local.get(null).then((v) => JSON.stringify(v), () => 'refused')`)).toBe(
    'refused',
  );
  expect(await run(`chrome.storage.session.get(null).then((v) => JSON.stringify(v), () => 'refused')`)).toBe(
    'refused',
  );
  const op = `{ type: 'panel:call', op: 'signOut', args: [], windowId: 1 }`;
  expect(await run(`chrome.runtime.sendMessage(${op}).then((v) => String(v), () => 'refused')`)).toMatch(
    /refused|undefined/,
  );
  expect(
    await run(`chrome.runtime.sendMessage({ type: 'content:hello' }).then((v) => JSON.stringify(v))`),
  ).toBe('{"signedIn":true}');
  expect((await stored(worker)).local.auth).toBeTruthy();
});

test('a wrong code is refused and signs no one in', async ({ page, worker }) => {
  await page.goto('http://orbit.test:4979/extension?code=stale');
  await page.click('#connect');
  await expect(page.locator('#out')).toHaveText('{"ok":false,"error":"bad_code"}');
  expect((await stored(worker)).local.auth).toBeUndefined();
});

test('browsing with the sidebar closed tells Orbit nothing, and leaves nothing behind', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
  worker,
}) => {
  await signedIn();
  await expect.poll(() => orbit.to('/extension/state').length).toBe(1);
  const before = orbit.asked.length;
  await page.goto(ANA);
  await expect(button).toBeVisible();
  await go(page, '/in/bo-ek/');
  await expect(page.locator('h1')).toHaveText('Bo Ek');
  await go(page, '/in/ana-li/');
  await page.waitForTimeout(1200);
  expect(orbit.asked).toHaveLength(before);
  expect(JSON.stringify(await stored(worker))).not.toMatch(/ana-li|bo-ek|Ana Li|Bo Ek/);

  // open, but nothing asked for yet: the profile is in the sidebar and still not at Orbit
  await button.click();
  await sees(sidebar, { profile: { slug: 'ana-li', name: 'Ana Li' } });
  expect(orbit.to('/extension/lookup')).toHaveLength(0);
});

test('looking someone up: once in a few minutes, again after an ask, never after signing out', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
  worker,
}) => {
  await signedIn();
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { signedIn: true, profile: { slug: 'ana-li', name: 'Ana Li' } });
  const profile = (await sidebar.state())!.profile!;
  const extra = { ...profile, cookie: 'x' };
  expect(await sidebar.call('lookup', extra)).toMatchObject({
    ok: true,
    value: { target: { displayName: 'Ana Li' } },
  });
  await sidebar.call('lookup', profile);
  expect(orbit.to('/extension/lookup')).toEqual([
    { route: '/extension/lookup', auth: 'Bearer oext_test-token', body: { profile } },
  ]);
  await sidebar.call('lookup', profile, { fresh: true });
  expect(orbit.to('/extension/lookup')).toHaveLength(2);
  // the deep answer takes the quick one's place, for whoever asks next
  await sidebar.call('lookup', profile, { deep: true });
  expect(orbit.to('/extension/lookup')[2]!.body).toEqual({ profile, deep: true });
  await sidebar.call('lookup', profile, { deep: true });
  await sidebar.call('lookup', profile);
  expect(orbit.to('/extension/lookup')).toHaveLength(3);
  const ask = {
    kind: 'friend',
    friendUserId: 'u2',
    targetPersonId: 'p1',
    note: 'Could you introduce us?',
    linkedin: true,
  };
  expect(await sidebar.call('ask', ask)).toMatchObject({ ok: true });
  expect(orbit.to('/extension/ask')[0]!.body).toEqual(ask);
  await sidebar.call('lookup', profile);
  expect(orbit.to('/extension/lookup')).toHaveLength(4);

  await sidebar.call('signOut');
  await sees(sidebar, { signedIn: false });
  await expect(button).toHaveText('Sign in');
  await expect.poll(() => orbit.to('/extension/signout').length).toBe(1);
  expect(await sidebar.call('lookup', profile)).toEqual({ ok: false, error: 'signed_out' });
  expect(orbit.to('/extension/lookup')).toHaveLength(4);
  expect(await stored(worker)).toEqual({ local: {}, session: {} });
});

test('a token the server no longer knows signs the student out everywhere', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
}) => {
  await signedIn();
  await page.goto(ANA);
  await expect(button).toHaveText('Warm paths');
  await button.click();
  await sees(sidebar, { signedIn: true, profile: { slug: 'ana-li', name: 'Ana Li' } });
  orbit.refuse = true;
  expect(await sidebar.call('lookup', { slug: 'ana-li', name: 'Ana Li' })).toMatchObject({
    ok: false,
    error: 'signed_out',
  });
  await sees(sidebar, { signedIn: false });
  await expect(button).toHaveText('Sign in');
});

test('importing everyone: 230 people, once each, LinkedIn’s cookies kept to LinkedIn', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
  linkedin,
}) => {
  await signedIn();
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { signedIn: true });
  expect(linkedin.asked).toHaveLength(0);
  await sidebar.call('startImport');
  await importing(sidebar, { phase: 'done', read: 230 });
  expect(orbit.had.size).toBe(230);
  expect(linkedin.asked.map((a) => a.path.replace(/.*&start=/, ''))).toEqual([
    '/voyager/api/me',
    ...[0, 40, 80, 120, 160, 200, 240].map((n) => `${n}&count=40`),
  ]);
  const list = linkedin.lists()[0]!;
  expect(list.headers['csrf-token']).toBe('ajax:4242');
  expect(list.headers['x-restli-protocol-version']).toBe('2.0.0');
  expect(list.headers.cookie).toContain('li_at=');

  const posts = orbit
    .to('/extension/connections')
    .map((p) => p.body as { self?: object; done?: boolean; connections: object[] });
  for (const p of posts) expect(p.self).toEqual({ memberId: linkedin.me, slug: 'kim-oh', name: 'Kim Oh' });
  expect(posts.at(-1)!.done).toBe(true);
  expect(posts[0]!.connections[0]).toEqual({
    memberId: member(0),
    slug: 'person-0',
    firstName: 'Person',
    lastName: 'Number 0',
    headline: 'Analyst 0',
    connectedAt: '2026-11-01T00:00:00.000Z',
  });
  const said = JSON.stringify(orbit.asked);
  expect(said).not.toContain('ajax:4242');
  expect(said).not.toContain('the-secret-session');
  await expect.poll(async () => (await sidebar.state())?.account?.network.connections).toBe(230);

  // and what is new, later: one page is enough
  linkedin.asked = [];
  linkedin.people = [900, ...linkedin.people];
  await sidebar.call('startImport');
  await expect.poll(() => orbit.had.size).toBe(231);
  await importing(sidebar, { phase: 'done' });
  expect(linkedin.lists().length).toBeLessThanOrEqual(2);
});

test('stop, and go on from there, with the sidebar closed in between', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
  linkedin,
}) => {
  linkedin.hold = 80;
  await signedIn();
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { signedIn: true });
  await sidebar.call('startImport');
  await importing(sidebar, { phase: 'running', read: 80 });
  await sidebar.call('stopImport');
  await importing(sidebar, { phase: 'paused', why: 'stopped' });
  linkedin.hold = Number.POSITIVE_INFINITY;
  const asked = linkedin.lists().length;
  await page.waitForTimeout(600);
  expect(linkedin.lists()).toHaveLength(asked);
  await button.click();
  await expect.poll(() => sidebar.open()).toBe(false);
  await button.click();
  await importing(sidebar, { phase: 'paused', why: 'stopped' });
  await sidebar.call('startImport');
  await expect.poll(() => linkedin.lists().length).toBeGreaterThan(asked);
  await button.click();
  await expect.poll(() => orbit.had.size).toBe(230);
  await expect
    .poll(() => (orbit.to('/extension/connections').at(-1)!.body as { done?: boolean }).done)
    .toBe(true);
  expect(
    new Set(orbit.to('/extension/connections').map((p) => (p.body as { runId: string }).runId)).size,
  ).toBe(1);
  expect(linkedin.lists().filter((l) => l.path.includes('start=0&'))).toHaveLength(1);
});

for (const [trouble, why] of [
  ['429', 'linkedin_said_no'],
  ['signin', 'linkedin_signed_out'],
  ['odd', 'changed'],
] as const) {
  test(`LinkedIn answers ${trouble}: stops at once and asks no more`, async ({
    page,
    button,
    sidebar,
    signedIn,
    linkedin,
  }) => {
    await signedIn();
    await page.goto(ANA);
    await button.click();
    await sees(sidebar, { signedIn: true });
    linkedin.people = linkedin.people.slice(0, 200);
    linkedin.trouble = [trouble];
    await sidebar.call('startImport');
    await importing(sidebar, { phase: 'paused', why });
    await page.waitForTimeout(800);
    expect(linkedin.lists()).toHaveLength(1);
    // the student's next press goes on
    await sidebar.call('startImport');
    await importing(sidebar, { phase: 'done', read: 200 });
  });
}

test('the LinkedIn tab is closed in the middle, and opened again by the next press', async ({
  page,
  sidebar,
  signedIn,
  context,
  linkedin,
  orbit,
  worker,
}) => {
  linkedin.hold = 40;
  await signedIn();
  const tab = await context.newPage();
  await tab.goto(ANA);
  await tab.locator('[data-orbit-button] button').click();
  await sees(sidebar, { signedIn: true });
  await sidebar.call('startImport');
  await importing(sidebar, { phase: 'running', read: 40 });
  await tab.close();
  linkedin.hold = Number.POSITIVE_INFINITY;
  await expect
    .poll(async () => (await stored(worker)).local.run)
    .toMatchObject({ phase: 'paused', why: 'no_linkedin_tab' });
  const opened = context.waitForEvent('page');
  await sidebar.call('startImport');
  // opened by the extension itself, before the stand-in could be put in front of it: load it once more
  await (await opened).goto(CONNECTIONS);
  await expect.poll(() => orbit.had.size).toBe(230);
  expect(page.isClosed()).toBe(false);
});

test('Import pressed on Orbit’s own page opens LinkedIn and starts', async ({
  page,
  context,
  signedIn,
  orbit,
}) => {
  await signedIn();
  const opened = context.waitForEvent('page');
  await page.click('#import');
  await expect(page.locator('#out')).toContainText('"importing":true');
  await (await opened).goto(CONNECTIONS);
  await expect.poll(() => orbit.had.size).toBe(230);
});

test('writing to someone: LinkedIn’s message box with the words in it, nothing sent', async ({
  page,
  button,
  sidebar,
  signedIn,
}) => {
  await signedIn();
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { signedIn: true });
  await sidebar.call(
    'openMessage',
    { linkedinUrl: 'https://www.linkedin.com/in/bo-ek' },
    'Hi Bo, could you introduce me?',
  );
  await page.waitForURL(/messaging\/compose/);
  const url = new URL(page.url());
  expect(url.searchParams.get('recipient')).toBe('bo-ek');
  expect(url.searchParams.get('body')).toBe('Hi Bo, could you introduce me?');
});

test('the background is put to sleep: the sidebar comes back by itself and keeps what it shows', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
}) => {
  await signedIn();
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { signedIn: true, profile: { slug: 'ana-li', name: 'Ana Li' } });
  const asked = orbit.asked.length;
  const seen = (await sidebar.seen()).length;
  await sidebar.sleep();
  await go(page, '/in/bo-ek/');
  await sees(sidebar, { signedIn: true, profile: { slug: 'bo-ek', name: 'Bo Ek' } });
  for (const s of (await sidebar.seen()).slice(seen)) {
    expect(s.signedIn).toBe(true);
    expect(s.profile).toBeTruthy();
  }
  expect(orbit.asked).toHaveLength(asked);
});

test('an import goes on by itself when the background was stopped in the middle', async ({
  page,
  button,
  sidebar,
  signedIn,
  orbit,
  linkedin,
}) => {
  linkedin.hold = 80;
  await signedIn();
  await page.goto(ANA);
  await button.click();
  await sees(sidebar, { signedIn: true });
  await sidebar.call('startImport');
  await importing(sidebar, { phase: 'running', read: 80 });
  await expect.poll(() => linkedin.lists().length).toBe(3);
  await sidebar.sleep();
  linkedin.hold = Number.POSITIVE_INFINITY;
  await importing(sidebar, { phase: 'done', read: 230 });
  expect(orbit.had.size).toBe(230);
  const posts = orbit.to('/extension/connections').map((p) => p.body as { runId: string });
  expect(new Set(posts.map((p) => p.runId)).size).toBe(1);
});
