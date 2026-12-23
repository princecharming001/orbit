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
    // the page keeps its own path; the deck and its card ride in the address (audit F-13)
    await expect(page).toHaveURL(/\/chats\?prep=[^&]+&step=\w+$/);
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
    await expect(page).toHaveURL(/\/chats\?prep=/);
    await page.getByTestId('prep-close').click();
    await expect(deck(page)).toHaveCount(0);

    await page.goto('inbox');
    await page.getByTestId('coming-up-prep').first().click();
    await expect(deck(page)).toBeVisible();
    await expect(page).toHaveURL(/\/inbox\?prep=/);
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
    // Escape reaches the deck once it has built its first card and taken the focus
    await expect(deck(page)).toHaveAttribute('data-step', /^[a-z_]+$/);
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
    await brief.getByTestId('suggestion-prep_brief').first().getByTestId('queue-row').click();
    await brief.getByTestId('brief-prep').click();
    await expect(deck(page)).toBeVisible();
    // Escape reaches the deck once it has built its first card and taken the focus
    await expect(deck(page)).toHaveAttribute('data-step', /^[a-z_]+$/);
    // still the chat's page: no profile was opened to show it
    await expect(page).not.toHaveURL(/\/people\//);
    await page.keyboard.press('Escape');
    await expect(deck(page)).toHaveCount(0);
    await expect(page.getByTestId('chat-thread')).toBeVisible();
    await expect(page.getByTestId('composer-input')).toBeVisible();
  });

  test('the card is in the address: Next changes it, a reload and a copied link land on it, Back closes once', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('chats');
    await page.getByTestId('chats-prep').first().click();
    await expect(deck(page)).toBeVisible();
    // the deck's frame shows before its cards are built: wait for the card it opens on
    await expect(deck(page)).toHaveAttribute('data-step', /^[a-z_]+$/);
    const opened = await deck(page).getAttribute('data-step');
    await expect(page).toHaveURL(new RegExp(`/chats\\?prep=[^&]+&step=${opened}$`));
    // turning cards puts each one in the address, in place of the entry: no history piles up
    await page.getByTestId('prep-next').click();
    await page.getByTestId('prep-next').click();
    const card = await deck(page).getAttribute('data-step');
    expect(card).not.toBe(opened);
    await expect(page).toHaveURL(new RegExp(`step=${card}$`));
    const link = page.url();
    // a reload keeps the card
    await page.reload();
    await expect(deck(page)).toBeVisible({ timeout: 60_000 });
    await expect(deck(page)).toHaveAttribute('data-step', card!);
    // a copied link opens the same deck on the same card, in a page of its own
    const copy = await page.context().newPage();
    await copy.goto(link);
    await expect(copy.getByTestId('prep-deck')).toBeVisible({ timeout: 60_000 });
    await expect(copy.getByTestId('prep-deck')).toHaveAttribute('data-step', card!);
    await copy.close();
    // Back closes the deck once, whatever number of cards were turned
    await page.goBack();
    await expect(deck(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/chats$/);
  });

  test('a made-up step in the address opens the deck on its own start, and the address is put right', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('chats');
    await page.getByTestId('chats-prep').first().click();
    await expect(deck(page)).toBeVisible();
    const href = new URL(page.url());
    href.searchParams.set('step', 'nonsense');
    await page.goto(href.pathname.replace(/^\/orbit\//, '') + href.search);
    await expect(deck(page)).toBeVisible({ timeout: 60_000 });
    await expect(deck(page)).toHaveAttribute('data-step', /^[a-z_]+$/);
    const card = await deck(page).getAttribute('data-step');
    await expect(page).toHaveURL(new RegExp(`step=${card}$`));
  });
});
