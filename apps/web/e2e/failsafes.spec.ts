import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, type Page, type Route, test } from '@playwright/test';
import { encodeTurn } from '../src/chat/test/fakeAnthropic';
import type { FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo, prep } from './helpers';

/**
 * The failsafes a public launch needs (the launch-readiness audit): what a student sees when the wifi goes, when it
 * goes in the middle of an answer, when another site frames Orbit, and that setup asks their age before it goes on.
 *
 * Screenshots for a look at the result are written only when FAILSAFE_SHOTS names a folder.
 */
test.use({ deviceScaleFactor: 2 });

const SHOTS = process.env.FAILSAFE_SHOTS;
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const KELLY = '5c2a9e74-3b1f-4d86-a0c7-91e4f2b6d835';

/** A student signed in to an Orbit account (the fake orbit-api), setup finished, with one person. */
async function signedIn(page: Page): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  const at = '2026-10-01T12:00:00.000Z';
  api.state.pages.push({
    changes: {
      people: [
        {
          id: KELLY,
          displayName: 'Kelly Gieryn',
          currentOrganizationRaw: 'Figma',
          currentTitle: 'Product Designer',
          userId: api.state.user.id,
          emails: [],
          sources: ['linkedin'],
          tieScore: 30,
          tieBand: 'light',
          interactionCount: 0,
          createdAt: at,
          updatedAt: at,
        },
      ],
    },
  });
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  // the first pull has landed: Kelly is in this browser
  await expect
    .poll(() => page.evaluate((id) => window.__orbitDb.people.get(id).then((p) => !!p), KELLY), {
      timeout: 30_000,
    })
    .toBe(true);
  return api;
}

declare global {
  interface Window {
    __orbitDb: {
      people: {
        get(id: string): Promise<unknown>;
        update(id: string, changes: Record<string, unknown>): Promise<number>;
      };
      outbox: { count(): Promise<number>; toArray(): Promise<{ table: string }[]> };
      settings: { toArray(): Promise<{ userId: string; adultConfirmedAt?: string }[]> };
    };
  }
}

test.describe('the wifi goes out', () => {
  test('a slim line says so, an edit made offline is kept and counted, and back online it goes up and the line leaves', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);

    await context.setOffline(true);
    const banner = page.getByTestId('offline-banner');
    await expect(banner).toHaveText(
      "You're offline. Orbit keeps your changes and sends them when you're back.",
    );
    await expect(banner).toHaveAttribute('role', 'status');
    await shot(page, 'offline-banner-1280-empty');

    // the student keeps working: the edit is written here and queued
    const pushedBefore = api.state.pushed.length;
    await page.evaluate(
      (id) => window.__orbitDb.people.update(id, { tags: ['met at the career fair'] }),
      KELLY,
    );
    await expect(page.getByTestId('offline-waiting')).toHaveText('1 change waiting.');
    await expect(banner).toHaveText(
      "You're offline. Orbit keeps your changes and sends them when you're back. 1 change waiting.",
    );
    // the edit is the only change of the student's; today's brief, which Orbit keeps by itself, may wait beside it
    const tables = await page.evaluate(() =>
      window.__orbitDb.outbox.toArray().then((rows) => rows.map((r) => r.table)),
    );
    expect(tables.filter((t) => t !== 'briefs')).toEqual(['people']);
    expect(api.state.pushed.length).toBe(pushedBefore);
    await shot(page, 'offline-banner-1280');

    // the composer says why Send waits, and the message stays in the box
    const input = page.getByTestId('composer-input');
    await input.fill('did Kelly reply to my note?');
    await expect(page.getByTestId('composer-offline')).toHaveText(
      "You're offline. What you type stays here until you're back.",
    );
    await expect(page.getByTestId('composer-send')).toBeDisabled();
    await input.press('Enter');
    await expect(input).toHaveValue('did Kelly reply to my note?');
    await expect(page.getByTestId('turn-user')).toHaveCount(0);
    await shot(page, 'offline-composer-1280');

    // the same line on a phone: it wraps inside the screen, nothing scrolls sideways
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(banner).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const box = (await banner.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await shot(page, 'offline-banner-390');
    await page.setViewportSize({ width: 1280, height: 800 });

    // the connection comes back: what waited goes up at once, not at the next timer tick
    await context.setOffline(false);
    await expect(banner).toHaveAttribute('data-state', 'back');
    await expect(banner).toContainText('Back online.');
    await shot(page, 'back-online-1280');
    await expect.poll(() => api.state.pushed.length, { timeout: 8_000 }).toBeGreaterThan(pushedBefore);
    await expect
      .poll(() => api.state.pushed.slice(pushedBefore).find((c) => c.table === 'people'))
      .toMatchObject({ id: KELLY, row: { tags: ['met at the career fair'] } });
    await expect.poll(() => page.evaluate(() => window.__orbitDb.outbox.count())).toBe(0);
    // and the line goes
    await expect(banner).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByTestId('composer-offline')).toHaveCount(0);
    await expect(page.getByTestId('composer-send')).toBeEnabled();

    // what was typed and not sent is still there after the page loads again
    await page.goto('');
    await expect(page.getByTestId('composer-input')).toHaveValue('did Kelly reply to my note?', {
      timeout: 30_000,
    });
    await expect(page.getByText(/[—–]/)).toHaveCount(0);
  });

  test('a crash nothing handled is reported once, with no address, email or query in it', async ({
    page,
  }) => {
    await signedIn(page);
    const reports: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/client-error') && r.method() === 'POST') reports.push(r.postData() ?? '');
    });
    // an error nothing catches, the way a bug in a click handler raises one
    const crash = () =>
      page.evaluate(() => {
        queueMicrotask(() => {
          throw new Error('could not show priya.shah@evercore.com from /people/p1?tab=notes');
        });
      });
    const reported = page.waitForRequest((r) => r.url().endsWith('/client-error') && r.method() === 'POST');
    await crash();
    const req = await reported;
    const body = req.postDataJSON() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['build', 'message', 'name', 'route', 'stack', 'userAgent']);
    expect(body.message).toBe('could not show [email] from /people/p1');
    expect(body.route).toBe('/');
    expect(JSON.stringify(body)).not.toMatch(/evercore|tab=notes/);
    // no session goes with it
    expect(req.headers().authorization).toBeUndefined();
    // the same crash again is not sent again; a promise nothing handled is another report
    await crash();
    await page.evaluate(() => {
      void Promise.reject(new TypeError('a promise nobody caught'));
    });
    await expect.poll(() => reports.length).toBe(2);
    await page.waitForTimeout(300);
    expect(reports.map((r) => (JSON.parse(r) as { name: string }).name)).toEqual(['Error', 'TypeError']);
  });
});

test.describe('a page whose code is not in the tab yet', () => {
  test('offline, its place says so calmly; back online it opens by itself, with no reload', async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    await loadDemo(page);
    // Send to many is not among the pages downloaded in the background: its code is not in this tab
    const isChunk = (url: string) => /\/assets\/SendMany-[^/]+\.js$/.test(url);
    const downloaded = () =>
      page.evaluate(() =>
        performance.getEntriesByType('resource').some((e) => /\/assets\/SendMany-/.test(e.name)),
      );
    expect(await downloaded()).toBe(false);
    // the pages downloaded in the background are all here: one cut off halfway by the wifi is remembered as failed by
    // the browser, and what shares its files can then only open with a reload
    await page.waitForLoadState('networkidle');
    const asked: string[] = [];
    page.on('request', (r) => {
      if (isChunk(r.url())) asked.push(r.url());
    });
    // the same document all along: a reload would forget this
    await page.evaluate(() => {
      (window as unknown as { __sameTab?: boolean }).__sameTab = true;
    });

    await context.setOffline(true);
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    // moving to the page the way a link in the app does (a full load would be the browser's own offline page)
    await page.evaluate(
      (path) => {
        window.history.pushState({}, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      },
      `${new URL(baseURL!).pathname}send`,
    );
    const state = page.getByTestId('page-offline');
    await expect(state).toHaveText("You're offline. This page opens when you're back online.", {
      useInnerText: true,
    });
    await expect(state).toHaveAttribute('role', 'status');
    await expect(page.getByTestId('send-many')).toHaveCount(0);
    await expect(page.getByTestId('error-boundary')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reload' })).toHaveCount(0);
    // nothing was asked of the network while there was none: a download that failed would be remembered as failed
    expect(asked).toEqual([]);
    await shot(page, 'page-offline-1280');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(state).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, 'page-offline-390');
    await page.setViewportSize({ width: 1280, height: 800 });

    // the connection comes back, but nothing gets through for a second and a half, as on real wifi: the page still
    // opens in place, in the same tab, with no crash on the way
    let settled = false;
    await page.route('**/*', (r) => (settled ? r.continue() : r.abort('internetdisconnected')));
    const crashes: string[] = [];
    page.on('console', (m) => {
      if (/page error|Cannot read properties/.test(m.text())) crashes.push(m.text());
    });
    await context.setOffline(false);
    await page.waitForTimeout(1500);
    settled = true;
    // (with nobody picked, Send to many's heading counts who it would write to)
    await expect(page.getByTestId('send-many').getByRole('heading', { level: 1 })).toHaveText(
      /^Messages to/,
      {
        timeout: 30_000,
      },
    );
    await expect(state).toHaveCount(0);
    expect(asked.length).toBeGreaterThan(0);
    expect(crashes).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __sameTab?: boolean }).__sameTab)).toBe(true);
    await expect(page).toHaveURL(/\/send$/);
  });
});

test.describe('a change the server will not take', () => {
  test('is kept and said in one line, with Try again and Discard, never dropped quietly', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    // the server refuses this one change for good
    api.state.rejectPush.set(KELLY, 'invalid');
    await page.evaluate(
      (id) => window.__orbitDb.people.update(id, { tags: ['met at the career fair'] }),
      KELLY,
    );
    const notice = page.getByTestId('unsaved-notice');
    // the push timer takes it up within ten seconds; the refusal is said, and the edit stays in this browser
    await expect(notice).toContainText(
      'One change was not saved to your account: your edit to Kelly Gieryn. It is still in this browser.',
      { timeout: 30_000 },
    );
    // the edit is the only change of the student's; today's brief, which Orbit keeps by itself, may wait beside it
    const tables = await page.evaluate(() =>
      window.__orbitDb.outbox.toArray().then((rows) => rows.map((r) => r.table)),
    );
    expect(tables.filter((t) => t !== 'briefs')).toEqual(['people']);
    await expect(page.getByTestId('unsaved-retry')).toHaveText('Try again');
    await expect(page.getByTestId('unsaved-discard')).toHaveText('Discard');
    await shot(page, 'unsaved-notice-1280');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(notice).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, 'unsaved-notice-390');
    await page.setViewportSize({ width: 1280, height: 800 });
    // refused again: the line stays, and never blinks away while Try again is out
    const pushes = () => api.routes().filter((r) => r === '/sync/push').length;
    const before = pushes();
    await page.evaluate(() => {
      const w = window as unknown as { __noticeGone?: boolean };
      w.__noticeGone = false;
      new MutationObserver(() => {
        if (!document.querySelector('[data-testid="unsaved-notice"]')) w.__noticeGone = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.getByTestId('unsaved-retry').click();
    await expect.poll(pushes, { timeout: 15_000 }).toBeGreaterThan(before);
    await expect(notice).toContainText('your edit to Kelly Gieryn');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __noticeGone?: boolean }).__noticeGone)).toBe(
      false,
    );
    await expect(page.getByTestId('unsaved-retry')).toBeEnabled();
    // the server takes it now: Try again saves it and the line goes
    api.state.rejectPush.clear();
    await page.getByTestId('unsaved-retry').click();
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
    expect(api.state.pushed.at(-1)).toMatchObject({ table: 'people', id: KELLY });
    expect(await page.evaluate(() => window.__orbitDb.outbox.count())).toBe(0);
  });
});

test.describe('the wifi goes out in the middle of an answer', () => {
  const ANSWER =
    'Daniel has not replied yet. You wrote to him nine days ago. A short, friendly nudge is fair now, and I can draft one.';
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-expose-headers': '*',
  };

  test('the words that arrived stay, Continue picks it up, and the question is never shown or stored twice', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    // a made-up key, saved the way Settings saves one; every call to Anthropic is answered here, never by Anthropic
    await page.addInitScript(() => {
      (window as unknown as { __ORBIT_ANTHROPIC_KEY__?: string }).__ORBIT_ANTHROPIC_KEY__ =
        'sk-ant-e2e-not-a-key';
    });
    const chats: { messages: { role: string; content: unknown }[] }[] = [];
    let cut = true;
    await page.route('https://api.anthropic.com/**', async (r: Route) => {
      const req = r.request();
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const body = req.postDataJSON() as { stream?: boolean; model?: string; messages?: never[] } | null;
      if (!body?.stream)
        return r.fulfill({
          status: 400,
          headers: cors,
          contentType: 'application/json',
          body: JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'not in this test' },
          }),
        });
      chats.push({ messages: body.messages ?? [] });
      const frames = encodeTurn({ text: ANSWER }, body.model ?? 'test');
      // the first answer loses its connection after two chunks of text: the stream just ends, with no stop reason
      const sent = cut ? frames.slice(0, 4) : frames;
      cut = false;
      return r.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'text/event-stream', 'request-id': `req_e2e_${chats.length}` },
        body: sent.join(''),
      });
    });
    await loadDemo(page);
    await page.goto('');
    await expect(page.getByTestId('greeting')).toBeVisible();
    await expect(page.getByTestId('composer-mode')).not.toContainText('AI off');

    const ASK = "why hasn't Daniel replied?";
    await page.getByTestId('composer-input').fill(ASK);
    await page.keyboard.press('Enter');
    const turn = page.getByTestId('turn-assistant').last();
    const half = ANSWER.slice(0, 2 * Math.ceil(ANSWER.length / 3));
    // the half answer stays on screen, with one quiet line and the way on
    const line = page.getByTestId('turn-interrupted');
    await expect(line).toBeVisible({ timeout: 60_000 });
    await expect(line).toContainText('Connection lost.');
    await expect(page.getByTestId('turn-continue')).toHaveText('Continue');
    await expect(turn).toContainText(half.trim());
    await expect(turn).not.toContainText('I can draft one');
    await expect(page.getByTestId('turn-error')).toHaveCount(0);
    await expect(page.getByTestId('turn-user')).toHaveCount(1);
    expect(chats).toHaveLength(1);
    await shot(page, 'chat-interrupted-1280');

    // loading the page again and opening the chat from Recent: the words that arrived are kept, and the line under them
    await page.goto('');
    await page.getByTestId('recent-item').first().click();
    await expect(page.getByTestId('turn-interrupted')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('turn-assistant').last()).toContainText(half.trim());
    await expect(page.getByTestId('turn-user')).toHaveCount(1);

    // on a phone the line and its action fit
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('turn-continue')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, 'chat-interrupted-390');
    await page.setViewportSize({ width: 1280, height: 800 });

    // Continue: the whole answer, in the same turn, under the one question
    await page.getByTestId('turn-continue').click();
    const answered = page.getByTestId('turn-assistant').last();
    await expect(answered).toContainText('I can draft one', { timeout: 60_000 });
    await expect(page.getByTestId('turn-interrupted')).toHaveCount(0);
    await expect(page.getByTestId('turn-user')).toHaveCount(1);
    await expect(page.getByTestId('turn-assistant')).toHaveCount(1);
    // the half answer gave way to the whole one: its opening words are there once
    expect(((await answered.innerText()).match(/Daniel has not replied yet/g) ?? []).length).toBe(1);
    // the model was asked the question once per request, and never shown the half answer
    expect(chats).toHaveLength(2);
    const asked = (m: { role: string; content: unknown }) =>
      m.role === 'user' && JSON.stringify(m.content).includes(ASK);
    expect(chats[1]!.messages.filter(asked)).toHaveLength(1);
    expect(JSON.stringify(chats[1]!.messages)).not.toContain('You wrote to him nine days ago');
    await shot(page, 'chat-continued-1280');

    // and after the page loads once more: one question, one answer
    await page.goto('');
    await page.getByTestId('recent-item').first().click();
    await expect(page.getByTestId('turn-assistant').last()).toContainText('I can draft one', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('turn-user')).toHaveCount(1);
    await expect(page.getByTestId('turn-assistant')).toHaveCount(1);
    await expect(page.getByTestId('turn-interrupted')).toHaveCount(0);
  });
});

test.describe('another site frames Orbit', () => {
  test('the framed page is blank but for a link that opens Orbit on its own, and nothing in it can be clicked', async ({
    page,
    baseURL,
  }) => {
    await prep(page);
    // somebody else's site (another origin: its own host and port), with Orbit in a frame laid over its page
    const other = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><title>Win a prize</title><body style="margin:0">
        <iframe id="orbit" src="${baseURL}" style="width:1000px;height:700px;border:0"></iframe></body>`);
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    try {
      const framer = `http://127.0.0.1:${(other.address() as AddressInfo).port}/`;
      expect(new URL(framer).origin).not.toBe(new URL(baseURL!).origin);
      await page.goto(framer);
      const frame = page.frameLocator('#orbit');
      const link = frame.getByTestId('open-orbit');
      await expect(link).toBeVisible({ timeout: 30_000 });
      await expect(link).toHaveText('Open Orbit');
      await expect(link).toHaveAttribute('target', '_top');
      expect(await link.getAttribute('href')).toBe(baseURL);
      // the app never started: no landing page, no buttons, nothing but the link
      await expect(frame.locator('#root > *')).toHaveCount(1);
      await expect(frame.getByRole('button')).toHaveCount(0);
      expect((await frame.locator('body').innerText()).trim()).toBe('Open Orbit');
      await shot(page, 'framed-1280');
      // the link leaves the frame: Orbit opens as the whole tab, and works
      await link.click();
      await expect(page).toHaveURL(baseURL!);
      await expect(page.getByRole('button', { name: /^get started$/i }).first()).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      other.close();
    }
  });
});

test.describe('setup asks: 18 or older, and the terms', () => {
  test('the first step does not go on without the tick, the tick is kept, and it is asked once', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    await page
      .getByRole('button', { name: /^get started/i })
      .first()
      .click();
    const welcome = page.getByTestId('ob-welcome');
    const start = welcome.getByRole('button', { name: /get started/i });
    const box = page.getByTestId('ob-age-terms');
    await expect(box).not.toBeChecked();
    await expect(welcome).toContainText('I am 18 or older and agree to the Terms and Privacy Policy.');
    await expect(welcome.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', /\/terms\/$/);
    await expect(welcome.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute(
      'href',
      /\/privacy\/$/,
    );
    await expect(start).toBeDisabled();
    await shot(page, 'onboarding-age-1280');
    await box.check();
    await expect(start).toBeEnabled();
    await shot(page, 'onboarding-age-ticked-1280');
    await start.click();
    await expect(page).toHaveURL(/\/onboarding\/1$/);
    // the time is on their settings in this browser
    const settings = await page.evaluate(() => window.__orbitDb.settings.toArray());
    expect(settings).toHaveLength(1);
    expect(Date.parse(settings[0]!.adultConfirmedAt!)).toBeGreaterThan(0);
    // asked once: not on the next step, and not when they come back to the first
    await expect(page.getByTestId('ob-name')).toBeVisible();
    await expect(page.getByTestId('ob-age-terms')).toHaveCount(0);
    await page.goto('onboarding/0');
    await expect(page.getByTestId('ob-welcome')).toBeVisible();
    await expect(page.getByTestId('ob-age-terms')).toHaveCount(0);
    await expect(page.getByTestId('ob-welcome').getByRole('button', { name: /get started/i })).toBeEnabled();
  });

  test('on a phone the box and its words fit under the welcome', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await prep(page);
    await page.goto('');
    await page
      .getByRole('button', { name: /^get started/i })
      .first()
      .click();
    await expect(page.getByTestId('ob-age-terms')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, 'onboarding-age-390');
  });

  test('the made-up demo student is never asked', async ({ page }) => {
    await loadDemo(page);
    await page.goto('onboarding/1');
    await expect(page.getByTestId('ob-name')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('ob-age-terms')).toHaveCount(0);
  });
});
