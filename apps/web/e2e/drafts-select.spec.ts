import { expect, type Page, test } from '@playwright/test';
import { loadDemo, openDrafts } from './helpers';

/**
 * Drafts: pick some and star, delete or send them together. The circle over a photo picks, a bar under the list says
 * how many and what to do; deleting has one Undo for all of them, and sending asks once with everyone's name.
 */

/** The demo sends through Orbit here, as a visitor sees it (the shared setup keeps the mail-app hand-off). */
async function sendsItself(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__ORBIT_DEMO_HANDOFF__', {
      get: () => undefined,
      set: () => {},
      configurable: true,
    });
  });
}

/**
 * Drafts the student started on people's pages (the demo has none): `n` ready ones, newest first, then one that still
 * needs a line and one already opened in LinkedIn.
 */
async function startSome(page: Page, n: number) {
  await page.evaluate(async (count) => {
    const open = indexedDB.open('orbit');
    const idb: IDBDatabase = await new Promise((res) => {
      open.onsuccess = () => res(open.result);
    });
    const all = <T>(store: string): Promise<T[]> =>
      new Promise((res) => {
        const r = idb.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => res(r.result as T[]);
      });
    const taken = new Set((await all<{ personId: string }>('outbound')).map((o) => o.personId));
    const people = (
      await all<{ id: string; userId: string; primaryEmail?: string; photoUrl?: string; hiddenAt?: string }>(
        'people',
      )
    ).filter((p) => p.primaryEmail && p.photoUrl && !p.hiddenAt && !taken.has(p.id));
    const tx = idb.transaction('outbound', 'readwrite');
    for (let i = 0; i < count + 2; i++) {
      const p = people[i]!;
      tx.objectStore('outbound').put({
        id: `started-${i}`,
        userId: p.userId,
        personId: p.id,
        channel: 'gmail',
        kind: i % 2 ? 'thank_you' : 'outreach',
        toEmail: p.primaryEmail,
        subject: 'A quick question',
        bodyDraft:
          i === count
            ? 'Hi, [ASK USER: one line only you can write]'
            : 'Hi, would you have fifteen minutes to talk about your work?',
        status: i === count + 1 ? 'handed_off' : 'draft',
        generatedBy: 'template',
        createdAt: new Date(Date.now() - (i + 2) * 3_600_000).toISOString(),
        ...(i === count + 1 ? { approvedAt: new Date(Date.now() - 3_600_000).toISOString() } : {}),
      });
    }
    await new Promise((res) => {
      tx.oncomplete = res;
    });
    idb.close();
  }, n);
}

const bar = (page: Page) => page.getByTestId('drafts-pick-bar');
const count = (page: Page) => page.getByTestId('drafts-pick-count');
/** The rows under To send and Can wait: the ones that can be picked. */
const rows = (page: Page) => page.locator('[data-row]').filter({ has: page.getByTestId('pick-draft') });
const names = async (page: Page) =>
  (await rows(page).locator('[data-testid="drafts-row"] .truncate:first-child').allTextContents()).map((x) =>
    x.trim(),
  );

test.describe('Drafts, wide', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1680, height: 1000 });
    await sendsItself(page);
    await loadDemo(page);
    await openDrafts(page);
    await expect(rows(page).nth(2)).toBeVisible();
  });

  test('the circle picks, Shift picks a run, a plain press still opens, Escape lets go', async ({ page }) => {
    await expect(bar(page)).toHaveCount(0);
    await rows(page).nth(0).hover();
    await rows(page).nth(0).getByTestId('pick-draft').click();
    await expect(count(page)).toHaveText('1 selected');
    await rows(page)
      .nth(2)
      .getByTestId('pick-draft')
      .click({ modifiers: ['Shift'] });
    await expect(count(page)).toHaveText('3 selected');
    // the row itself opens beside the list and changes no pick
    await rows(page).nth(1).getByTestId('drafts-row').click();
    await expect(rows(page).nth(1).getByTestId('drafts-row')).toHaveAttribute('aria-selected', 'true');
    await expect(count(page)).toHaveText('3 selected');
    // x picks the open one, or lets it go
    await page.keyboard.press('x');
    await expect(count(page)).toHaveText('2 selected');
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
  });

  test('the keys stay with the list while each draft opens beside it: move twice, pick, let go', async ({
    page,
  }) => {
    const option = (n: number) => rows(page).nth(n).getByTestId('drafts-row');
    const body = page.getByTestId('drafts-reading').getByLabel('Message body');
    const words: string[] = [];
    for (const n of [1, 2]) {
      await page.keyboard.press('j');
      await expect(option(n)).toHaveAttribute('aria-selected', 'true');
      // its message is on screen, and did not take the cursor: the next key is still the list's
      await expect(body).toBeVisible();
      await expect(body).not.toBeFocused();
      words.push(await body.inputValue());
    }
    await page.keyboard.press('x');
    await expect(count(page)).toHaveText('1 selected');
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
    expect(await body.inputValue()).toBe(words[1]);
  });

  test('Select, then Select all, picks the list it heads; cards that are not messages cannot be picked', async ({
    page,
  }) => {
    const select = page.getByTestId('drafts-select').first();
    await expect(select).toHaveText('Select');
    await select.click();
    await expect(count(page)).toHaveText('0 selected');
    await expect(page.getByTestId('drafts-pick-send')).toBeDisabled();
    await select.click();
    await expect(select).toHaveText('Select none');
    const section = page.locator('section').filter({ hasText: /^To send/ });
    await expect(count(page)).toHaveText(`${await section.locator('[data-row]').count()} selected`);
    const other = page.locator('section').filter({ hasText: /^Also worth doing/ });
    if (await other.count()) await expect(other.getByTestId('pick-draft')).toHaveCount(0);
    await page.getByTestId('drafts-pick-clear').click();
    await expect(bar(page)).toHaveCount(0);
  });

  test('a starred draft goes to the top and stays there after a reload', async ({ page }) => {
    const before = await names(page);
    const id = await rows(page).nth(2).getAttribute('data-row');
    await rows(page).nth(2).hover();
    await rows(page).nth(2).getByTestId('pick-draft').click();
    await page.getByTestId('drafts-pick-star').click();
    await expect(rows(page).first()).toHaveAttribute('data-row', id!);
    await page.reload();
    await expect(rows(page).first()).toHaveAttribute('data-row', id!);
    const star = rows(page).first().getByTestId('draft-star');
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    // the star itself takes it off
    await star.click();
    await expect.poll(() => names(page)).toEqual(before);
  });

  test('Delete takes the picked ones at once, and one Undo puts them all back', async ({ page }) => {
    // (the day's cards are scored again just after the page opens, which can change their order: who is there counts)
    const all = async () => (await names(page)).sort();
    const before = await all();
    const gone = before.slice(0, 2);
    for (const name of gone) {
      const row = rows(page).filter({ hasText: name });
      await row.hover();
      await row.getByTestId('pick-draft').click();
    }
    await page.getByTestId('drafts-pick-delete').click();
    await expect(page.getByText('2 drafts deleted.')).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    await expect.poll(all).toEqual(before.slice(2));
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(all).toEqual(before);
  });

  test('Send asks once, names who gets one and what stays, and sends only those', async ({ page }) => {
    await page.getByTestId('drafts-select').first().click();
    await page.getByTestId('drafts-select').first().click();
    const picked = await page.locator('[data-row][data-picked]').count();
    await page.getByTestId('drafts-pick-send').click();
    const confirm = page.getByTestId('drafts-send-confirm');
    await expect(confirm).toBeVisible();
    const going = await confirm.getByTestId('drafts-send-who').locator('li').count();
    expect(going).toBeGreaterThan(0);
    // Cancel sends nothing and keeps the picks
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(count(page)).toHaveText(`${picked} selected`);
    const before = await rows(page).count();
    await page.getByTestId('drafts-pick-send').click();
    await page.getByTestId('drafts-send-confirmed').click();
    await expect(page.getByText(`Sent ${going}.`)).toBeVisible({ timeout: 20_000 });
    await expect(rows(page)).toHaveCount(before - going);
  });
});

test("drafts started on a person's page: picked, starred and sent with the rest, and what cannot go stays", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1680, height: 1000 });
  await sendsItself(page);
  await loadDemo(page);
  await startSome(page, 2);
  await openDrafts(page);
  const row = (id: string) => page.locator(`[data-row="${id}"]`);
  // Cmd or Ctrl on a row picks it, the way it does in any list
  await row('started-0')
    .getByTestId('drafts-row')
    .click({ modifiers: ['ControlOrMeta'] });
  await row('started-1')
    .getByTestId('drafts-row')
    .click({ modifiers: ['ControlOrMeta'] });
  await row('started-2')
    .getByTestId('drafts-row')
    .click({ modifiers: ['ControlOrMeta'] });
  await row('started-3')
    .getByTestId('drafts-row')
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(count(page)).toHaveText('4 selected');
  await page.getByTestId('drafts-pick-send').click();
  await expect(page.getByTestId('drafts-send-who').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('drafts-send-stays')).toHaveText(
    'Not sent: 1 needs a line from you, 1 is already open elsewhere.',
  );
  await page.getByTestId('drafts-send-confirmed').click();
  await expect(page.getByText('Sent 2.')).toBeVisible({ timeout: 20_000 });
  await expect(row('started-0')).toHaveCount(0);
  await expect(row('started-2')).toBeVisible();
  await expect(row('started-3')).toBeVisible();
  // the one opened elsewhere goes and comes back as it was
  await row('started-3').hover();
  await row('started-3').getByTestId('pick-draft').click();
  await page.getByTestId('drafts-pick-delete').click();
  await expect(row('started-3')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row('started-3').getByTestId('drafts-row')).toHaveAttribute('data-message', 'handed_off');
});

test.describe('Drafts, stacked', () => {
  test('a started draft: a press opens it, and picks it once Select is on', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await sendsItself(page);
    await loadDemo(page);
    await startSome(page, 2);
    await openDrafts(page);
    const rows = page.getByTestId('started-draft');
    await page.getByTestId('drafts-select').click();
    await rows.nth(0).getByTestId('started-draft-toggle').click();
    await expect(count(page)).toHaveText('1 selected');
    await expect(page.getByTestId('started-draft-editor')).toHaveCount(0);
    await page.getByTestId('drafts-pick-clear').click();
    await rows.nth(0).getByTestId('started-draft-toggle').click();
    await expect(page.getByTestId('started-draft-editor')).toHaveCount(1);
  });

  for (const [label, width] of [
    ['a phone', 390],
    ['a small window', 900],
  ] as const)
    test(`${label}: Select, then a press anywhere on a draft picks it`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await sendsItself(page);
      await loadDemo(page);
      await openDrafts(page);
      const cards = page.getByTestId('drafts-to-send').getByTestId('card-head');
      await expect(cards.first()).toBeVisible();
      await page.getByTestId('drafts-select').click();
      const press = page.getByTestId('card-pick');
      await press.nth(0).click();
      await press.nth(1).click();
      await expect(count(page)).toHaveText('2 selected');
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(over).toBeLessThanOrEqual(1);
      const n = await cards.count();
      await page.getByTestId('drafts-pick-delete').click();
      await expect(cards).toHaveCount(n - 2);
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(cards).toHaveCount(n);
    });
});
