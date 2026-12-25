import { expect, test } from '@playwright/test';
import { DEMO_TIME, openDemo } from './helpers';

test('the face row: the ring hugs its photo, and names line up under photos and initials', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(DEMO_TIME) });
  await openDemo(page);
  await page.getByTestId('composer-input').fill('show my drafts');
  await page.keyboard.press('Enter');
  const card = page.getByTestId('turn-assistant').last();
  await card.getByText('Open', { exact: true }).first().click();
  const faces = card.getByTestId('queue-face');
  await expect(faces.first()).toBeVisible();

  // a photo that will not load falls back to initials: it is tried twice
  const second = faces.nth(1);
  await expect(second.locator('img')).toHaveCount(1);
  for (let i = 0; i < 2; i++) await second.locator('img').dispatchEvent('error');
  await expect(second.locator('img')).toHaveCount(0);

  const boxes = await faces.evaluateAll((all) =>
    all.map((f) => {
      const ring = f.firstElementChild!.getBoundingClientRect();
      const face = f.firstElementChild!.firstElementChild!.getBoundingClientRect();
      return {
        off: Math.max(Math.abs(ring.top - face.top), Math.abs(ring.bottom - face.bottom)),
        name: f.lastElementChild!.getBoundingClientRect().top,
      };
    }),
  );
  expect(boxes.length).toBeGreaterThan(2);
  for (const b of boxes) {
    expect(b.off).toBeLessThan(0.5);
    expect(Math.abs(b.name - boxes[0]!.name)).toBeLessThan(0.5);
  }
});
