import { expect, type Page, test } from '@playwright/test';
import { clippedLabels, loadDemo } from './helpers';

/**
 * Small things from the pipeline QA audit that only show in a real browser: where the People controls sit, which
 * controls show where, the Escape key on a menu, a very long fact on a person's page, and the Chats page following
 * its calendar.
 */

const y = async (page: Page, testId: string) => Math.round((await page.getByTestId(testId).boundingBox())!.y);

test.describe('Pipeline QA fixes', () => {
  test('People: the view switch holds still, Stages opens under the controls, the list starts with open chats (PP-26)', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('people');
    const tabs = page.getByRole('tablist', { name: 'How to show your people' });
    await expect(page.getByTestId('pipeline-board')).toBeVisible();
    const top = async () => Math.round((await tabs.boundingBox())!.y);
    const onBoard = await top();
    await page.getByTestId('people-view-list').click();
    await expect(page.getByTestId('people-table')).toBeVisible();
    expect(Math.abs((await top()) - onBoard)).toBeLessThanOrEqual(1);
    await page.getByTestId('people-view-companies').click();
    await expect(page.getByTestId('company-row').first()).toBeVisible();
    expect(Math.abs((await top()) - onBoard)).toBeLessThanOrEqual(1);
    await expect(page.getByText(/^\d+ companies$/)).toBeVisible();

    // Stages is not part of the row of controls: opening it moves nothing above it
    await page.getByTestId('people-view-board').click();
    await expect(page.getByTestId('pipeline-board')).toBeVisible();
    const filtersBefore = await y(page, 'people-filters');
    const toggle = page.getByTestId('stage-legend-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('stage-legend')).toContainText(/waiting for a reply/i);
    expect(await y(page, 'people-filters')).toBe(filtersBefore);
    expect(await y(page, 'stage-legend')).toBeGreaterThan(filtersBefore);
    await toggle.click();
    await expect(page.getByTestId('stage-legend')).toBeHidden();

    // the list opens on the people the student is talking to
    await page.goto('people?view=list');
    await expect(page.getByTestId('people-sort')).toHaveText('Needs you first');
    const first = page.getByTestId('people-row').first();
    await expect(first).toBeVisible();
    await expect(first.getByTestId('list-stage')).toBeVisible();
    // Closest first is still one choice away
    await page.getByTestId('people-sort').click();
    await page.getByTestId('people-sort-close').click();
    await expect(page.getByTestId('people-sort')).toHaveText('Closest first');
    // a press on the same heading turns it round
    await page.getByTestId('people-head-close').click();
    await expect(page.getByTestId('people-sort')).toHaveText('Least close first');
  });

  test('People list: filters narrow together, say how many each pick would show, and clear in one press', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('people?view=list');
    const rows = page.getByTestId('people-row');
    await expect(rows.first()).toBeVisible();
    const everyone = await rows.count();
    await page.getByTestId('list-filter-company').click();
    const figma = page.getByTestId('list-filter-option').filter({ hasText: 'Figma' });
    const said = Number((await figma.innerText()).match(/(\d+)\s*$/)![1]);
    await figma.click();
    await expect(figma).toHaveAttribute('aria-checked', 'true');
    await expect(rows).toHaveCount(said);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('list-filter-company-menu')).toHaveCount(0);
    await expect(page.getByTestId('list-filter-company')).toHaveText('Figma');
    // a second filter narrows what the first left, and its number was right too
    await page.getByTestId('list-filter-stage').click();
    const none = page.getByTestId('list-filter-option').filter({ hasText: 'No chat yet' });
    const both = Number((await none.innerText()).match(/(\d+)\s*$/)![1]);
    await none.click();
    await expect(rows).toHaveCount(both);
    expect(both).toBeLessThan(said);
    // the filters are still on after a trip to someone's page and back
    await page.keyboard.press('Escape');
    await rows.first().getByRole('link').first().click();
    await page.goBack();
    await expect(rows).toHaveCount(both);
    await page.getByTestId('list-clear-all').click();
    await expect(rows).toHaveCount(everyone);
    await expect(page.getByTestId('list-clear-all')).toHaveCount(0);
  });

  test('People: Show closed only where it does something (PP-13)', async ({ page }) => {
    await loadDemo(page);
    await page.goto('people?view=list');
    await expect(page.getByTestId('people-table')).toBeVisible();
    const more = page.getByTestId('people-more');
    await more.click();
    await expect(page.getByTestId('people-select')).toBeVisible();
    await expect(page.getByTestId('show-closed')).toHaveCount(0);
    await page.goto('people?view=list&f=chats');
    await more.click();
    await expect(page.getByTestId('show-closed')).toBeVisible();
    await page.goto('people?view=companies');
    await more.click();
    await expect(page.getByTestId('show-closed')).toBeVisible();
  });

  test('People list: every stage is whole, from the narrowest table to a wide screen, and Closeness is not run into Stage (PP-19)', async ({
    page,
  }) => {
    await loadDemo(page);
    // 1224 is the narrowest page that still draws the table (its box is 896px); 1536 adds How you know them
    for (const width of [1224, 1280, 1440, 1536]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('people?view=list');
      await expect(page.getByTestId('list-stage').first()).toBeAttached();
      await expect(page.getByTestId('people-table')).toBeVisible();
      expect(
        await clippedLabels(page, '[data-select-box]:has([data-testid="list-stage"])'),
        `Stage, ${width}px`,
      ).toEqual([]);
      const heads = await page.locator('[data-testid="people-table"] thead th').evaluateAll((ths) =>
        ths.map((th) => {
          const r = th.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(th);
          const t = text.getBoundingClientRect();
          return { name: (th.textContent ?? '').trim(), over: Math.round(t.right - r.right) };
        }),
      );
      // a heading's words end inside its own column
      for (const h of heads) expect(h.over, `${h.name}, ${width}px`).toBeLessThanOrEqual(0);
    }
  });

  test('a person page: Find intro beside Write to and no More menu, and a 300-character word does not make the page scroll sideways (PP-22, PP-18)', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('people');
    await page.getByRole('link', { name: 'Jonah Reyes' }).first().click();
    await expect(page).toHaveURL(/\/people\//);
    // PP-22 was about a More menu that would not close: there is no menu now, only the two buttons
    const header = page.getByTestId('person-header');
    await expect(header.getByTestId('person-write')).toBeVisible();
    await expect(header.getByRole('button', { name: 'Find intro', exact: true })).toBeVisible();
    await expect(page.getByTestId('person-more')).toHaveCount(0);
    await expect(header.getByRole('button', { name: /^More/ })).toHaveCount(0);

    await page.getByRole('tab', { name: /^About/ }).click();
    // what the menu held is one quiet ... menu at the foot of About
    await page.getByTestId('person-manage-menu').click();
    await expect(page.getByRole('menuitem')).toHaveText([
      'Edit details',
      'Merge duplicates',
      'Hide from my lists',
      'I’ve talked to them',
      'Selling to me',
      'Remove',
    ]);
    await page.keyboard.press('Escape');
    const word = `https://example.com/${'a'.repeat(280)}`;
    await page.getByLabel('New fact').fill(word);
    await page.getByLabel('New fact').press('Enter');
    await expect(page.getByTestId('fact-text').filter({ hasText: 'https://example.com/aaaa' })).toBeVisible();
    const fits = await page.evaluate(() => {
      const main = document.querySelector('main') as HTMLElement;
      return {
        page: document.documentElement.scrollWidth <= window.innerWidth,
        main: main.scrollWidth <= main.clientWidth,
      };
    });
    expect(fits).toEqual({ page: true, main: true });
  });

  test('Conversations: a row is a button and its action another, never one inside the other (SH-19)', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('chats');
    await expect(page.getByTestId('chats-row').first()).toBeVisible();
    await expect(page.locator('main a button, main button a, main button button')).toHaveCount(0);
  });
});
