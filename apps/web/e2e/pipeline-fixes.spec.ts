import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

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
    await expect(page.getByText(/in your pipeline at \d+ compan/).first()).toBeVisible();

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
    await expect(page.getByTestId('people-sort')).toHaveValue('open');
    const first = page.getByTestId('people-row').first();
    await expect(first).toBeVisible();
    await expect(first.getByTestId('list-stage')).toBeVisible();
    // By closeness is still one choice away
    await page.getByTestId('people-sort').selectOption('strength');
    await expect(page.getByTestId('people-sort')).toHaveValue('strength');
  });

  test('People: Show closed only where it does something (PP-13)', async ({ page }) => {
    await loadDemo(page);
    await page.goto('people?view=list');
    await expect(page.getByTestId('people-table')).toBeVisible();
    await expect(page.getByTestId('show-closed')).toHaveCount(0);
    await page.goto('people?view=list&f=chats');
    await expect(page.getByTestId('show-closed')).toBeVisible();
    await page.goto('people?view=companies');
    await expect(page.getByTestId('show-closed')).toBeVisible();
  });

  test('a person page: Escape closes More, and a 300-character word does not make the page scroll sideways (PP-22, PP-18)', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('people');
    await page.getByRole('link', { name: 'Jonah Reyes' }).first().click();
    await expect(page).toHaveURL(/\/people\//);
    const more = page.getByTestId('person-more');
    await more.locator('summary').click();
    await expect(more).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(more).not.toHaveAttribute('open', '');
    await expect(more.locator('summary')).toBeFocused();

    await page.getByRole('tab', { name: /^About/ }).click();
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

  test('Chats: the sections under the calendar follow it, and the List view holds only the list (PP-20)', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('chats');
    await expect(page.getByTestId('chats-week')).toBeVisible();
    // the actions on a row are links or buttons, never a button inside a link (SH-19)
    await expect(page.getByTestId('chats-row').first()).toBeVisible();
    await expect(page.locator('main a button, main button a')).toHaveCount(0);
    await page.getByTestId('chats-view-list').click();
    await expect(page.getByTestId('chats-list')).toBeVisible();
    await expect(page.getByTestId('chats-day')).toHaveCount(0);
    await expect(page.getByTestId('chats-just-happened')).toHaveCount(0);
    await page.getByTestId('chats-view-week').click();
    await expect(page.getByTestId('chats-week')).toBeVisible();
  });
});
