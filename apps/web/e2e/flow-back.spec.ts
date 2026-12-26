import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * Going back puts the student where they were: the same scroll, filter and search, whether they use the page's own
 * "Back to …" link or the browser's Back; tabs and the Prep deck do not pile up in history; the board keeps how far
 * along the stages it was; and picks made on the list survive a slip and a trip to another page.
 */

const main = (page: Page) => page.locator('main');
const scrollTop = (page: Page) => main(page).evaluate((m) => Math.round(m.scrollTop));

/** The page has stopped filling in: its height has held for half a second (cards and drafts arrive one by one). */
async function settled(page: Page) {
  let last = -1;
  let since = Date.now();
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    const h = await main(page).evaluate((m) => m.scrollHeight);
    if (h !== last) {
      last = h;
      since = Date.now();
    } else if (Date.now() - since >= 500) return;
    await page.waitForTimeout(100);
  }
}

async function scrollMainTo(page: Page, y: number) {
  // a page still growing would move under the click that follows, and the place left would not be the place set
  await settled(page);
  await main(page).evaluate((m, y) => m.scrollTo(0, y), y);
  await expect.poll(() => scrollTop(page)).toBe(y);
  // the shell keeps the place as the student scrolls
  await page.waitForTimeout(150);
}

/** The number of cards with this test id has not changed for 1.5 seconds. */
async function cardsHeld(page: Page, testId: string) {
  let last = -1;
  let since = Date.now();
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    const n = await page.getByTestId(testId).count();
    if (n !== last) {
      last = n;
      since = Date.now();
    } else if (Date.now() - since >= 1500) return;
    await page.waitForTimeout(150);
  }
}

/**
 * Click the first person link that is on screen right now (the list is long: the first rows are scrolled away). Answers
 * with the scroll at the moment of the click, the place Back has to return to: a card that fills in late above the
 * screen moves the number, while the browser keeps what the student is reading where it is.
 */
async function openVisiblePerson(page: Page, selector: string): Promise<number> {
  const links = page.locator(selector);
  const n = await links.count();
  for (let i = 0; i < n; i++) {
    const box = await links.nth(i).boundingBox();
    if (box && box.y > 160 && box.y < 660) {
      await main(page).evaluate((m) => {
        const left = () => {
          m.dataset.left = String(Math.round(m.scrollTop));
        };
        m.addEventListener('click', left, { capture: true, once: true });
      });
      await links.nth(i).click();
      await expect(page).toHaveURL(/\/people\/[^/?]+/);
      return Number(await main(page).getAttribute('data-left'));
    }
  }
  throw new Error(`no ${selector} on screen`);
}

test.describe('Back returns to where you were', () => {
  test.setTimeout(150_000);
  test('the People list: the back link and the browser Back both keep the scroll, the filter and the search', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('people?view=list&f=alumni');
    await expect(page.getByTestId('people-row').first()).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('people-search-open').click();
    await page.getByLabel('Search people').fill('a');
    await scrollMainTo(page, 600);
    await openVisiblePerson(page, '[data-testid="people-row"] a[href*="/people/"]');
    await expect(page.getByTestId('back-link')).toHaveText('Back to People');
    await page.getByTestId('back-link').click();
    await expect(page).toHaveURL(/\/people\?view=list&f=alumni$/);
    await expect.poll(() => scrollTop(page)).toBe(600);
    await expect(page.getByLabel('Search people')).toHaveValue('a');

    // again, with the browser's Back, from further down (the second trip used to lose the place)
    await scrollMainTo(page, 900);
    await openVisiblePerson(page, '[data-testid="people-row"] a[href*="/people/"]');
    await page.goBack();
    await expect(page).toHaveURL(/\/people\?view=list&f=alumni$/);
    await expect.poll(() => scrollTop(page)).toBe(900);

    // the back link went back, it did not add a page: one more Back leaves People for where the student was before
    await page.goBack();
    await expect(page).not.toHaveURL(/\/people/);
  });

  test('Drafts and Discover keep their place after a profile is opened and closed', async ({ page }) => {
    await loadDemo(page);
    await page.goto('inbox');
    await expect(page.getByTestId('draft-review').first()).toBeVisible({ timeout: 30_000 });
    // "Next steps" is worked out after the drafts and lands above them (up to 3 s later on a busy machine): a click made
    // as it lands meets another card, and the retry scrolls the list away from the place just set
    await expect(page.getByTestId('drafts-to-write')).toBeVisible({ timeout: 30_000 });
    // it has its full height while its people are still being found, so nothing below it moves when they land
    const strip = page.getByTestId('drafts-to-write');
    const height = () => strip.evaluate((s) => (s as HTMLElement).offsetHeight);
    const before = await height();
    await expect(strip.getByTestId('strip-card').first()).toBeVisible({ timeout: 30_000 });
    expect(await height()).toBe(before);
    await scrollMainTo(page, 500);
    const left = await openVisiblePerson(page, '[data-testid="card-person"]');
    expect(left).toBeGreaterThanOrEqual(500);
    await expect(page.getByTestId('back-link')).toHaveText('Back to Drafts');
    await page.getByTestId('back-link').click();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect.poll(() => scrollTop(page)).toBe(left);
    expect(await height()).toBe(before);

    await page.goto('discover');
    // Discover works out its suggestions first, which takes a while on a busy machine
    await expect(page.getByTestId('rec-card').first()).toBeVisible({ timeout: 60_000 });
    // the feed adds its cards in batches about a second apart: scroll only once the count has held for 1.5s, or the
    // place set is in a shorter page than the one Back returns to
    await cardsHeld(page, 'rec-card');
    await scrollMainTo(page, 700);
    await openVisiblePerson(page, 'main a[href*="/people/"]');
    await page.goBack();
    await expect(page).toHaveURL(/\/discover$/);
    await expect.poll(() => scrollTop(page)).toBe(700);
  });

  test('tabs on a profile are not pages: one Back leaves it', async ({ page }) => {
    await loadDemo(page);
    await page.goto('people?view=list');
    await page.getByTestId('people-row').first().getByRole('link').first().click();
    await expect(page).toHaveURL(/\/people\/[^/?]+$/);
    await page.getByRole('tab', { name: /Messages/ }).click();
    await expect(page).toHaveURL(/tab=conversation/);
    await page.getByRole('tab', { name: /About/ }).click();
    await expect(page).toHaveURL(/tab=facts/);
    await page.goBack();
    await expect(page).toHaveURL(/\/people\?view=list$/);
  });

  test('the board keeps how far along the stages it was', async ({ page }) => {
    await loadDemo(page);
    await page.goto('people?view=board');
    const board = page.getByTestId('pipeline-board');
    await expect(board).toBeVisible();
    await board.evaluate((b) => b.scrollBy({ left: 480 }));
    await expect.poll(() => board.evaluate((b) => b.scrollLeft)).toBeGreaterThan(100);
    // bring the card into view first (a click would scroll to it), then read where the board has come to rest
    const card = page.getByRole('link', { name: 'Lena Novak' }).first();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
    const x = await board.evaluate((b) => Math.round(b.scrollLeft));
    expect(x).toBeGreaterThan(100);
    await card.click();
    await expect(page).toHaveURL(/\/people\/p5/);
    await page.goBack();
    await expect(page.getByTestId('pipeline-board')).toBeVisible();
    await expect
      .poll(() => page.getByTestId('pipeline-board').evaluate((b) => Math.round(b.scrollLeft)))
      .toBe(x);
  });

  test('picks on the list survive a slip onto a name and a trip to another page', async ({ page }) => {
    await loadDemo(page);
    await page.goto('people?view=list');
    await page.getByTestId('people-select').click();
    for (const i of [1, 2, 3]) await page.getByTestId('people-row-select').nth(i).click();
    const picked = page.locator('[data-testid="people-row"][data-selected]');
    await expect(picked).toHaveCount(3);
    // the name is the biggest thing in the row: while picking, it picks
    await page.getByTestId('person-name').nth(5).click();
    await expect(page).toHaveURL(/\/people\?view=list$/);
    await expect(picked).toHaveCount(4);
    // away and back: still picking, the same four
    await page
      .getByRole('navigation', { name: 'Main' })
      .first()
      .getByRole('link', { name: 'Conversations' })
      .click();
    await expect(page).toHaveURL(/\/chats$/);
    await page.goBack();
    await expect(page.getByTestId('people-select')).toHaveText('Done');
    await expect(picked).toHaveCount(4);
    await page.getByTestId('people-select').click();
    await expect(page.getByTestId('people-row-select')).toHaveCount(0);
  });
});
