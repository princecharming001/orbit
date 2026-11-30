import { expect, type Locator, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The Roles list and the open role in the demo account, photographed at a desktop and a phone width (two device
 * pixels to one), for reading the layout, and checked at the narrow phone widths for anything cut off. ROLES_SHOTS
 * names the set ("before", "after"); the files land in test-results/roles-<set>-<list|pane>-<width>.png.
 */
const SET = process.env.ROLES_SHOTS ?? 'after';
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/roles-${SET}-${name}.png` });

async function findRoles(page: Page) {
  await page.getByTestId('profile-read').click();
  await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('profile-find').click();
  await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('roles-reading')).toHaveCount(0, { timeout: 60_000 });
  // who the student knows at each company is read just after the roles show
  await expect(page.getByTestId('role-path').first()).toBeVisible({ timeout: 30_000 });
}

/** A role where the student knows someone: its way in has people in it. */
const warmRow = (page: Page) =>
  page
    .getByTestId('role-row')
    .filter({ has: page.getByTestId('role-path') })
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

for (const width of [1280, 390]) {
  test.describe(`Roles at ${width}px`, () => {
    test.use({ viewport: { width, height: width > 800 ? 900 : 844 }, deviceScaleFactor: 2 });

    test(`the demo student: the list and the open role at ${width}px`, async ({ page }) => {
      test.setTimeout(240_000);
      await loadDemo(page);
      await page.goto('roles');
      await findRoles(page);
      await page.waitForTimeout(800);
      await shot(page, `list-${width}`);
      await warmRow(page).getByTestId('role-title').click();
      const panel = page.getByTestId('role-panel');
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId('role-panel-known').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(800);
      await shot(page, `pane-${width}`);
      if (SET === 'before') return;

      // the header is one place: the title, the company with the place and pay, and Apply with where it goes
      await expect(panel.getByTestId('role-panel-title')).toBeVisible();
      await expect(panel.getByTestId('role-apply-where')).toHaveText(/^Applies on /);
      // the sections, in the order a student decides in
      const order = await panel.locator('section').evaluateAll((els) => els.map((e) => e.ariaLabel));
      expect(order.slice(0, 2)).toEqual(['Your way in', 'Why this score']);
      expect(order.indexOf("What you'd do")).toBeGreaterThan(order.indexOf('Why this score'));
      // the parts of the score are behind one click
      await expect(panel.getByTestId('role-panel-part')).toHaveCount(0);
      await panel.getByTestId('role-breakdown-toggle').click();
      await expect(panel.getByTestId('role-panel-part').first()).toBeVisible();
      await panel.getByTestId('role-panel-work').scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot(page, `pane-${width}-more`);
      // the header (or, on a phone, Apply at the foot) stays while the rest scrolls
      await expect(panel.getByTestId('role-panel-open-posting')).toBeInViewport();
      if (width > 800) await expect(panel.getByTestId('role-panel-title')).toBeInViewport();

      // Apply, then the same row asks, then holds when they applied and a note
      await panel.getByTestId('role-panel-open-posting').click();
      await expect(panel.getByTestId('role-applied-ask')).toBeVisible();
      await shot(page, `pane-${width}-ask`);
      await panel.getByTestId('role-applied-yes').click();
      await expect(panel.getByTestId('role-applied-when')).toHaveText(/^Applied [A-Z][a-z]{2} \d{1,2}$/);
      await panel.getByTestId('role-applied-note').fill('Maya passed my resume to the recruiter');
      await panel.getByTestId('role-applied-note').blur();
      await page.waitForTimeout(300);
      await shot(page, `pane-${width}-applied`);
      expect(await panel.innerText()).not.toMatch(/[—–!]/);
      // the card says so, and nothing else changed about it
      if (width < 800) await page.getByTestId('role-drawer-close').click();
      await expect(page.getByTestId('role-status').first()).toHaveText('Applied');
      expect(await page.getByTestId('roles-list').innerText()).not.toMatch(/[—–!]/);

      // a role where a dealbreaker applies to this student: it is the last thing in the pane, one line
      await page.getByTestId('roles-min-fit').selectOption('0');
      await page.getByTestId('roles-search').fill('Palantir');
      await page.getByTestId('role-row').first().getByTestId('role-title').click();
      await expect(panel.getByTestId('role-panel-dealbreaker')).toHaveText(
        'Asks for US citizenship. Do you hold it?',
      );
      await panel.getByTestId('role-panel-dealbreakers').scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot(page, `pane-${width}-dealbreaker`);
      if (width < 800) await page.getByTestId('role-drawer-close').click();
      // nothing saved yet: the empty list says what to do
      await page.getByTestId('roles-search').fill('');
      await page.getByRole('tab', { name: /^Saved/ }).click();
      await expect(page.getByTestId('roles-saved-empty')).toBeVisible();
      await shot(page, `empty-${width}`);
    });
  });
}

test.describe('Roles on a narrow phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test('nothing is cut off in the list or the open role at 390, 370, 350 and 330px', async ({ page }) => {
    test.skip(SET === 'before', 'the layout before the redesign is only photographed');
    test.setTimeout(240_000);
    await loadDemo(page);
    await page.goto('roles');
    await findRoles(page);
    for (const width of [390, 370, 350, 330]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(400);
      // the page does not scroll sideways, and each card keeps its last line (the way in, the time) inside it
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      for (const row of (await page.getByTestId('role-row').all()).slice(0, 6)) {
        await expectInside(row.getByTestId('role-time'), row);
        await expectInside(row.getByTestId('role-path'), row);
        await expectInside(row.getByTestId('role-fit'), row);
        // the way in and the time never share a line they do not both fit on
        const box = async (id: string) =>
          (await row.getByTestId(id).count()) ? await row.getByTestId(id).boundingBox() : null;
        const [way, time] = [await box('role-path'), await box('role-time')];
        if (way && time && Math.abs(way.y - time.y) < 10)
          expect(way.x + way.width).toBeLessThanOrEqual(time.x);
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
      if (width !== 390) await shot(page, `pane-${width}`);
      await sheet.getByTestId('role-drawer-close').click();
      await expect(sheet).toHaveCount(0);
    }
  });
});
