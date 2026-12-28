import { expect, type Page, test } from '@playwright/test';
import { DEMO_TIME, restoreDemo, savedDemoOn } from './demoSnapshot';

export { DEMO_TIME, restoreDemo };

/**
 * Shared e2e setup. `clock` pins the browser to a Tuesday morning (the demo is laid out on business days relative to
 * "now"); the performance tests leave it off, because a fake clock also fakes requestAnimationFrame.
 */
export async function prep(page: Page, opts: { clock?: boolean } = {}) {
  if (opts.clock !== false) await page.clock.install({ time: new Date(DEMO_TIME) });
  await page.addInitScript(() => {
    // headless Chromium closes pages on mailto: popups; the app only uses window.open for hand-offs
    window.open = () => null;
    // these tests were written around the demo's mail-app hand-off; the demo itself sends through Orbit
    (window as unknown as { __ORBIT_DEMO_HANDOFF__?: boolean }).__ORBIT_DEMO_HANDOFF__ = true;
    // the demo keeps Roles here; visitors to the live demo do not see it while it waits on the owner's account
    (window as unknown as { __ORBIT_DEMO_FEATURES__?: string[] }).__ORBIT_DEMO_FEATURES__ = [
      'roles',
      'comments',
    ];
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300));
  });
}

/** What a test that builds the demo itself is given on top of its own time limit. */
const REAL_LOAD_ALLOWANCE = 60_000;

/**
 * The demo account, open on the chat home.
 *
 * By default the demo is not built again: the copy saved by the first test that needed it is put into this page's
 * browser and the app opens on it, as it does after a reload (demoSnapshot.ts). The saved copy belongs to the pinned
 * Tuesday morning, so a test without the fake clock (`clock: false`) always builds its own. `fresh: true` asks for the
 * real load through the landing page's own hook for these tests (`pressDemo`): for a test about that load itself, or about anything the app
 * only does in the page that built the demo. `query` is added to the first address (`?fakeEngine=1`).
 */
export async function loadDemo(
  page: Page,
  opts: { clock?: boolean; timeout?: number; fresh?: boolean; query?: string } = {},
) {
  await prep(page, opts);
  await openDemo(page, { ...opts, fresh: opts.fresh || opts.clock === false });
}

/** Start the demo from the landing page. No visitor is offered it, so the page hands it to automation only. */
export async function pressDemo(page: Page) {
  await page.waitForFunction(() => '__orbitOpenDemo' in window && !!window.__orbitOpenDemo, undefined, {
    timeout: 60_000,
  });
  // not waited for: the page moves on to the app when it is ready
  await page.evaluate(() => {
    void (window as unknown as { __orbitOpenDemo: () => Promise<void> }).__orbitOpenDemo();
  });
}

/**
 * `loadDemo` for a spec that prepares the page its own way (its own init scripts, routes or request log): the demo,
 * open on the chat home, with no `prep`. Unless `fresh`, the page's clock must already be pinned to DEMO_TIME.
 */
export async function openDemo(page: Page, opts: { timeout?: number; fresh?: boolean; query?: string } = {}) {
  const greeting = page.getByTestId('greeting');
  if (opts.fresh || !savedDemoOn()) {
    // The real load takes most of a minute on a shared CI machine, which is most of what a test is given. The test
    // gets that minute on top of its own time, so a slow machine does not fail it before it has begun.
    const info = test.info();
    if (info.timeout) info.setTimeout(info.timeout + REAL_LOAD_ALLOWANCE);
    await page.goto(opts.query ?? '');
    const timeout = opts.timeout ?? 90_000;
    await pressDemo(page);
    await expect(greeting).toContainText(/^Hey /, { timeout });
    // the demo lands on the chat, its home
    // it is written to disk behind the page, and a test may go to another address at once
    await page.evaluate(() => (window as unknown as { __orbitDemoSaved?: Promise<void> }).__orbitDemoSaved);
  } else {
    await restoreDemo(page);
    await page.goto(opts.query ?? '');
    // the app opens on the demo, at the chat, its home
    await expect(greeting).toContainText(/^Hey /, { timeout: opts.timeout ?? 30_000 });
  }
  await expect(page).toHaveURL(/\/(orbit\/?)?(\?.*)?$/);
}

/** Drafts, where the day's cards live: the messages to send and the other cards that need the student. */
export async function openDrafts(page: Page) {
  await page.goto('inbox');
  await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
}

/** Add `n` synthetic contacts (Zipf-distributed companies, mostly weak ties) straight into IndexedDB. */
export async function injectPeople(page: Page, n: number) {
  await page.evaluate(async (count) => {
    const open = indexedDB.open('orbit');
    const idb: IDBDatabase = await new Promise((res, rej) => {
      open.onsuccess = () => res(open.result);
      open.onerror = () => rej(open.error);
    });
    const userId: string = await new Promise((res) => {
      const r = idb.transaction('users').objectStore('users').getAll();
      r.onsuccess = () => res((r.result as { id: string }[])[0]!.id);
    });
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const tx = idb.transaction('people', 'readwrite');
    const store = tx.objectStore('people');
    const companies = Math.max(5, Math.round(count / 3));
    for (let i = 0; i < count; i++) {
      const c = Math.floor(companies * rnd() ** 2.5);
      const u = rnd();
      const strength = u < 0.03 ? 0.6 + rnd() * 0.3 : u < 0.15 ? 0.3 + rnd() * 0.25 : rnd() * 0.25;
      // a real name has no digits (the map only shows people it can name): 0 → "Aa", 27 → "Bb", …
      const tag = `${String.fromCharCode(65 + (Math.floor(i / 26) % 26))}${String.fromCharCode(97 + (i % 26))}${i >= 676 ? String.fromCharCode(97 + Math.floor(i / 676)) : ''}`;
      store.put({
        id: `e2e-${i}`,
        userId,
        displayName: `Test ${tag}son`,
        firstName: 'Test',
        lastName: `${tag}son`,
        nameNormalized: `test ${tag.toLowerCase()}son`,
        emails: [],
        currentOrganizationRaw: c === 0 ? 'Google' : `Synthetic Company ${c}`,
        relationshipType: 'unknown',
        strength,
        interactionCount: 0,
        sources: ['manual'],
        isHuman: true,
        tags: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
    await new Promise((res) => {
      tx.oncomplete = res;
    });
    idb.close();
  }, n);
}

// ---------- the orbit map's test hooks ----------

export interface MapSnapshot {
  centre: [number, number];
  phase: string;
  phaseLog: string[];
  animating: boolean;
  rotation: number;
  zoom: number;
  pan: [number, number];
  focus: string;
  chip: string;
  path: string[];
  pathDrawn: number;
  pathOldDrawn: number;
  emphasized: string[];
  dimmed: number;
  nodes: number;
  fans: string[];
  webLinks: number;
  webDrawn: number;
  webLit: string[];
  hover?: string;
  spin: number;
  tags: string[];
  pending: string[];
  draws: number;
}

export type Dot = { x: number; y: number; r: number; alpha: number };

export const mapCanvas = (page: Page) => page.getByTestId('orbit-canvas');

/** Waits until nothing on the map is in transition (the slow drift and ambient ripples do not count). */
export async function mapSettled(page: Page, timeout = 15_000) {
  await expect(mapCanvas(page)).toHaveAttribute('data-animating', 'false', { timeout });
}

export function mapSnapshot(page: Page): Promise<MapSnapshot> {
  return page.evaluate(() =>
    (window as unknown as { __orbitMap: { snapshot(): MapSnapshot } }).__orbitMap.snapshot(),
  );
}

/** Dot positions in CSS px inside the canvas. */
export function mapDots(page: Page, ids?: string[]): Promise<Record<string, Dot>> {
  return page.evaluate(
    (ids) =>
      (
        window as unknown as { __orbitMap: { positions(ids?: string[]): Record<string, Dot> } }
      ).__orbitMap.positions(ids),
    ids,
  );
}

/** Dot positions on the page (canvas offset included), which is what the eye sees when the canvas moves. */
export function screenDots(page: Page, ids: string[]): Promise<Record<string, Dot>> {
  return page.evaluate((ids) => {
    const r = document.querySelector('[data-testid="orbit-canvas"]')!.getBoundingClientRect();
    const p = (
      window as unknown as { __orbitMap: { positions(ids?: string[]): Record<string, Dot> } }
    ).__orbitMap.positions(ids);
    for (const k in p) {
      p[k]!.x += r.left + window.scrollX;
      p[k]!.y += r.top + window.scrollY;
    }
    return p;
  }, ids);
}

/**
 * Waits for the browser's next real rendering step, where resize observers run (the page clock fakes
 * requestAnimationFrame and timers, not this): by then the map has been told about any layout change, as before a paint.
 */
export async function nextRender(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const ro = new ResizeObserver(() => {
          ro.disconnect();
          done();
        });
        ro.observe(document.body);
      }),
  );
}

/** Angle of a dot around the orbit's centre ("You"), in degrees: -90 is twelve o'clock. */
export function angleFromCentre(dot: Dot, centre: { x: number; y: number }): number {
  return (Math.atan2(dot.y - centre.y, dot.x - centre.x) * 180) / Math.PI;
}

/** The smallest difference between two angles in degrees. */
export function degreesApart(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

interface MapHooks {
  hitTest(x: number, y: number): string | undefined;
  slot(id: string): { angle: number; radius: number } | undefined;
  stageColor(id: string): string | undefined;
}

/** The person (or "+N" dot) a click at this point inside the canvas would open. */
export function mapHitTest(page: Page, x: number, y: number): Promise<string | undefined> {
  return page.evaluate(
    ([x, y]) => (window as unknown as { __orbitMap: MapHooks }).__orbitMap.hitTest(x!, y!),
    [x, y],
  );
}

/** A dot's own slot in the layout: angle before rotation (radians) and radius (layout units). */
export function mapSlot(page: Page, id: string): Promise<{ angle: number; radius: number } | undefined> {
  return page.evaluate((id) => (window as unknown as { __orbitMap: MapHooks }).__orbitMap.slot(id), id);
}

/** The colour a dot's stage ring shows now, as 'rgb(r,g,b)'. */
export function mapStageColor(page: Page, id: string): Promise<string | undefined> {
  return page.evaluate((id) => (window as unknown as { __orbitMap: MapHooks }).__orbitMap.stageColor(id), id);
}

/** Waits for the demo's first daily brief: it recomputes every strength, so people added before it would be reset. */
export async function briefWritten(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const db = (
            window as unknown as { __orbitDb: { briefs: { toArray(): Promise<{ kind: string }[]> } } }
          ).__orbitDb;
          return (await db.briefs.toArray()).some((b) => b.kind === 'daily');
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

/**
 * Short labels (a name, a title, a status line) cut off or spilling out of their card. Inside every element matching
 * `cards`, any element holding text of at most `maxChars` characters counts when its text is wider than its own box
 * (clipped, with or without an ellipsis) or reaches past the card's right edge. A long sentence shortened on purpose
 * (a subject line, a preview) is longer than that and is left alone. Gives "card: text" for each one found.
 */
export async function clippedLabels(page: Page, cards: string, maxChars = 40): Promise<string[]> {
  return page.evaluate(
    ({ cards, maxChars }) => {
      const found: string[] = [];
      for (const card of document.querySelectorAll<HTMLElement>(cards)) {
        const box = card.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        for (const el of card.querySelectorAll<HTMLElement>('*')) {
          const own = [...el.childNodes]
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent ?? '')
            .join('')
            .trim();
          if (!own) continue;
          const text = (el.textContent ?? '').trim();
          if (text.length > maxChars) continue;
          const r = el.getBoundingClientRect();
          if (!r.width) continue;
          // text kept for screen readers only (sr-only: a 1px box that clips by design) is not a label anyone sees
          if (r.width <= 1 && r.height <= 1) continue;
          if (el.scrollWidth > el.clientWidth + 1 || r.right > box.right + 1)
            found.push(`${card.dataset.testid ?? card.tagName}: ${text}`);
        }
      }
      return found;
    },
    { cards, maxChars },
  );
}

/** In the open Prep deck, step with the arrow keys to the card of this kind (the deck says its card in data-step). */
export async function prepDeckTo(page: Page, kind: string) {
  const deck = page.getByTestId('prep-deck');
  await expect(deck).toBeVisible();
  await expect(deck.getByTestId('prep-card-title')).toBeVisible();
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    for (let n = 0; n < 12; n++) {
      if ((await deck.getAttribute('data-step')) === kind) return deck;
      const before = await deck.getAttribute('data-step');
      await page.keyboard.press(key);
      await expect(deck)
        .not.toHaveAttribute('data-step', before ?? '', { timeout: 1_000 })
        .catch(() => undefined);
      if ((await deck.getAttribute('data-step')) === before) break;
    }
  }
  await expect(deck).toHaveAttribute('data-step', kind);
  return deck;
}

/** Settings → Profile, with the Edit profile sheet open on the form (the page itself shows the profile). */
export async function openProfileForm(page: Page) {
  await page.goto('settings/profile');
  await page.getByTestId('profile-edit').click();
  await expect(page.getByTestId('profile-sheet')).toBeVisible();
}

/** On the People list: only the people with no chat yet, closest first (picks for Send to many). */
export async function onlyNoChat(page: Page) {
  await page.getByTestId('list-filter-stage').click();
  await page.getByTestId('list-filter-option').filter({ hasText: 'No chat yet' }).click();
  await page.keyboard.press('Escape');
  await page.getByTestId('people-sort').click();
  await page.getByTestId('people-sort-close').click();
}
