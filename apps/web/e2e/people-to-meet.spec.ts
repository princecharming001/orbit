/** "Who should I meet": the people each one can be reached through spread apart when pointed at, and never flicker. */
import { expect, type Locator, test } from '@playwright/test';
import { loadDemo } from './helpers';

const center = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

async function ask(page: Parameters<typeof loadDemo>[0]) {
  await loadDemo(page);
  await page.getByTestId('composer-input').fill('who should I meet');
  await page.keyboard.press('Enter');
  const card = page.getByTestId('result-people').last();
  await expect(card).toContainText('People to meet', { timeout: 60_000 });
  return card;
}

test('people to meet: the faces spread, each says its own name, and they fold back', async ({ page }) => {
  const card = await ask(page);
  if (process.env.LOOK_DIR) await card.screenshot({ path: `${process.env.LOOK_DIR}/rest.png` });
  const row = card
    .getByTestId('known-person')
    .filter({ has: page.getByTestId('via-more') })
    .first();
  const via = row.getByTestId('via');
  const name = via.getByTestId('via-name');
  const lead = await name.textContent();
  await via.scrollIntoViewIfNeeded();

  // held still on the face that is second at rest, while everything slides: once it stops, the name stays put
  const held = await center(via.locator('[data-via="1"]'));
  await page.mouse.move(held.x - 6, held.y, { steps: 3 });
  await expect(via).toHaveAttribute('data-open', 'true');
  await page.waitForTimeout(450);
  const seen = new Set<string | null>();
  for (let i = 0; i < 6; i++) {
    seen.add(await name.textContent());
    await page.waitForTimeout(40);
  }
  expect(seen.size).toBe(1);

  // every face, one by one, says who it is, and its link opens that person
  const faces = via.getByTestId('via-face');
  const n = await faces.count();
  expect(n).toBeGreaterThan(3);
  for (let i = 0; i < n; i++) {
    const face = faces.nth(i);
    const at = await center(face);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    const full = (await face.getByRole('link').getAttribute('aria-label'))!.replace('Through ', '');
    await expect(name).toHaveText(full.split(' ')[0]!);
    if (i === 0 && process.env.LOOK_DIR) {
      await page.waitForTimeout(350);
      await card.screenshot({ path: `${process.env.LOOK_DIR}/hover.png` });
    }
  }
  await page.mouse.move(2, 2);
  await expect(via).toHaveAttribute('data-open', 'false');
  await expect(name).toHaveText(lead!);

  // pressing a face opens that person beside the chat
  const top = await center(via.locator('[data-via="0"]'));
  await page.mouse.move(top.x, top.y, { steps: 3 });
  await expect(via).toHaveAttribute('data-open', 'true');
  await page.waitForTimeout(450);
  const href = await via.locator('[data-via="0"]').getByRole('link').getAttribute('href');
  const face = await center(via.locator('[data-via="0"]'));
  await page.mouse.click(face.x, face.y);
  await expect(page).toHaveURL(new RegExp(`panel=.*${href!.split('/').pop()}$`));
});

test('people to meet on a phone: spreading the faces never pushes the card wider', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const card = await ask(page);
  const via = card
    .getByTestId('via')
    .filter({ has: page.getByTestId('via-more') })
    .first();
  await via.scrollIntoViewIfNeeded();
  if (process.env.LOOK_DIR) await card.screenshot({ path: `${process.env.LOOK_DIR}/phone.png` });
  await via.locator('[data-via="0"]').click();
  await expect(via).toHaveAttribute('data-open', 'true');
  await page.waitForTimeout(450);
  if (process.env.LOOK_DIR) await card.screenshot({ path: `${process.env.LOOK_DIR}/phone-open.png` });
  const box = (await card.boundingBox())!;
  const spread = (await via.boundingBox())!;
  expect(spread.x).toBeGreaterThanOrEqual(box.x);
  expect(spread.x + spread.width).toBeLessThanOrEqual(box.x + box.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
