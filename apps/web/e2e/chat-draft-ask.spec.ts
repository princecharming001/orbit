import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * A request for drafts gets drafts. "draft linkedin messages to people in my network who would be best to talk to land
 * me a 2028 ib internship" answers with one line and one card: a LinkedIn draft for each banker the student knows,
 * written out in full with its own Send and "Send all 3 now". No table of matches, no "Closest in your network" card,
 * no word about searching. A plain "who" question still shows the people. The real engine on the demo account.
 * DRAFT_SHOTS_DIR, when set, receives drafts-1280.png and drafts-390.png.
 */
const SHOTS = process.env.DRAFT_SHOTS_DIR;

/** The owner's message, as typed: a slipped letter and a stray quote included. */
const ASK =
  "draft linkedin messagqes to people in my network who would be best to talk to land me a 2028 ib internship'";

async function home(page: Page) {
  await loadDemo(page);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
}

async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await page.getByTestId('composer-input').fill(text);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('turn-user').last()).toHaveText(text);
}

test.describe('a request for drafts', () => {
  test.describe.configure({ timeout: 180_000 });

  test('answers with the drafts and nothing else, on the channel asked for', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1400 });
    await home(page);
    await ask(page, ASK);
    const turn = page.getByTestId('turn-assistant').last();
    const card = turn.getByTestId('result-drafts');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    // one line, then the one card
    await expect(turn).toContainText('3 LinkedIn drafts for the bankers you know, closest first.');
    await expect(turn.getByTestId('result-drafts')).toHaveCount(1);
    await expect(turn.getByTestId('result-people_table')).toHaveCount(0);
    await expect(turn.getByTestId('result-people')).toHaveCount(0);
    await expect(turn.getByTestId('result-draft')).toHaveCount(0);
    await expect(turn).not.toContainText(/No exact match|Closest in your network|matches|Cornell|pulling/i);
    // each draft in full: who (their name opens their profile), LinkedIn and the kind, the text, its own Send
    const items = card.getByTestId('send-list-item');
    await expect(items).toHaveCount(3);
    await expect(card.getByTestId('send-list-to')).toHaveText(['Diego Silva', 'Lucas Khan', 'Mei Volkov']);
    for (const how of await card.getByTestId('send-list-how').allTextContents())
      expect(how).toMatch(/^LinkedIn( connection note)? · (First message|Check-in)$/);
    await expect(card.getByTestId('send-list-how').first()).toHaveText('LinkedIn · Check-in');
    await expect(card.getByTestId('send-list-to').first()).toHaveAttribute('href', /\/people\//);
    for (const body of await card.getByTestId('send-list-body').all())
      expect((await body.inputValue()).length).toBeGreaterThan(40);
    // an email has a subject line; none of these does
    await expect(card.getByTestId('send-list-subject')).toHaveCount(0);
    await expect(card.getByTestId('send-list-send')).toHaveCount(3);
    await expect(card.getByTestId('send-list-send-all')).toHaveText('Send all 3 now');
    await expect(card).not.toContainText(/[—–!]/);
    if (SHOTS) {
      await page.waitForTimeout(400);
      await turn.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/drafts-1280.png` });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);
      await turn.scrollIntoViewIfNeeded();
      const box = await card.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      await page.screenshot({ path: `${SHOTS}/drafts-390.png`, fullPage: true });
    }
  });

  test('a research question still shows the people, and drafts nothing', async ({ page }) => {
    await home(page);
    await ask(page, 'bankers in my network');
    const turn = page.getByTestId('turn-assistant').last();
    await expect(turn.getByTestId('result-people_table')).toBeVisible({ timeout: 60_000 });
    await expect(turn.getByTestId('result-drafts')).toHaveCount(0);
    await expect(turn).toContainText('Diego Silva');
  });
});
