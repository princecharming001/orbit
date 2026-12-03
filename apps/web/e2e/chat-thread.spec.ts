import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * "What did Hannah say" on the real engine (no key): the thread card with her own words, both directions, the name
 * linked to her page, Reply drafting the answer right in the chat, and the whole conversation a tap away. A stray key
 * gets one neutral line. The demo's cold pitch (Tom Kessler) is never raised on Orbit's own.
 *
 * THREAD_SHOTS=1 also saves the card at desktop and phone width to docs/shots-thread/ (never committed).
 */

async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await page.getByTestId('composer-input').fill(text);
  await page.keyboard.press('Enter');
}

const lastTurn = (page: Page) => page.getByTestId('turn-assistant').last();
const SHOTS = process.env.THREAD_SHOTS ? '../../docs/shots-thread' : undefined;

test.describe('What someone said, as a thread', () => {
  test('the thread card shows her words, links her page, and Reply drafts the answer in the chat', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await ask(page, 'what did Hannah say');
    const card = lastTurn(page).getByTestId('thread-card');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId('thread-name')).toHaveText('Hannah Brooks');
    await expect(card.getByTestId('thread-name')).toHaveAttribute('href', /\/people\//);
    const messages = card.getByTestId('thread-message');
    await expect(messages.last()).toHaveAttribute('data-direction', 'in');
    await expect(messages.last()).toContainText('Happy to chat');
    await expect(card).not.toContainText(/next steps/i);
    await expect(card.getByTestId('thread-full')).toHaveAttribute('href', /tab=conversation/);
    if (SHOTS) await card.screenshot({ path: `${SHOTS}/thread-1280.png` });

    // a longer conversation folds what came before and clamps a long message
    await ask(page, 'show my chat with Rhea');
    const rhea = lastTurn(page).getByTestId('thread-card');
    await expect(rhea).toBeVisible({ timeout: 20_000 });
    await expect(rhea).toContainText(/earlier message/);
    if (SHOTS) {
      // tall enough that the whole card sits above the composer
      await page.setViewportSize({ width: 1280, height: 1600 });
      await rhea.screenshot({ path: `${SHOTS}/thread-long-1280.png` });
    }

    // Reply drafts the answer here, in the chat
    await rhea.getByRole('button', { name: /^Reply$/ }).click();
    await expect(page.getByTestId('turn-user').last()).toHaveText('Draft a reply to Rhea Iyer');
    await expect(lastTurn(page).getByTestId('result-draft')).toBeVisible({ timeout: 20_000 });
  });

  test('at phone width the card fits with no sideways scroll', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await loadDemo(page);
    await ask(page, 'what did Hannah say');
    const card = lastTurn(page).getByTestId('thread-card');
    await expect(card).toBeVisible({ timeout: 20_000 });
    const box = await card.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (SHOTS) await card.screenshot({ path: `${SHOTS}/thread-390.png` });
    await ask(page, 'show my chat with Rhea');
    const rhea = lastTurn(page).getByTestId('thread-card');
    await expect(rhea).toBeVisible({ timeout: 20_000 });
    if (SHOTS) {
      await page.setViewportSize({ width: 390, height: 1800 });
      await rhea.screenshot({ path: `${SHOTS}/thread-long-390.png` });
    }
  });

  test('a stray key gets one neutral line, and the cold pitch is never offered on its own', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await ask(page, 'a');
    await expect(lastTurn(page)).toHaveText(/Looks like a stray key\. What can I help with\?/, {
      timeout: 20_000,
    });
    await ask(page, "who's waiting on me");
    await expect(lastTurn(page)).toBeVisible();
    await expect(lastTurn(page)).not.toContainText('Tom Kessler', { timeout: 20_000 });
  });
});
