import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * Prep opens over the page the student is on (Chats, Drafts, the conversation, a profile) and closing it leaves them
 * there. Back closes it once; after it is closed, Back does not open it again.
 */

const deck = (page: Page) => page.getByTestId('prep-deck');

test.describe('Prep closes to the page underneath', () => {
  test.setTimeout(150_000);
  test('from Chats: the deck opens over Chats, Escape leaves Chats, and Back does not reopen it', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('chats');
    await page.getByTestId('chats-prep').first().click();
    await expect(deck(page)).toBeVisible();
    await expect(page).toHaveURL(/\/chats$/);
    await expect(page.getByTestId('chats-page')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(deck(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/chats$/);
    // Back leaves Chats for the page before it: the deck is not waiting in history
    await page.goBack();
    await expect(page).not.toHaveURL(/\/chats/);
    await expect(deck(page)).toHaveCount(0);
  });

  test('Back closes the deck once and stays on the page', async ({ page }) => {
    await loadDemo(page);
    await page.goto('chats');
    await page.getByTestId('chats-prep').first().click();
    await expect(deck(page)).toBeVisible();
    await page.goBack();
    await expect(deck(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/chats$/);
    await expect(page.getByTestId('chats-page')).toBeVisible();
  });

  test('from the week calendar and from Coming up in Drafts', async ({ page }) => {
    await loadDemo(page);
    await page.goto('chats');
    await page.getByTestId('chats-week-call').last().getByRole('link').click();
    await expect(deck(page)).toBeVisible();
    await expect(page).toHaveURL(/\/chats$/);
    await page.getByTestId('prep-close').click();
    await expect(deck(page)).toHaveCount(0);

    await page.goto('inbox');
    await page.getByTestId('coming-up-prep').first().click();
    await expect(deck(page)).toBeVisible();
    await expect(page).toHaveURL(/\/inbox$/);
    await page.getByTestId('prep-close').click();
    await expect(deck(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
  });

  test('on a profile: closing goes back to the profile, and one Back then leaves it', async ({ page }) => {
    await loadDemo(page);
    await page.goto('people?view=list');
    await page.getByTestId('people-row').first().getByRole('link').first().click();
    await expect(page).toHaveURL(/\/people\/[^/?]+$/);
    await page.getByTestId('prep-open').click();
    await expect(deck(page)).toBeVisible();
    await expect(page).toHaveURL(/prep=1/);
    await page.keyboard.press('Escape');
    await expect(deck(page)).toHaveCount(0);
    await expect(page).not.toHaveURL(/prep=1/);
    await page.goBack();
    await expect(page).toHaveURL(/\/people\?view=list$/);
    await expect(deck(page)).toHaveCount(0);
  });

  test('from the brief in the chat: the deck opens over the conversation', async ({ page }) => {
    await loadDemo(page);
    await page.getByTestId('chip-who-today').click();
    const brief = page.getByTestId('result-brief');
    await expect(brief).toBeVisible({ timeout: 30_000 });
    await brief.getByTestId('brief-open').filter({ hasText: 'Prep' }).first().click();
    await expect(deck(page)).toBeVisible();
    // still the chat's address: no profile was opened to show it
    await expect(page).not.toHaveURL(/\/people\//);
    await page.keyboard.press('Escape');
    await expect(deck(page)).toHaveCount(0);
    await expect(page.getByTestId('chat-thread')).toBeVisible();
    await expect(page.getByTestId('composer-input')).toBeVisible();
  });
});
