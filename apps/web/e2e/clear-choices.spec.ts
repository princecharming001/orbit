import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * Adding to the pipeline is a clear choice, and what Orbit does on its own can be taken back: the manual Add a person
 * form names both choices, each with Undo; a reply read as a no moves the chat to Declined and nothing more, with
 * Undo on the toast and on the person's page.
 */

type Row = Record<string, unknown>;
type Table = {
  put(row: Row): Promise<unknown>;
  get(id: string): Promise<Row | undefined>;
  toArray(): Promise<Row[]>;
};
type Db = Record<
  'users' | 'people' | 'threads' | 'messages' | 'chats' | 'outbound' | 'suggestions' | 'kv',
  Table
>;

const pipelineCard = (page: Page, name: string) =>
  page.locator('[data-testid^="chat-card-"]').filter({ hasText: name });

async function openAddByHand(page: Page) {
  await page.goto('people');
  await page
    .getByRole('button', { name: /add a person/i })
    .first()
    .click();
  await page.getByTestId('add-person-by-hand').click();
}

const personNamed = (page: Page, name: string) =>
  page.evaluate(async (n) => {
    const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
    const p = (await db.people.toArray()).find((x) => x.displayName === n);
    if (!p) return null;
    const chats = (await db.chats.toArray()).filter((c) => c.personId === p.id);
    return { id: p.id as string, hidden: !!p.hiddenAt, chats: chats.map((c) => c.stage as string) };
  }, name);

test.describe('Add a person is a choice', () => {
  test('the form has two buttons: Save to People only adds no pipeline card, and Undo takes them out again', async ({
    page,
  }) => {
    await loadDemo(page);
    await openAddByHand(page);
    await page.getByTestId('add-person-name').fill('Wren Abara');
    await page.getByTestId('add-person-email').fill('wren.abara@example.com');
    // both choices are named; neither says only "Add person"
    await expect(page.getByTestId('add-person-save')).toHaveText('Add to pipeline');
    await expect(page.getByTestId('add-person-save-only')).toHaveText('Save to People only');
    await page.getByTestId('add-person-save-only').click();
    await expect(page.getByTestId('toasts')).toContainText(
      'Saved Wren Abara to People. Not added to your pipeline.',
    );
    expect(await personNamed(page, 'Wren Abara')).toMatchObject({ chats: [] });
    await page.goto('pipeline');
    await expect(page.locator('[data-testid^="chat-card-"]').first()).toBeVisible();
    await expect(pipelineCard(page, 'Wren Abara')).toHaveCount(0);
    await page.goto('people?view=list');
    await expect(page.getByRole('link', { name: 'Wren Abara' }).first()).toBeVisible();

    // again, undone this time: they are gone from People
    await openAddByHand(page);
    await page.getByTestId('add-person-name').fill('Ines Calloway');
    await page.getByTestId('add-person-email').fill('ines.calloway@example.com');
    await page.getByTestId('add-person-save-only').click();
    await expect(page.getByTestId('toasts')).toContainText('Saved Ines Calloway to People.');
    await page.getByTestId('toasts').getByRole('button', { name: 'Undo' }).last().click();
    await expect.poll(() => personNamed(page, 'Ines Calloway')).toBeNull();
  });

  test('Add to pipeline opens a card at To contact and says so, and Undo removes the card and the person', async ({
    page,
  }) => {
    await loadDemo(page);
    await openAddByHand(page);
    await page.getByTestId('add-person-name').fill('Tobias Renner');
    await page.getByTestId('add-person-email').fill('tobias.renner@example.com');
    await page.getByTestId('add-person-save').click();
    await expect(page.getByTestId('toasts')).toContainText(
      'Added Tobias Renner to your pipeline, under To contact.',
    );
    expect(await personNamed(page, 'Tobias Renner')).toMatchObject({ chats: ['identified'] });
    await page.getByTestId('toasts').getByRole('button', { name: 'Undo' }).last().click();
    await expect.poll(() => personNamed(page, 'Tobias Renner')).toBeNull();
    await page.goto('pipeline');
    await expect(page.locator('[data-testid^="chat-card-"]').first()).toBeVisible();
    await expect(pipelineCard(page, 'Tobias Renner')).toHaveCount(0);
  });
});

test.describe('a reply read as a no', () => {
  /** A chat waiting on an answer, with the student's own unsent note, and a reply the check will read as a decline. */
  async function seedDecline(page: Page) {
    await page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
      const user = (await db.users.toArray())[0]!;
      const sent = new Date(Date.now() - 2 * 86_400_000).toISOString();
      const got = new Date(Date.now() - 3_600_000).toISOString();
      await db.people.put({
        id: 'p_e2e_jordan',
        userId: user.id,
        displayName: 'Jordan Blake',
        firstName: 'Jordan',
        lastName: 'Blake',
        nameNormalized: 'jordan blake',
        primaryEmail: 'jordan.blake@example.com',
        emails: ['jordan.blake@example.com'],
        currentOrganizationRaw: 'Ramp',
        relationshipType: 'unknown',
        strength: 0.4,
        tieScore: 45,
        interactionCount: 2,
        sources: ['gmail'],
        isHuman: true,
        tags: [],
        createdAt: sent,
        updatedAt: got,
      });
      await db.threads.put({
        id: 't_e2e_jordan',
        userId: user.id,
        externalThreadId: 'x_e2e_jordan',
        subject: 'Coffee chat',
        participantPersonIds: ['p_e2e_jordan'],
        firstMessageAt: sent,
        lastMessageAt: got,
        messageCount: 2,
        isNetworking: true,
        chatId: 'c_e2e_jordan',
        createdAt: sent,
        updatedAt: got,
      });
      await db.messages.put({
        id: 'm_e2e_out',
        userId: user.id,
        threadId: 't_e2e_jordan',
        externalMessageId: 'xo_e2e_jordan',
        direction: 'outbound',
        fromEmail: user.email,
        toEmails: ['jordan.blake@example.com'],
        ccEmails: [],
        sentAt: sent,
        bodyText: 'Would you be open to a short call in the next few weeks?',
        headers: {},
        isAutomated: false,
      });
      await db.messages.put({
        id: 'm_e2e_in',
        userId: user.id,
        threadId: 't_e2e_jordan',
        externalMessageId: 'xi_e2e_jordan',
        direction: 'inbound',
        fromEmail: 'jordan.blake@example.com',
        fromPersonId: 'p_e2e_jordan',
        toEmails: [user.email],
        ccEmails: [],
        sentAt: got,
        bodyText: 'Thanks for reaching out, but I will pass on this one. Best of luck.',
        replyClass: 'decline',
        headers: {},
        isAutomated: false,
      });
      await db.chats.put({
        id: 'c_e2e_jordan',
        userId: user.id,
        personId: 'p_e2e_jordan',
        stage: 'outreach_sent',
        stageEnteredAt: sent,
        source: 'manual',
        goalTags: [],
        bumpCount: 0,
        priority: 2,
        threadId: 't_e2e_jordan',
        firstOutreachAt: sent,
        lastOutboundAt: sent,
        lastInboundAt: got,
        createdAt: sent,
        updatedAt: got,
      });
      await db.outbound.put({
        id: 'out_e2e_mine',
        userId: user.id,
        personId: 'p_e2e_jordan',
        chatId: 'c_e2e_jordan',
        channel: 'gmail',
        kind: 'bump',
        bodyDraft: 'Circling back on this.',
        bodyFinal: 'My own words, not sent yet.',
        status: 'draft',
        generatedBy: 'template',
        createdAt: got,
      });
    });
  }
  const jordan = (page: Page) =>
    page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
      return {
        stage: (await db.chats.get('c_e2e_jordan'))?.stage,
        doNotContact: !!(await db.people.get('p_e2e_jordan'))?.doNotContact,
        draft: (await db.outbound.get('out_e2e_mine'))?.status,
      };
    });

  test('moves the chat to Declined and says so with Undo; nothing else changes, and Undo puts the stage back', async ({
    page,
  }) => {
    await loadDemo(page);
    // the check this page ran on opening is done first: otherwise it reads the reply below before the reload, and the
    // page that opens next has nothing new to say
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
            const user = (await db.users.toArray())[0];
            return !!user && !!(await db.kv.get(`replies-check:${user.id}`));
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    await seedDecline(page);
    // the app opens again: the reply check reads the new reply
    await page.goto('pipeline');
    await expect(page.getByTestId('toasts')).toContainText('Jordan Blake said no. Moved to Declined.', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('toasts').getByRole('button', { name: 'Undo' }).first()).toBeVisible();
    // only the stage moved: no do not contact, and the student's own draft is still a draft
    expect(await jordan(page)).toEqual({ stage: 'declined', doNotContact: false, draft: 'draft' });
    // the same card, with the same Undo, is on the person's page
    await page.goto('people/p_e2e_jordan');
    const card = page.getByTestId('person-asks').getByTestId('closed-card');
    await expect(card.getByTestId('closed-text')).toHaveText('Jordan Blake said no. Moved to Declined.');
    await expect(card.getByRole('button')).toHaveText(['Undo', 'OK']);
    await card.getByTestId('closed-undo').click();
    await expect(page.getByTestId('toasts')).toContainText('Undone. Jordan is back in First message sent.');
    expect(await jordan(page)).toEqual({ stage: 'outreach_sent', doNotContact: false, draft: 'draft' });
    await expect(page.getByTestId('closed-card')).toHaveCount(0);
    // the next check does not close it again
    await page.goto('pipeline');
    await expect(pipelineCard(page, 'Jordan Blake')).toHaveAttribute(
      'data-testid',
      'chat-card-outreach_sent',
    );
    await page.waitForTimeout(1500);
    expect((await jordan(page)).stage).toBe('outreach_sent');
  });
});

test.describe('on the person page', () => {
  /** A demo chat Orbit found in the mail, still open: the person page shows where it came from. */
  const foundInMail = (page: Page) =>
    page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
      const open = ['identified', 'outreach_sent', 'replied'];
      const c = (await db.chats.toArray()).find(
        (x) => x.source === 'detected' && !!x.threadId && open.includes(x.stage as string),
      );
      return c ? { id: c.id as string, personId: c.personId as string, stage: c.stage as string } : null;
    });
  const toast = (page: Page, text: string) =>
    page.getByTestId('toasts').getByRole('status').filter({ hasText: text });
  const stageOf = (page: Page, id: string) =>
    page.evaluate(
      async (chatId) =>
        (await (window as unknown as { __orbitDb: Db }).__orbitDb.chats.get(chatId))?.stage as
          | string
          | undefined,
      id,
    );

  test('a card Orbit found says so; "Not a networking chat" archives it with Undo, and a stage set by hand has Undo', async ({
    page,
  }) => {
    await loadDemo(page);
    const chat = await foundInMail(page);
    expect(chat).not.toBeNull();
    await page.goto(`people/${chat!.personId}`);
    const mark = page.getByTestId('person-detected');
    await expect(mark).toContainText('Found in your email');
    await mark.getByTestId('person-not-networking').click();
    await expect(page.getByTestId('toasts')).toContainText('Archived. Orbit will not add');
    await expect.poll(() => stageOf(page, chat!.id)).toBe('archived');
    await toast(page, 'Archived.').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => stageOf(page, chat!.id)).toBe(chat!.stage);

    // a slip of the stage select is said, and Undo puts the chat back
    await page.getByLabel('Chat stage').selectOption('declined');
    await expect(page.getByTestId('toasts')).toContainText('to Declined.');
    await expect.poll(() => stageOf(page, chat!.id)).toBe('declined');
    await toast(page, 'to Declined.').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => stageOf(page, chat!.id)).toBe(chat!.stage);
  });
});
