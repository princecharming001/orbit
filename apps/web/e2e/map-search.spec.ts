import { expect, type Page, test } from '@playwright/test';
import { loadDemo, mapCanvas, mapSettled, mapSnapshot } from './helpers';

/**
 * What the Map's search box takes and answers (audit MP-04, 05, 11, 12, 19, 21): a company no one is known at, a role or
 * alumni at a company, a misspelled name, a first name shared by several people. And the first-visit legend.
 */

async function openMap(page: Page) {
  await page.goto('map');
  await expect(mapCanvas(page)).toBeVisible();
  await mapSettled(page);
}

async function search(page: Page, q: string) {
  await page.getByTestId('reach-input').fill(q);
  await page.getByTestId('reach-input').press('Enter');
}

const noMatch = (page: Page) => page.getByTestId('map-no-match');

test.describe('Map search', () => {
  test('a company no one is known at is one message with what to do about it', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Airbnb');
    const card = noMatch(page);
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('You do not know anyone at Airbnb yet');
    // one message: no toast and no second line under the chips saying the same
    await expect(page.getByTestId('toasts')).not.toContainText(/no one/i);
    await expect(page.getByTestId('map-legend-line')).not.toContainText(/no one|do not know/i);
    await expect(card.getByTestId('map-no-match-target')).toContainText('Add to targets');
    await expect(card.getByTestId('map-no-match-alumni')).toHaveAttribute(
      'href',
      /discover\?q=Airbnb%20alumni$/,
    );
    await expect(card.getByTestId('map-no-match-roles')).toHaveAttribute('href', /roles\?q=Airbnb$/);
    await expect(card).not.toContainText(/[—–!]/);
    // adding it to the targets says so on the same button
    await card.getByTestId('map-no-match-target').click();
    await expect(card.getByTestId('map-no-match-target')).toContainText('On your targets');
  });

  test('See roles at the company is not offered where Roles is off', async ({ page }) => {
    await loadDemo(page);
    // Roles is read when the page opens: turn it off, then open the Map from the side bar
    await page.evaluate(() => {
      (window as unknown as { __ORBIT_DEMO_FEATURES__?: string[] }).__ORBIT_DEMO_FEATURES__ = [];
    });
    await page.getByRole('link', { name: 'Map', exact: true }).first().click();
    await expect(mapCanvas(page)).toBeVisible();
    await mapSettled(page);
    await search(page, 'Airbnb');
    await expect(noMatch(page)).toContainText('You do not know anyone at Airbnb yet');
    await expect(page.getByTestId('map-no-match-roles')).toHaveCount(0);
    await expect(page.getByTestId('map-no-match-alumni')).toBeVisible();
  });

  test('a role at a company lists the people in the panel, lights them on the orbit, and each opens in Reach', async ({
    page,
  }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'software engineer at Stripe');
    const found = page.getByTestId('map-ask-found');
    await expect(found).toBeVisible();
    const rows = found.getByTestId('map-lens-row');
    await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(3);
    await expect(found).toContainText('Read as');
    await expect(noMatch(page)).toHaveCount(0);
    // the same people are lit on the map, and everyone else is dimmed
    await mapSettled(page);
    const snap = await mapSnapshot(page);
    expect(snap.nodes - snap.dimmed).toBe(await rows.count());
    // each opens their routes in Reach
    const name = (await rows.first().locator('span.font-medium').first().textContent())!.trim();
    await rows.first().click();
    await expect(page).toHaveURL(/reach=/);
    await expect(page.getByTestId('reach-path').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('map-panel')).toContainText(name);
    // Back returns to the list, the way it was
    await page.goBack();
    await expect(page.getByTestId('map-ask-found')).toBeVisible();
    await expect(page.getByTestId('reach-path')).toHaveCount(0);
  });

  test('alumni at a company: "Cornell alumni at Figma" lists the Cornell people there', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Cornell alumni at Figma');
    const found = page.getByTestId('map-ask-found');
    await expect(found).toBeVisible();
    await expect.poll(() => found.getByTestId('map-lens-row').count()).toBeGreaterThanOrEqual(1);
    await expect(noMatch(page)).toHaveCount(0);
  });

  test('a role word alone lists the people with it', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'recruiter');
    const found = page.getByTestId('map-ask-found');
    await expect(found).toBeVisible();
    await expect.poll(() => found.getByTestId('map-lens-row').count()).toBeGreaterThanOrEqual(1);
  });

  test('a role that no one has says so in the panel, in the words it was read as', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'lawyer at Stripe');
    await expect(noMatch(page)).toContainText('No lawyers at Stripe in your people yet');
    await expect(page.getByTestId('reach-form')).toHaveClass(/shake-x/);
  });

  test('a description of people is read as one, not as a name or a company', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'math majors at berkeley');
    // the demo has no Berkeley math major on file: the card says so in the words it read, not "No one you know matches"
    await expect(noMatch(page)).toContainText('No Berkeley math majors in your people yet');
    await expect(noMatch(page)).not.toContainText('No one you know matches');
    await expect(noMatch(page)).not.toContainText(/do not know anyone at/i);
    // the Berkeley people whose major is not on file may still be math majors: one tap lists them
    await expect(page.getByTestId('map-no-match-unsure')).toContainText(
      'went to Berkeley, but their major is not on file',
    );
    await page.getByTestId('map-no-match-show-unsure').click();
    await expect
      .poll(() => page.getByTestId('map-ask-unsure-list').getByTestId('map-lens-row').count())
      .toBeGreaterThan(0);
  });

  test('a word that names no role narrows to no one, not to everyone at the company', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'astronaut at Stripe');
    await expect(noMatch(page)).toContainText('No one you know matches');
    await expect(page.getByTestId('map-ask-found')).toHaveCount(0);
  });

  test('a misspelled name asks "Did you mean", and picking it opens the person', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Maya Chn');
    const ask = page.getByTestId('map-did-you-mean');
    await expect(ask).toContainText('Did you mean Maya Chen?');
    await page.getByTestId('map-guess').click();
    await expect(page).toHaveURL(/reach=/);
    await expect(page.getByTestId('reach-input')).toHaveValue('Maya Chen');
    await expect(page.getByTestId('reach-path').first()).toBeVisible({ timeout: 15_000 });
    await expect(noMatch(page)).toHaveCount(0);
  });

  test('a first name shared by several people is a pick list on Enter, even with the pointer over a row', async ({
    page,
  }) => {
    await loadDemo(page);
    await openMap(page);
    const input = page.getByTestId('reach-input');
    await input.fill('Priya');
    const rows = page.getByTestId('map-suggestion');
    await expect(rows.nth(1)).toBeVisible();
    // the mouse is resting on the second Priya
    await rows.nth(1).hover();
    await input.press('Enter');
    await expect(page.getByTestId('reach-choice').first()).toBeVisible();
    expect(await page.getByTestId('reach-choice').count()).toBeGreaterThan(1);
    await expect(page.getByTestId('reach-path')).toHaveCount(0);
    // the box says what is being picked from
    await expect(input).toHaveValue(/Priya/);
  });

  test('a name that is not in the network says so, once, and what the box takes', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Qzxv Plmk');
    await expect(noMatch(page)).toHaveCount(1);
    await expect(noMatch(page)).toContainText('in your network yet');
    await expect(noMatch(page)).toContainText('engineer at Stripe');
    await expect(page.getByTestId('toasts')).not.toContainText(/no one/i);
  });

  test('a name one letter off is a guess at someone, not a dead end', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Zra Fischer');
    await expect(page.getByTestId('map-did-you-mean')).toContainText('Did you mean Zara Fischer?');
  });

  test('the box says what it takes', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    await expect(page.getByTestId('reach-input')).toHaveAttribute('placeholder', /company or role/i);
  });
});

test.describe('Map header', () => {
  test('the legend is open on the first visit and stays gone once closed', async ({ page }) => {
    await loadDemo(page);
    await openMap(page);
    const legend = page.getByTestId('map-legend');
    await expect(legend).toBeVisible();
    await expect(legend).toContainText('Closer to the middle is a closer tie');
    await page.getByTestId('map-legend-close').click();
    await expect(legend).toHaveCount(0);
    // a second visit: it stays folded, and the header has no "?" to bring it back
    await page.reload();
    await expect(mapCanvas(page)).toBeVisible();
    await expect(page.getByTestId('map-legend')).toHaveCount(0);
    await expect(page.getByTestId('map-help')).toHaveCount(0);
  });

  test('the Close ties and All connections choice is two pills, with what each does read out and not drawn', async ({
    page,
  }) => {
    await loadDemo(page);
    await openMap(page);
    await search(page, 'Felix Garcia');
    await expect(page.getByTestId('reach-path').first()).toBeVisible({ timeout: 15_000 });
    const note = page.getByTestId('map-pool-note');
    await expect(note).toContainText('Routes start with people you have talked with');
    await page.getByTestId('map-pool-all').click();
    await expect(note).toContainText('Routes may start with anyone you are connected to');
    // no line of its own under the pills: one pixel, for a screen reader
    expect((await note.boundingBox())!.height).toBeLessThanOrEqual(1);
    await expect(page.getByTestId('map-pool-all')).toHaveAttribute('title', /anyone you are connected to/);
    // beside the panel, which route is lit is read out too: the route cards already show it
    const line = page.getByTestId('map-legend-line');
    if (/^Route \d+ of \d+ to /.test((await line.textContent()) ?? ''))
      expect((await line.boundingBox())!.height).toBeLessThanOrEqual(1);
  });

  test('Target companies counts companies, and the people count is never 0 before it is read', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('map');
    // from the first frame, the people count is a placeholder or the real number, never "0 people"
    const count = page.getByTestId('map-people-count');
    await expect(count).not.toHaveText(/^0 people$/);
    await expect(mapCanvas(page)).toBeVisible();
    await mapSettled(page);
    await expect(count).toHaveText(/^\d+ people$/);
    const companies = await page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: { targetCompanies: { count(): Promise<number> } } })
        .__orbitDb;
      return db.targetCompanies.count();
    });
    expect(companies).toBeGreaterThan(0);
    await expect(page.getByTestId('map-count-targets')).toHaveText(String(companies));
  });
});
