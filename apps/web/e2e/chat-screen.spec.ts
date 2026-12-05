import path from 'node:path';
import { expect, type Page, type Route, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The chat screen itself (the chat-screen audit): the phone's history and New chat, a saved key that stops working, the
 * answer's size and where the thread lands, Retry and Copy, the Roles table's selection, the phone layout.
 *
 * Everything runs on the router (no key) or on a made-up key whose every call is answered here, never by Anthropic.
 * Screenshots are written only when CHAT_SCREEN_SHOTS names a folder.
 */
const SHOTS = process.env.CHAT_SCREEN_SHOTS;
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const composer = (page: Page) => page.getByTestId('composer-input');
async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await composer(page).fill(text);
  await page.keyboard.press('Enter');
}
async function home(page: Page) {
  await loadDemo(page);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
}

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-expose-headers': '*',
};

test.describe('a saved key Anthropic turns down (CH-11)', () => {
  test('the chat still answers, says the key did not work, and the card removes it', async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      (window as unknown as { __ORBIT_ANTHROPIC_KEY__?: string }).__ORBIT_ANTHROPIC_KEY__ =
        'sk-ant-e2e-turned-down-0123456789abcdef';
    });
    let asked = 0;
    // every call to Anthropic is answered here, as Anthropic answers a key it does not know
    await page.route('https://api.anthropic.com/**', (r: Route) => {
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      asked++;
      return r.fulfill({
        status: 401,
        headers: { ...cors, 'request-id': `req_e2e_${asked}` },
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'error',
          error: { type: 'authentication_error', message: 'invalid x-api-key' },
        }),
      });
    });
    await home(page);
    await expect(page.getByTestId('composer-mode')).not.toContainText('AI off');
    await ask(page, 'who went quiet');
    // an answer, where the audit saw "This needs a Claude key" for every message
    await expect(page.getByTestId('result-pipeline')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('turn-error')).toHaveCount(0);
    await expect(page.getByTestId('turn-assistant').last()).not.toContainText('needs a Claude key');
    const note = page.getByTestId('key-note');
    await expect(note).toContainText('The key you saved did not work');
    await shot(page, 'ch11-after-answer-1280');
    // the next message does not ask Anthropic again
    const before = asked;
    await ask(page, 'show my pipeline');
    await expect(page.getByTestId('turn-assistant')).toHaveCount(2, { timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    expect(asked).toBe(before);
    // the card with the field and Remove key opens in the chat
    await page.getByTestId('key-note-fix').click();
    const card = page.getByTestId('setup-claude_key');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('claude-key-turned-down')).toBeVisible();
    await shot(page, 'ch11-after-card-1280');
    expect(await page.content()).not.toContain('sk-ant-e2e-turned-down');
    await card.getByTestId('claude-key-remove').click();
    await expect(card.getByTestId('claude-key-result')).toContainText('Key removed');
    await expect(page.getByTestId('key-note')).toHaveCount(0);
    await expect(page.getByTestId('composer-mode')).toContainText('AI off');
  });
});

test.describe('the phone has a history and a New chat (CH-10)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('History lists earlier chats and opens one, New chat starts on purpose, and the Chat tab keeps the chat', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await home(page);
    await expect(page.getByTestId('mobile-history')).toBeVisible();
    await expect(page.getByTestId('mobile-new-chat')).toBeVisible();
    await ask(page, 'who has gone quiet on me');
    await expect(page.getByTestId('result-pipeline')).toBeVisible({ timeout: 60_000 });
    // the Orbit tab goes back to this chat; it does not end it
    await page.getByTestId('tab-bar').getByRole('link', { name: 'People' }).click();
    await page.getByTestId('tab-bar').getByRole('link', { name: 'Orbit' }).click();
    await expect(page.getByTestId('result-pipeline')).toBeVisible();
    // New chat on purpose
    await page.getByTestId('mobile-new-chat').click();
    await expect(page.getByTestId('greeting')).toBeVisible();
    await ask(page, 'show my pipeline');
    await expect(page.getByTestId('turn-assistant')).toHaveCount(1, { timeout: 60_000 });
    // History: both chats, as a dialog; a row opens its chat and the sheet closes
    await page.getByTestId('mobile-history').click();
    const sheet = page.getByTestId('history-sheet');
    await expect(sheet.getByRole('dialog', { name: 'History' })).toBeVisible();
    await expect(sheet.getByTestId('recent-item')).toHaveCount(2);
    await shot(page, 'ch10-after-history-sheet-390');
    await sheet.getByTestId('recent-item').filter({ hasText: /quiet/i }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('turn-user').first()).toContainText(/quiet/i);
    // Escape closes the sheet and the focus goes back to the button that opened it
    await page.getByTestId('mobile-history').click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('mobile-history')).toBeFocused();
  });
});

test.describe('a company card (CH-15)', () => {
  test('draws each person once, and its numbers count the rows it draws', async ({ page }) => {
    test.setTimeout(150_000);
    await home(page);
    for (const company of ['Stripe', 'McKinsey', 'Figma']) {
      await ask(page, `who do I know at ${company}`);
      const card = page.getByTestId('result-company').last();
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('composer-stop')).toHaveCount(0);
      const more = card.getByRole('button', { name: /^Show all/ });
      if (await more.count()) await more.click();
      const people = card.getByTestId('company-people');
      const names = await people
        .locator('a[aria-label]')
        .evaluateAll((els) =>
          els.map((e) => (e.getAttribute('aria-label') ?? '').replace('The ways to ', '')),
        );
      expect(names.length, company).toBeGreaterThan(0);
      // nobody twice, in the list or again under "Warm intros"
      expect(new Set(names).size, company).toBe(names.length);
      const warm = await card.getByTestId('warm-intros').allInnerTexts();
      for (const n of names)
        expect(warm.join(' '), `${company}: ${n} again under Warm intros`).not.toContain(n);
      // the numbers are the rows: people you know, and the ways in through others
      const via = await card.getByTestId('company-via').count();
      const known = await card.getByTestId('company-known').count();
      const stats = await card.locator('[data-testid="company-stats"] > div').allInnerTexts();
      const num = (re: RegExp) => Number(/\d+/.exec(stats.find((s) => re.test(s)) ?? '0')?.[0] ?? 0);
      expect(num(/know/), company).toBe(known);
      const warmRows = await card.getByTestId('warm-intros').locator('li').count();
      expect(num(/way/), company).toBe(via + warmRows);
      // no count on the map button: the Map counts its own way
      await expect(card.getByTestId('company-see-all')).toHaveText('See them on the map');
      if (company === 'Stripe') await shot(page, 'ch15-after-stripe-1280');
      await page.getByTestId('new-chat').click();
      await expect(page.getByTestId('greeting')).toBeVisible();
    }
  });
});

test.describe('Roles in the chat (CH-23)', () => {
  test('rows the student ticks get Save and Not for me', async ({ page }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    // the roles the chat lists are the ones Roles found
    await page.goto('roles');
    await page.getByTestId('profile-read').click();
    await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('profile-find').click();
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('roles-reading')).toHaveCount(0, { timeout: 60_000 });
    await page.goto('');
    await expect(page.getByTestId('greeting')).toBeVisible();
    await ask(page, 'What roles fit me?');
    const card = page.getByTestId('result-roles');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0, { timeout: 30_000 });
    const rows = card.getByTestId('role-row');
    const count = await rows.count();
    expect(count).toBeGreaterThan(2);
    // a tick used to do nothing at all
    await expect(card.getByTestId('roles-selection-bar')).toHaveCount(0);
    const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
    await card.getByTestId('role-pick').nth(0).click();
    await card.getByTestId('role-pick').nth(1).click();
    const bar = card.getByTestId('roles-selection-bar');
    await expect(bar).toBeVisible();
    await expect(bar.getByTestId('selection-count')).toHaveText('2 picked');
    await shot(page, 'ch23-after-ticked-1280');
    await bar.getByTestId('roles-save-picked').click();
    await expect(bar).toHaveCount(0);
    for (const id of ids.slice(0, 2))
      await expect(card.locator(`[data-id="${id}"]`).getByTestId('role-save')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    await expect(card.locator(`[data-id="${ids[2]}"]`).getByTestId('role-save')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    // Not for me takes the ticked role off the card
    await card.getByTestId('role-pick').nth(2).click();
    await card.getByTestId('roles-dismiss-picked').click();
    await expect(rows).toHaveCount(count - 1);
    await expect(card.locator(`[data-id="${ids[2]}"]`)).toHaveCount(0);
    await shot(page, 'ch23-after-saved-1280');
  });
});

/** Where a box sits in the thread's window: its top and bottom measured from the window's top. */
async function inWindow(page: Page, box: ReturnType<Page['getByTestId']>) {
  const [win, b] = await Promise.all([page.getByTestId('thread-scroll').boundingBox(), box.boundingBox()]);
  return { top: b!.y - win!.y, bottom: b!.y + b!.height - win!.y, height: win!.height };
}

test.describe('the thread lands on the question (CH-14, CH-29)', () => {
  test('a tall answer is read from its top, and sending from a scrolled-up thread comes to the new question', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'who do I know at Stripe');
    const card = page.getByTestId('result-company');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    // the question is at the top of the window and the card's header is under it, where it was 324px above the fold
    await expect
      .poll(async () => (await inWindow(page, page.getByTestId('turn-user').last())).top)
      .toBeLessThan(80);
    expect((await inWindow(page, page.getByTestId('turn-user').last())).top).toBeGreaterThanOrEqual(-1);
    const header = await inWindow(page, card);
    expect(header.top).toBeGreaterThan(0);
    expect(header.top).toBeLessThan(220);
    // no "Latest" pill over the card when the student is where the answer begins
    await expect(page.getByTestId('jump-latest')).toHaveCount(0);
    await shot(page, 'ch14-after-stripe-1280');
    // a second answer, then up to the first and send a third from there
    await ask(page, 'who went quiet');
    await expect(page.getByTestId('turn-assistant')).toHaveCount(2, { timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    const scroller = page.getByTestId('thread-scroll');
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await expect(page.getByTestId('jump-latest')).toBeVisible();
    await ask(page, 'show my pipeline');
    await expect(page.getByTestId('turn-assistant')).toHaveCount(3, { timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    // scrollTop was 0 before and after; now the new question is in the window
    await expect
      .poll(async () => {
        const q = await inWindow(page, page.getByTestId('turn-user').last());
        return q.top >= -1 && q.bottom <= q.height;
      })
      .toBe(true);
    await shot(page, 'ch29-after-scrollup-send-1280');
    // the pill takes the student to the end when they ask for it
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await page.getByTestId('jump-latest').click();
    await expect(page.getByTestId('jump-latest')).toHaveCount(0);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test('the answer is read from its top there too', async ({ page }) => {
      test.setTimeout(120_000);
      await home(page);
      await ask(page, 'who do I know at Stripe');
      const card = page.getByTestId('result-company');
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('composer-stop')).toHaveCount(0);
      await expect
        .poll(async () => (await inWindow(page, page.getByTestId('turn-user').last())).top)
        .toBeLessThan(80);
      const header = await inWindow(page, card);
      expect(header.top).toBeGreaterThan(0);
      expect(header.top).toBeLessThan(200);
      await shot(page, 'ch14-after-stripe-390');
    });
  });
});

test.describe('the phone layout (CH-28)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the AI off note fits under the header, the thread has the room, tables say they go on, buttons fit a thumb', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await home(page);
    // the grey line under the composer says what to type and has no link: with no Claude in this copy Settings has
    // nothing to turn on (F-4), so there is no target for a thumb to miss, and the line fits the screen
    const note = page.getByTestId('router-note');
    await expect(note).toHaveText('Type a company or a name, or tap a button.');
    await expect(note.getByRole('link')).toHaveCount(0);
    const noteBox = (await note.boundingBox())!;
    expect(noteBox.x).toBeGreaterThanOrEqual(0);
    expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(390);
    // the AI off note opens inside the page, its title under the banner and not half covered by it
    await page.getByTestId('composer-mode').click();
    const menu = page.getByTestId('mode-menu');
    await expect(menu).toBeVisible();
    const main = (await page.locator('main').boundingBox())!;
    await expect.poll(async () => (await menu.boundingBox())!.y).toBeGreaterThanOrEqual(main.y);
    await shot(page, 'ch28-after-templates-390');
    await page.getByTestId('composer-mode').click();
    await expect(menu).toHaveCount(0);
    // drafts: Send, Remove, the fold and Send all are 44px on a phone
    await ask(page, 'write emails to people at Stripe');
    await expect(page.getByTestId('send-list-item').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    // three or more start as rows: the first opens in place
    if (await page.getByTestId('send-list-open').count())
      await page.getByTestId('send-list-open').first().click();
    await expect(page.getByTestId('send-list-send').first()).toBeVisible();
    const ids = ['send-list-send', 'send-list-remove', 'send-list-send-all'];
    if (await page.getByTestId('send-list-toggle').count()) ids.push('send-list-toggle');
    for (const id of ids) {
      const b = (await page.getByTestId(id).first().boundingBox())!;
      expect(b.height, id).toBeGreaterThanOrEqual(44);
    }
    // in a conversation the fixed-commands line is gone, and the thread keeps the room
    await expect(page.getByTestId('router-note')).toBeHidden();
    await shot(page, 'ch28-after-drafts-390');
    // (changed on purpose: the people table in a chat card used to be wider than a phone and fade at its right edge
    // until it was scrolled; it now lays its columns out for the card, so there is nothing to scroll to and no fade)
    await page.getByTestId('mobile-new-chat').click();
    await ask(page, 'Cornell alumni at Stripe');
    const table = page.getByTestId('find-results');
    await expect(table).toBeVisible({ timeout: 60_000 });
    await expect(table).toHaveAttribute('data-layout', /^under/);
    await expect(table).not.toHaveAttribute('data-more', /.*/);
    const fit = await table.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(fit.scroll, `table scrolls: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(fit.client + 1);
    await shot(page, 'ch28-after-table-390');
  });
});

/** The people a company card lists: each row is a link that opens the ways to them (the Map) in the side panel. */
const firstPerson = (page: Page) =>
  page.getByTestId('result-company').last().locator('a[aria-label^="The ways to"]');
/** The card's own link to the company page, a second page for the panel to hold. */
const companyPage = (page: Page) =>
  page.getByTestId('result-company').last().getByRole('link', { name: 'Company', exact: true });

test.describe('the side panel and its sheet (CH-34)', () => {
  test('closing gives focus back to the link, and the tab strip is only this chat and this opening', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await home(page);
    await ask(page, 'who do I know at Stripe');
    await expect(page.getByTestId('result-company')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    const company = companyPage(page);
    await company.click();
    await expect(page.getByTestId('panel')).toBeVisible();
    // Escape closes it (the Map keeps the key for itself, so this is a page that is not the Map), and focus is back
    // on the link that was clicked
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('panel')).toHaveCount(0);
    await expect(company).toBeFocused();
    // two pages open: a tab strip; closed and opened again with one page: no strip, the earlier pages are gone
    await company.click();
    await firstPerson(page).nth(0).click();
    await expect(page.getByTestId('panel-tabs').getByRole('tab')).toHaveCount(2);
    await shot(page, 'ch34-after-tabs-1280');
    await page.getByTestId('panel-close').click();
    await expect(page.getByTestId('panel')).toHaveCount(0);
    await expect(company).toBeFocused();
    await firstPerson(page).nth(1).click();
    await expect(page.getByTestId('panel')).toBeVisible();
    await expect(page.getByTestId('panel-tabs')).toHaveCount(0);
    // a new chat does not carry the earlier pages either
    await page.getByTestId('panel-close').click();
    await page.getByTestId('new-chat').click();
    await ask(page, 'who do I know at Figma');
    await expect(page.getByTestId('result-company')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    await firstPerson(page).nth(0).click();
    await expect(page.getByTestId('panel')).toBeVisible();
    await expect(page.getByTestId('panel-tabs')).toHaveCount(0);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test('the sheet is a dialog with a name, Tab stays inside it, and Escape gives focus back', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await home(page);
      await ask(page, 'who do I know at Stripe');
      await expect(page.getByTestId('result-company')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('composer-stop')).toHaveCount(0);
      const opener = firstPerson(page).nth(0);
      await opener.click();
      const sheet = page.getByRole('dialog').filter({ has: page.getByTestId('panel-body') });
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveAttribute('aria-modal', 'true');
      await expect(sheet).toHaveAttribute('aria-label', /\S/);
      await shot(page, 'ch34-after-sheet-390');
      // the Map fills in after the sheet opens (its chunk, then its data), and the controls Tab walks through change
      // as it does: wait for it, so the walk below is the same on a slow machine as on a fast one
      await expect(sheet.getByTestId('orbit-canvas')).toBeVisible({ timeout: 30_000 });
      await expect(sheet.getByTestId('reach-input')).toBeVisible();
      await expect(sheet.getByTestId('reach-path').first()).toBeVisible({ timeout: 30_000 });
      // Tab goes round inside the sheet, never out to the chat behind it
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab');
        expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('panel')).toHaveCount(0);
      await expect(opener).toBeFocused();
    });

    test('Escape closes the sheet from the map and from its search field, not only from a button', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await home(page);
      await ask(page, 'who do I know at Stripe');
      await expect(page.getByTestId('result-company')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('composer-stop')).toHaveCount(0);
      const opener = firstPerson(page).nth(0);
      const sheet = page.getByRole('dialog').filter({ has: page.getByTestId('panel-body') });
      // the controls Tab can land on depend on how much of the Map has loaded; name them instead of counting Tabs.
      // The Map stands down while the sheet (a dialog) is open, so a key these kept for themselves did nothing.
      for (const control of ['orbit-canvas', 'reach-input']) {
        await opener.click();
        await expect(sheet).toBeVisible();
        const on = sheet.getByTestId(control);
        await expect(on).toBeVisible({ timeout: 30_000 });
        await on.focus();
        await expect(on).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('panel'), `Escape from ${control}`).toHaveCount(0);
        await expect(opener).toBeFocused();
      }
    });
  });
});

test.describe('the first answer (CH-30)', () => {
  test('the other pages download between answers, not while one is being worked out', async ({ page }) => {
    test.setTimeout(150_000);
    // the browser's idle moments come a second apart, so the downloads spread over the test instead of ending first
    await page.addInitScript(() => {
      (window as unknown as { requestIdleCallback: unknown }).requestIdleCallback = (
        cb: (d: object) => void,
      ) => window.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 1000);
    });
    const downloads: string[] = [];
    page.on('request', (r) => {
      const m =
        /\/assets\/(People|Person|Inbox|Discover|Settings|Chats|Company|Friends|MapPage|NotesNew|Roles)[-\w]*\.js/.exec(
          r.url(),
        );
      if (m) downloads.push(m[1]!);
    });
    await loadDemo(page, { clock: false, query: '?fakeEngine=1' });
    await composer(page).fill('Run the slow tool please');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('turn-working')).toBeVisible();
    // one may already be on its way when the question is sent; then none for as long as the answer takes
    await page.waitForTimeout(300);
    const during = downloads.length;
    expect(during, 'the downloads were not all done before the question').toBeLessThan(6);
    await page.waitForTimeout(4_500);
    expect(downloads.length).toBe(during);
    await page.evaluate(() =>
      (window as unknown as { __fakeChat: { release: () => void } }).__fakeChat.release(),
    );
    await expect(page.getByText('These are the people who fit what you asked for.')).toBeVisible();
    // and they carry on once it is done
    await expect.poll(() => downloads.length, { timeout: 20_000 }).toBeGreaterThan(during);
  });
});

test.describe('Retry and Copy (CH-24)', () => {
  test('Retry asks again in the answer place, and Copy takes the whole answer', async ({ page }) => {
    test.setTimeout(120_000);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await home(page);
    await ask(page, 'who do I know at Stripe');
    const answer = page.getByTestId('turn-assistant').last();
    await expect(answer.getByTestId('result-company')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    await answer.hover();
    await answer.getByRole('button', { name: 'Copy' }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    // the people the card lists are in it, not only its headline
    expect(copied.split('\n').length).toBeGreaterThan(3);
    expect(copied).toContain('Maya Chen');
    await shot(page, 'ch24-after-copy-1280');
    // Retry replaces the answer; the question is drawn once
    await answer.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    await expect(page.getByTestId('turn-user')).toHaveCount(1);
    await expect(page.getByTestId('turn-assistant')).toHaveCount(1);
    await expect(page.getByTestId('result-company')).toBeVisible();
    await shot(page, 'ch24-after-retry-1280');
  });
});
