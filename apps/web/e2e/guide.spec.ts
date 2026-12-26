import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * Orbi showing someone round, and with them in setup. What matters is that it moves: every frame is written down, so a
 * jump, a stutter that skips ground, or a picture that is simply somewhere else is a failure here.
 */
type Seen = { t: number; x: number; y: number; turn: number };

async function open(page: Page, mascot: boolean) {
  await page.addInitScript((on) => {
    Object.defineProperty(window, '__ORBIT_DEMO_FEATURES__', {
      get: () => (on ? ['mascot'] : []),
      set: () => undefined,
    });
  }, mascot);
  await loadDemo(page);
}
async function startTour(page: Page, mascot: boolean) {
  if (mascot) {
    await page.getByTestId('mascot-button').click();
    await page.getByTestId('mascot-input').fill('take the tour');
    await page.getByTestId('mascot-match').first().click();
  } else {
    await page.getByTestId('account-row').click();
    await page.getByTestId('take-tour').click();
  }
  await expect(page.getByTestId('tour-card')).toHaveAttribute('data-step', 'welcome');
}
/** Writes down where Orbi is at every frame, until `stop`. */
const watch = (page: Page, id: string) =>
  page.evaluate((id) => {
    const w = window as unknown as { seen: Seen[]; watching: boolean };
    type Seen = { t: number; x: number; y: number; turn: number };
    w.seen = [];
    w.watching = true;
    const look = () => {
      if (!w.watching) return;
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (el) {
        const m = new DOMMatrix(getComputedStyle(el).transform);
        // the time this frame is drawn for: after a busy moment that is not the time it is now
        w.seen.push({
          t: Number(document.timeline.currentTime),
          x: m.e,
          y: m.f,
          turn: (Math.atan2(m.b, m.a) * 180) / Math.PI,
        });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, id);
const stop = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { seen: Seen[]; watching: boolean };
    type Seen = { t: number; x: number; y: number; turn: number };
    w.watching = false;
    return w.seen;
  });
/** No two frames are further apart than something flying could go in the time between them. */
function moves(seen: Seen[], least = 60) {
  let way = 0;
  let steps = 0;
  for (let i = 1; i < seen.length; i++) {
    const a = seen[i - 1]!;
    const b = seen[i]!;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    way += d;
    if (d > 0.5) steps++;
    expect(d, `frame ${i} of ${seen.length}, ${Math.round(b.t - a.t)}ms`).toBeLessThan(
      12 + (Math.max(16, b.t - a.t) / 1000) * 5200,
    );
  }
  expect(way).toBeGreaterThan(least);
  expect(steps).toBeGreaterThan(12);
  return way;
}
/** Waits until it is where it was going: a busy machine takes its time to open a page. */
async function settled(page: Page) {
  await page.waitForTimeout(500);
  await page.evaluate(async () => {
    const at = () => {
      const m = new DOMMatrix(
        getComputedStyle(document.querySelector('[data-testid="tour-orbi"]')!).transform,
      );
      return [m.e, m.f];
    };
    const began = performance.now();
    let was = at();
    let same = 0;
    while (same < 4 && performance.now() - began < 6000) {
      await new Promise((r) => setTimeout(r, 90));
      const now = at();
      same = Math.hypot(now[0]! - was[0]!, now[1]! - was[1]!) < 0.6 ? same + 1 : 0;
      was = now;
    }
  });
}
const box = async (page: Page, id: string) => (await page.getByTestId(id).boundingBox())!;
type Box = { x: number; y: number; width: number; height: number };
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

for (const [w, h, mascot] of [
  [1280, 800, true],
  [1280, 800, false],
  [390, 844, true],
] as const)
  test(`Orbi flies to every stop at ${w}x${h}${mascot ? '' : ', for a student it does not stay with'}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: w, height: h });
    await open(page, mascot);
    // a phone has no account row: the mascot's own box starts it there
    await startTour(page, mascot);
    // there is one of it
    if (mascot) await expect(page.getByTestId('mascot-button')).toBeHidden();
    await page.waitForTimeout(1500);
    const name = `${w}${mascot ? '' : '-plain'}`;
    await page.screenshot({ path: `test-results/guide-${name}-welcome.png` });
    await watch(page, 'tour-orbi');
    await page.getByTestId('tour-start').click();
    const beside: string[] = [];
    for (let i = 0; i < 20; i++) {
      await settled(page);
      const id = (await page.getByTestId('tour-card').getAttribute('data-step'))!;
      const card = await box(page, 'tour-card');
      const orbi = await box(page, 'tour-orbi');
      // all of its words are on the screen, and it does not stand on them
      expect(card.x, id).toBeGreaterThanOrEqual(0);
      expect(card.y, id).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width, id).toBeLessThanOrEqual(w + 1);
      expect(card.y + card.height, id).toBeLessThanOrEqual(h + 1);
      await page.screenshot({ path: `test-results/guide-${name}-${id}.png` });
      if (id === 'process') break;
      if (await page.getByTestId('tour-spot').count()) {
        expect(overlap(card, orbi), id).toBeLessThan(orbi.width * orbi.height * 0.2);
        const lit = await box(page, 'tour-spot');
        // next to it, or inside something too big to stand beside
        const dx = Math.max(lit.x - (orbi.x + orbi.width), orbi.x - (lit.x + lit.width), 0);
        const dy = Math.max(lit.y - (orbi.y + orbi.height), orbi.y - (lit.y + lit.height), 0);
        expect(Math.hypot(dx, dy), id).toBeLessThan(30);
        if (lit.width * lit.height < w * h * 0.25) expect(overlap(card, lit), id).toBeLessThan(60);
        beside.push(id);
      }
      await page.getByTestId('tour-next').click();
    }
    const seen = await stop(page);
    moves(seen, 1500);
    // it leans as it goes
    expect(Math.max(...seen.map((s) => Math.abs(s.turn)))).toBeGreaterThan(5);
    expect(beside.length).toBeGreaterThan(w > 700 ? 10 : 5);
    await page.getByTestId('tour-next').click();
    await expect(page.getByTestId('tour')).toHaveCount(0, { timeout: 5000 });
    if (mascot) await expect(page.getByTestId('mascot-button')).toBeVisible();
  });

test('sent on before it has arrived, it turns in the air', async ({ page }) => {
  await open(page, true);
  await startTour(page, true);
  await page.waitForTimeout(900);
  await watch(page, 'tour-orbi');
  await page.getByTestId('tour-start').click();
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(260);
    await page.keyboard.press(i === 3 ? 'ArrowLeft' : 'ArrowRight');
  }
  await page.waitForTimeout(1500);
  moves(await stop(page), 300);
  // put away part way: it flies home from where it is, and the one asleep is in the same place
  await watch(page, 'tour-orbi');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tour')).toHaveCount(0, { timeout: 5000 });
  const end = (await stop(page)).at(-1)!;
  const home = await page.getByTestId('mascot-button').evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return { x: m.e, y: m.f };
  });
  expect(Math.hypot(end.x - home.x, end.y - home.y)).toBeLessThan(6);
});

test('with less motion asked for, it is simply beside each thing', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, true);
  await startTour(page, true);
  await page.getByTestId('tour-start').click();
  await expect(page.getByTestId('tour-spot')).toBeVisible();
  await page.waitForTimeout(300);
  const at = await box(page, 'tour-orbi');
  await page.waitForTimeout(400);
  expect(await box(page, 'tour-orbi')).toEqual(at);
});

for (const [w, h] of [
  [1280, 800],
  [390, 844],
] as const)
  test(`Orbi goes through setup with a new student at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const free = async () => {
      // never over a field, a button or the words of the title
      const orbi = await box(page, 'setup-orbi-body');
      for (const el of await page.locator('main :is(input,button,p,h1 span span)').all()) {
        const b = await el.boundingBox();
        if (b) expect(overlap(orbi, b)).toBeLessThan(40);
      }
    };
    await page.goto('');
    await page
      .getByRole('button', { name: /^get started/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/onboarding\/0$/);
    await watch(page, 'setup-orbi-body');
    await page.waitForTimeout(2300);
    await page.screenshot({ path: `test-results/setup-${w}-0.png` });
    await free();
    await page.getByTestId('ob-age-terms').check();
    await page
      .getByTestId('ob-welcome')
      .getByRole('button', { name: /get started/i })
      .click();
    await expect(page).toHaveURL(/\/onboarding\/1$/);
    await page.waitForTimeout(2600);
    await page.screenshot({ path: `test-results/setup-${w}-1.png` });
    await free();
    await page.getByTestId('ob-name').fill('Sam Okafor');
    await page.getByTestId('ob-email').fill('sam@umich.edu');
    await page.waitForTimeout(1500);
    await free();
    await page.screenshot({ path: `test-results/setup-${w}-1b.png` });
    await page.getByTestId('ob-school').fill('University of Michigan');
    await page.getByTestId('ob-school').press('Escape');
    await page.getByTestId('ob-year').selectOption({ index: 4 });
    await page.getByRole('button', { name: /^continue$/i }).click();
    await expect(page).toHaveURL(/\/onboarding\/2$/);
    await page.waitForTimeout(2600);
    await free();
    await page.screenshot({ path: `test-results/setup-${w}-2.png` });
    // it did get about: how far depends on how much room the screen has
    moves(await stop(page), Math.min(500, w * 0.8));
  });
