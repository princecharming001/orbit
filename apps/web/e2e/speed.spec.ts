import fs from 'node:fs';
import path from 'node:path';
import { type CDPSession, expect, type Page, test } from '@playwright/test';
import { briefWritten, injectPeople, loadDemo } from './helpers';

/**
 * The speed walk: what a student does all day, timed on a processor slowed four times (a cheap laptop), once with the
 * demo's own people and once with 5,000 more. For each step it records how long the screen takes to stop changing
 * (`settle`), the longest single freeze (`worst`) and all the time the page could not answer (`blocked`, the part of
 * every freeze past 50 ms), prints them as a table and writes them to test-results/speed-<size>.json.
 *
 * It runs in the `perf` project, alone: `playwright test --project=perf --no-deps e2e/speed.spec.ts`.
 *
 * SPEED_REPORT=1 prints and writes the numbers without holding them to the limits.
 */

/** How much slower than this machine the page runs. */
const THROTTLE = 4;
/** The screen counts as still once nothing on it has changed for this long. */
const STILL_MS = 500;
/** A step that never goes still (something on the page moves on its own) is read at this point. */
const GIVE_UP_MS = 8_000;

type Size = 'demo' | '5000';
interface Limit {
  settle: number;
  worst: number;
}
/**
 * The limits, all in one place. They are coarse on purpose: about twice what this walk measured before the speed work
 * (docs/plan/47-speed.md says what was measured), so they catch a step that falls apart and not a slow afternoon on a shared
 * machine. Tighten them as steps get faster; the aim is 200 ms for a page and no freeze over 50 ms (on a processor
 * that is not slowed).
 */
const LIMITS: Record<string, Record<Size, Limit>> = {
  open: { demo: { settle: 8_000, worst: 1_500 }, '5000': { settle: 8_000, worst: 3_000 } },
  page: { demo: { settle: 5_000, worst: 1_500 }, '5000': { settle: 6_000, worst: 9_000 } },
  again: { demo: { settle: 5_000, worst: 800 }, '5000': { settle: 6_000, worst: 6_000 } },
  type: { demo: { settle: 1_500, worst: 400 }, '5000': { settle: 2_000, worst: 600 } },
  open_one: { demo: { settle: 4_000, worst: 600 }, '5000': { settle: 5_000, worst: 1_200 } },
  small: { demo: { settle: 3_000, worst: 600 }, '5000': { settle: 3_000, worst: 1_000 } },
};

interface Step {
  name: string;
  kind: keyof typeof LIMITS;
  settle: number;
  worst: number;
  blocked: number;
  /** From the press to the first change on the screen. */
  first: number;
}

/** Watches the page's changes and freezes from the moment it starts. */
async function watch(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __walk: { changes: number[]; freezes: { at: number; ms: number }[] };
    };
    w.__walk = { changes: [], freezes: [] };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__walk.freezes.push({ at: e.startTime, ms: e.duration });
    }).observe({ type: 'longtask', buffered: true });
    const see = () =>
      new MutationObserver(() => {
        w.__walk.changes.push(performance.now());
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    see();
  });
}

/** Runs one step and waits for the screen to go still. Times are read on the page's own clock. */
async function step(
  page: Page,
  rows: Step[],
  kind: keyof typeof LIMITS,
  name: string,
  act: () => Promise<unknown>,
): Promise<void> {
  const from = await page.evaluate(() => {
    const w = window as unknown as { __walk: { changes: number[]; freezes: unknown[] } };
    w.__walk.changes = [];
    w.__walk.freezes = [];
    return performance.now();
  });
  await act();
  const read = await page.evaluate(
    ({ from, still, giveUp }) =>
      new Promise<{ settle: number; first: number; freezes: number[] }>((done) => {
        const w = window as unknown as {
          __walk: { changes: number[]; freezes: { at: number; ms: number }[] };
        };
        const start = performance.now();
        const look = () => {
          const now = performance.now();
          const last = w.__walk.changes.at(-1) ?? from;
          const quietFor = now - Math.max(last, start);
          if (quietFor < still && now - from < giveUp) return void setTimeout(look, 50);
          done({
            settle: last - from,
            first: (w.__walk.changes[0] ?? from) - from,
            freezes: w.__walk.freezes.filter((f) => f.at + f.ms >= from).map((f) => f.ms),
          });
        };
        look();
      }),
    { from, still: STILL_MS, giveUp: GIVE_UP_MS },
  );
  add(rows, kind, name, read);
}

function add(
  rows: Step[],
  kind: keyof typeof LIMITS,
  name: string,
  read: { settle: number; first: number; freezes: number[] },
) {
  rows.push({
    name,
    kind,
    settle: Math.round(read.settle),
    first: Math.round(read.first),
    worst: Math.round(Math.max(0, ...read.freezes)),
    blocked: Math.round(read.freezes.reduce((sum, ms) => sum + Math.max(0, ms - 50), 0)),
  });
}

const throttle = (cdp: CDPSession, rate: number) => cdp.send('Emulation.setCPUThrottlingRate', { rate });

async function walk(page: Page, size: Size, rows: Step[]): Promise<void> {
  await watch(page);
  await loadDemo(page, { clock: false });
  // the demo's first daily brief recomputes every strength: people added before it would be reset
  await briefWritten(page);
  if (size === '5000') await injectPeople(page, 5000);
  const cdp = await page.context().newCDPSession(page);
  const side = page.getByRole('complementary');

  // Orbit opened again: from the address to a screen that has gone still
  await throttle(cdp, THROTTLE);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toContainText(/^Hey /, { timeout: 60_000 });
  const opened = await page.evaluate(
    ({ still, giveUp }) =>
      new Promise<{ settle: number; first: number; freezes: number[]; usable: number }>((done) => {
        const w = window as unknown as {
          __walk: { changes: number[]; freezes: { at: number; ms: number }[] };
        };
        const usable = performance.now();
        const look = () => {
          const last = w.__walk.changes.at(-1) ?? 0;
          const now = performance.now();
          if (now - last < still && now < giveUp) return void setTimeout(look, 50);
          const paint = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0;
          done({ settle: last, first: paint, usable, freezes: w.__walk.freezes.map((f) => f.ms) });
        };
        look();
      }),
    { still: STILL_MS, giveUp: GIVE_UP_MS },
  );
  add(rows, 'open', 'open Orbit', opened);
  add(rows, 'open', 'open Orbit: usable', { settle: opened.usable, first: opened.first, freezes: [] });
  // the start-up jobs belong to the open, not to the first page visited
  await page.waitForTimeout(4_000);

  const pages = ['people', 'inbox', 'chats', 'map', 'discover', 'roles', 'comments', 'settings'];
  for (const [kind, label] of [
    ['page', 'go'],
    ['again', 'again'],
  ] as const) {
    for (const p of pages)
      await step(page, rows, kind, `${label} /${p}`, () => side.locator(`a[href$="/${p}"]`).first().click());
    await step(page, rows, kind, `${label} home`, () =>
      side.getByRole('button', { name: 'New chat' }).click(),
    );
  }

  await side.locator('a[href$="/people"]').first().click();
  await page.waitForTimeout(1_500);
  await step(page, rows, 'small', 'people: open search', () =>
    page.getByTestId('people-search-open').click(),
  );
  for (const key of ['t', 'e', 's', 't'])
    await step(page, rows, 'type', `people: type "${key}"`, () => page.keyboard.press(key));
  await step(page, rows, 'type', 'people: clear search', async () => {
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
  });
  await page.goto('people?view=list');
  await expect(page.getByTestId('people-row').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  await step(page, rows, 'open_one', 'people: open a person', () =>
    page.getByTestId('people-row').first().getByRole('link').first().click(),
  );

  await side.locator('a[href$="/chats"]').first().click();
  await page.waitForTimeout(1_500);
  await step(page, rows, 'open_one', 'conversations: open prep', () =>
    page.getByTestId('chats-prep').first().click(),
  );
  await expect(page.getByTestId('prep-card-title')).toBeVisible({ timeout: 30_000 });
  for (const n of [1, 2, 3])
    await step(page, rows, 'small', `prep: card ${n + 1}`, () => page.keyboard.press('ArrowRight'));
  await page.keyboard.press('Escape');

  await side.locator('a[href$="/inbox"]').first().click();
  const review = page.getByRole('button', { name: 'Review draft' }).first();
  await expect(review).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await step(page, rows, 'open_one', 'drafts: open a draft', () => review.click());

  await side.getByRole('button', { name: 'New chat' }).click();
  await page.waitForTimeout(1_000);
  await page.getByTestId('composer-input').click();
  for (const key of ['w', 'h', 'o'])
    await step(page, rows, 'type', `home: type "${key}"`, () => page.keyboard.press(key));
  await throttle(cdp, 1);
}

function report(size: Size, rows: Step[]) {
  const table = [
    `speed walk, ${size === 'demo' ? 'the demo' : '5,000 people'}, processor slowed ${THROTTLE}x (ms)`,
    `${'step'.padEnd(28)}${'settle'.padStart(8)}${'first'.padStart(8)}${'worst'.padStart(8)}${'blocked'.padStart(9)}`,
    ...rows.map(
      (r) =>
        `${r.name.padEnd(28)}${String(r.settle).padStart(8)}${String(r.first).padStart(8)}${String(r.worst).padStart(8)}${String(r.blocked).padStart(9)}`,
    ),
  ].join('\n');
  console.log(`\n${table}\n`);
  const dir = path.resolve('test-results');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `speed-${size}.json`),
    JSON.stringify({ size, throttle: THROTTLE, rows }, null, 2),
  );
}

for (const size of ['demo', '5000'] as const)
  test(`speed walk: ${size}`, async ({ page }) => {
    test.setTimeout(420_000);
    const rows: Step[] = [];
    // the numbers so far are printed even when a step cannot be found: that is when they are wanted most
    try {
      await walk(page, size, rows);
    } finally {
      report(size, rows);
    }
    if (process.env.SPEED_REPORT) return;
    const over = rows.flatMap((r) => {
      const l = LIMITS[r.kind]![size];
      return [
        ...(r.settle > l.settle ? [`${r.name}: settled in ${r.settle} ms, limit ${l.settle}`] : []),
        ...(r.worst > l.worst ? [`${r.name}: froze for ${r.worst} ms, limit ${l.worst}`] : []),
      ];
    });
    expect(over).toEqual([]);
  });
