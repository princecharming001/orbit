import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The chat home against the REAL engine and tool registry, in router mode (no Claude key): chips and typed commands
 * run real tools on the demo, the draft card's Approve goes through the same hand-off as the pages, and the rail
 * still reaches every page. (chat.spec.ts drives the UI with the scripted engine instead.)
 */

async function home(page: Page) {
  await loadDemo(page);
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
}

async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await page.getByTestId('composer-input').fill(text);
  await page.keyboard.press('Enter');
}

const lastTurn = (page: Page) => page.getByTestId('turn-assistant').last();

test.describe('Chat home on the real engine (no key)', () => {
  test('greeting, chips, router note; a chip and typed commands render real cards', async ({ page }) => {
    await home(page);
    await expect(page.getByTestId('greeting')).toHaveText(/Hey Alex, what.s on your mind today\?/);
    const chips = page.locator('[data-testid^="chip-"]');
    // one row of the four everyday asks; the rest are a message away
    await expect(chips).toHaveCount(4);
    for (const label of [
      'Who should I message today',
      'Draft a thank-you',
      'Find a route to a company',
      'Show my pipeline',
    ])
      await expect(page.getByRole('button', { name: label })).toBeVisible();
    await expect(page.getByTestId('router-note')).toHaveText('Type a company or a name, or tap a button.');
    await expect(page.getByTestId('router-note').getByRole('link')).toHaveCount(0);
    await expect(page.getByTestId('composer-mode')).toContainText(/AI off/);

    // the demo has messages waiting, so the greeting carries one small status line (the Drafts badge number, PL-5)
    await expect(page.getByTestId('home-status')).toHaveText(/waiting for you in Drafts\.$/);

    // a chip runs a real tool: the brief's cards are the demo's own
    await page.getByTestId('chip-who-today').click();
    await expect(page.getByTestId('turn-user').last()).toHaveText(/Who should I message today/);
    const brief = lastTurn(page).getByTestId('result-brief');
    await expect(brief).toBeVisible({ timeout: 20_000 });
    await expect(brief.getByTestId(/^suggestion-/).first()).toBeVisible();
    // the brief says the messages to send (the Drafts badge's number) and what is coming up; the rest are in Drafts
    await expect(brief).toContainText(/messages? to send/);
    await expect(brief.getByTestId('brief-coming-up')).toContainText(/^Coming up: \S+/);
    await expect(brief.getByTestId('brief-more')).toHaveText(/^\d+ more in Drafts$/);
    await expect(brief.getByTestId('brief-more')).toHaveAttribute('href', /\/inbox$/);

    // typed: the pipeline card lists real people with their stages
    await ask(page, 'show my pipeline');
    const pipeline = lastTurn(page).getByTestId('result-pipeline');
    await expect(pipeline).toBeVisible({ timeout: 20_000 });
    await expect(pipeline).toContainText('Daniel Okafor');
    await expect(pipeline).toContainText(/First message sent/);
    await expect(pipeline.getByTestId('open-in-app')).toHaveAttribute('href', /\/people\?view=board/);

    // a request that needs judgement says so plainly, with the way to fix it
    await ask(page, "why hasn't Daniel replied?");
    await expect(lastTurn(page)).toContainText(/needs the AI/, { timeout: 20_000 });
    await expect(page.getByText(/[—–]/)).toHaveCount(0);
  });

  test('a hello is answered like a friend: one line, the one useful thing, no menu', async ({ page }) => {
    await home(page);
    await ask(page, 'hey');
    const turn = lastTurn(page);
    // Orbi answers a greeting as a greeting, then the one thing waiting in the account (plan 19)
    await expect(turn).toContainText(/^(hi|hey) Alex\./i, { timeout: 20_000 });
    await expect(turn).toContainText(/\d+ messages? (is|are) waiting for you/);
    const text = (await turn.innerText()).trim();
    expect(text.split(/\s+/).length).toBeLessThan(60);
    await expect(turn.locator('ol, ul, h1, h2, h3, strong')).toHaveCount(0);
    expect(text).not.toMatch(/[—–!]/);
  });

  test('an empty account starts with three chips and one easy first step, not a manual', async ({ page }) => {
    await home(page);
    // nobody in the account: the sample student's people go
    await page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: { people: { clear(): Promise<void> } } }).__orbitDb;
      await db.people.clear();
    });
    await page.goto('');
    await expect(page.getByTestId('greeting')).toHaveText(/Hey Alex, what.s on your mind today\?/);
    const chips = page.locator('[data-testid^="chip-"]');
    // the company they named in setup is the one first step, put ahead of the three starters
    await expect(chips).toHaveCount(4);
    await expect(chips.first()).toHaveText(/^Find people at \S/);
    await expect(chips).toHaveText([
      /^Find people at \S/,
      'Import your LinkedIn connections',
      'Add your first person',
      'What can you do?',
    ]);
    // no company named either: the three starters alone, as before
    await page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: { targetCompanies: { clear(): Promise<void> } } })
        .__orbitDb;
      await db.targetCompanies.clear();
    });
    await page.goto('');
    await expect(page.getByTestId('greeting')).toHaveText(/Hey Alex, what.s on your mind today\?/);
    await expect(chips).toHaveCount(3);
    await expect(chips).toHaveText([
      'Import your LinkedIn connections',
      'Add your first person',
      'What can you do?',
    ]);
    await expect(page.getByTestId('home-status')).toHaveCount(0);
    // the sample student is never told nobody is here (a real empty account is: home.test.tsx)
    await expect(page.getByTestId('home-empty')).toHaveCount(0);
    // "What can you do?" is a plain message: a short answer pointing at LinkedIn, no numbered list
    await page.getByTestId('chip-what-can-you-do').click();
    await expect(page.getByTestId('turn-user').last()).toHaveText('What can you do?');
    const turn = lastTurn(page);
    await expect(turn).toContainText(/LinkedIn/, { timeout: 20_000 });
    await expect(turn.locator('ol, ul, h1, h2, h3, strong')).toHaveCount(0);
    // the short answer is the prose; the LinkedIn drop-zone widget carries its own how-to text
    const prose = await turn.getByTestId('md').first().innerText();
    expect(prose.trim().split(/\s+/).length).toBeLessThan(60);
    // "Add your first person" sends "Add someone I met", which asks one question
    await ask(page, 'Add someone I met');
    await expect(lastTurn(page)).toContainText(/Who did you meet\?/, { timeout: 20_000 });
  });

  test('the first step for a company named in setup is understood without a key: its people, not the fallback', async ({
    page,
  }) => {
    await home(page);
    await page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: { people: { clear(): Promise<void> } } }).__orbitDb;
      await db.people.clear();
    });
    await page.goto('');
    const chip = page.getByTestId('chip-find-people');
    await expect(chip).toBeVisible();
    const company = (await chip.innerText()).replace(/^Find people at /, '').trim();
    await chip.click();
    await expect(page.getByTestId('turn-user').last()).toHaveText(`Who should I reach out to at ${company}?`);
    await expect(lastTurn(page)).toContainText(company, { timeout: 20_000 });
    await expect(lastTurn(page)).not.toContainText(/not sure what you mean/i);
    await expect(lastTurn(page)).not.toContainText(/needs the AI/i);
  });

  test('a thank-you draft card: Approve hands the edited text off and the card shows the hand-off', async ({
    page,
  }) => {
    await home(page);
    await ask(page, 'draft a thank-you to Lena');
    const card = lastTurn(page).getByTestId('result-draft');
    await expect(card).toBeVisible({ timeout: 20_000 });
    // the Gmail mark beside the name says it is an email
    await expect(card.getByTestId('draft-to')).toHaveText('Lena Novak');
    const body = card.getByLabel('Message body');
    await expect(body).toHaveValue(/Lena/);
    await body.fill(`${await body.inputValue()}\n\nPS edited in the chat`);
    if (await card.getByTestId('draft-attach-resume').isVisible())
      await card.getByTestId('draft-attach-confirm').check();
    // nothing went out yet
    const status = () =>
      page.evaluate(async () => {
        const db = (
          window as unknown as {
            __orbitDb: {
              outbound: { toArray(): Promise<{ kind: string; status: string; bodyFinal?: string }[]> };
            };
          }
        ).__orbitDb;
        return (await db.outbound.toArray()).find((o) => o.kind === 'thank_you');
      });
    expect((await status())?.status).toBe('draft');
    await card.getByRole('button', { name: /^open email to /i }).click();
    const outcome = lastTurn(page).getByTestId('result-outcome');
    await expect(outcome).toBeVisible({ timeout: 20_000 });
    await expect(outcome.getByTestId(/^outbox-(handed_off|queued)$/)).toBeVisible();
    await expect(page.getByTestId('turn-decision').last()).toContainText(/Approved/);
    const after = await status();
    expect(['handed_off', 'queued']).toContain(after?.status);
    expect(after?.bodyFinal).toMatch(/PS edited in the chat/);
  });

  test('a risky command waits for Approve, and Cancel changes nothing', async ({ page }) => {
    await home(page);
    await ask(page, 'hide Victor');
    const confirm = lastTurn(page).getByTestId('result-needs_confirmation');
    await expect(confirm).toBeVisible({ timeout: 20_000 });
    await expect(confirm.getByTestId('confirm-text')).toContainText(/Victor/);
    await confirm.getByTestId('confirm-cancel').click();
    await expect(confirm.getByTestId('confirm-decided')).toHaveText(/Cancelled/);
    const hidden = await page.evaluate(async () => {
      const db = (
        window as unknown as { __orbitDb: { people: { get(id: string): Promise<{ hiddenAt?: string }> } } }
      ).__orbitDb;
      return (await db.people.get('p7'))?.hiddenAt;
    });
    expect(hidden).toBeUndefined();
  });

  test('every page stays reachable from the rail', async ({ page }) => {
    await home(page);
    const rail = page.getByTestId('rail');
    const pages: [string, RegExp][] = [
      ['People', /\/people$/],
      ['Map', /\/map/],
      ['Discover', /\/discover$/],
      ['Drafts', /\/inbox/],
      ['Settings', /\/settings/],
    ];
    for (const [name, url] of pages) {
      await rail.getByRole('link', { name: new RegExp(`^${name}`) }).click();
      await expect(page).toHaveURL(url);
      await expect(page.locator('main, [role="main"]').first()).toBeVisible();
      await expect(page.getByTestId('greeting')).toHaveCount(0);
    }
    await rail.getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByTestId('greeting')).toBeVisible();
  });
});
