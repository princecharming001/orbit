import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/** "/fb" with screenshots: dropped, pasted or picked, looked at, taken out again, and sent. */
async function open(page: Page, path = 'people') {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__ORBIT_DEMO_FEATURES__', {
      get: () => ['roles', 'comments', 'mascot'],
      set: () => undefined,
    });
  });
  await loadDemo(page);
  await page.goto(path);
}
/** A picture made in the page, handed over the way the browser does it. */
const give = (page: Page, how: 'drag' | 'drop' | 'paste', on: string, n = 1) =>
  page.evaluate(
    async ([kind, sel, count]) => {
      const data = new DataTransfer();
      for (let i = 0; i < count; i++) {
        const c = document.createElement('canvas');
        c.width = 900;
        c.height = 600;
        const g = c.getContext('2d')!;
        g.fillStyle = ['#cfe3d8', '#e9d8c4', '#cfd8ec', '#ecd0d6', '#ddd'][i % 5]!;
        g.fillRect(0, 0, 900, 600);
        g.fillStyle = '#111';
        g.font = '120px sans-serif';
        g.fillText(`Shot ${i + 1}`, 60, 160);
        const b = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), 'image/png'));
        data.items.add(new File([b], `Screenshot ${i + 1}.png`, { type: 'image/png' }));
      }
      const el = document.querySelector(sel)!;
      const at = { bubbles: true, cancelable: true };
      if (kind === 'paste') el.dispatchEvent(new ClipboardEvent('paste', { ...at, clipboardData: data }));
      else
        el.dispatchEvent(new DragEvent(kind === 'drag' ? 'dragover' : 'drop', { ...at, dataTransfer: data }));
    },
    [how, on, n] as const,
  );
const INPUT = '[data-testid="mascot-input"]';
const PANEL = '[data-testid="mascot-panel"]';

test('Orbi takes a dropped picture as feedback: shown, opened, removed, and sent with the words', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  // not over Orbi and not feedback yet: the page is left alone
  await give(page, 'drag', 'main');
  await expect(page.getByTestId('shot-drop')).toHaveCount(0);
  await give(page, 'drag', PANEL);
  await expect(page.getByTestId('shot-drop')).toBeVisible();
  await give(page, 'drop', PANEL, 2);
  await expect(page.getByTestId('shot-drop')).toHaveCount(0);
  await expect(page.getByTestId('shot')).toHaveCount(2);
  await expect(page.getByTestId('command-token')).toHaveText('/fb');
  await expect(page.getByTestId('mascot-input')).toHaveValue('');
  // now the whole page takes one
  await give(page, 'drop', 'main');
  await expect(page.getByTestId('shot')).toHaveCount(3);

  await page.getByRole('button', { name: 'Open screenshot 1' }).click();
  await expect(page.getByTestId('shot-large')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shot-large')).toHaveCount(0);
  await expect(page.getByTestId('mascot-panel')).toBeVisible();

  await page.getByRole('button', { name: 'Remove screenshot 2' }).click();
  await expect(page.getByTestId('shot')).toHaveCount(2);
  await expect(page.getByTestId('mascot-input')).toBeFocused();

  // the words have a row of their own under the pictures
  const strip = (await page.getByTestId('shot-strip').boundingBox())!;
  const words = (await page.getByTestId('mascot-input').boundingBox())!;
  expect(words.y).toBeGreaterThanOrEqual(strip.y + strip.height - 1);
  expect(words.width).toBeGreaterThan(180);

  // closed to go and take another: they are still there
  await page.mouse.click(5, 5);
  await expect(page.getByTestId('mascot-panel')).toHaveCount(0);
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('shot')).toHaveCount(2);

  await page.getByTestId('mascot-input').fill('this looks off');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(page.getByTestId('shot-strip')).toHaveCount(0);
  await expect(page.getByTestId('shots-sent').locator('img')).toHaveCount(2);
  await expect(page.getByTestId('mascot-panel')).toContainText('only keep that in this browser');
  const kept = await page.evaluate(() => localStorage.getItem('orbit:feedback:demo-user') ?? '');
  expect(JSON.parse(kept)).toMatchObject([{ text: 'this looks off', page: '/people' }]);
});

test('Orbi: pasted after "/fb", four at most, and a picture alone is enough', async ({ page }) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  await expect(page.getByTestId('shot-add')).toHaveCount(0);
  await page.getByTestId('mascot-input').fill('/fb');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(page.getByTestId('shot-add')).toBeVisible();
  await give(page, 'paste', INPUT, 5);
  await expect(page.getByTestId('shot')).toHaveCount(4);
  await expect(page.getByTestId('mascot-panel')).toContainText('4 is the most');
  await page.getByTestId('mascot-input').press('Enter');
  await expect(page.getByTestId('shots-sent').locator('img')).toHaveCount(4);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('orbit:feedback:demo-user') ?? ''))
    .toContain('4 screenshots');
});

test('Orbi: a file that is not a picture, or cannot be opened, is said and not kept', async ({ page }) => {
  await open(page);
  await page.getByTestId('mascot-button').click();
  await page.getByTestId('mascot-input').fill('/fb hm');
  const file = page.getByTestId('shot-file');
  await file.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await expect(page.getByTestId('mascot-panel')).toContainText('only take pictures');
  await file.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('nope') });
  await expect(page.getByTestId('mascot-panel')).toContainText('PNG or JPG');
  await expect(page.getByTestId('shot')).toHaveCount(0);
  await expect(page.getByTestId('mascot-input')).toHaveValue('hm');
});

test('the chat takes them with any message, and keeps them with it', async ({ page }) => {
  await open(page, './');
  const box = page.getByTestId('composer-input');
  await box.click();
  await give(page, 'paste', '[data-testid="composer-input"]');
  await expect(page.getByTestId('shot')).toHaveCount(1);
  await expect(box).toBeFocused();
  await give(page, 'drag', 'main');
  await expect(page.getByTestId('shot-drop')).toBeVisible();
  await give(page, 'drop', 'main', 2);
  await expect(page.getByTestId('shot')).toHaveCount(3);
  await page.getByRole('button', { name: 'Remove screenshot 1' }).click();
  await expect(page.getByTestId('shot')).toHaveCount(2);
  await box.pressSequentially('what does this say');
  await page.getByTestId('composer-send').click();
  const mine = page.getByTestId('turn-user');
  await expect(mine.getByTestId('shots-sent').locator('img')).toHaveCount(2);
  await expect(mine).toContainText('what does this say');
  await expect(page.getByTestId('shot-strip')).toHaveCount(0);
  // the demo has no assistant to look at them, and says so
  await expect(page.getByTestId('thread')).toContainText("can't look at screenshots while AI is off");
  // opened again, they are still on the message
  await page.goto('people');
  await page.goto('./');
  await page.getByRole('button', { name: 'What does this say', exact: true }).click();
  await expect(mine.getByTestId('shots-sent').locator('img')).toHaveCount(2);
});

test('the chat: "/fb" takes them too, and "/email" leaves them for the next message', async ({ page }) => {
  await open(page, './');
  const box = page.getByTestId('composer-input');
  await box.click();
  await box.pressSequentially('/fb ');
  await expect(page.getByTestId('command-token')).toHaveText('/fb');
  await give(page, 'drop', 'main');
  await expect(page.getByTestId('shot')).toHaveCount(1);
  await page.getByTestId('composer-send').click();
  await expect(page.getByTestId('turn-user').getByTestId('shots-sent').locator('img')).toHaveCount(1);
  await expect(page.getByTestId('turn-user')).toHaveText('/fb');
  await give(page, 'drop', 'main');
  await box.pressSequentially('/email ');
  await expect(page.getByTestId('shot-note')).toContainText('/email');
  await expect(page.getByTestId('shot')).toHaveCount(1);
});

test('the chat: a picture waits through "/email" on Home, and through leaving the page', async ({ page }) => {
  await open(page, './');
  const box = page.getByTestId('composer-input');
  await expect(box).toBeVisible();
  await give(page, 'paste', '[data-testid="composer-input"]');
  await expect(page.getByTestId('shot')).toHaveCount(1);
  await box.fill('/email two people at Stripe');
  await page.getByTestId('composer-send').click();
  await expect(page.getByTestId('turn-user')).toBeVisible();
  await expect(page.getByTestId('shot')).toHaveCount(1);
  await page.locator('a[href$="/people"]').first().click();
  await expect(page).toHaveURL(/\/people/);
  await page.goBack();
  await expect(page.getByTestId('shot')).toHaveCount(1);
});
