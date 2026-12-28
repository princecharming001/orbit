import { expect, type Page, test } from '@playwright/test';
import { loadDemo as sharedLoadDemo } from './helpers';

/**
 * The chat home against the scripted FakeChatEngine (`?fakeEngine=1`, honoured only under automation; see
 * src/chat/testing/fakeEngine.ts for the script). CHAT_SHOTS_DIR, when set, receives the layout screenshots.
 */
const SHOTS = process.env.CHAT_SHOTS_DIR;
const shot = (page: Page, name: string) =>
  SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();

const loadDemo = (page: Page, query = '?fakeEngine=1') => sharedLoadDemo(page, { query });

async function home(page: Page, query?: string) {
  await loadDemo(page, query);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
}

const composer = (page: Page) => page.getByTestId('composer-input');
async function ask(page: Page, text: string) {
  // a turn still streaming keeps the composer's text and ignores Enter: wait for it to end first
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await composer(page).fill(text);
  await page.keyboard.press('Enter');
}

type FakeCall = { method: string; args: unknown[] };
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __fakeChat: { calls: FakeCall[] } }).__fakeChat.calls);

async function noOverflow(page: Page, label: string) {
  const over = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - window.innerWidth,
    body: document.body.scrollWidth - window.innerWidth,
  }));
  expect(over.doc, `${label}: page overflow`).toBeLessThanOrEqual(1);
  expect(over.body, `${label}: body overflow`).toBeLessThanOrEqual(1);
}

/** Every element whose text is cut off by its own box (a clipped label) inside the given root. */
async function clipped(page: Page, root: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const out: string[] = [];
    const host = document.querySelector(sel);
    if (!host) return out;
    for (const el of host.querySelectorAll<HTMLElement>('h1, p, span, button, a, div')) {
      if (!el.textContent?.trim() || el.children.length > 0) continue;
      const cs = getComputedStyle(el);
      if (cs.textOverflow === 'ellipsis' || cs.overflow === 'hidden' || cs.visibility === 'hidden') continue;
      if (el.scrollWidth > el.clientWidth + 2 && cs.whiteSpace === 'nowrap')
        out.push(el.textContent.trim().slice(0, 40));
    }
    return out;
  }, root);
}

test.describe('Chat home', () => {
  test('home layout: rail, greeting, composer, chips, Temporary pill and tooltips', async ({ page }) => {
    await home(page);
    await shot(page, 'e2e-laptop-home');
    const rail = page.getByTestId('rail');
    // the sidebar opens labelled (Orbit mark, Collapse, Search, New chat, People, Drafts, Conversations, a divider, Map,
    // Discover, Settings and the account card at the bottom); every item names itself. Today and Pipeline are gone.
    expect((await rail.boundingBox())!.width).toBe(248);
    for (const name of ['Collapse sidebar', 'New chat'])
      await expect(rail.getByRole('button', { name })).toBeVisible();
    for (const name of ['People', 'Drafts', 'Conversations', 'Map', 'Discover', 'Settings'])
      await expect(rail.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible();
    // Friends needs an Orbit account: the demo keeps everything in this browser, so it is not in the sidebar (NU-15)
    await expect(rail.getByRole('link', { name: /^Friends/ })).toHaveCount(0);
    await expect(rail.getByRole('link', { name: /^Chats/ })).toHaveCount(0);
    await expect(rail.getByTestId('search-button')).toBeVisible();
    for (const name of ['Today', 'Pipeline'])
      await expect(rail.getByRole('link', { name: new RegExp(`^${name}`) })).toHaveCount(0);
    await expect(rail.getByTestId('account-row')).toContainText('Alex Rivera');
    // in order: People, Drafts and Conversations above the divider, Map and Discover under it
    const order = await rail
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link')
      .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    // plan 23 §4.4: Conversations sits under Drafts
    // plan 44: Roles sits after Discover (on for the demo student)
    expect(order).toEqual(['People', 'Drafts', 'Conversations', 'Map', 'Discover', 'Roles', 'Comments']);
    // the greeting, one line, with the first name
    const greeting = page.getByTestId('greeting');
    await expect(greeting).toHaveText(/^Hey Alex, what’s on your mind today\?$/);
    expect(await greeting.evaluate((el) => getComputedStyle(el).fontSize)).toBe('36px');
    expect((await greeting.boundingBox())!.height).toBeLessThan(50);
    // the composer with its controls
    await expect(composer(page)).toHaveAttribute('placeholder', 'Message Orbit');
    await expect(composer(page)).toBeFocused();
    await expect(page.getByTestId('composer-add')).toBeVisible();
    await expect(page.getByTestId('composer-mode')).toHaveText(/AI off/);
    await expect(page.getByTestId('composer-mic')).toBeVisible();
    expect((await page.getByTestId('composer').boundingBox())!.width).toBeLessThanOrEqual(980);
    // one row of four chips
    const chips = page.getByTestId('chips').getByRole('button');
    await expect(chips).toHaveCount(4);
    await expect(chips.first()).toHaveText('Who should I message today');
    await expect(chips.last()).toHaveText('Show my pipeline');
    const rows = await chips.evaluateAll(
      (els) => new Set(els.map((e) => e.getBoundingClientRect().top)).size,
    );
    expect(rows).toBe(1);
    // no count of drafts and no small print: the greeting, the box and the chips are the page
    await expect(page.getByTestId('disclaimer')).toHaveCount(0);
    await expect(page.getByTestId('home-status')).toHaveCount(0);
    await expect(page.getByTestId('temporary-toggle')).toHaveText(/Temporary/);
    // the + menu lists the four attachments
    await page.getByTestId('composer-add').click();
    const menu = page.getByTestId('attach-menu');
    for (const item of ['Add a note', 'Upload resume', 'Import LinkedIn connections', 'Paste an email'])
      await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    // Enter sends, Shift+Enter makes a new line
    await composer(page).fill('first line');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('second line');
    await expect(composer(page)).toHaveValue('first line\nsecond line');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('turn-user')).toHaveText('first line\nsecond line');
    await expect(composer(page)).toHaveValue('');
    expect(await clipped(page, '[data-testid="chat-thread"]')).toEqual([]);
    // collapsed, it is an icon rail with a tooltip on every item and room for a thumb
    await page.getByTestId('sidebar-toggle').click();
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(64);
    await expect(rail.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
    await expect(rail.getByRole('link', { name: /^people$/i })).toHaveAttribute('data-tip', 'People');
    // the student's avatar opens the account menu (profile and settings, Log out)
    await expect(rail.getByRole('button', { name: 'Alex Rivera' })).toHaveAttribute(
      'data-tip',
      'Alex Rivera',
    );
    expect(
      (await rail.getByRole('link', { name: /^people$/i }).boundingBox())!.height,
    ).toBeGreaterThanOrEqual(44);
  });

  test('a chip runs a tool, shows the status card, renders a card, and the thread survives leaving the page', async ({
    page,
  }) => {
    await home(page);
    await page.getByTestId('chip-pipeline').click();
    await expect(page.getByTestId('turn-user')).toHaveText('Show my pipeline');
    await expect(page.getByTestId('chat-home')).toHaveCount(0);
    const card = page.getByTestId('result-pipeline');
    await expect(card).toBeVisible();
    // a row opens under the faces with where that chat stands; the ringed face goes back to the list. Found by its
    // heading, not by name: who comes first follows closeness, which is still being worked out as the page loads
    await card
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Keep warm' }) })
      .getByTestId('queue-row')
      .click();
    await expect(card.getByTestId('chat-open')).toContainText('Next: Send the thank-you');
    await card.getByTestId('queue-face').and(card.locator('[aria-pressed="true"]')).click();
    await expect(page.getByTestId('turn-assistant')).toContainText('Here is where things stand.');
    expect((await calls(page)).some((c) => c.method === 'runChip' && c.args[1] === 'pipeline')).toBe(true);
    // the hover row on the turn
    await page.getByTestId('turn-assistant').hover();
    const row = page.getByTestId('turn-actions');
    for (const name of ['Copy', 'Retry', 'Good answer', 'Bad answer'])
      await expect(row.getByRole('button', { name })).toBeVisible();
    // Open in app shows the page in the side panel; the conversation stays beside it
    await card.getByTestId('open-in-app').click();
    await expect(page.getByTestId('panel-title')).toHaveText('People');
    await expect(page.getByTestId('result-pipeline')).toBeVisible();
    await page.getByTestId('panel-close').click();
    await expect(page).toHaveURL(/\/orbit\/$/);
    // leaving to a real page via the rail and coming back keeps the thread
    await page
      .getByTestId('rail')
      .getByRole('link', { name: /^people$/i })
      .click();
    await expect(page).toHaveURL(/\/people$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/orbit\/$/);
    await expect(page.getByTestId('result-pipeline')).toBeVisible();
    await expect(page.getByTestId('turn-user')).toHaveText('Show my pipeline');
    // New chat clears the thread; the conversation stays in history
    await page.getByTestId('new-chat').click();
    await expect(page.getByTestId('greeting')).toBeVisible();
    // "Add a note" in the + menu is a box to type or paste into (no file picker), and what is typed goes to the engine
    await page.getByTestId('composer-add').click();
    await page.getByRole('menuitem', { name: 'Add a note' }).click();
    await expect(page.getByTestId('typed-box')).toBeVisible();
    await expect(page.getByTestId('typed-save')).toBeDisabled();
    await page.getByTestId('typed-input').fill('Priya said to ship in week one.');
    await page.getByTestId('typed-save').click();
    await expect(page.getByTestId('turn-user')).toHaveText('Note: Priya said to ship in week one.');
    await expect(page.getByTestId('result-note')).toBeVisible();
    await expect(page.getByTestId('typed-box')).toHaveCount(0);
    const typed = (await calls(page)).find((c) => c.method === 'attach')!;
    expect(typed.args[2]).toBe('note');
    expect((typed.args[1] as { name: string }).name).toBe('Pasted note.txt');
    // a file is one tap away from the same box, and still goes to the engine
    await page.getByTestId('composer-add').click();
    await page.getByRole('menuitem', { name: 'Add a note' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('typed-file').click();
    await (await chooser).setFiles({
      name: 'chat-notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Priya said to ship in week one.'),
    });
    await expect(page.getByTestId('turn-user').last()).toHaveText('Attached a note: chat-notes.txt');
    const attach = (await calls(page)).filter((c) => c.method === 'attach')[1]!;
    expect(attach.args[2]).toBe('note');
    expect((attach.args[1] as { name: string }).name).toBe('chat-notes.txt');
  });

  test('a turn that looked many things up reads as one quiet line of work, then the answer', async ({
    page,
  }) => {
    await home(page);
    await ask(page, 'find me small business owners who live in their texts');
    const turn = page.getByTestId('turn-assistant');
    await expect(turn).toContainText('Your best three', { timeout: 30_000 });
    const work = page.getByTestId('work-log');
    await expect(work).toHaveCount(1);
    await expect(work).toContainText('Looked through 5 things');
    // the lookups and the line between them are folded, the answer is not; the last card of people found stays
    // beside the answer, so a search never ends as words alone
    await expect(turn.getByTestId('result-people')).toHaveCount(1);
    await expect(turn).not.toContainText('Digging a bit wider');
    await shot(page, 'e2e-laptop-work-search');
    await page.getByTestId('work-log-toggle').click();
    await expect(turn.getByTestId('result-people')).toHaveCount(6);
    await expect(page.getByTestId('work-log-items')).toContainText('Digging a bit wider');
  });

  test('a scripted conversation renders every result kind', async ({ page }) => {
    await home(page);
    await ask(page, 'show me everything');
    await expect(page.getByTestId('turn-assistant')).toContainText('That is the whole set', {
      timeout: 30_000,
    });
    // that many lookups read as work: one line, the answer and the cards to act on outside it, the rest a tap away
    await expect(page.getByTestId('work-log-items')).toHaveCount(0);
    await expect(page.getByTestId('result-needs_confirmation')).toBeVisible();
    // the thread landed on the question, so the answer reads from its top (CH-14): it did not scroll to the end of
    // a tall answer, with the question and the card's header above the fold
    const scroller = page.getByTestId('thread-scroll');
    await expect
      .poll(async () => {
        const [box, ask] = await Promise.all([
          scroller.boundingBox(),
          page.getByTestId('turn-user').boundingBox(),
        ]);
        return ask!.y >= box!.y - 1 && ask!.y < box!.y + 80;
      })
      .toBe(true);
    await shot(page, 'e2e-laptop-work-folded');
    await page.getByTestId('work-log-toggle').click();
    for (const kind of [
      'person',
      'people',
      'draft',
      'drafts',
      'pipeline',
      'routes',
      'brief',
      'suggestion',
      'note',
      'facts',
      'company',
      'settings',
      'import',
      'prep',
      'list',
      'needs_confirmation',
    ])
      await expect(page.getByTestId(`result-${kind}`), kind).toBeVisible();
    // a step that failed is the assistant's to work around: with an answer in the turn, the student never sees it
    await expect(page.getByTestId('result-error')).toHaveCount(0);
    await expect(page.getByTestId('thread').getByText('Today', { exact: true })).toBeVisible();
    await expect(page.getByTestId('turn-user')).toHaveCSS('margin-left', /\d/);
    // the draft card is the real editor with the real buttons
    const draft = page.getByTestId('result-draft');
    await expect(draft.getByLabel('Message body')).toBeVisible();
    await expect(draft.getByTestId('draft-copy')).toBeVisible();
    await expect(draft.getByRole('button', { name: /open email to/i })).toBeVisible();
    // the model's notes to itself stay out of the thread unless turned on in Settings
    await expect(page.getByTestId('progress-line')).toHaveCount(0);
    await shot(page, 'e2e-laptop-conversation');
    expect(await clipped(page, '[data-testid="chat-thread"]')).toEqual([]);
    await noOverflow(page, 'conversation');
    // reading on to the end and scrolling back up lets the thread go, and offers a way back
    await scroller.evaluate(async (el) => {
      el.scrollTop = el.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      el.scrollTop = 0;
    });
    await expect(page.getByTestId('jump-latest')).toBeVisible();
    // sending from there lands on the new question (CH-29: the view used to stay put, with only the pill)
    await ask(page, 'hello');
    await expect
      .poll(async () => {
        const [box, ask2] = await Promise.all([
          scroller.boundingBox(),
          page.getByTestId('turn-user').last().boundingBox(),
        ]);
        return ask2!.y >= box!.y && ask2!.y + ask2!.height <= box!.y + box!.height;
      })
      .toBe(true);
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await page.getByTestId('jump-latest').click();
    await expect(page.getByTestId('jump-latest')).toHaveCount(0);
  });

  test('approve a send through the draft card with the edited text, cancel one, and a blocked one stays off', async ({
    page,
  }) => {
    await home(page);
    await ask(page, 'send it');
    const card = page.getByTestId('result-needs_confirmation');
    await expect(card).toContainText('Needs your approval');
    // a summary first (to, from, subject, when); the exact words open below for a read or a change
    await expect(card.getByTestId('confirm-text')).toHaveText(/^Send this email to .+\?$/);
    await expect(card.getByTestId('confirm-facts')).toContainText('To');
    await card.getByTestId('confirm-expand').click();
    const box = card.getByLabel('Message body');
    await box.fill(`${await box.inputValue()}\n\nP.S. Edited in the chat.`);
    const approve = card.getByRole('button', { name: 'Approve & send' });
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(page.getByTestId('turn-decision')).toContainText(/^\s*Approved: Send the thank-you/);
    await expect(page.getByTestId('result-outcome')).toContainText('Opened in your mail app');
    const approved = (await calls(page)).find((c) => c.method === 'approve')!;
    expect(approved.args[0]).toMatch(/^conf_/);
    expect((approved.args[1] as { body: string }).body).toMatch(/P\.S\. Edited in the chat\.$/);
    await expect(card).toHaveCount(0);

    await ask(page, 'send it again');
    const second = page.getByTestId('result-needs_confirmation');
    await second.getByTestId('confirm-cancel').click();
    await expect(second.getByTestId('confirm-decided')).toHaveText(/Cancelled/);
    await expect(page.getByTestId('turn-decision').last()).toContainText('Cancelled: Send the thank-you');
    expect((await calls(page)).some((c) => c.method === 'cancel')).toBe(true);

    await ask(page, 'wipe my data');
    const blocked = page.getByTestId('result-needs_confirmation').last();
    await expect(blocked.getByTestId('confirm-blocked')).toContainText('Export your data first');
    await expect(blocked.getByTestId('confirm-approve')).toBeDisabled();
    await blocked.getByTestId('confirm-cancel').click();
    await expect(blocked.getByTestId('confirm-decided')).toHaveText(/Cancelled/);
  });

  test('router mode says so honestly with a link to Settings; a key turns the mode dropdown into Smart and Quick', async ({
    page,
  }) => {
    await home(page);
    await expect(page.getByTestId('router-note')).toContainText('no AI key is set');
    await expect(page.getByTestId('router-note').getByRole('link', { name: 'AI settings' })).toHaveAttribute(
      'href',
      /\/settings\/integrations#ai-usage$/,
    );
    await page.getByTestId('composer-mode').click();
    await expect(page.getByTestId('mode-explainer')).toContainText('AI is off');
    await expect(
      page.getByTestId('mode-explainer').getByRole('link', { name: /Open AI settings/ }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    // an error of the no-key kind points at Settings too
    await ask(page, 'fail no key');
    const err = page.getByTestId('turn-error');
    await expect(err).toHaveAttribute('data-kind', 'no_key');
    await expect(err.getByRole('link', { name: 'AI settings' })).toBeVisible();
    for (const [ask2, kind] of [
      ['fail cap', 'cap'],
      ['fail network', 'network'],
    ] as const) {
      await ask(page, ask2);
      await expect(page.getByTestId('turn-error').last()).toHaveAttribute('data-kind', kind);
    }
  });

  test('with a key the dropdown offers Auto, Smart and Quick and the router note is gone', async ({
    page,
  }) => {
    await home(page, '?fakeEngine=1&fakeMode=llm');
    await expect(page.getByTestId('router-note')).toHaveCount(0);
    // plan 37: a student who never picked a mode gets Auto
    await expect(page.getByTestId('composer-mode')).toHaveText(/Gravity/);
    await page.getByTestId('composer-mode').click();
    await expect(page.getByRole('menuitemradio')).toHaveText([/^Gravity/, /^Nova/, /^Comet/]);
    await page.getByRole('menuitemradio', { name: /^Comet/ }).click();
    await expect(page.getByTestId('composer-mode')).toHaveText(/Comet/);
    expect(await page.evaluate(() => localStorage.getItem('orbit:chatMode'))).toBe('quick');
  });

  test('Stop ends a turn cleanly and keeps what was produced', async ({ page }) => {
    await home(page);
    await ask(page, 'slow one please');
    const stop = page.getByTestId('composer-stop');
    await expect(stop).toBeVisible();
    await expect(page.getByTestId('composer-mic')).toHaveCount(0);
    await expect(page.getByTestId('turn-assistant')).toContainText('Still working, line 2');
    await shot(page, 'e2e-laptop-in-progress');
    await stop.click();
    await expect(page.getByTestId('turn-stopped')).toBeVisible();
    await expect(page.getByTestId('turn-assistant')).toContainText('Still working, line 1');
    await expect(page.getByTestId('composer-mic')).toBeVisible();
    await expect(stop).toHaveCount(0);
    // the composer is usable again
    await ask(page, 'hello');
    await expect(page.getByTestId('turn-user').last()).toHaveText('hello');
  });

  test('a running answer keeps going on another page, in another chat and behind another tab', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await home(page);
    const answer = page.getByTestId('turn-assistant').last();
    const finished = async () => {
      await expect(answer).toContainText('Still working, line 40', { timeout: 20_000 });
      await expect(page.getByTestId('turn-stopped')).toHaveCount(0);
      await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    };
    const reopen = async () => {
      await page.getByTestId('recent-item').first().click();
      await expect(page.getByTestId('turn-assistant').first()).toBeVisible();
    };

    // 1. another page of Orbit while it works: the Recent dot marks it, and it is done when the student comes back
    await ask(page, 'slow one please');
    await expect(answer).toContainText('Still working, line 2');
    await page.getByRole('link', { name: 'People', exact: true }).click();
    await expect(page).toHaveURL(/\/people/);
    // a new chat is listed while its first answer is still going, marked as working
    await expect(page.getByTestId('recent-running')).toBeVisible();
    await page.waitForTimeout(1_500);
    await reopen();
    await finished();

    // 2. a new chat opened while it works: the first one keeps going
    await ask(page, 'slow one please');
    await expect(answer).toContainText('Still working, line 2');
    await page.getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByTestId('greeting')).toBeVisible();
    await expect(page.getByTestId('recent-running')).toBeVisible();
    await expect(page.getByTestId('recent-running')).toHaveCount(0, { timeout: 20_000 });
    await reopen();
    await finished();

    // 3. another browser tab in front, this one hidden: it still finishes
    await ask(page, 'slow one please');
    await expect(answer).toContainText('Still working, line 2');
    const other = await context.newPage();
    await other.goto('about:blank');
    await other.bringToFront();
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('blur'));
    });
    await other.waitForTimeout(4_000);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.bringToFront();
    await other.close();
    await finished();
  });

  test('a Temporary chat is not saved; the sidebar lists, opens, renames and archives the others', async ({
    page,
  }) => {
    await home(page);
    await page.getByTestId('temporary-toggle').click();
    await expect(page.getByTestId('temporary-toggle')).toHaveAttribute('aria-pressed', 'true');
    // it looks different: its own heading in place of the greeting, a tinted page and a dashed composer
    await expect(page.getByTestId('temporary-heading')).toContainText('Not saved');
    await expect(page.getByTestId('greeting')).toHaveCount(0);
    await expect(page.getByTestId('chat-home')).toHaveAttribute('data-temporary', 'true');
    await expect(page.getByTestId('composer')).toHaveCSS('border-top-style', 'dashed');
    await ask(page, 'secret question');
    await expect(page.getByTestId('turn-assistant')).toContainText('Try one of the chips');
    await expect(page.getByTestId('temporary-note')).toContainText('not saved');
    await expect(page.getByTestId('chat-thread')).toHaveAttribute('data-temporary', 'true');
    const rail = page.getByTestId('rail');
    await expect(rail).toHaveAttribute('data-expanded', 'true');
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(248);
    await expect(rail.getByText('Orbit', { exact: true })).toBeVisible();
    await expect(rail.getByTestId('account-row')).toContainText('Alex Rivera');
    await expect(rail.getByTestId('account-row')).toContainText('Local data');
    await expect(rail.getByTestId('recent')).toContainText('No conversations yet');
    const started = await calls(page);
    expect(started.find((c) => c.method === 'startConversation')?.args[0]).toEqual({ temporary: true });
    // off again: a saved chat
    await page.getByTestId('temporary-toggle').click();
    await expect(page.getByTestId('greeting')).toBeVisible();
    await expect(page.getByTestId('composer')).toHaveCSS('border-top-style', 'solid');
    await ask(page, 'how is my pipeline looking');
    await expect(page.getByTestId('result-pipeline')).toBeVisible();
    const today = rail.getByTestId('recent-today');
    await expect(today.getByTestId('recent-item')).toHaveCount(1);
    await expect(today.getByTestId('recent-item')).toHaveText('How is my pipeline looking');
    await page.getByTestId('new-chat').click();
    await ask(page, 'who has gone quiet on me');
    await expect(page.getByTestId('result-people')).toBeVisible();
    await expect(today.getByTestId('recent-item')).toHaveCount(2);
    await expect(today.getByTestId('recent-item').first()).toHaveText('Who has gone quiet on me');
    await shot(page, 'e2e-laptop-sidebar');
    // open the older one: its thread comes back from the engine
    await today.getByTestId('recent-item').last().click();
    await expect(page.getByTestId('turn-user')).toHaveText('how is my pipeline looking');
    await expect(page.getByTestId('result-pipeline')).toBeVisible();
    // rename
    await today.getByTestId('recent-item').last().hover();
    await today.getByTestId('recent-rename').last().click();
    await page.getByTestId('recent-rename-input').fill('Pipeline check');
    await page.keyboard.press('Enter');
    await expect(today.getByTestId('recent-item').last()).toHaveText('Pipeline check');
    expect(
      (await calls(page)).some((c) => c.method === 'renameConversation' && c.args[1] === 'Pipeline check'),
    ).toBe(true);
    // pin: "Pipeline check" moves above today's chats under Pinned, and unpinning puts it back
    await today.getByTestId('recent-item').last().hover();
    await today.getByTestId('recent-pin').last().click();
    const pinned = page.getByTestId('recent-pinned');
    await expect(pinned.getByTestId('recent-item')).toHaveText(['Pipeline check']);
    await expect(today.getByTestId('recent-item')).toHaveText(['Who has gone quiet on me']);
    expect((await calls(page)).some((c) => c.method === 'pinConversation' && c.args[1] === true)).toBe(true);
    await pinned.getByTestId('recent-item').hover();
    await pinned.getByTestId('recent-unpin').click();
    await expect(pinned).toHaveCount(0);
    await expect(today.getByTestId('recent-item')).toHaveCount(2);
    // archive
    await today.getByTestId('recent-item').first().hover();
    await today.getByTestId('recent-archive').first().click();
    await expect(today.getByTestId('recent-item')).toHaveCount(1);
    expect((await calls(page)).some((c) => c.method === 'archiveConversation')).toBe(true);
    // the sidebar state survives a reload
    await page.goto('');
    await expect(page.getByTestId('rail')).toHaveAttribute('data-expanded', 'true');
    await page.getByTestId('sidebar-toggle').click();
    await expect(page.getByTestId('rail')).toHaveAttribute('data-expanded', 'false');
  });

  test('phone layout: bottom tabs, full-width composer, one chip a line, 28px greeting, nothing clipped', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await home(page);
    await shot(page, 'e2e-phone-home');
    await expect(page.getByTestId('rail')).toBeHidden();
    const tabs = page.getByTestId('tab-bar');
    await expect(tabs).toBeVisible();
    // the assistant is the Orbit tab ("Chat" is a call with a person's word elsewhere, a Conversation here)
    for (const name of ['Orbit', 'People', 'Drafts', 'Map'])
      await expect(tabs.getByRole('link', { name })).toBeVisible();
    await expect(tabs.getByRole('link', { name: 'Chat', exact: true })).toHaveCount(0);
    await expect(tabs.getByRole('link', { name: 'Today' })).toHaveCount(0);
    await expect(tabs.getByRole('button', { name: 'More' })).toBeVisible();
    expect((await tabs.getByRole('link', { name: 'People' }).boundingBox())!.height).toBeGreaterThanOrEqual(
      44,
    );
    expect(await page.getByTestId('greeting').evaluate((el) => getComputedStyle(el).fontSize)).toBe('28px');
    const box = (await page.getByTestId('composer').boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(350);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    const chips = page.getByTestId('chips').getByRole('button');
    const lefts = await chips.evaluateAll(
      (els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().left))).size,
    );
    // one chip a line on a phone, so each label stays on one line inside its pill, at 390 and at 360
    expect(lefts).toBe(1);
    const wrapped = () =>
      chips.evaluateAll((els) =>
        els
          .filter((e) => {
            const r = document.createRange();
            r.selectNodeContents(e);
            return r.getClientRects().length > 1;
          })
          .map((e) => e.textContent),
      );
    expect(await wrapped()).toEqual([]);
    for (const el of await chips.all()) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.setViewportSize({ width: 360, height: 780 });
    expect(await wrapped()).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow(page, 'phone home');
    expect(await clipped(page, '#root')).toEqual([]);
    // More opens what does not fit in the bar: Discover, Add note and Settings
    await tabs.getByRole('button', { name: 'More' }).click();
    const sheet = page.getByTestId('more-sheet');
    for (const name of ['Discover', 'Add note', 'Settings'])
      await expect(sheet.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible();
    for (const name of ['Map', 'Drafts'])
      await expect(sheet.getByRole('link', { name: new RegExp(`^${name}`) })).toHaveCount(0);
    // measured once the sheet has slid into place, not mid-animation
    const dialog = sheet.locator('[role="dialog"]');
    await expect
      .poll(async () => {
        const b = (await dialog.boundingBox())!;
        return b.y + b.height;
      })
      .toBeLessThanOrEqual(844 - 56);
    expect((await dialog.boundingBox())!.y).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await tabs.getByRole('button', { name: 'More' }).click();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toHaveCount(0);
    // a conversation on the phone
    await ask(page, 'show me everything');
    await expect(page.getByTestId('turn-assistant')).toContainText('That is the whole set', {
      timeout: 30_000,
    });
    await shot(page, 'e2e-phone-conversation');
    await noOverflow(page, 'phone conversation');
    expect(await clipped(page, '[data-testid="chat-thread"]')).toEqual([]);
    const c2 = (await page.getByTestId('composer').boundingBox())!;
    const t2 = (await tabs.boundingBox())!;
    expect(c2.y + c2.height).toBeLessThanOrEqual(t2.y + 1);
    await expect(page.getByTestId('result-draft').getByLabel('Message body')).toBeVisible();
  });

  test('a web search is never shown: no query or source links, only the answer', async ({ page }) => {
    await home(page);
    await ask(page, 'search the web');
    const turn = page.getByTestId('turn-assistant');
    await expect(turn).toContainText('opens its 2027 internships', { timeout: 30_000 });
    await expect(page.getByTestId('web-search')).toHaveCount(0);
    await expect(turn).not.toContainText('Stripe internship deadline 2027');
    // one search is not work to fold, and the answer carries no address
    await expect(page.getByTestId('work-log')).toHaveCount(0);
    await expect(turn.locator('[data-testid="md"]')).not.toContainText('http');
    await shot(page, 'e2e-laptop-web-search');
  });

  test('a part of the chat a deploy replaced says Orbit was updated, with a reload', async ({ page }) => {
    await home(page);
    await ask(page, 'fail stale');
    const err = page.getByTestId('turn-error');
    await expect(err).toBeVisible({ timeout: 30_000 });
    await expect(err).toContainText('Orbit was just updated');
    await expect(err).not.toContainText('dynamically imported');
    await expect(page.getByTestId('turn-error-reload')).toBeVisible();
  });

  test('a turn that mixes a web search with lookups folds the lookups and shows no search line', async ({
    page,
  }) => {
    await home(page);
    await ask(page, 'search and look');
    const turn = page.getByTestId('turn-assistant');
    await expect(turn).toContainText('you know two people there', { timeout: 30_000 });
    await expect(page.getByTestId('work-log')).toHaveCount(1);
    await expect(page.getByTestId('work-log')).toContainText('Looked through 2 things');
    await expect(page.getByTestId('web-search')).toHaveCount(0);
    await expect(turn).not.toContainText('Stripe layoffs 2026');
    // the person the answer is about stays beside it; the other lookups fold
    await expect(turn.getByTestId('result-people')).toHaveCount(0);
    await expect(turn.getByTestId('result-person')).toHaveCount(1);
    await shot(page, 'e2e-laptop-work-mixed');
    await page.getByTestId('work-log-toggle').click();
    await expect(turn.getByTestId('result-people')).toHaveCount(1);
    await expect(turn.getByTestId('result-person')).toHaveCount(1);
  });

  test('a how-it-works question is answered in words: no tool, no card, no list', async ({ page }) => {
    await home(page);
    await ask(page, 'when should i start reaching out to banks');
    const turn = page.getByTestId('turn-assistant');
    await expect(turn).toContainText('sophomore year', { timeout: 30_000 });
    await expect(turn.locator('[data-testid^="result-"]')).toHaveCount(0);
    await expect(page.getByTestId('work-log')).toHaveCount(0);
    const prose = await turn.locator('[data-testid="md"]').innerText();
    expect(prose).not.toMatch(/[—–!]/);
    expect(turn.locator('li, h1, h2, h3')).toHaveCount(0);
    await shot(page, 'e2e-laptop-knowledge');
  });

  test('a founder writing to an investor gets a draft in the fundraising register', async ({ page }) => {
    await home(page);
    await ask(page, 'write to Elad about our round');
    const turn = page.getByTestId('turn-assistant');
    await expect(turn).toContainText('one ask', { timeout: 30_000 });
    const card = turn.getByTestId('result-draft');
    await expect(card).toHaveCount(1);
    await expect(card.getByLabel('Message body')).toHaveValue(/Would you be open to a look\?/);
    await expect(card.getByLabel('Message body')).not.toHaveValue(/recruiting|internship|job/);
    await expect(card.getByLabel('Subject')).toHaveValue('Northwind and a quick look');
    await shot(page, 'e2e-laptop-founder-draft');
  });

  for (const [w, h] of [
    [1280, 800],
    [1024, 768],
    [768, 1024],
  ] as const) {
    test(`fits ${w}x${h} without clipped text or sideways scroll`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await home(page);
      await noOverflow(page, 'home');
      expect(await clipped(page, '#root')).toEqual([]);
      const greeting = await page.getByTestId('greeting').boundingBox();
      expect(greeting!.height).toBeLessThan(w >= 1024 ? 50 : 90);
      await ask(page, 'show me everything');
      await expect(page.getByTestId('turn-assistant')).toContainText('That is the whole set', {
        timeout: 30_000,
      });
      await noOverflow(page, 'conversation');
      expect(await clipped(page, '[data-testid="chat-thread"]')).toEqual([]);
      const scroller = page.getByTestId('thread-scroll');
      expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    });
  }

  test('reduced motion stops the drifting background and the shimmer', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await home(page);
    const anims = await page.evaluate(() => [
      getComputedStyle(document.body, '::before').animationName,
      getComputedStyle(document.body, '::after').animationName,
    ]);
    expect(anims).toEqual(['none', 'none']);
    // the shimmer on a running tool's label (checked on the class itself: a tool runs for only a few frames)
    const shimmer = await page.evaluate(() => {
      const el = document.createElement('span');
      el.className = 'shimmer';
      el.textContent = 'Looking at your pipeline';
      document.body.appendChild(el);
      const cs = getComputedStyle(el);
      return { animation: cs.animationName, color: cs.color };
    });
    expect(shimmer.animation).toBe('none');
    expect(shimmer.color).toBe('rgb(10, 10, 10)');
    await ask(page, 'slow one please');
    await expect(page.getByTestId('composer-stop')).toBeVisible();
    await page.getByTestId('composer-stop').click();
    await expect(page.getByTestId('turn-stopped')).toBeVisible();
  });

  test('the composer stays legible: ink on an opaque white card', async ({ page }) => {
    await home(page);
    // the composer is an opaque white card, so the 15px ink keeps its contrast
    const shotBuf = await page.getByTestId('composer').screenshot();
    // the PNG's centre pixel: decoded by the browser itself
    const [r, g, b] = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(Math.floor(img.width / 2), 8, 1, 1).data;
      return [px[0], px[1], px[2]];
    }, shotBuf.toString('base64'));
    const lum = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const L = 0.2126 * lum(r!) + 0.7152 * lum(g!) + 0.0722 * lum(b!);
    const inkL = 0.2126 * lum(14) + 0.7152 * lum(20) + 0.0722 * lum(36);
    const contrast = (L + 0.05) / (inkL + 0.05);
    expect(contrast, `composer surface rgb(${r},${g},${b})`).toBeGreaterThan(12);
  });
});
