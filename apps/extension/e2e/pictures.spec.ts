/**
 * Orbit's own sidebar beside the page, against Orbit's real server, one picture for each thing a student sees on the
 * way. Only made when asked for: EXT_SHOTS=<folder> npx playwright test pictures
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { test as base, expect } from './fixtures';
import { type RealOrbit, realOrbit } from './realOrbit';

const SHOTS = process.env.EXT_SHOTS;
const [PAGE, PANEL, HEIGHT, SCALE] = [1000, 360, 800, 2];

const test = base.extend<{ real: RealOrbit }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads what a fixture needs from this pattern
  real: async ({}, use) => use(await realOrbit()),
  server: async ({ real }, use) => use(real),
});
test.use({ build: 'dist-e2e-panel', look: { width: PAGE, height: HEIGHT, scale: SCALE } });
test.skip(!SHOTS, 'only when pictures are asked for');

test('what a student sees, from signing in to an ask', async ({
  page,
  button,
  sidebar,
  context,
  linkedin,
  real,
}) => {
  test.setTimeout(240_000);
  linkedin.named = { 57: { firstName: 'Harris', lastName: 'Rao', slug: 'harris-rao' } };
  const taken: [string, Buffer, Buffer][] = [];
  const says = (words: string | RegExp) =>
    expect.poll(() => sidebar.text(), { timeout: 60_000 }).toMatch(words);
  const picture = async (name: string) => {
    await page.mouse.move(5, 400);
    await page.waitForTimeout(900);
    const beside = await sidebar.picture({ width: PANEL, height: HEIGHT, scale: SCALE });
    taken.push([name, await page.screenshot(), beside]);
  };

  await page.goto('https://www.linkedin.com/in/bo-ek/');
  await button.click();
  await says(/See who can introduce you/);
  await picture('1-signed-out');

  const opened = context.waitForEvent('page');
  expect(await sidebar.press('Sign in')).toBe(true);
  const connect = await opened;
  await connect.waitForURL(/\/extension$/);
  await connect.click('#connect');
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
  await says(/Kim Rivera/);

  // the ones LinkedIn has: read from the menu's own screen, with a profile beside it
  linkedin.hold = 80;
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await says(/Add your LinkedIn connections/);
  await picture('2-before-importing');
  expect(await sidebar.press('Add my connections')).toBe(true);
  await says(/80 connections/);
  await picture('3-importing');
  await page.goto('https://www.linkedin.com/mynetwork/invite-connect/connections/');
  await says(/Adding your connections/);
  await picture('4-importing-no-profile');
  linkedin.hold = Number.POSITIVE_INFINITY;
  await expect
    .poll(() => real.calls.some((c) => (c.body as { done?: boolean } | undefined)?.done), { timeout: 60_000 })
    .toBe(true);
  await real.work();

  await page.goto('https://www.linkedin.com/in/bo-ek/');
  await says(/Ask Priya for an intro/);
  await says(/Harris/);
  await expect.poll(() => sidebar.text(), { timeout: 60_000 }).toMatch(/230 connections(?! read)/);
  await picture('5-routes');
  expect(await sidebar.press('Ask Priya for an intro')).toBe(true);
  await says(/Goes to Priya/);
  await picture('6-ask');
  expect(await sidebar.press('Ask Priya')).toBe(true);
  await says(/waiting on Priya/i);
  await picture('7-asked');
  expect(await real.sql('select 1 from orbit.friend_intro_asks')).toHaveLength(1);
  await page.goto('https://www.linkedin.com/in/ana-li/');
  await says(/Ask Harris for an intro/);
  await picture('8-through-a-connection');

  // each pair side by side, in a browser of its own
  mkdirSync(SHOTS!, { recursive: true });
  const other = await chromium.launch({ channel: 'chromium' });
  const table = await other.newPage({
    viewport: { width: PAGE + 1 + PANEL, height: HEIGHT },
    deviceScaleFactor: SCALE,
  });
  const src = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
  for (const [name, left, right] of taken) {
    await table.setContent(
      `<body style="margin:0;display:flex;background:#c8c8c8;gap:1px"><img width="${PAGE}" src="${src(left)}"><img width="${PANEL}" src="${src(right)}"></body>`,
    );
    writeFileSync(path.join(SHOTS!, `${name}.png`), await table.screenshot());
  }
  await other.close();
});
