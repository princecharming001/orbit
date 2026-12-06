import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * A LinkedIn connection note Orbit writes is at most 200 characters (the owner: "the connections you are drafting
 * should not be above the limit: I cannot send if above 200"). On the demo, with the real engine: the chat is asked
 * for a LinkedIn message to someone the student is not connected to, and the draft that comes back is a connection
 * note whose counter reads 200 or under. Typing past 200 by hand still counts, as before.
 * NOTE_SHOTS_DIR, when set, receives note-1280.png and note-390.png.
 */
const SHOTS = process.env.NOTE_SHOTS_DIR;

/** Chloe Dubois at Ramp: in People with a LinkedIn profile, not a connection, no chat with her yet. */
const ASK = 'Draft a LinkedIn message to Chloe Dubois about the role';

async function home(page: Page) {
  await loadDemo(page);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
}

async function askForNote(page: Page) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await page.getByTestId('composer-input').fill(ASK);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('turn-user').last()).toHaveText(ASK);
  // the two-step card: the note that goes with the request, and the follow up for when she accepts
  const card = page.getByTestId('turn-assistant').last();
  await expect(card.getByLabel('Connection note')).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId('draft-follow-up')).toBeVisible();
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  return card;
}

/** "Connection note · 187/200" as the two numbers. */
async function counter(card: ReturnType<Page['getByTestId']>) {
  const text = (await card.getByTestId('draft-char-count').textContent()) ?? '';
  const m = text.match(/Connection note · (\d+)\/(\d+)/);
  expect(m, text).toBeTruthy();
  return { text, used: Number(m![1]), of: Number(m![2]) };
}

test.describe('a LinkedIn message to someone not connected, asked for in the chat', () => {
  test.describe.configure({ timeout: 180_000 });

  for (const width of [1280, 390])
    test(`is a connection note of 200 characters at most (${width} wide)`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await home(page);
      const card = await askForNote(page);
      const { used, of } = await counter(card);
      expect(of).toBe(200);
      expect(used).toBeGreaterThan(40);
      expect(used).toBeLessThanOrEqual(200);
      const note = await card.getByLabel('Connection note').inputValue();
      expect(note.length).toBe(used);
      expect(note).toMatch(/^(Hi|Hey) Chloe,/);
      expect(note).not.toMatch(/[—–!]|…|\.\.\./);
      // within the limit, so no warning colour on the counter and nothing to reset
      await expect(card.getByTestId('draft-char-count')).not.toHaveClass(/text-warn|text-bad/);
      await expect(card.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
      if (SHOTS) {
        await card.getByTestId('draft-char-count').scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${SHOTS}/note-${width}.png` });
      }

      // what the student types by hand is theirs: the same counter counts it past 200, and Reset goes back
      await card
        .getByLabel('Connection note')
        .fill(`${note} ${'And one more thing I wanted to say. '.repeat(3)}`);
      const long = await counter(card);
      expect(long.used).toBeGreaterThan(200);
      await expect(card.getByTestId('draft-char-count')).toHaveClass(/text-warn/);
      await card.getByRole('button', { name: 'Reset', exact: true }).click();
      await expect(card.getByLabel('Connection note')).toHaveValue(note);
      expect((await counter(card)).used).toBe(used);
    });
});
