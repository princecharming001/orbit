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
  await expect(page.getByTestId('mascot-input')).toHaveValue('/fb ');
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

  await page.getByTestId('mascot-input').fill('/fb this looks off');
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
  await expect(page.getByTestId('mascot-input')).toHaveValue('/fb hm');
});

test('the chat takes them after "/fb" and only then, and shows them in the message', async ({ page }) => {
  await open(page, './');
  const box = page.getByTestId('composer-input');
  await box.click();
  await give(page, 'paste', '[data-testid="composer-input"]');
  await expect(page.getByTestId('shot')).toHaveCount(0);
  await box.pressSequentially('/fb ');
  await expect(page.getByTestId('command-token')).toHaveText('/fb');
  await give(page, 'drag', 'main');
  await expect(page.getByTestId('shot-drop')).toBeVisible();
  await give(page, 'drop', 'main', 2);
  await expect(page.getByTestId('shot')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove screenshot 1' }).click();
  await expect(page.getByTestId('shot')).toHaveCount(1);
  // one Backspace too many, and the space again: it is still there
  await box.press('Backspace');
  await expect(page.getByTestId('shot')).toHaveCount(0);
  await box.press('Space');
  await expect(page.getByTestId('shot')).toHaveCount(1);
  await box.pressSequentially('the map is slow');
  await page.getByTestId('composer-send').click();
  await expect(page.getByTestId('turn-user').getByTestId('shots-sent').locator('img')).toHaveCount(1);
  await expect(page.getByTestId('turn-user')).toContainText('the map is slow');
  await expect(page.getByTestId('shot-strip')).toHaveCount(0);
});
