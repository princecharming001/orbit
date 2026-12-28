import { expect, type Locator, test } from '@playwright/test';
import { loadDemo, onlyNoChat } from './helpers';

/**
 * A draft opened to be changed shows all of it: the box is as tall as the message when it opens and grows as it is
 * typed, with no scrollbar inside it (Send to many's row editor read three or four lines of a long message, counted
 * by line breaks, not by how the lines wrap). Where it goes is the mark beside the name, not a grey "Goes on" line.
 */

/** The whole text is in view: nothing is left to scroll to inside the box. */
async function readsWhole(box: Locator) {
  const { scroll, client, overflow } = await box.evaluate((el) => ({
    scroll: el.scrollHeight,
    client: el.clientHeight,
    overflow: getComputedStyle(el).overflowY,
  }));
  expect(scroll - client).toBeLessThanOrEqual(1);
  expect(overflow).toBe('hidden');
}

test('Send to many: an opened message reads whole, and grows as it is typed', async ({ page }) => {
  test.setTimeout(120_000);
  await loadDemo(page);
  await page.goto('people?view=list');
  await page.getByTestId('people-more').click();
  await page.getByTestId('people-select').click();
  await onlyNoChat(page);
  const boxes = page.getByTestId('people-row-select');
  await expect(boxes.first()).toBeVisible();
  const total = await boxes.count();
  for (let i = 0; i < 2; i++) await boxes.nth(total - 1 - i).check();
  await page.getByTestId('people-write-selected').click();
  await expect(page.getByTestId('send-many')).toBeVisible();
  const row = page.getByTestId('send-many-row').first();
  await expect(row.getByRole('button', { name: /^Change the message to / })).toBeVisible({ timeout: 60_000 });
  await row.getByRole('button', { name: /^Change the message to / }).click();
  const box = page.getByTestId('send-many-editor-body');
  await expect(box).toBeVisible();
  // a long message with long lines: every wrapped line counts, not only the line breaks
  const long = Array.from(
    { length: 6 },
    (_, i) =>
      `Paragraph ${i + 1}: I have been following the work your team does on payments for small shops, and I would like to hear how you got started.`,
  ).join('\n\n');
  await box.fill(long);
  await readsWhole(box);
  const tall = (await box.boundingBox())!.height;
  await box.press('End');
  await box.pressSequentially('\n\nOne more line at the end, and a sign-off.\nBest, Sam');
  await readsWhole(box);
  expect((await box.boundingBox())!.height).toBeGreaterThan(tall);
  // where it goes: the mark beside the name, and no "Goes on" line under the box
  await expect(row.getByTestId('draft-channel')).toBeVisible();
  await expect(page.getByTestId('send-many-editor')).not.toContainText('Goes ');
});
