import { expect, type Page, test } from '@playwright/test';
import type { FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';

/**
 * "Always send in app". A student signed in to an Orbit account, with LinkedIn linked, writes a message to a LinkedIn
 * connection on that person's page and presses Send: Orbit sends it itself, on that tap, and LinkedIn is never opened.
 * When LinkedIn is not connected, the page says so with a link to Settings, Integrations, and pasting it into LinkedIn
 * is the other way the student can pick, never something Send does on its own.
 */

const KELLY = '5c2a9e74-3b1f-4d86-a0c7-91e4f2b6d835';
const TEXT = 'hey kelly, hope things are good.';

async function signedInWithKelly(
  page: Page,
  linkedin: 'active' | 'not_connected',
  /** more on the account before the page loads (another person, their chat) */
  more?: (api: FakeOrbitApi, at: string) => void,
): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  await watchOpens(page);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.linkedin.status = linkedin;
  const at = '2026-10-01T12:00:00.000Z';
  api.state.pages.push({
    changes: {
      people: [
        {
          id: KELLY,
          displayName: 'Kelly Gieryn',
          currentOrganizationRaw: 'Figma',
          currentTitle: 'Product Designer',
          userId: api.state.user.id,
          linkedinUrl: 'https://www.linkedin.com/in/kellygieryn',
          linkedinSlug: 'kellygieryn',
          linkedinConnectedOn: '2025-03-02',
          emails: [],
          sources: ['linkedin'],
          tieScore: 30,
          tieBand: 'light',
          interactionCount: 0,
          createdAt: at,
          updatedAt: at,
        },
      ],
    },
  });
  more?.(api, at);
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  return api;
}

/**
 * Every address the app asks the browser to open in a new tab (LinkedIn would be one). The app opens tabs only with
 * `window.open`, which the tests replace so nothing real is opened: here each call is kept, for the page it was made on.
 */
async function watchOpens(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    window.open = (url?: string | URL) => {
      w.__opened.push(String(url));
      return null;
    };
  });
}
const opens = (page: Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

async function openMessages(page: Page, id = KELLY, name = 'Kelly Gieryn') {
  await page.goto(`people/${id}?tab=conversation`);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({
    timeout: 30_000,
  });
  const conv = page.getByTestId('conversation');
  await expect(conv.getByTestId('conversation-input')).toBeVisible({ timeout: 30_000 });
  return conv;
}

test.describe('LinkedIn messages on an Orbit account are sent in the app', () => {
  test('LinkedIn linked: Send sends the message the student wrote, on that tap, and LinkedIn never opens', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const api = await signedInWithKelly(page, 'active');
    const conv = await openMessages(page);
    await conv.getByTestId('conversation-input').fill(TEXT);
    await conv.getByTestId('conversation-send').click();
    await expect(conv.getByTestId('conversation-input')).toHaveValue('', { timeout: 20_000 });
    await expect(conv.getByTestId('conversation-error')).toHaveCount(0);
    // one approval: the tap, the words, and who they are for (the draft was made in this browser). The box empties at
    // once; the send goes on behind it
    const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');
    await expect.poll(() => approvals().length, { timeout: 20_000 }).toBe(1);
    const approved = approvals();
    expect(approved[0]!.body).toMatchObject({
      body: TEXT,
      confirm: true,
      write: { personId: KELLY, kind: 'reply', channel: 'linkedin' },
    });
    await expect.poll(() => [...api.state.drafts.values()].map((d) => d.status)).toEqual(['sent']);
    await expect(page.getByText('Sent to Kelly on LinkedIn.')).toBeVisible();
    // nothing to paste anywhere, no "I sent it" to press, and no LinkedIn tab
    await expect(page.getByText(/Paste it into LinkedIn/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /I sent it/ })).toHaveCount(0);
    expect(await opens(page)).toEqual([]);
  });

  test('LinkedIn not connected: the page says why with a link to reconnect, and pasting is the second choice', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const api = await signedInWithKelly(page, 'not_connected');
    const conv = await openMessages(page);
    await conv.getByTestId('conversation-input').fill(TEXT);
    await conv.getByTestId('conversation-send').click();
    await expect(conv.getByTestId('conversation-error')).toHaveText(
      'LinkedIn is not connected. Reconnect it to send from Orbit.',
      { timeout: 20_000 },
    );
    const fix = conv.getByTestId('conversation-linkedin-fix');
    await expect(fix).toHaveText('Reconnect LinkedIn');
    await expect(fix).toHaveAttribute('href', /\/settings\/integrations$/);
    // the words are still in the box, nothing was sent, and LinkedIn was not opened behind the student's back
    await expect(conv.getByTestId('conversation-input')).toHaveValue(TEXT);
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(0);
    expect(await opens(page)).toEqual([]);
    // pressing Send again does not pile up copies of the draft
    await conv.getByTestId('conversation-send').click();
    await expect(conv.getByTestId('conversation-error')).toBeVisible();
    // the other way, when the student picks it: LinkedIn is opened on their chat, and the message waits for "I sent it"
    await conv.getByTestId('conversation-linkedin-paste').click();
    await expect(conv.getByTestId('conversation-input')).toHaveValue('', { timeout: 20_000 });
    const opened = await opens(page);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^https:\/\/www\.linkedin\.com\//);
    await expect(page.getByRole('button', { name: 'I sent it to Kelly' })).toHaveCount(1, {
      timeout: 30_000,
    });
    // one quiet line says where it went and what is left, in a sentence that reads
    await expect(page.getByTestId('handoff-line')).toHaveText(
      'Opened on LinkedIn just now. Mark it sent once it is.',
    );
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(0);
  });

  test('a message waiting for "I sent it" in Drafts: one main button, one other, and the rest under More', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const api = await signedInWithKelly(page, 'not_connected');
    const conv = await openMessages(page);
    await conv.getByTestId('conversation-input').fill(TEXT);
    await conv.getByTestId('conversation-send').click();
    await conv.getByTestId('conversation-linkedin-paste').click();
    await expect(conv.getByTestId('conversation-input')).toHaveValue('', { timeout: 20_000 });
    await page.goto('inbox');
    const card = page.getByTestId('outbox-handed_off');
    await expect(card).toBeVisible({ timeout: 30_000 });
    // LinkedIn cannot send it: "I sent it" is the one main button, beside More and nothing else
    const buttons = card.locator(':scope > div:last-child > *');
    await expect(card.getByTestId('handoff-sent')).toHaveText('I sent it');
    await expect(card.getByTestId('handoff-sent')).toHaveClass(/bg-accent/);
    await expect(card.getByTestId('handoff-send')).toHaveCount(0);
    await expect(buttons).toHaveCount(2);
    await expect(card.getByTestId('handoff-line')).toHaveText(
      'Opened on LinkedIn just now. Mark it sent once it is.',
    );
    await expect(card).not.toContainText(/It waits for|press I sent it|again/);
    // Copy is a mark on the message; opening LinkedIn and editing wait under More
    await expect(card.getByTestId('handoff-copy')).toBeVisible();
    await expect(card.getByTestId('handoff-open')).toHaveCount(0);
    await card.getByTestId('handoff-more').click();
    await expect(card.getByRole('menuitem')).toHaveText(['Open LinkedIn', 'Edit']);
    await page.keyboard.press('Escape');
    await expect(card.getByRole('menuitem')).toHaveCount(0);

    // LinkedIn connected since: Send is the one main button, I sent it the other, and no line is needed
    api.state.linkedin.status = 'active';
    await page.reload();
    await expect(card.getByTestId('handoff-send')).toHaveText('Send', { timeout: 30_000 });
    await expect(card.getByTestId('handoff-send')).toHaveClass(/bg-accent/);
    await expect(card.getByTestId('handoff-sent')).not.toHaveClass(/bg-accent/);
    await expect(card.getByTestId('handoff-line')).toHaveCount(0);
    await expect(buttons).toHaveCount(3);

    // Edit, under More, makes it a draft again
    await card.getByTestId('handoff-more').click();
    await card.getByTestId('handoff-edit').click();
    await expect(page.getByTestId('outbox-handed_off')).toHaveCount(0, { timeout: 20_000 });
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(0);
  });
});

/**
 * The owner's case: a free LinkedIn student out of notes. Jane Rhee is not a connection, so a first message goes as a
 * connection request with the words as its note, and LinkedIn refuses the note. Orbit remembers the notes are used
 * up, so the card in Drafts greys the note with one line (the connect composer's rule), keeps her words in the box for
 * when Jane accepts, and offers one thing, "Send request": that tap sends the request with no note, keeps the words as
 * the message for after Jane accepts, and puts her in Warming up. Fake Orbit API and fake LinkedIn.
 */
const JANE = '3f6b8c1d-2e4a-4b7c-9d0e-1f2a3b4c5d6e';
const JANE_CHAT = '4a7c9d2e-3f5b-4c8d-8e1f-2a3b4c5d6e7f';
const NOTE =
  'Hi Jane, I saw your talk on growth at Ramp and the part about the first 100 users stuck with me. Would love to connect and hear how you got started.';

test.describe('a free LinkedIn account out of notes', () => {
  test('the card offers a request with no note, keeps the note for after Jane accepts, and never opens LinkedIn', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedInWithKelly(page, 'active', (api, at) => {
      api.state.pages.push({
        changes: {
          people: [
            {
              id: JANE,
              displayName: 'Jane Rhee',
              firstName: 'Jane',
              lastName: 'Rhee',
              currentOrganizationRaw: 'Ramp',
              currentTitle: 'Growth Lead',
              userId: api.state.user.id,
              linkedinUrl: 'https://www.linkedin.com/in/jane-rhee',
              linkedinSlug: 'jane-rhee',
              emails: [],
              sources: ['manual'],
              interactionCount: 0,
              createdAt: at,
              updatedAt: at,
            },
          ],
          chats: [
            {
              id: JANE_CHAT,
              userId: api.state.user.id,
              personId: JANE,
              stage: 'identified',
              stageEnteredAt: at,
              bumpCount: 0,
              createdAt: at,
              updatedAt: at,
            },
          ],
        },
      });
    });
    api.state.linkedin.sendError = 'linkedin_note_limit';
    const conv = await openMessages(page, JANE, 'Jane Rhee');
    await conv.getByTestId('conversation-input').fill(NOTE);
    await conv.getByTestId('conversation-send').click();
    await expect(conv.getByTestId('conversation-error')).toHaveText(
      'LinkedIn did not take the note. Free accounts can add a note to only a few requests a month.',
      { timeout: 20_000 },
    );

    // Drafts: the card that did not go
    await page.goto('inbox');
    const card = page.getByTestId('outbox-item').filter({ hasText: 'Jane Rhee' });
    // no note box at all: only her words for when Jane accepts, and Send request
    await expect(card.getByTestId('draft-request-without-note')).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('connect-out-of-notes')).toHaveCount(0);
    await expect(card).not.toContainText('would not take this message');
    await expect(card.getByTestId('draft-note')).toHaveCount(0);
    // her words wait for when Jane accepts, and can still be changed
    await expect(card.getByTestId('draft-follow-up')).toHaveValue(NOTE);
    await expect(card.getByTestId('draft-follow-up')).toBeEnabled();
    const blank = card.getByTestId('draft-request-without-note');
    await expect(blank).toHaveText('Send request');
    await expect(card.getByTestId('draft-linkedin-paste')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Try again' })).toHaveCount(0);

    await blank.click();
    await expect(
      page.getByText('Request sent to Jane. Your message goes out soon after they accept.'),
    ).toBeVisible({
      timeout: 20_000,
    });
    // one request, with the note kept for after: no message, no second request, no LinkedIn tab
    // the toast shows on the press; the request itself finishes behind it
    await expect
      .poll(() => api.calls.filter((c) => c.route === '/source/connect').length, { timeout: 20_000 })
      .toBe(1);
    const connects = api.calls.filter((c) => c.route === '/source/connect');
    expect(connects[0]!.body).toMatchObject({ personId: JANE, keep: { body: NOTE } });
    expect(api.state.linkedin.connects).toEqual([JANE]);
    expect(await opens(page)).toEqual([]);
    // it waits in Coming up, not in To send, until Jane accepts
    await expect(page.getByTestId('upcoming-request').filter({ hasText: 'Jane Rhee' })).toContainText(
      'Request sent · waiting',
    );
    await expect(page.getByTestId('outbox-item').filter({ hasText: 'Jane Rhee' })).toHaveCount(0);

    // taken off the pipeline, she is not coming up any more: the removal says her message will not send, and her
    // page says it waits for a tap
    await page.goto('people');
    const jane = page.locator('[data-testid^="chat-card-"]').filter({ hasText: 'Jane Rhee' });
    await jane.getByTestId('chat-card-move').selectOption('remove');
    await expect(
      page.getByText('Removed Jane from your pipeline. The waiting message will not send.'),
    ).toBeVisible();
    await page.goto('inbox');
    await expect(page.getByTestId('coming-up')).toBeVisible();
    await expect(page.getByTestId('upcoming-request')).toHaveCount(0);
    await page.goto(`people/${JANE}`);
    await expect(page.getByTestId('person-started-draft')).toContainText(
      'Off your pipeline, so you send it once Jane accepts.',
    );
  });
});
