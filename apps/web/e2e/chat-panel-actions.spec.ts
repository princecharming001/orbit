import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * Plan 42: a card's step does its work beside the chat, not as another message in it. "Write to Lena", "Ask Arnav
 * for an intro", "Find warm routes" run at once and open their card in the side panel: the thread gets no new turn,
 * the step reads as done, and tapping it again opens the same card instead of writing a second one. A card's steps
 * are the suggestion pills under its answer. The real engine
 * in router mode on the demo account. CHAT_SHOTS_DIR, when set, receives chat-panel-*.png.
 */
const SHOTS = process.env.CHAT_SHOTS_DIR;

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

const panel = (page: Page) => page.getByTestId('panel');

/** Drafts to three people: the card in the thread, each draft a row that opens in place. */
async function followUpEach(page: Page) {
  await ask(page, 'Draft a message to each of: Hannah Brooks, Lena Novak and Maya Chen');
  const card = page.getByTestId('result-drafts').last();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('queue-row').first()).toBeVisible({ timeout: 30_000 });
  return card;
}

/** A LinkedIn search for mentors (the demo's live LinkedIn), with its first two people picked. */
async function pickTwo(page: Page) {
  await ask(page, 'Connect my LinkedIn.');
  const widget = page.getByTestId('setup-linkedin');
  await widget.getByTestId('linkedin-live-connect').click();
  await expect(widget.getByTestId('linkedin-live-connected')).toContainText('Synced live', {
    timeout: 20_000,
  });
  await ask(page, 'find me mentors at Stripe');
  const list = page.getByTestId('result-list').last();
  await expect(list).toBeVisible({ timeout: 20_000 });
  const boxes = list.getByTestId('find-pick');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  return list;
}
const turns = (page: Page) => page.getByTestId('turn-user');
/** The row of suggestion pills under the newest answer: the model's own and the steps its cards offer. */
const suggestions = (page: Page) => page.getByTestId('turn-assistant').last().getByTestId('result-choices');

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${SHOTS}/chat-panel-${name}.png` });
}

test.describe('Card buttons open beside the chat (plan 42)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a next step writes the draft in the side panel, with no new message, and opens it again', async ({
    page,
  }) => {
    await home(page);
    await ask(page, 'who do I know at Ramp');
    const company = page.getByTestId('result-company').last();
    await expect(company).toBeVisible({ timeout: 20_000 });
    const before = await turns(page).count();
    // the card's steps are the turn's suggestion pills, under the answer: none is drawn inside the card
    await expect(company.getByTestId('next-step')).toHaveCount(0);
    await expect(company).not.toContainText(/next steps/i);
    const row = suggestions(page);
    await expect(row).toHaveAttribute('aria-label', 'Suggestions');
    const write = row.locator('[data-testid="next-step"][data-mode="panel"]').first();
    await expect(write).toBeVisible();
    const label = (await write.innerText()).trim();
    expect(label).toMatch(/^Write to /);
    await write.click();
    // the draft card, beside the chat, titled for what the step did
    await expect(panel(page)).toBeVisible({ timeout: 20_000 });
    const result = panel(page).getByTestId('panel-result');
    await expect(result).toHaveAttribute('data-kind', 'draft');
    await expect(page.getByTestId('panel-title')).toHaveText(/^Draft to /);
    // a card, not a page: there is no page to open it as
    await expect(page.getByTestId('panel-open-page')).toHaveCount(0);
    // the thread is as it was: no new message, no new turn
    expect(await turns(page).count()).toBe(before);
    await expect(page.getByTestId('turn-working')).toHaveCount(0);
    // the step reads as done, and says where it went
    const done = row.locator('[data-testid="next-step"][data-mode="panel"]').first();
    await expect(done).toHaveAttribute('data-state', 'done');
    await expect(done).toContainText(/Draft to .*Open/);
    await shot(page, 'draft-open');
    // closing and tapping again opens the same draft, never a second one
    await page.getByTestId('panel-close').click();
    await expect(panel(page)).toHaveCount(0);
    const drafts = await page.evaluate(async () => {
      const req = indexedDB.open('orbit');
      const db: IDBDatabase = await new Promise((r) => {
        req.onsuccess = () => r(req.result);
      });
      return new Promise<number>((r) => {
        const q = db.transaction('outbound').objectStore('outbound').count();
        q.onsuccess = () => r(q.result);
      });
    });
    await done.click();
    await expect(panel(page).getByTestId('panel-result')).toHaveAttribute('data-kind', 'draft');
    const after = await page.evaluate(async () => {
      const req = indexedDB.open('orbit');
      const db: IDBDatabase = await new Promise((r) => {
        req.onsuccess = () => r(req.result);
      });
      return new Promise<number>((r) => {
        const q = db.transaction('outbound').objectStore('outbound').count();
        q.onsuccess = () => r(q.result);
      });
    });
    expect(after).toBe(drafts);
    expect(await turns(page).count()).toBe(before);
    // a refresh keeps the panel's card (it is read back from what the tap recorded)
    await page.goto(page.url().replace(/\/orbit\?/, '/orbit/?'));
    await expect(panel(page).getByTestId('panel-result')).toHaveAttribute('data-kind', 'draft', {
      timeout: 20_000,
    });
  });

  test('picked people: routes to each open beside the chat at once, and the draft is written right there', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await home(page);
    const list = await pickTwo(page);
    const before = await turns(page).count();
    const routes = list.getByTestId('selection-step').filter({ hasText: 'Add and find routes' });
    await expect(routes).toHaveAttribute('data-mode', 'panel');
    await routes.click();
    // the panel opens at once on the run: each person named while their routes are looked up
    const result = panel(page).getByTestId('panel-result');
    await expect(result).toHaveAttribute('data-kind', 'routes_many', { timeout: 10_000 });
    await shot(page, 'routes-loading');
    await expect(result.getByTestId('routes-many-person')).toHaveCount(2, { timeout: 30_000 });
    await expect(result).not.toHaveAttribute('data-pending', 'true');
    expect(await turns(page).count()).toBe(before);
    // the pill says what it did, and opens it again
    await expect(
      list.getByTestId('selection-step').filter({ hasText: /^Added, routes to 2 people/ }),
    ).toBeVisible();
    // each person once, the way in said plainly, one clear button; no "Next steps" header
    const first = result.getByTestId('routes-many-person').first();
    await expect(first.getByTestId('routes-person-name')).toHaveCount(1);
    await expect(first.getByTestId('routes-primary')).toBeVisible();
    await expect(result).not.toContainText(/next steps/i);
    await shot(page, 'routes-many');
    // the draft is written under the person, in the same panel, ready to change and send
    await first.getByTestId('routes-primary').click();
    const inline = first.getByTestId('routes-draft');
    await expect(inline).toBeVisible({ timeout: 20_000 });
    await expect(result).toHaveAttribute('data-kind', 'routes_many');
    expect(await turns(page).count()).toBe(before);
    const body = inline.getByTestId('send-list-body');
    if (await body.count()) {
      await expect(body).not.toHaveValue('');
      await shot(page, 'routes-many-then-draft');
      const send = inline.getByTestId('send-list-send');
      if (await send.isEnabled()) {
        await send.click();
        await expect(
          inline.locator(
            '[data-testid="send-list-sent"], [data-testid="send-list-status"], [data-testid="send-list-error"]:not(:empty)',
          ),
        ).toBeVisible({ timeout: 20_000 });
        expect(await turns(page).count()).toBe(before);
        await shot(page, 'sent-from-panel');
      }
    }
  });

  test('drafts to several people open in place in the thread; Send all asks once, then sends every one', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await home(page);
    const card = await followUpEach(page);
    const before = await turns(page).count();
    await expect(card.getByTestId('queue-row')).toHaveCount(3);
    // one opens in place to read and change, with no new message and no panel; its face goes back to the list
    await card.getByTestId('queue-row').first().click();
    await expect(card.getByTestId('queue-open').locator('textarea').first()).not.toHaveValue('');
    await expect(panel(page)).toHaveCount(0);
    expect(await turns(page).count()).toBe(before);
    await shot(page, 'drafts');
    await card.locator('[data-testid="queue-face"][aria-pressed="true"]').click();
    // Send all: one short question, then every one goes on that press, and each row says so
    await expect(card.getByTestId('queue-send-all')).toHaveText('Send all 3');
    await card.getByTestId('queue-send-all').click();
    await card.getByTestId('queue-send-all-no').click();
    await card.getByTestId('queue-send-all').click();
    await card.getByTestId('queue-send-all-yes').click();
    for (const row of await card.getByTestId('queue-row').all())
      await expect(row).toContainText(/Sent|Ready to send/, { timeout: 30_000 });
    await expect(card).not.toContainText('Not sent');
    await expect(card.getByTestId('queue-send-all')).toHaveCount(0);
    await shot(page, 'drafts-sent');
    expect(await turns(page).count()).toBe(before);
  });

  test('on a phone: the routes and the drafts read cleanly at 390 wide', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await home(page);
    const list = await pickTwo(page);
    await list.getByTestId('selection-step').filter({ hasText: 'Add and find routes' }).click();
    const result = panel(page).getByTestId('panel-result');
    await expect(result.getByTestId('routes-many-person')).toHaveCount(2, { timeout: 30_000 });
    // nothing runs off the side
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await wide()).toBeLessThanOrEqual(1);
    await shot(page, 'phone-routes');
    await result.getByTestId('routes-many-person').first().getByTestId('routes-primary').click();
    await expect(result.getByTestId('routes-draft').first()).toBeVisible({ timeout: 20_000 });
    expect(await wide()).toBeLessThanOrEqual(1);
    await shot(page, 'phone-routes-draft');
    await page.getByTestId('panel-close').click();
    const drafts = await followUpEach(page);
    await drafts.getByTestId('queue-row').first().click();
    await expect(drafts.getByTestId('queue-open').locator('textarea').first()).toBeVisible();
    expect(await wide()).toBeLessThanOrEqual(1);
    await shot(page, 'phone-drafts');
  });

  test('without a panel to show it (a phone-sized screen still has one): the step never sends a message', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await home(page);
    await ask(page, 'who do I know at Ramp');
    const company = page.getByTestId('result-company').last();
    await expect(company).toBeVisible({ timeout: 20_000 });
    const before = await turns(page).count();
    await suggestions(page).locator('[data-testid="next-step"][data-mode="panel"]').first().click();
    await expect(panel(page).getByTestId('panel-result')).toHaveAttribute('data-kind', 'draft', {
      timeout: 20_000,
    });
    expect(await turns(page).count()).toBe(before);
    await shot(page, 'phone-draft');
  });
});
