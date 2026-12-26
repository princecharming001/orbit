import { expect, type Page, test } from '@playwright/test';
import { loadDemo, openDrafts } from './helpers';

/**
 * Drafts, Sent: one line per person written to, with no box around them. A press opens the conversation in place as
 * message bubbles; another closes it.
 */

/** Messages sent from Orbit: two to one person who then answered, one each to three others. */
export async function sendSome(page: Page) {
  await page.evaluate(async () => {
    const open = indexedDB.open('orbit');
    const idb: IDBDatabase = await new Promise((res) => {
      open.onsuccess = () => res(open.result);
    });
    const all = <T>(store: string): Promise<T[]> =>
      new Promise((res) => {
        const r = idb.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => res(r.result as T[]);
      });
    // people with no messages yet, so each conversation is only what is put here
    const busy = new Set(
      (await all<{ participantPersonIds: string[] }>('threads')).flatMap((t) => t.participantPersonIds),
    );
    const people = (
      await all<{ id: string; userId: string; firstName: string; photoUrl?: string; hiddenAt?: string }>(
        'people',
      )
    ).filter((p) => p.photoUrl && !p.hiddenAt && !busy.has(p.id));
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const tx = idb.transaction(['outbound', 'threads', 'messages'], 'readwrite');
    const send = (i: number, days: number, channel: string, kind: string, body: string, subject?: string) =>
      tx.objectStore('outbound').put({
        id: `sent-${i}-${days}`,
        userId: people[i]!.userId,
        personId: people[i]!.id,
        channel,
        kind,
        subject,
        bodyDraft: body.replace('NAME', people[i]!.firstName),
        status: 'sent',
        generatedBy: 'template',
        createdAt: ago(days),
        sentAt: ago(days),
      });
    send(
      0,
      2,
      'linkedin',
      'bump',
      "Hey NAME, saw you're at Parker Dewey. I'm a junior at Berkeley, trying to get into product management. Would love to hear how you ended up there and what the work is actually like. Any chance you'd have 15 min in the next couple weeks? No worries if not.",
    );
    send(
      1,
      9,
      'linkedin',
      'outreach',
      "Hi NAME, Berkeley junior here. I'd love to learn how you got to where you are. Would you have 15 minutes to talk? Happy to work around your schedule.",
    );
    send(
      1,
      5,
      'linkedin',
      'bump',
      'Hi NAME, following up on my note from last week. Even 10 minutes would help a lot.',
    );
    send(
      2,
      15,
      'gmail',
      'outreach',
      "Hi NAME,\n\nI'm a data science student at UC Berkeley, and your move from banking into product caught my eye.\n\nWould you be open to a 15-minute call by phone or Zoom?\n\nThanks,\nAlex",
      'A question about your move into product',
    );
    send(
      3,
      23,
      'linkedin',
      'nurture',
      'Hi NAME, wanted to check in. Hope things are going well. No need to reply.',
    );
    const p = people[1]!;
    tx.objectStore('threads').put({
      id: 'th-sent',
      userId: p.userId,
      externalThreadId: 'linkedin:sent',
      channel: 'linkedin',
      messageCount: 1,
      participantEmails: [],
      participantPersonIds: [p.id],
      category: 'networking',
      categoryConfidence: 1,
      isNetworking: true,
      classifiedAt: ago(4),
      classifiedBy: 'heuristic',
    });
    tx.objectStore('messages').put({
      id: 'm-sent',
      userId: p.userId,
      threadId: 'th-sent',
      externalMessageId: 'linkedin:m-sent',
      channel: 'linkedin',
      direction: 'inbound',
      fromEmail: '',
      toEmails: [],
      ccEmails: [],
      fromPersonId: p.id,
      sentAt: ago(1),
      bodyText: 'Hey! Sorry for the slow reply. Happy to chat, does Thursday afternoon work?',
      headers: {},
      isAutomated: false,
      processedAt: ago(1),
    });
    await new Promise((res) => {
      tx.oncomplete = res;
    });
    idb.close();
  });
}

export async function openSent(page: Page) {
  await loadDemo(page);
  await sendSome(page);
  await openDrafts(page);
  await page.getByRole('tab', { name: /^sent/i }).click();
  await expect(page.getByTestId('sent-list')).toBeVisible();
}
const rows = (page: Page) => page.getByTestId('sent-row');

for (const [name, viewport] of [
  ['a computer', { width: 1440, height: 900 }],
  ['a phone', { width: 390, height: 844 }],
] as const)
  test.describe(`Sent on ${name}`, () => {
    test.use({ viewport });

    test('one line per person, the newest first, and the tab counts the same people', async ({ page }) => {
      await openSent(page);
      const n = await rows(page).count();
      await expect(page.getByRole('tab', { name: /^sent/i })).toContainText(String(n));
      // the one who answered is first, with their words; their two messages are one row
      await expect(rows(page).first().getByTestId('sent-reply')).toHaveText('Replied');
      await expect(rows(page).first().getByTestId('sent-preview')).toContainText(
        'does Thursday afternoon work?',
      );
      await expect(page.getByTestId('sent-reply')).toHaveCount(1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(0);
    });

    test('a press opens the messages in place, several at once, and another press closes them', async ({
      page,
    }) => {
      await openSent(page);
      const first = rows(page).first();
      const shut = (await first.boundingBox())!.height;
      await first.getByTestId('sent-preview').click();
      await expect(first.getByTestId('sent-message')).toHaveCount(3);
      expect(
        await first
          .getByTestId('sent-message')
          .evaluateAll((m) => m.map((x) => (x as HTMLElement).dataset.out)),
      ).toEqual(['true', 'true', 'false']);
      await expect(first.getByText('Follow-up ·')).toBeVisible();
      const second = rows(page).nth(1);
      await second.getByTestId('sent-toggle').click();
      await expect(first.getByTestId('sent-toggle')).toHaveAttribute('aria-expanded', 'true');
      await expect(second.getByTestId('sent-toggle')).toHaveAttribute('aria-expanded', 'true');
      await first.getByTestId('sent-toggle').click();
      await expect.poll(async () => Math.round((await first.boundingBox())!.height)).toBe(Math.round(shut));
    });

    test('what was open is still open after a look at their page', async ({ page }) => {
      await openSent(page);
      const first = rows(page).first();
      await first.getByTestId('sent-toggle').click();
      // the row opens over 300 ms and the link under the messages slides down with it: pressed while it moved, the
      // press landed beside it now and then (1 run in 90). It is pressed once the row has finished opening.
      await first.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
      await first.getByTestId('sent-open-all').click();
      await expect(page).toHaveURL(/\/people\/.+tab=conversation/);
      await page.goBack();
      await expect(rows(page).first().getByTestId('sent-toggle')).toHaveAttribute('aria-expanded', 'true');
    });
  });
