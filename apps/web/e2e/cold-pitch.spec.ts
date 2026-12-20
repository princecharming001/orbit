import { expect, test } from '@playwright/test';
import { loadDemo, openDrafts } from './helpers';

/**
 * The demo's cold pitch: a lead-generation rep who connected, pitched, got a quick no and bumped. Orbit flags him,
 * keeps him out of Drafts and Discover, and says so on his page in one quiet line, with "Not selling to me" to take it
 * back and "Selling to me" at the foot of About to say it again.
 */
test.describe('Cold pitches', () => {
  test('flagged quietly on the person page, out of Drafts and Discover, and the student has the last word', async ({
    page,
  }) => {
    // the demo plays a season back first: on a busy machine that alone takes a minute
    test.setTimeout(180_000);
    await loadDemo(page);

    await openDrafts(page);
    await expect(page.getByText('Tom Kessler')).toHaveCount(0);
    await page.goto('discover');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Tom Kessler')).toHaveCount(0);

    await page.goto('people/p905');
    const line = page.getByTestId('person-cold-pitch');
    await expect(line).toContainText('Selling to you. Orbit keeps them out of suggestions.');
    await expect(line).not.toContainText(/[!—]/);

    await page.getByTestId('person-not-cold-pitch').click();
    await expect(line).toHaveCount(0);
    await expect(page.getByText('Tom can be suggested again.')).toBeVisible();

    // there is no More menu beside Write to: the rarer things are a quiet row at the foot of About
    await expect(page.getByTestId('person-more')).toHaveCount(0);
    await page.getByRole('tab', { name: /^About/ }).click();
    await page.getByTestId('person-manage-menu').click();
    await page.getByTestId('person-mark-cold-pitch').click();
    await expect(page.getByTestId('person-cold-pitch')).toBeVisible();
    await expect(page.getByText('Tom is kept out of suggestions.')).toBeVisible();
  });
});
