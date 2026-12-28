import { expect, type Page, test } from '@playwright/test';
import type { SendBox } from '../src/integrations/orbitApi';
import { withFakeApi } from './fakeApi';

/** Orbit's own pages for an assistant (src/pages/Connect.tsx, ConnectSend.tsx) and the list in Settings. */

const REQUEST = 'abcdefghijklmnop';
const BOX = '0b8f6a0e-1111-4c2e-8d1a-00000000b0c5';
const DONE = `https://mcp.tryorbit.today/connect/i/${REQUEST}/finish?ticket=t1`;

type Answer = { status?: number; body: unknown };
/** Answers /connect/* itself, beside the fake server; everything asked is kept. */
async function connectApi(page: Page, answer: (route: string, body: Record<string, unknown>) => Answer) {
  const api = await withFakeApi(page);
  api.state.features = ['assistants'];
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  const asked: { route: string; body: Record<string, unknown> }[] = [];
  await page.route('**/__fake-orbit-api/connect/**', async (r) => {
    const route = new URL(r.request().url()).pathname.split('__fake-orbit-api')[1]!;
    const body = JSON.parse(r.request().postData() || '{}') as Record<string, unknown>;
    asked.push({ route, body });
    const a = answer(route, body);
    await r.fulfill({
      status: a.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(a.body),
    });
  });
  await page.route('https://mcp.tryorbit.today/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<h1>Back at the connector</h1>' }),
  );
  return { api, asked };
}

const signIn = (page: Page) => page.getByRole('button', { name: 'Continue with Google' }).click();
const claude = {
  app: 'Claude',
  host: 'claude',
  returnsTo: 'claude.ai',
  scopes: ['read', 'draft', 'send'],
  account: 'u-maya',
  email: 'maya@example.edu',
  member: true,
};

test('connecting: sign in, come back to the question, say yes', async ({ page }) => {
  const { asked } = await connectApi(page, (route) => ({
    body: route === '/connect/request' ? claude : { url: DONE },
  }));
  await page.goto(`connect?request=${REQUEST}`);
  await expect(page.getByRole('heading', { name: 'Sign in to connect Orbit' })).toBeVisible();
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Connect Orbit to Claude' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/connect\\?request=${REQUEST}$`));
  await expect(page.getByTestId('connect-account')).toContainText('maya@example.edu');
  await expect(page.getByTestId('connect-account')).toContainText('Orbit member');
  await expect(page.getByTestId('connect-scopes').getByRole('listitem')).toHaveCount(3);
  await expect(page.getByTestId('connect-unknown')).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Back at the connector' })).toBeVisible();
  expect(page.url()).toBe(DONE);
  expect(asked.filter((a) => a.route === '/connect/decide')).toEqual([
    { route: '/connect/decide', body: { request: REQUEST, allow: true, account: 'u-maya' } },
  ]);
});

test('an app Orbit does not know is named with where it runs, and no is an answer', async ({ page }) => {
  const { asked } = await connectApi(page, (route) => ({
    body:
      route === '/connect/request'
        ? { ...claude, app: 'Claude official', host: 'other', returnsTo: 'evil.example' }
        : { url: DONE },
  }));
  await page.goto(`connect?request=${REQUEST}`);
  await signIn(page);
  await expect(page.getByTestId('connect-unknown')).toContainText('evil.example');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Back at the connector' })).toBeVisible();
  expect(asked.at(-1)!.body).toEqual({ request: REQUEST, allow: false, account: 'u-maya' });
});

test('without a membership: join, come back to the same question by itself, connect', async ({ page }) => {
  let member = false;
  const { api, asked } = await connectApi(page, (route) => ({
    body: route === '/connect/request' ? { ...claude, member } : { url: DONE },
  }));
  Object.assign(api.state, { member: false });
  await page.goto(`connect?request=${REQUEST}`);
  await signIn(page);
  await expect(page.getByTestId('connect-account')).toContainText('Not a member yet');
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('connect-join.png') });
  await page.getByRole('button', { name: 'Become a member' }).click();
  await expect(page.getByTestId('ob-pay')).toBeVisible({ timeout: 20_000 });
  // paid on Stripe's page, which comes back to the pay step
  member = true;
  Object.assign(api.state, { member: true });
  await page.goto('onboarding/pay?paid=1');
  await expect(page).toHaveURL(new RegExp(`/connect\\?request=${REQUEST}$`), { timeout: 20_000 });
  await expect(page.getByTestId('connect-account')).toContainText('Orbit member');
  await page.screenshot({ path: test.info().outputPath('connect-member.png') });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Back at the connector' })).toBeVisible();
  expect(asked.at(-1)!.body).toMatchObject({ allow: true });
});

test('another account is picked at Google, and one changed behind the page is shown before it is connected', async ({
  page,
}) => {
  let account = { account: 'u-maya', email: 'maya@example.edu' };
  const { asked } = await connectApi(page, (route, body) => {
    if (route === '/connect/request') return { body: { ...claude, ...account } };
    if (body.account === account.account) return { body: { url: DONE } };
    return { status: 409, body: { error: { code: 'account_changed', message: 'Check the account.' } } };
  });
  const starts: string[] = [];
  page.on('request', (q) => q.url().includes('/auth/google/start') && starts.push(q.url()));
  await page.goto(`connect?request=${REQUEST}`);
  await signIn(page);
  await expect(page.getByTestId('connect-account')).toContainText('maya@example.edu');
  account = { account: 'u-sam', email: 'sam@example.edu' };
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Check the account.');
  await expect(page.getByTestId('connect-account')).toContainText('sam@example.edu');
  await page.getByRole('button', { name: 'Use another account' }).click();
  await expect(page).toHaveURL(new RegExp(`/connect\\?request=${REQUEST}$`));
  await expect.poll(() => starts.length).toBe(2);
  expect(starts.every((u) => new URL(u).searchParams.get('choose') === '1')).toBe(true);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Back at the connector' })).toBeVisible();
  expect(asked.at(-1)!.body).toMatchObject({ allow: true, account: 'u-sam' });
});

test('an expired page says so, and inside another site there is nothing to press', async ({ page }) => {
  await connectApi(page, () => ({
    status: 404,
    body: { error: { code: 'request_expired', message: 'This page has expired. Start again from the app.' } },
  }));
  await page.goto(`connect?request=${REQUEST}`);
  await signIn(page);
  await expect(page.getByText('This page has expired. Start again from the app.')).toBeVisible();
  // another site's page with this one inside it
  const inner = page.url();
  await page.route('**/other-site.html', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<iframe src="${inner}" width="600" height="600"></iframe>`,
    }),
  );
  await page.goto('other-site.html');
  const inside = page.frameLocator('iframe');
  await expect(inside.getByRole('link', { name: 'Open this page in Orbit' })).toBeVisible();
  await expect(inside.getByRole('button')).toHaveCount(0);
});

const card = (n: number, over: Partial<SendBox['cards'][number]> = {}): SendBox['cards'][number] => ({
  draftId: `d${n}`,
  personId: `p${n}`,
  name: `Person ${n}`,
  about: 'Designer, Stripe',
  channel: 'gmail',
  to: `person${n}@example.com`,
  cc: null,
  files: [],
  kind: 'first_touch',
  subject: 'Quick question',
  body: `Hi ${n},\n\nCould we talk?`,
  status: 'draft',
  ...over,
});
const box = (over: Partial<SendBox> = {}): SendBox => ({
  id: BOX,
  state: 'open',
  sendAt: null,
  expiresAt: '2030-01-01T00:00:00.000Z',
  results: [],
  cards: [card(1), card(2), card(3, { channel: 'linkedin', subject: null })],
  ...over,
});

test('approving: read, change one, send all, then the ones held at the safe amount with a press of their own', async ({
  page,
}) => {
  let now = box();
  const { asked } = await connectApi(page, (route, body) => {
    if (route.endsWith('/edit'))
      now = {
        ...now,
        cards: now.cards.map((c) => (c.draftId === body.draftId ? { ...c, body: `${body.body}` } : c)),
      };
    else if (route.endsWith('/approve') && !body.pastSafe)
      now = { ...now, state: 'sending', results: [{ draftId: 'd1', status: 'sent' }] };
    else if (route.endsWith('/approve'))
      now = { ...now, results: now.cards.map((c) => ({ draftId: c.draftId, status: 'sent' })) };
    else if (now.state === 'sending')
      now = {
        ...now,
        state: 'done',
        results: [
          { draftId: 'd1', status: 'sent' },
          { draftId: 'd2', status: 'failed', message: 'Orbit has no email address for them yet.' },
          { draftId: 'd3', status: 'failed', past: true },
        ],
      };
    return { body: now };
  });
  await page.goto(`connect/send/${BOX}`);
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Send 3 messages' })).toBeVisible();
  const first = page.getByTestId('connect-message').first();
  await expect(first.getByText('person1@example.com')).toBeVisible();
  await first.getByRole('button', { name: 'Edit' }).click();
  await first.getByLabel('Message').fill('Hi, new words');
  await first.getByRole('button', { name: 'Save' }).click();
  await expect(first.getByText('Hi, new words')).toBeVisible();
  await page.getByTestId('connect-send').click();
  // done from the press on; what was refused is said after, in its place
  await expect(page.getByRole('heading', { name: '3 messages sent' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '1 of 3 sent' })).toBeVisible();
  await expect(page.getByText('Not sent. Orbit has no email address for them yet.')).toBeVisible();
  await expect(page.getByTestId('connect-send')).toHaveCount(0);
  await page.getByRole('button', { name: 'Send 1 more anyway' }).click();
  await expect(page.getByRole('heading', { name: '3 messages sent' })).toBeVisible();
  await expect
    .poll(() => asked.filter((a) => a.route.endsWith('/approve')).map((a) => a.body))
    .toEqual([{ id: BOX }, { id: BOX, pastSafe: true }]);
});

test('a press that did not reach Orbit is undone, and says so', async ({ page }) => {
  await connectApi(page, (route) =>
    route.endsWith('/approve')
      ? {
          status: 503,
          body: { error: { code: 'switched_off', message: 'Sending from here is paused for the moment.' } },
        }
      : { body: box() },
  );
  await page.goto(`connect/send/${BOX}`);
  await signIn(page);
  await page.getByTestId('connect-send').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Send 3 messages' })).toBeVisible();
  await expect(page.getByTestId('connect-send')).toBeEnabled();
});

test('Settings lists what is connected, and Disconnect ends it', async ({ page }) => {
  const app = {
    id: 'a1',
    name: 'Claude',
    host: 'claude',
    scopes: ['read'],
    connectedAt: '2026-12-01T12:00:00.000Z',
    lastUsedAt: '2026-12-20T12:00:00.000Z',
  };
  const { asked } = await connectApi(page, (route) => ({
    body: route === '/connect/apps' ? { apps: [app], member: true } : { ok: true },
  }));
  await page.goto('login');
  await signIn(page);
  await expect(page).not.toHaveURL(/login|auth/);
  await page.goto('settings/integrations');
  await page.getByTestId('settings-assistants').getByRole('button').click();
  const group = page.getByTestId('settings-assistants-panel');
  await expect(group.getByText('Last used Dec 20')).toBeVisible();
  await expect(group.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
  await group.getByRole('button', { name: 'Disconnect' }).click();
  await expect(group.getByText('Last used')).toHaveCount(0);
  await expect(group.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  expect(asked.at(-1)).toEqual({ route: '/connect/apps/disconnect', body: { id: 'a1' } });
});

test('Settings says connecting is part of the membership, and what was connected can still be ended', async ({
  page,
}) => {
  const app = {
    id: 'a1',
    name: 'Cursor',
    host: 'other',
    scopes: ['read'],
    connectedAt: '2026-12-01T12:00:00.000Z',
    lastUsedAt: null,
  };
  const { api } = await connectApi(page, () => ({ body: { apps: [app], member: false } }));
  Object.assign(api.state, { member: false });
  await page.goto('login');
  await signIn(page);
  await expect(page).not.toHaveURL(/login|auth/);
  await page.goto('settings/integrations');
  await page.getByTestId('settings-assistants').getByRole('button').click();
  const group = page.getByTestId('settings-assistants-panel');
  await expect(group.getByText('Paused until you are a member again')).toBeVisible();
  await expect(group.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await expect(group.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
  await group.screenshot({ path: test.info().outputPath('settings-join.png') });
  await group.getByRole('button', { name: 'Become a member' }).click();
  await expect(page.getByTestId('ob-pay')).toBeVisible({ timeout: 20_000 });
  Object.assign(api.state, { member: true });
  await page.goto('onboarding/pay?paid=1');
  await expect(page).toHaveURL(/\/settings\/integrations$/, { timeout: 20_000 });
});
