import { expect, type Page, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * The space game that keeps a student company while Orbit works: in the chat (the FakeChatEngine's "slow tool" reply
 * holds until the test releases it) and in Discover's Find people (the fake orbit-api's search is held the same way).
 * It shows after about three seconds, starts on Space with no click first, counts the score, and is gone the
 * moment the result arrives. WAIT_GAME_SHOTS_DIR, when set, receives screenshots.
 */
const SHOTS = process.env.WAIT_GAME_SHOTS_DIR;
const shot = (page: Page, name: string) =>
  SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();

const game = (page: Page) => page.getByTestId('wait-game');
const score = async (page: Page) => Number(await game(page).getAttribute('data-score'));

async function demoChat(page: Page) {
  // no fake clock: the game runs on real animation frames
  await loadDemo(page, { clock: false, query: '?fakeEngine=1' });
}

test.describe('the wait game', () => {
  test('in the chat: shows during a slow reply, plays on Space, and goes when the reply arrives', async ({
    page,
  }) => {
    await demoChat(page);
    const composer = page.getByTestId('composer-input');
    await composer.fill('Run the slow tool please');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('turn-working')).toBeVisible();
    // no blank window while the reply is quick: the room opens with the game, about three seconds in (CH-29)
    await expect(page.getByTestId('wait-game-slot')).toHaveCount(0);
    await expect(game(page)).toHaveCount(0);
    const before = await page.getByTestId('turn-working').boundingBox();
    await expect(game(page)).toBeVisible({ timeout: 8_000 });
    // nothing moves when it appears: the working line, and the question above it, keep their places
    expect(await page.getByTestId('turn-working').boundingBox()).toEqual(before);
    await expect(page.getByTestId('wait-game-slot')).toHaveCount(1);
    // the question the student asked is still in the window, above the working line (CH-29)
    const window = (await page.getByTestId('thread-scroll').boundingBox())!;
    const asked = (await page.getByTestId('turn-user').last().boundingBox())!;
    expect(asked.y).toBeGreaterThanOrEqual(window.y - 1);
    expect(asked.y + asked.height).toBeLessThanOrEqual(window.y + window.height);
    await expect(game(page)).toHaveAttribute('data-phase', 'idle');
    await expect(page.getByTestId('wait-game-key')).toHaveText('space');
    await expect(game(page)).toHaveAttribute(
      'aria-label',
      'Space game while Orbit works. Press Space to play.',
    );
    // in the chat it fills the chat's width and most of the window's height, with no frame around it
    const box = (await game(page).boundingBox())!;
    const column = (await page.getByTestId('turn-assistant').last().boundingBox())!;
    expect(box.height).toBeGreaterThan(200);
    expect(box.width).toBeGreaterThan(column.width - 2);
    expect(await game(page).evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
    await shot(page, 'chat-idle');

    // a message being typed keeps its spaces: the game stays idle
    await composer.focus();
    await page.keyboard.type('a b');
    await expect(composer).toHaveValue('a b');
    await expect(game(page)).toHaveAttribute('data-phase', 'idle');
    await composer.fill('');

    // Space starts the run from the empty box, with no click first, and types nothing
    await page.keyboard.press('Space');
    await expect(game(page)).toHaveAttribute('data-phase', 'running');
    await expect(composer).toHaveValue('');
    await page.waitForTimeout(1_200);
    const first = await score(page);
    expect(first).toBeGreaterThan(5);
    await page.keyboard.press('Space');
    await page.waitForTimeout(800);
    expect(await score(page)).toBeGreaterThan(first);
    await shot(page, 'chat-running');

    // the reply arrives: the game is gone at once, the answer is in its place, and a toast keeps the score
    await page.evaluate(() =>
      (window as unknown as { __fakeChat: { release: () => void } }).__fakeChat.release(),
    );
    await expect(page.getByText('These are the people who fit what you asked for.')).toBeVisible();
    await expect(game(page)).toHaveCount(0);
    await expect(page.getByTestId('wait-game-slot')).toHaveCount(0);
    await expect(page.getByText(/^Done\. Score \d+\.$/)).toBeVisible();
    await shot(page, 'chat-done');
  });

  test('Space plays however the message was sent, and never presses the Stop that took its place', async ({
    page,
  }) => {
    await demoChat(page);
    const release = () =>
      page.evaluate(() =>
        (window as unknown as { __fakeChat: { release: () => void } }).__fakeChat.release(),
      );
    const composer = page.getByTestId('composer-input');
    // from home, the chat opens with nothing focused: Space on the page plays
    await composer.fill('Run the slow tool please');
    await page.keyboard.press('Enter');
    await expect(game(page)).toBeVisible({ timeout: 8_000 });
    await page.keyboard.press('Space');
    await expect(game(page)).toHaveAttribute('data-phase', 'running');
    await release();
    await expect(game(page)).toHaveCount(0);

    // a follow-up, sent with the button: Stop takes its place under the same focus
    await composer.fill('Run the slow tool please');
    await page.getByTestId('composer-send').click();
    await expect(game(page)).toBeVisible({ timeout: 8_000 });
    await page.keyboard.press('Space');
    await expect(game(page)).toHaveAttribute('data-phase', 'running');
    await expect(page.getByTestId('composer-stop')).toBeVisible();
    await expect(page.getByTestId('turn-working')).toBeVisible();
    await release();
    await expect(game(page)).toHaveCount(0);

    // and one sent with Enter, the cursor still in the box
    await composer.fill('Run the slow tool please');
    await page.keyboard.press('Enter');
    await expect(game(page)).toBeVisible({ timeout: 8_000 });
    await expect(composer).toBeFocused();
    await page.keyboard.press('Space');
    await expect(game(page)).toHaveAttribute('data-phase', 'running');
    await expect(composer).toHaveValue('');
  });

  test('in the chat on a phone: full width, starts on a tap, nothing overflows', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await demoChat(page);
    await page.getByTestId('composer-input').fill('Run the slow tool please');
    await page.keyboard.press('Enter');
    await expect(game(page)).toBeVisible({ timeout: 8_000 });
    const box = (await game(page).boundingBox())!;
    expect(box.width).toBeGreaterThan(300);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over).toBeLessThanOrEqual(1);
    await game(page).click();
    await expect(game(page)).toHaveAttribute('data-phase', 'running');
    await page.evaluate(() =>
      (window as unknown as { __fakeChat: { release: () => void } }).__fakeChat.release(),
    );
    await expect(game(page)).toHaveCount(0);
  });

  test('in Find people: shows while the search runs, and goes when the results arrive', async ({ page }) => {
    await withFakeApi(page);
    // hold the search until the test lets it go
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    await page.route('**/__fake-orbit-api/source/search*', async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto('');
    await page
      .getByRole('button', { name: /^get started/i })
      .first()
      .click();
    // 18 or older, and the terms: setup does not go on without the tick
    await page.getByTestId('ob-age-terms').check();
    await page.getByTestId('ob-google-signin').click();
    await expect(page).toHaveURL(/\/onboarding\/1$/, { timeout: 20_000 });
    await page.getByTestId('ob-year').selectOption('2027');
    await page.getByRole('button', { name: /^continue$/i }).click();
    await page.getByTestId('ob-fn-pm').click();
    await page.getByRole('button', { name: /^continue$/i }).click();
    await page.getByRole('button', { name: /^continue$/i }).click(); // companies
    await page.getByTestId('ob-skip').click();
    await page.getByTestId('ob-phone-skip').click();
    await page.getByTestId('ob-ready-open').click();
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });

    await page.goto('discover?tab=find');
    await page.getByTestId('find-query').fill('investors in London');
    await page.getByTestId('find-search').click();
    await expect(page.getByTestId('find-busy')).toBeVisible();
    await expect(game(page)).toBeVisible({ timeout: 8_000 });
    await shot(page, 'find-people');
    await page.keyboard.press('Space');
    await expect(game(page)).toHaveAttribute('data-phase', 'running');
    await expect(page.getByTestId('find-busy')).toBeVisible();
    release();
    await expect(page.getByTestId('find-busy')).toHaveCount(0, { timeout: 15_000 });
    await expect(game(page)).toHaveCount(0);
  });
});
