import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

type Db = {
  __orbitDb: {
    users: { toArray(): Promise<{ id: string; timezone: string }[]> };
    events: {
      toArray(): Promise<
        {
          id: string;
          startAt: string;
          endAt: string;
          status: string;
          isCoffeeChat?: boolean;
          chatId?: string;
          attendeePersonIds: string[];
          conferenceUrl?: string;
        }[]
      >;
      update(id: string, changes: Record<string, unknown>): Promise<number>;
    };
    notes: { put(row: unknown): Promise<unknown> };
  };
};

/** The demo's next coffee chat on the calendar, made a chat today a little ahead of the page clock. */
async function chatToday(page: Page) {
  return page.evaluate(async () => {
    const db = (window as unknown as Db).__orbitDb;
    const now = Date.now();
    const ev = (await db.events.toArray())
      .filter((e) => e.status !== 'cancelled' && (e.isCoffeeChat || e.chatId) && Date.parse(e.startAt) > now)
      .sort((a, b) => a.startAt.localeCompare(b.startAt))[0]!;
    const start = new Date(now + 2 * 3_600_000);
    await db.events.update(ev.id, {
      startAt: start.toISOString(),
      endAt: new Date(start.getTime() + 30 * 60_000).toISOString(),
      conferenceUrl: ev.conferenceUrl ?? 'https://meet.google.com/abc-defg-hij',
    });
    return { id: ev.id, personId: ev.attendeePersonIds[0]! };
  });
}

/** Plan 23 §4.4: the week's chats, phone first, and what came back after them. */
test.describe('Chats', () => {
  for (const size of [
    { width: 1280, height: 800 },
    { width: 375, height: 812 },
  ])
    test(`Today with its chat, Join, Prep, the three lines, and a note flips the row (${size.width})`, async ({
      page,
      context,
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await loadDemo(page);
      const ev = await chatToday(page);
      await page.goto('chats');
      const row = page
        .getByTestId('chats-upcoming')
        .locator(`[data-testid="chats-row"][data-person-id="${ev.personId}"]`);
      await expect(row).toBeVisible();
      await expect(row).toContainText(/\d{1,2}:\d\d [ap]m/);
      const detail = page.getByTestId('chats-detail');
      const wide = size.width >= 768;
      if (wide) {
        // the next call is open beside the list by itself, and the sidebar counts today's
        await expect(detail).toHaveAttribute('data-person-id', ev.personId);
        await expect(page.getByTestId('chats-badge')).toHaveText('1');
      } else {
        // a phone shows the list; the call opens in its place and Back returns
        await expect(detail).toBeHidden();
        await row.getByTestId('chats-row-open').click();
        await expect(detail).toBeVisible();
        await expect(page.getByTestId('chats-list')).toBeHidden();
        await page.goBack();
        await expect(page.getByTestId('chats-list')).toBeVisible();
        await row.getByTestId('chats-row-open').click();
      }
      await expect(detail.getByTestId('chats-when')).toHaveText(/^Today, \d{1,2}:\d\d [ap]m$/);
      await expect(detail.getByTestId('chats-when-sub')).toHaveText(/, 30 minutes$/);
      // Join opens the meeting in a new tab
      await expect(detail.getByTestId('chats-join')).toHaveAttribute('target', '_blank');
      await expect(detail.getByTestId('chats-join')).toHaveAttribute('href', /^https:\/\//);
      const lines = detail.getByTestId('chats-lines').locator('li');
      expect(await lines.count()).toBeGreaterThan(0);
      expect(await lines.count()).toBeLessThanOrEqual(3);
      // Prep opens the person's prep over Conversations: closing it leaves the student there
      await detail.getByTestId('chats-prep').click();
      await expect(page.getByTestId('prep-deck')).toBeVisible();
      await expect(page).toHaveURL(/\/chats\?(call=[^&]+&)?prep=/);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('prep-deck')).toHaveCount(0);
      await expect(page).toHaveURL(/\/chats(\?call=[^&]+)?$/);
      await expect(page.getByTestId('chats-page')).toBeVisible();
      // after the chat: a note filed for it flips the row to what came back
      await page.evaluate(async (id) => {
        const db = (window as unknown as Db).__orbitDb;
        const start = new Date(Date.now() - 90 * 60_000);
        await db.events.update(id, {
          startAt: start.toISOString(),
          endAt: new Date(start.getTime() + 30 * 60_000).toISOString(),
        });
      }, ev.id);
      await page.goto('chats');
      await page
        .getByTestId('chats-earlier')
        .locator(`[data-person-id="${ev.personId}"]`)
        .first()
        .getByTestId('chats-row-open')
        .click();
      const past = page.getByTestId('chats-detail');
      await expect(past.getByTestId('chats-after')).toBeVisible();
      await page.evaluate(
        async ({ id, personId }) => {
          const db = (window as unknown as Db).__orbitDb;
          const user = (await db.users.toArray())[0]!;
          await db.notes.put({
            id: 'n_e2e',
            userId: user.id,
            source: 'manual',
            occurredAt: new Date(Date.now() - 90 * 60_000).toISOString(),
            rawText: 'We talked about the payments team.',
            attendees: [],
            personIds: [personId],
            calendarEventId: id,
            matchStatus: 'auto',
            createdAt: new Date().toISOString(),
          });
        },
        { id: ev.id, personId: ev.personId },
      );
      await expect(past.getByTestId('chats-after')).toHaveAttribute('data-kind', 'notes_in');
      await expect(past.getByTestId('chats-after')).toContainText('Notes in');
      expect(await page.getByTestId('chats-page').innerText()).not.toMatch(/[–—]/);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      void context;
    });

  for (const size of [
    { width: 1280, height: 800 },
    { width: 375, height: 812 },
  ])
    test(`a call under a bare handle is matched to a person as the name is typed (${size.width})`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await loadDemo(page);
      const ev = await chatToday(page);
      // booked with Orbit, at an address Orbit does not know: the call sits under its handle (one only on the
      // calendar, with someone unknown, is not mentioned at all)
      const real = await page.evaluate(async (id) => {
        const db = (
          window as unknown as {
            __orbitDb: {
              events: Db['__orbitDb']['events'];
              people: {
                toArray(): Promise<
                  {
                    id: string;
                    userId: string;
                    displayName: string;
                    firstName: string;
                    lastName: string;
                    isHuman: boolean;
                    hiddenAt?: string;
                    linkedinUrl?: string;
                  }[]
                >;
                add(row: unknown): Promise<unknown>;
              };
            };
          }
        ).__orbitDb;
        const event = (await db.events.toArray()).find((e) => e.id === id)!;
        const people = await db.people.toArray();
        const p = people.find(
          (x) =>
            x.isHuman && !x.hiddenAt && x.linkedinUrl && x.lastName && x.id !== event.attendeePersonIds[0],
        )!;
        const handle = `${p.firstName}${p.lastName}`.toLowerCase().replace(/[^a-z]/g, '');
        await db.people.add({
          id: 'p_handle',
          userId: p.userId,
          displayName: handle,
          firstName: handle,
          lastName: '',
          nameNormalized: handle,
          emails: [`${handle}@mail.test`],
          primaryEmail: `${handle}@mail.test`,
          relationshipType: 'unknown',
          strength: 0,
          interactionCount: 0,
          sources: ['calendar'],
          tags: [],
          isHuman: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        await db.events.update(id, {
          attendeePersonIds: ['p_handle'],
          chatId: undefined,
          inviteSentAt: new Date().toISOString(),
        });
        // and no chat says whose call it is
        const { chats } = (
          window as unknown as {
            __orbitDb: {
              chats: {
                toArray(): Promise<{ id: string; scheduledEventId?: string }[]>;
                update(id: string, v: object): Promise<unknown>;
              };
            };
          }
        ).__orbitDb;
        for (const c of await chats.toArray())
          if (c.scheduledEventId === id) await chats.update(c.id, { scheduledEventId: undefined });
        return { id: p.id as string, name: p.displayName as string };
      }, ev.id);
      await page.goto(`chats?call=${ev.id}`);
      const detail = page.getByTestId('chats-detail');
      await expect(detail).toHaveAttribute('data-person-id', 'p_handle');
      await detail.getByTestId('match-open').click();
      const input = detail.getByTestId('match-input');
      await expect(input).toBeFocused();
      const option = page.getByTestId('suggest-option');
      // who the handle probably is, before a letter is typed
      await expect(option.filter({ hasText: real.name })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('likely.png') });
      // nobody: the box says so
      await input.fill('zzqqxx');
      await expect(detail.getByTestId('match-note')).toBeVisible();
      await expect(option).toHaveCount(0);
      // a few letters, the student's own people first
      await input.fill(real.name.slice(0, 4));
      await expect(option.filter({ hasText: real.name }).first()).toBeVisible();
      await page.waitForTimeout(900);
      await page.screenshot({ path: test.info().outputPath('typed.png') });
      await option.filter({ hasText: real.name }).first().click();
      await expect(detail).toHaveAttribute('data-person-id', real.id);
      await expect(detail.getByTestId('chats-name')).toHaveText(real.name);
      await expect(page.getByText(`Matched to ${real.name}.`)).toBeVisible();
      await expect(detail.getByTestId('match-open')).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath('matched.png') });
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(detail).toHaveAttribute('data-person-id', 'p_handle');
      // someone only LinkedIn knows, once it is connected
      await page.goto('settings/integrations');
      await page.getByTestId('settings-linkedin-live-connect').click();
      await expect(page.getByTestId('settings-linkedin-live-connect')).toHaveCount(0);
      await page.goto(`chats?call=${ev.id}`);
      await detail.getByTestId('match-open').click();
      await detail.getByTestId('match-input').fill('engineer');
      const found = option.filter({ hasText: 'LinkedIn' }).first();
      await expect(found).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('linkedin.png') });
      await found.click();
      await expect(detail).not.toHaveAttribute('data-person-id', 'p_handle');
      await expect(page.getByText(/^Matched to /)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

  test('every call in the demo opens on something worth reading, on its own person', async ({ page }) => {
    test.setTimeout(120_000);
    await loadDemo(page);
    await page.goto('chats');
    await expect(page.getByTestId('chats-row').first()).toBeVisible();
    await page.getByTestId('chats-more-earlier').click();
    const rows = page.getByTestId('chats-row');
    const n = await rows.count();
    expect(n).toBeGreaterThan(10);
    const detail = page.getByTestId('chats-detail');
    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      const id = (await row.getAttribute('data-person-id'))!;
      await row.getByTestId('chats-row-open').click();
      await expect(detail).toHaveAttribute('data-person-id', id);
      await expect(detail.getByTestId('chats-when')).toHaveText(/\S/);
      await expect(detail.getByTestId('chats-last')).toHaveText(/\S/);
      await expect(detail.getByTestId('chats-thin')).toHaveCount(0);
      expect(await detail.innerText()).not.toMatch(/undefined|null|NaN|Invalid|[–—]/);
    }
  });
});
