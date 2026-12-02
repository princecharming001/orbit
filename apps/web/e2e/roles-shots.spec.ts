import { expect, type Locator, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The Roles list and the open role in the demo account, photographed at a desktop and a phone width (two device
 * pixels to one), for reading the layout, and checked at the narrow phone widths for anything cut off or scrolling
 * sideways. ROLES_SHOTS names the set ("after" by default); the files land in
 * test-results/roles-<set>-<list|pane|...>-<width>.png.
 */
const SET = process.env.ROLES_SHOTS ?? 'after';
/** Room for a slow machine: the demo and the first read of the roles can take minutes there. */
const SLOW = Number(process.env.ROLES_SHOTS_SLOW ?? 1);
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/roles-${SET}-${name}.png` });

async function findRoles(page: Page) {
  await page.getByTestId('profile-read').click();
  await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 * SLOW });
  await page.getByTestId('profile-find').click();
  await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 * SLOW });
  await expect(page.getByTestId('roles-reading')).toHaveCount(0, { timeout: 60_000 * SLOW });
  // who the student knows at each company is read just after the roles show
  await expect(page.getByTestId('role-path').first()).toBeVisible({ timeout: 30_000 * SLOW });
}

/** The demo's live LinkedIn, connected: its searches answer from the sample pool. */
async function connectLinkedIn(page: Page) {
  await page.evaluate(async () => {
    const db = (
      window as unknown as {
        __orbitDb: {
          users: { toArray(): Promise<{ id: string }[]> };
          integrations: { put(row: unknown): Promise<unknown> };
        };
      }
    ).__orbitDb;
    const user = (await db.users.toArray())[0]!;
    await db.integrations.put({
      id: 'e2e-li',
      userId: user.id,
      provider: 'linkedin_live',
      externalAccountId: 'acc_e2e',
      status: 'active',
      scopes: [],
      syncState: {},
      lastSyncedAt: new Date().toISOString(),
      connectedAt: new Date().toISOString(),
    });
  });
}

/** A role where the student knows someone: its way in has people in it. */
const warmRow = (page: Page) =>
  page
    .getByTestId('role-row')
    .filter({ has: page.getByTestId('role-path') })
    .first();

/** A role at a company where the student has no way in, and LinkedIn's sample pool has people. */
const coldRow = (page: Page) =>
  page
    .getByTestId('role-row')
    .filter({ hasNot: page.getByTestId('role-path') })
    .filter({ has: page.getByTestId('role-company').getByText(/^(Datadog|Plaid|Vercel|Linear|Ramp|Figma)$/) })
    .first();

/** Every one of these sits wholly inside the box it is drawn in: nothing runs off the edge or under a neighbour. */
async function expectInside(inner: Locator, outer: Locator) {
  const box = (await outer.boundingBox())!;
  for (const el of await inner.all()) {
    if (!(await el.isVisible())) continue;
    const b = (await el.boundingBox())!;
    expect(b.x, 'left edge').toBeGreaterThanOrEqual(box.x - 0.5);
    expect(b.x + b.width, 'right edge').toBeLessThanOrEqual(box.x + box.width + 0.5);
  }
}

/** The open role scrolled to its end: the last sections, clear of the sheet's Apply bar. */
const scrollToEnd = (panel: Locator) =>
  panel.evaluate((el) => {
    let box = el.parentElement;
    while (box && getComputedStyle(box).overflowY !== 'auto') box = box.parentElement;
    box?.scrollTo(0, box.scrollHeight);
  });

const sections = (panel: Locator) =>
  panel.locator('section').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));

for (const width of [1280, 390]) {
  test.describe(`Roles at ${width}px`, () => {
    test.use({ viewport: { width, height: width > 800 ? 900 : 844 }, deviceScaleFactor: 2 });

    test(`the demo student: the list and the open role at ${width}px`, async ({ page }) => {
      test.setTimeout(300_000 * SLOW);
      // the demo loads at a laptop's width, then the window takes the width photographed
      await page.setViewportSize({ width: 1280, height: 900 });
      await loadDemo(page, { timeout: 90_000 * SLOW });
      await page.setViewportSize({ width, height: width > 800 ? 900 : 844 });
      await connectLinkedIn(page);
      await page.goto('roles');
      await findRoles(page);
      await page.waitForTimeout(800);
      await shot(page, `list-${width}`);
      const close = async () => {
        if (width < 800) await page.getByTestId('role-drawer-close').click();
      };

      // a role with a way in: the people first, each with one action
      await warmRow(page).getByTestId('role-title').click();
      const panel = page.getByTestId('role-panel');
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId('role-panel-known').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(800);
      await shot(page, `pane-${width}`);
      // the header is the title, the company, where it is and what it pays, and Apply alone (plan 48)
      await expect(panel.getByTestId('role-panel-title')).toBeVisible();
      await expect(panel.getByTestId('role-panel-company')).toBeVisible();
      await expect(panel.getByTestId('role-panel-facts')).toBeVisible();
      await expect(panel.getByTestId('role-apply-where')).toHaveCount(0);
      // the sections, in the order a student decides in
      const order = await sections(panel);
      expect(order.slice(0, 2)).toEqual(['Your way in', 'Why this score']);
      expect(order.indexOf("What you'd do")).toBeGreaterThan(order.indexOf('Why this score'));
      await expect(panel.getByTestId('role-ask-referral').first()).toHaveText(/^Ask \S+ to refer you$/);
      // the parts of the score are behind one click
      await expect(panel.getByTestId('role-panel-part')).toHaveCount(0);
      await panel.getByTestId('role-breakdown-toggle').click();
      await expect(panel.getByTestId('role-panel-part').first()).toBeVisible();
      await panel.getByTestId('role-panel-fit').scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot(page, `pane-${width}-why`);
      await panel.getByTestId('role-breakdown-toggle').click();
      // the header (or, on a phone, Apply at the foot) stays while the rest scrolls
      await expect(panel.getByTestId('role-panel-open-posting')).toBeInViewport();
      if (width > 800) await expect(panel.getByTestId('role-panel-title')).toBeInViewport();
      expect(await panel.innerText()).not.toMatch(/[—–!]/);
      await close();

      // a role with no way in: Orbit finds people there by itself, in the pane
      await coldRow(page).getByTestId('role-title').click();
      await expect(panel.getByTestId('role-panel-found').first()).toBeVisible({ timeout: 30_000 });
      await expect(panel.getByTestId('role-find-again')).toHaveText('Search again');
      await expect(panel.getByTestId('role-way-in')).toHaveCount(0);
      await page.waitForTimeout(600);
      await shot(page, `pane-${width}-found`);
      // one action opens the draft inline, under the person
      const write = panel.getByTestId('role-find-write').first();
      if (await write.count()) {
        await write.click();
        await expect(panel.getByTestId('role-way-draft').first()).toBeVisible({ timeout: 20_000 });
        await panel.getByTestId('role-way-draft').first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
        await shot(page, `pane-${width}-draft`);
      }
      await expect(page).toHaveURL(/\/roles/);
      await close();

      // Apply, then the same place asks, then After applying holds the status and a note, last
      await warmRow(page).getByTestId('role-title').click();
      await expect(panel.getByTestId('role-panel-known').first()).toBeVisible({ timeout: 20_000 });
      await panel.getByTestId('role-panel-open-posting').click();
      await expect(panel.getByTestId('role-applied-ask')).toBeVisible();
      await panel.getByTestId('role-applied-yes').click();
      await expect(panel.getByTestId('role-applied-when')).toHaveText(/^Applied [A-Z][a-z]{2} \d{1,2}$/);
      expect((await sections(panel)).at(-1)).toBe('After applying');
      await panel.getByTestId('role-applied-note').fill('Maya passed my resume to the recruiter');
      await panel.getByTestId('role-applied-note').blur();
      await scrollToEnd(panel);
      await page.waitForTimeout(300);
      await shot(page, `pane-${width}-applied`);
      expect(await panel.innerText()).not.toMatch(/[—–!]/);
      await close();
      // the card says so
      await expect(page.getByTestId('role-status').first()).toHaveText('Applied');
      expect(await page.getByTestId('roles-list').innerText()).not.toMatch(/[—–!?]/);

      // a role where a dealbreaker applies to this student
      await page.getByTestId('roles-min-fit').selectOption('0');
      await page.getByTestId('roles-search').fill('Palantir');
      await page.getByTestId('role-row').first().getByTestId('role-title').click();
      await expect(panel.getByTestId('role-panel-dealbreaker')).toHaveText(
        'Asks for US citizenship. Do you hold it?',
      );
      await scrollToEnd(panel);
      await page.waitForTimeout(300);
      await shot(page, `pane-${width}-dealbreaker`);
    });
  });
}

test.describe('Roles on a narrow phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test('nothing is cut off and nothing scrolls sideways at 390, 370, 350 and 330px', async ({ page }) => {
    test.setTimeout(300_000 * SLOW);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loadDemo(page, { timeout: 90_000 * SLOW });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('roles');
    await findRoles(page);
    for (const width of [390, 370, 350, 330]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(400);
      // the page does not scroll sideways, and each card keeps its lines inside it
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      for (const row of (await page.getByTestId('role-row').all()).slice(0, 6)) {
        for (const id of ['role-title', 'role-company', 'role-fit', 'role-path', 'role-facts', 'role-time'])
          await expectInside(row.getByTestId(id), row);
      }
      if (width !== 390) await shot(page, `list-${width}`);
      await warmRow(page).getByTestId('role-title').click();
      const sheet = page.getByTestId('role-drawer');
      await expect(sheet.getByTestId('role-panel-known').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(400);
      expect((await sheet.boundingBox())!.width).toBe(width);
      // a clear way back at the top, Apply across the foot, and the people's buttons inside the sheet
      await expect(sheet.getByTestId('role-drawer-close')).toHaveText('Roles');
      await expect(sheet.getByTestId('role-panel-open-posting')).toBeInViewport();
      await expectInside(sheet.getByRole('button'), sheet);
      await expectInside(sheet.getByTestId('role-panel-title'), sheet);
      expect(
        await sheet.evaluate((el) =>
          [...el.querySelectorAll('*')].every((e) => e.scrollWidth <= el.clientWidth),
        ),
      ).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width !== 390) await shot(page, `pane-${width}`);
      await sheet.getByTestId('role-drawer-close').click();
      await expect(sheet).toHaveCount(0);
    }
  });
});
