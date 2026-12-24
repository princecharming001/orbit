import { expect, type Page, test } from '@playwright/test';
import { DEMO_TIME, openDemo } from './helpers';

/**
 * Someone the student can already write to on LinkedIn is written to, whatever their degree (the one rule, core
 * linkedin/reach.ts). Robert is 2nd degree, and the student has a LinkedIn conversation with him: "Draft a LinkedIn
 * message to Robert Bell about the role" gives one normal message with the normal Send, not a connection note with a
 * follow-up for when he accepts. Nina, 2nd degree with no conversation, still gets the note and its follow-up.
 * The demo account with its sample LinkedIn connected: nothing reaches LinkedIn.
 * MESSAGEABLE_SHOTS_DIR, when set, receives chat-draft-1280.png, chat-draft-390.png and chat-draft-stranger-1280.png.
 */
const SHOTS = process.env.MESSAGEABLE_SHOTS_DIR;

type Row = Record<string, unknown>;
type Db = {
  __orbitDb: {
    users: { toArray(): Promise<{ id: string }[]> };
    people: { put(row: Row): Promise<unknown> };
    threads: { put(row: Row): Promise<unknown> };
    messages: { bulkPut(rows: Row[]): Promise<unknown> };
  };
};

async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await page.getByTestId('composer-input').fill(text);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('turn-user').last()).toHaveText(text);
}

/** The demo with its LinkedIn connected (so Orbit sends from the app), plus two 2nd degree people added by hand. */
async function demoWithRobertAndNina(page: Page) {
  await page.clock.install({ time: new Date(DEMO_TIME) });
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await openDemo(page);
  await ask(page, 'Connect my LinkedIn.');
  const widget = page.getByTestId('setup-linkedin');
  await widget.getByTestId('linkedin-live-connect').click();
  await expect(widget.getByTestId('linkedin-live-connected')).toContainText('Synced live', {
    timeout: 30_000,
  });
  // the sample connections are read in first, so their notice is gone before the drafts
  await expect(page.getByText('Looking through your network')).toHaveCount(0, { timeout: 60_000 });
  await page.waitForFunction(() => !!(window as unknown as { __orbitDb?: unknown }).__orbitDb);
  await page.evaluate(async () => {
    const db = (window as unknown as Db).__orbitDb;
    const userId = (await db.users.toArray())[0]!.id;
    const at = '2026-10-01T12:00:00.000Z';
    const person = (id: string, first: string, last: string, org: string) => ({
      id,
      userId,
      displayName: `${first} ${last}`,
      firstName: first,
      lastName: last,
      nameNormalized: `${first} ${last}`.toLowerCase(),
      emails: [],
      linkedinSlug: `${first}-${last}`.toLowerCase(),
      linkedinUrl: `https://www.linkedin.com/in/${first}-${last}`.toLowerCase(),
      currentOrganizationRaw: org,
      currentTitle: 'Associate',
      relationshipType: 'unknown',
      // under the line where a first message starts with a warm-up: only a conversation tells the two apart
      strength: 0.05,
      interactionCount: 0,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: at,
      updatedAt: at,
    });
    // both 2nd degree: no connection date
    await db.people.put(person('p_e2e_robert', 'Robert', 'Bell', 'Evercore'));
    await db.people.put(person('p_e2e_nina', 'Nina', 'Castellano', 'Lazard'));
    // Robert and the student have written back and forth on LinkedIn
    await db.threads.put({
      id: 'thr_e2e_robert',
      userId,
      externalThreadId: 'linkedin:chat-e2e-robert',
      channel: 'linkedin',
      messageCount: 2,
      participantEmails: [],
      participantPersonIds: ['p_e2e_robert'],
      isNetworking: true,
      firstMessageAt: '2026-10-02T15:00:00.000Z',
      lastMessageAt: '2026-10-03T15:00:00.000Z',
    });
    const message = (i: number, direction: 'inbound' | 'outbound', bodyText: string, sentAt: string) => ({
      id: `thr_e2e_robert_${i}`,
      userId,
      threadId: 'thr_e2e_robert',
      externalMessageId: `linkedin:e2e-robert-${i}`,
      channel: 'linkedin',
      direction,
      fromEmail: '',
      toEmails: [],
      ccEmails: [],
      sentAt,
      bodyText,
      headers: {},
      isAutomated: false,
      ...(direction === 'inbound' ? { fromPersonId: 'p_e2e_robert' } : {}),
    });
    await db.messages.bulkPut([
      message(
        0,
        'outbound',
        'Hi Robert, I am a junior studying finance and I read your note on how the restructuring group staffs its deals. I would love to hear how you chose the group, and what you would do differently in your first year. I know this time of year is busy, so even a few lines here would mean a lot.',
        '2026-10-02T15:00:00.000Z',
      ),
      message(1, 'inbound', 'Happy to help. Send me a note when the role opens.', '2026-10-03T15:00:00.000Z'),
    ]);
  });
}

test.describe('a 2nd degree person with a LinkedIn conversation', () => {
  test.describe.configure({ timeout: 180_000 });

  test('the chat drafts one normal LinkedIn message to them, and a note with a follow-up to a stranger', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1100 });
    await demoWithRobertAndNina(page);

    await ask(page, 'Draft a LinkedIn message to Robert Bell about the role');
    const card = page.getByTestId('turn-assistant').last().getByTestId('result-draft');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('composer-stop')).toHaveCount(0);
    // one message: "To Robert Bell", one box, the normal Send
    await expect(card).toContainText('To Robert Bell');
    await expect(card).not.toContainText('Two messages to');
    await expect(card.getByTestId('draft-to')).toHaveAttribute('href', /\/people\/p_e2e_robert$/);
    await expect(card.getByTestId('draft-after-accept')).toHaveCount(0);
    await expect(card.locator('textarea')).toHaveCount(1);
    await expect(card.getByTestId('draft-char-count')).toHaveCount(0);
    await expect(card.getByTestId('draft-send-with-note')).toHaveCount(0);
    await expect(card.getByTestId('draft-request-without-note')).toHaveCount(0);
    await expect(card.getByTestId('draft-send-without-note')).toHaveCount(0);
    await expect(card.getByRole('button', { name: /^Send to Robert$/ })).toBeVisible();
    await expect(card).not.toContainText(/Connection note|Follow up|accepts|without a note|with the note/);
    if (SHOTS) {
      await page.waitForTimeout(400);
      await page.getByTestId('turn-user').last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/chat-draft-1280.png` });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);
      // the whole card with its Send, clear of the message box
      await card
        .getByRole('button', { name: /^Send to Robert$/ })
        .evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/chat-draft-390.png` });
      await page.setViewportSize({ width: 1280, height: 1100 });
    }

    // someone with no conversation: still a connection note now and a follow-up for when they accept
    await ask(page, 'Draft a LinkedIn message to Nina Castellano about the role');
    // a stranger may be offered a warm-up first: the student writes now
    const other = page.getByTestId('result-draft').last();
    const writeNow = page.getByTestId('turn-assistant').last().getByText('Write now', { exact: true });
    await expect(other.filter({ hasText: 'Nina Castellano' }).or(writeNow).first()).toBeVisible({
      timeout: 60_000,
    });
    if (await writeNow.isVisible()) await writeNow.click();
    await expect(other).toContainText('Nina Castellano', { timeout: 60_000 });
    await expect(other).toContainText('Two messages to Nina Castellano');
    await expect(other.getByTestId('draft-after-accept')).toBeVisible();
    if (SHOTS) {
      await page.waitForTimeout(400);
      await page.getByTestId('turn-user').last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/chat-draft-stranger-1280.png` });
    }
  });
});
