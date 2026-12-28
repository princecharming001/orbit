import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The mascot finds things on the page as it is, so these tests give it things it has never heard of: a button that
 * was not there a moment ago, at a random place and size, on several screens; every named control a page happens to
 * have; and things that move while it points at them.
 */
type Box = { x: number; y: number; width: number; height: number };

async function open(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __ORBIT_DEMO_FEATURES__?: string[] };
    Object.defineProperty(w, '__ORBIT_DEMO_FEATURES__', {
      get: () => ['roles', 'comments', 'mascot'],
      set: () => undefined,
    });
  });
  await loadDemo(page);
  await expect(page.getByTestId('mascot-button')).toBeVisible();
}
async function ask(page: Page, text: string) {
  if (!(await page.getByTestId('mascot-input').isVisible())) await page.getByTestId('mascot-button').click();
  await page.getByTestId('mascot-input').fill(text);
  await page.getByTestId('mascot-input').press('Enter');
}
const ring = (page: Page) => page.getByTestId('mascot-ring');
const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;
const near = (outer: Box, inner: Box, pad = 6, slack = 4) => {
  expect(Math.abs(outer.x - (inner.x - pad))).toBeLessThanOrEqual(slack);
  expect(Math.abs(outer.y - (inner.y - pad))).toBeLessThanOrEqual(slack);
  expect(Math.abs(outer.width - (inner.width + pad * 2))).toBeLessThanOrEqual(slack * 2);
  expect(Math.abs(outer.height - (inner.height + pad * 2))).toBeLessThanOrEqual(slack * 2);
};
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
/** the page as an address inside the app, without reloading it */
const goto = (page: Page, to: string) =>
  page.evaluate((path) => {
    const base = new URL(document.baseURI).pathname.replace(/\/$/, '');
    history.pushState({}, '', (location.pathname.startsWith('/orbit') ? '/orbit' : base) + path);
    dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, to);

for (const [w, h] of [
  [1280, 800],
  [1680, 1000],
  [820, 1100],
  [390, 844],
] as const)
  test(`circles a button it has never seen, wherever it is, at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    // fixed "random" places, so a failure can be run again
    let seed = w * 31 + h;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 5; i++) {
      const word = ['Zebra', 'Quokka', 'Walrus', 'Puffin', 'Ibex'][i]!;
      const bw = 40 + rnd() * 220;
      const bh = 26 + rnd() * 70;
      const x = 14 + rnd() * (w - bw - 28);
      const y = 60 + rnd() * (h - bh - 150);
      await page.evaluate(
        ([word, x, y, bw, bh]) => {
          document.querySelector('#surprise')?.remove();
          const b = document.createElement('button');
          b.id = 'surprise';
          b.textContent = `${word} export`;
          b.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${bw}px;height:${bh}px;z-index:30;background:#eee;border-radius:9px;overflow:hidden`;
          document.body.append(b);
        },
        [word, x, y, bw, bh] as const,
      );
      await ask(page, `where is the ${word} button?`);
      await expect(page.getByTestId('mascot-line')).toBeVisible();
      await page.waitForTimeout(500);
      const target = await box(page.locator('#surprise'));
      near(await box(ring(page)), target);
      // it stands beside it, and its words are off it too
      expect(overlap(await box(page.getByTestId('mascot-button')), target)).toBeLessThan(
        target.width * target.height * 0.12,
      );
      const line = await box(page.getByTestId('mascot-line'));
      expect(overlap(line, target)).toBe(0);
      expect(line.x).toBeGreaterThanOrEqual(0);
      expect(line.x + line.width).toBeLessThanOrEqual(w);
      if (i === 1 && w >= 390) await page.screenshot({ path: `test-results/mascot-surprise-${w}.png` });
      await page.keyboard.press('Escape');
      await expect(ring(page)).toHaveCount(0);
    }
  });

test('stays on what it points at while it moves, grows and scrolls, and lets go when it is gone', async ({
  page,
}) => {
  await open(page);
  await goto(page, '/settings/goals');
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.id = 'surprise';
    b.textContent = 'Narwhal';
    b.style.cssText = 'position:fixed;left:500px;top:200px;width:120px;height:40px;background:#eee';
    document.body.append(b);
  });
  await ask(page, 'where is narwhal');
  await expect(ring(page)).toBeVisible();
  for (const css of ['left:760px', 'top:470px', 'width:260px;height:90px', 'left:320px;top:120px']) {
    await page.evaluate((c) => {
      document.querySelector<HTMLElement>('#surprise')!.style.cssText += `;${c}`;
    }, css);
    await page.waitForTimeout(120);
    near(await box(ring(page)), await box(page.locator('#surprise')));
  }
  // a smaller window
  await page.setViewportSize({ width: 900, height: 640 });
  await page.waitForTimeout(250);
  near(await box(ring(page)), await box(page.locator('#surprise')));
  await page.evaluate(() => document.querySelector('#surprise')!.remove());
  await expect(ring(page)).toHaveCount(0, { timeout: 5000 });
});

for (const path of [
  '/people',
  '/inbox',
  '/map',
  '/discover',
  '/chats',
  '/settings/integrations',
  '/settings/goals',
  '/',
])
  test(`circles the named controls ${path} happens to have`, async ({ page }) => {
    await open(page);
    await goto(page, path);
    await page.waitForTimeout(1500);
    // whatever is there: no list of names in this test either
    const names = await page.evaluate(() => {
      const seen = new Map<string, number>();
      for (const el of document.querySelectorAll<HTMLElement>(
        'button,a[href],input,select,[role=tab],[role=switch]',
      )) {
        if (el.closest('[data-mascot],[aria-hidden=true]') || !el.checkVisibility()) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        const n = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (/^[A-Z][A-Za-z]{3,}( [A-Za-z]+){0,3}$/.test(n)) seen.set(n, (seen.get(n) ?? 0) + 1);
      }
      return [...seen].filter(([, k]) => k === 1).map(([n]) => n);
    });
    expect(names.length).toBeGreaterThan(2);
    const step = Math.max(1, Math.floor(names.length / 6));
    const missed: string[] = [];
    const picked = names.filter((_, i) => i % step === 0).slice(0, 6);
    for (const name of picked) {
      await ask(page, `where is ${name}?`);
      await expect(page.getByTestId('mascot-line')).toBeVisible({ timeout: 8000 });
      await page.waitForTimeout(450);
      const ok = await page.evaluate((name) => {
        const r = document.querySelector('[data-testid=mascot-ring]')?.getBoundingClientRect();
        if (!r) return 'no ring';
        const hit = [
          ...document.querySelectorAll<HTMLElement>(
            'button,a[href],input,select,[role=tab],[role=switch],h1,h2,h3,label',
          ),
        ]
          .filter((e) => !e.closest('[data-mascot]') && e.checkVisibility())
          .filter((e) => {
            const b = e.getBoundingClientRect();
            return Math.abs(b.left - 6 - r.left) < 14 && Math.abs(b.top - 6 - r.top) < 14;
          })
          .map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.textContent ?? ''}`.toLowerCase());
        return hit.some((h) =>
          name
            .toLowerCase()
            .split(' ')
            .every((w) => h.includes(w.replace(/s$/, ''))),
        )
          ? 'ok'
          : `circled ${JSON.stringify(hit.slice(0, 2))} at ${r.left},${r.top}`;
      }, name);
      if (ok !== 'ok') missed.push(`${name}: ${ok}`);
      await page.keyboard.press('Escape');
    }
    console.log(path, picked.join(' | '), missed);
    expect(missed).toEqual([]);
  });

test('stays with a page title that is drawn again as the page loads', async ({ page }) => {
  await open(page);
  await ask(page, 'take me to my conversations');
  await expect(page).toHaveURL(/\/chats$/, { timeout: 8000 });
  await expect(page.getByTestId('mascot-line')).toBeVisible({ timeout: 10_000 });
  await expect(ring(page)).toBeVisible();
  const redraw = () =>
    page.evaluate(() => {
      const h = document.querySelector('main h1')!;
      h.replaceWith(h.cloneNode(true));
    });
  await redraw();
  // longer than it looks for something lost
  await page.waitForTimeout(2200);
  await expect(ring(page)).toBeVisible();
  // around the words of the title, not the whole row they stand in
  const words = () =>
    page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('main h1')!);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    });
  await expect(async () => near(await box(ring(page)), await words())).toPass({ timeout: 5000 });
});

test('takes the student to any page and any setting, and does what is asked', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  // the sidebar search is gone, and the old floating line with it
  await expect(page.getByTestId('search-button')).toHaveCount(0);
  await expect(page.getByTestId('morning-pill')).toHaveCount(0);
  for (const [said, url] of [
    ['take me to my conversations', /\/chats$/],
    ['open sending limits', /\/settings\/goals#weekly-target/],
    ['go to drafts', /\/inbox$/],
    ['where do I add my resume?', /\/settings\/profile#resume/],
    ['show me the map', /\/map$/],
    ['open calendly', /\/settings\/integrations#calendly/],
    ['take me to scheduled messages', /\/inbox\?tab=scheduled/],
  ] as const) {
    await ask(page, said);
    await expect(page).toHaveURL(url, { timeout: 8000 });
    await expect(page.getByTestId('mascot-line')).toBeVisible({ timeout: 10_000 });
    await expect(ring(page)).toBeVisible();
    if (said.includes('calendly')) await page.screenshot({ path: 'test-results/mascot-setting.png' });
    await page.keyboard.press('Escape');
  }
  // a person, by the first letters of their name, from the keyboard
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByTestId('mascot-input')).toBeFocused();
  // typing only: no microphone in its box
  await expect(
    page.getByTestId('mascot-panel').getByRole('button', { name: /talk|listen|dictat/i }),
  ).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'test-results/mascot-open.png' });
  await page.getByTestId('mascot-input').fill('priya');
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'test-results/mascot-typing.png' });
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/people\//);
  await expect(page.getByTestId('mascot-line')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('writes a message, shows all of it, and sends nothing before yes', async ({ page }) => {
  await open(page);
  await ask(page, 'write to Caleb Weber');
  const check = page.getByTestId('mascot-check');
  await expect(check).toBeVisible({ timeout: 20_000 });
  expect((await page.getByTestId('mascot-check-text').innerText()).length).toBeGreaterThan(40);
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results/mascot-check.png' });
  await check.getByRole('button', { name: 'Not now' }).click();
  await expect(check).toHaveCount(0);
});

test('moves someone, says so in a line, and puts them back', async ({ page }) => {
  await open(page);
  await goto(page, '/people');
  await ask(page, 'move Caleb Weber to replied');
  await expect(page.getByTestId('mascot-line')).toContainText(/caleb/i, { timeout: 20_000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'test-results/mascot-done.png' });
  // it stands by the card it moved
  await expect(ring(page)).toBeVisible();
  const undo = page.getByTestId('mascot-line').getByRole('button', { name: 'Undo' });
  await undo.click();
  await expect(page.getByTestId('mascot-line')).toContainText(/put it back|undone/i, { timeout: 10_000 });
});

test('steps off a button that is where it sleeps', async ({ page }) => {
  await open(page);
  const at = await box(page.getByTestId('mascot-button'));
  await page.evaluate((b) => {
    const el = document.createElement('button');
    el.id = 'surprise';
    el.style.cssText = `position:fixed;left:${b.x - 20}px;top:${b.y}px;width:140px;height:44px;background:#eee`;
    el.textContent = 'Send';
    document.body.append(el);
  }, at);
  await page.waitForTimeout(900);
  expect(overlap(await box(page.getByTestId('mascot-button')), await box(page.locator('#surprise')))).toBe(0);
});

test('sleeps though replies are waiting, and tells them only when asked', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    if (!localStorage.getItem('orbit:mascot:demo-user'))
      localStorage.setItem('orbit:mascot:demo-user', JSON.stringify({ seen: '2020-01-01', told: [] }));
  });
  await open(page);
  const brief = page.getByTestId('morning-minimize');
  if (await brief.isVisible().catch(() => false)) await brief.click();
  await page.waitForTimeout(4000);
  await expect(page.getByTestId('mascot-line')).toHaveCount(0);
  await expect(page.getByTestId('mascot-button')).toHaveAttribute('data-mood', 'sleep');
  // pressed, it offers what it can do: no list of who to answer
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('mascot-idea')).toHaveCount(3);
  await expect(page.getByTestId('mascot-notice')).toHaveCount(0);
  await ask(page, 'what did I miss?');
  await expect(page.getByTestId('mascot-notice').first()).toBeVisible();
  await page.waitForTimeout(400);
  const panel = await box(page.getByTestId('mascot-panel'));
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(390);
  expect(overlap(await box(page.getByTestId('mascot-button')), await box(page.getByTestId('tab-bar')))).toBe(
    0,
  );
});

test('a talk: what was asked and answered stays, and is still there after a trip', async ({ page }) => {
  await open(page);
  await ask(page, 'hi');
  const said = page.getByTestId('mascot-said');
  await expect(said).toHaveCount(1);
  await ask(page, 'who do I know at Stripe?');
  await expect(said.last()).toContainText('Stripe', { timeout: 20_000 });
  await expect(page.getByTestId('mascot-input')).toBeVisible();
  await expect(said).toHaveCount(2);
  await ask(page, 'show me the map');
  await expect(page).toHaveURL(/\/map$/);
  await expect(page.getByTestId('mascot-line')).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');
  await page.getByTestId('mascot-button').click();
  await expect(said).toHaveCount(3);
});

test('with less motion asked for, it is simply there', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await ask(page, 'where is Discover');
  await expect(ring(page)).toBeVisible({ timeout: 1500 });
  near(await box(ring(page)), await box(page.getByTestId('rail').getByRole('link', { name: 'Discover' })));
  await expect(page.locator('.mascot-lines path')).toHaveCount(0);
});

test('dragged to another corner, it stays there', async ({ page }) => {
  await open(page);
  const from = await box(page.getByTestId('mascot-button'));
  await page.mouse.move(from.x + 30, from.y + 25);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 5 });
  await page.mouse.move(420, 640, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(1300);
  await expect(page.getByTestId('mascot-panel')).toHaveCount(0);
  const at = await box(page.getByTestId('mascot-button'));
  expect(at.x).toBeLessThan(300);
});

test('with no mailbox joined, never says sent before it is', async ({ page }) => {
  await open(page);
  await ask(page, 'write to Caleb Weber');
  await page.getByTestId('mascot-yes').click({ timeout: 20_000 });
  const line = page.getByTestId('mascot-line');
  // the demo has no mailbox, so the message opens in the mail app for the student to send
  await expect(line).toContainText('open in your mail app', { timeout: 10_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results/mascot-sent.png' });
  await line.getByRole('button', { name: 'I sent it' }).click();
  await expect(line).toContainText('Marked as sent', { timeout: 10_000 });
});

test('searches a page in front of the student, and knows who "her" is', async ({ page }) => {
  await open(page);
  await ask(page, 'search for elena cohen on map');
  const field = page.locator('main input[type="search"], main [role="search"] input').first();
  const line = page.getByTestId('mascot-line');
  await expect(page).toHaveURL(/\/map/, { timeout: 10_000 });
  await expect(line).toContainText(/(Here's|Found|There's) Elena Cohen/, { timeout: 15_000 });
  await expect(field).toHaveValue('Elena Cohen');
  // from another page, by "her": the new page's search, never the one being left
  await ask(page, 'go to people and look her up');
  await expect(page).toHaveURL(/\/people/, { timeout: 10_000 });
  await expect(page.getByTestId('people-search').locator('input')).toHaveValue('Elena Cohen', {
    timeout: 15_000,
  });
  await expect(line).toContainText(/(Here's|Found|There's) Elena Cohen/, { timeout: 10_000 });
  await ask(page, 'go to map screen and searh for her and show me search');
  await expect(page).toHaveURL(/\/map/, { timeout: 10_000 });
  await expect(field).toHaveValue('Elena Cohen', { timeout: 15_000 });
});

test('a search on a phone, with less motion, for more than one and for nobody', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await ask(page, 'go to people and search for priya');
  const line = page.getByTestId('mascot-line');
  await expect(line).toContainText(/\d+ people (match|for) priya/, { timeout: 15_000 });
  await ask(page, 'look up zzqx on the map');
  await expect(line).toContainText(/(searched for|looked up) zzqx/, { timeout: 15_000 });
  // a slip in a name is asked about, never taken for somebody
  await ask(page, 'search for elna cohen on the map');
  await line.getByRole('button', { name: 'Yes, Elena Cohen' }).click({ timeout: 15_000 });
  await expect(line).toContainText(/(Here's|Found|There's) Elena Cohen/, { timeout: 15_000 });
});

/** what it remembers, as if it met the student long ago */
const remembers = (page: Page, mind: object) =>
  page.addInitScript((m) => {
    if (!localStorage.getItem('orbit:orbi:demo-user'))
      localStorage.setItem(
        'orbit:orbi:demo-user',
        JSON.stringify({
          met: '2020-01-01T00:00:00.000Z',
          landings: 0,
          bumps: 0,
          said: {},
          asked: [],
          nerves: [],
          ...m,
        }),
      );
  }, mind);
const pagesClear = async (page: Page) => {
  const brief = page.getByTestId('morning-minimize');
  if (await brief.isVisible().catch(() => false)) await brief.click();
};

test('while it works, Stop is where Send is, and typing brings Send back', async ({ page }) => {
  await open(page);
  await ask(page, 'compare my two best chats and tell me which one matters more');
  const stop = page.getByTestId('mascot-stop');
  await expect(stop).toBeVisible();
  const at = await box(stop);
  await page.getByTestId('mascot-input').fill('wait');
  const send = page.getByRole('button', { name: 'Send', exact: true }).last();
  await expect(send).toBeVisible();
  const there = await box(send);
  expect(Math.abs(at.x - there.x) + Math.abs(at.y - there.y)).toBeLessThanOrEqual(3);
  // nothing in the talk itself to press for it
  await expect(page.getByRole('log').getByRole('button', { name: 'Stop' })).toHaveCount(0);
});

test('its question of the week: an answer is kept, and can be taken back', async ({ page }) => {
  await remembers(page, { asked: ['story', 'wantToMeet', 'proudOf', 'aim', 'networkingHard'] });
  await open(page);
  await pagesClear(page);
  await page.waitForTimeout(4000);
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('mascot-opener')).toHaveAttribute('data-kind', 'question');
  await ask(page, 'old synthesizers and how they were built');
  await expect(page.getByTestId('mascot-panel')).toContainText('remember that');
  await page.getByTestId('mascot-panel').getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('mascot-panel')).toContainText(/put it back|undone/i);
  // once a day at most
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByTestId('mascot-button')).toBeVisible();
  await page.waitForTimeout(4000);
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('mascot-panel').locator('[data-kind="question"]')).toHaveCount(0);
});

test('"/" lists the command, and "/fb" with its words is one message', async ({ page }) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  const box = page.getByTestId('mascot-input');
  await box.pressSequentially('/');
  await expect(page.getByTestId('command-row-fb')).toBeVisible();
  await box.press('Escape');
  await expect(page.getByTestId('command-menu')).toHaveCount(0);
  await expect(page.getByTestId('mascot-panel')).toBeVisible();
  await box.pressSequentially('f');
  await box.press('Enter');
  await expect(page.getByTestId('command-token')).toHaveText('/fb');
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  // with nothing said yet there is nothing to send
  await box.press('Enter');
  await expect(page.getByTestId('mascot-said')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  // Backspace gives the name back as typed words, and the list with it
  await box.press('Backspace');
  await expect(box).toHaveValue('/fb');
  await box.press('Space');
  await expect(page.getByTestId('command-token')).toBeVisible();
  await box.pressSequentially('the map is slow on my laptop');
  await box.press('Enter');
  await expect(page.getByTestId('mascot-panel')).toContainText('/fb the map is slow on my laptop');
  await expect(page.getByTestId('mascot-panel')).toContainText('only keep that in this browser');
  await expect(page.getByTestId('mascot-said')).toHaveCount(1);
  const kept = await page.evaluate(() => localStorage.getItem('orbit:feedback:demo-user') ?? '');
  expect(JSON.parse(kept)).toMatchObject([{ text: 'the map is slow on my laptop', page: '/' }]);
});

/** Someone the student wrote to through Orbit writes back: the message as a sync would bring it in. */
const writesBack = (page: Page, n: number) =>
  page.evaluate(async (count) => {
    const idb = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('orbit');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const people = await new Promise<{ id: string; userId: string; isHuman: boolean; hiddenAt?: string }[]>(
      (res) => {
        const r = idb.transaction('people').objectStore('people').getAll();
        r.onsuccess = () => res(r.result);
      },
    );
    const tx = idb.transaction(['messages', 'outbound'], 'readwrite');
    const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const them = people.filter((p) => p.isHuman && !p.hiddenAt).slice(0, count);
    for (const p of them) {
      const row = { userId: p.userId, personId: p.id, threadId: `t-${p.id}` };
      tx.objectStore('outbound').put({
        ...row,
        id: `e2e-out-${p.id}`,
        status: 'sent',
        kind: 'cold_outreach',
        channel: 'gmail',
        bodyDraft: 'Hi',
        sentAt: ago(30),
        createdAt: ago(31),
      });
      tx.objectStore('messages').put({
        ...row,
        id: `e2e-in-${p.id}`,
        fromPersonId: p.id,
        direction: 'inbound',
        bodyText: 'Sure, happy to chat. Does Thursday work?',
        sentAt: ago(1),
      });
    }
    await new Promise((res) => {
      tx.oncomplete = res;
    });
  }, n);

test('a new reply gets a nod and no words, and it goes back to sleep', async ({ page }) => {
  await remembers(page, { replies: 1, sent: 100_000 });
  await open(page);
  await pagesClear(page);
  await writesBack(page, 2);
  await page.reload();
  await expect(page.locator('[data-testid="mascot-button"][data-does="nod"]')).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId('mascot-line')).toHaveCount(0);
  await expect(page.getByTestId('mascot-button')).toHaveAttribute('data-mood', 'sleep');
});

test('the first reply gets a lap round the screen, and says who it was', async ({ page }) => {
  await remembers(page, { replies: 0, sent: 100_000 });
  await open(page);
  await pagesClear(page);
  await writesBack(page, 1);
  await page.reload();
  await expect(page.getByTestId('mascot-button')).toBeVisible();
  const xs: number[] = [];
  const ys: number[] = [];
  await expect(async () => {
    const b = await box(page.getByTestId('mascot-button'));
    xs.push(b.x);
    ys.push(b.y);
    await expect(page.getByTestId('mascot-line')).toContainText(/first/i, { timeout: 60 });
  }).toPass({ timeout: 25_000, intervals: [60] });
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(500);
  expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(250);
});
