import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * A request for drafts gets drafts. "draft linkedin messages to people in my network who would be best to talk to land
 * me a 2028 ib internship" answers with one line and one card: a LinkedIn draft for each banker the student knows,
 * each a row with its first line that opens in place to read, change and Send, and "Send all 3", which paces them in
 * Send to many (LinkedIn never goes in one burst from the chat). No table of matches, no "Closest in your network" card,
 * no word about searching. A plain "who" question still shows the people. The real engine on the demo account.
 * DRAFT_SHOTS_DIR, when set, receives drafts-1280.png, drafts-390.png and drafts-390-more.png.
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
    await expect(turn.getByTestId('result-people-table')).toHaveCount(0);
    await expect(turn.getByTestId('result-people')).toHaveCount(0);
    await expect(turn.getByTestId('result-draft')).toHaveCount(0);
    await expect(turn).not.toContainText(/No exact match|Closest in your network|3 matches|pulling/i);
    // a row each, in the same card as the drafts waiting: who and what they do; one opens in place
    const rows = card.getByTestId('queue-row');
    await expect(rows).toHaveCount(3);
    for (const name of ['Diego Silva', 'Lucas Khan', 'Mei Volkov']) await expect(card).toContainText(name);
    // all of them on one press at the foot, after one short question: nothing moved to another page
    await expect(card.getByTestId('queue-send-all')).toHaveText('Send all 3');
    await card.getByTestId('queue-send-all').click();
    await expect(card.getByTestId('queue-send-all-yes')).toHaveText('Yes, send 3');
    await card.getByTestId('queue-send-all-no').click();
    await expect(card.getByTestId('queue-send-all')).toBeVisible();
    await rows.first().click();
    await expect(card.getByTestId('queue-face')).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      const face = card.getByTestId('queue-face').nth(i);
      if ((await face.getAttribute('aria-pressed')) !== 'true') await face.click();
      const open = card.getByTestId('queue-open');
      await expect(open.getByTestId('draft-to')).toHaveAttribute('href', /\/people\//);
      await expect(open).toContainText(/First message|Check-in/);
      expect((await open.locator('textarea').first().inputValue()).length).toBeGreaterThan(40);
      // an email has a subject line; none of these does
      await expect(open.getByLabel('Subject')).toHaveCount(0);
    }
    await expect(card).not.toContainText(/[—–!]/);
    if (SHOTS) {
      await page.waitForTimeout(400);
      await page.getByTestId('turn-user').last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/drafts-1280.png` });
    }
  });

  test('on a phone the same answer fits the screen: every draft whole, nothing cut off', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await home(page);
    await ask(page, ASK);
    const turn = page.getByTestId('turn-assistant').last();
    const card = turn.getByTestId('result-drafts');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card.getByTestId('queue-row')).toHaveCount(3);
    await expect(turn).toContainText('3 LinkedIn drafts for the bankers you know, closest first.');
    const box = await card.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // each message, opened, is written out whole: its box grows with it, nothing scrolls inside
    await card.getByTestId('queue-row').first().click();
    for (let i = 0; i < 3; i++) {
      const face = card.getByTestId('queue-face').nth(i);
      if ((await face.getAttribute('aria-pressed')) !== 'true') await face.click();
      const body = card.getByTestId('queue-open').locator('textarea').first();
      await expect(body).toBeVisible();
      expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(2);
    }
    if (SHOTS) {
      await page.waitForTimeout(400);
      await page.getByTestId('turn-user').last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/drafts-390.png` });
    }
  });

  test('a research question still shows the people, and drafts nothing', async ({ page }) => {
    await home(page);
    await ask(page, 'bankers in my network');
    const turn = page.getByTestId('turn-assistant').last();
    const table = turn.getByTestId('result-people-table');
    await expect(table).toBeVisible({ timeout: 60_000 });
    await expect(table).toContainText('3 matches');
    await expect(table).toContainText('Diego Silva');
    await expect(turn.getByTestId('result-drafts')).toHaveCount(0);
    // people who fit were found: no "closest in your network" card beside them
    await expect(turn).not.toContainText(/No exact match|Closest in your network/i);
  });
});
