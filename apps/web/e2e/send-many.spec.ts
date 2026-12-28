import { expect, type Page, test } from '@playwright/test';
import { type FakeOrbitApi, withReplies } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo, onlyNoChat } from './helpers';

/**
 * Plan 38: Send to many. Pick people on People, read the messages, and press one button: every message goes on that
 * press, one after the other ("Sending 3 of 10"). Nothing is paced, spread or set up for later by Orbit (pacing is
 * switched off, see docs/pacing.md). The clock beside Send all schedules every email for one time the student picks;
 * LinkedIn messages stay drafts then. A group's funnel is kept; the Chats page opens on the week's calls. In the demo,
 * and on the fake account where the server writes each draft (the fake server: nothing is sent anywhere).
 */

/**
 * The demo sends email through Orbit, as a visitor sees it: the shared e2e setup keeps the mail-app hand-off for the
 * older tests, and this keeps that flag from being set.
 */
async function demoSendsItself(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__ORBIT_DEMO_HANDOFF__', {
      get: () => undefined,
      set: () => {},
      configurable: true,
    });
  });
}

async function pickRecruitersOrEveryone(page: Page, n?: number) {
  await page.goto('people?view=list');
  await page.getByTestId('people-more').click();
  await page.getByTestId('people-select').click();
  if (n === undefined) await page.getByTestId('people-select-all').click();
  else {
    // Send to many leaves anyone already talking out: pick from the people with no chat, the least close first
    await onlyNoChat(page);
    const boxes = page.getByTestId('people-row-select');
    await expect(boxes.first()).toBeVisible();
    const total = await boxes.count();
    for (let i = 0; i < n; i++) await boxes.nth(total - 1 - i).check();
  }
  await expect(page.getByTestId('people-selection-bar')).toBeVisible();
  await page.getByTestId('people-write-selected').click();
  await expect(page.getByTestId('send-many')).toBeVisible();
}

test.describe('Send to many, in the demo (plan 38)', () => {
  /** The number on the Send button once the messages have all been written. */
  async function settledCount(page: Page): Promise<number> {
    const schedule = page.getByTestId('send-many-schedule');
    const count = async () => Number((await schedule.innerText()).match(/\d+/)?.[0] ?? 0);
    let n = 0;
    await expect
      .poll(
        async () => {
          const before = await count();
          await page.waitForTimeout(1500);
          n = await count();
          return before === n && n > 0;
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    return n;
  }

  /** The demo's messages Orbit holds for later, read from the browser's own store. */
  async function queuedRows(
    page: Page,
  ): Promise<{ status: string; sendAt?: string; pickedTime?: boolean }[]> {
    return page.evaluate(async () => {
      const open = indexedDB.open('orbit');
      const idb: IDBDatabase = await new Promise((res) => {
        open.onsuccess = () => res(open.result);
      });
      const rows: { status: string; sendAt?: string; pickedTime?: boolean }[] = await new Promise((res) => {
        const r = idb.transaction('outbound').objectStore('outbound').getAll();
        r.onsuccess = () => res(r.result);
      });
      return rows.filter((r) => r.status === 'queued');
    });
  }

  test('select people, read the messages, and Send all sends them on the press: no pace, nothing for later', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await demoSendsItself(page);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 6);
    await expect(page.getByTestId('send-many-schedule')).toBeEnabled({ timeout: 60_000 });
    // the messages and one button, with the clock beside it; no pace anywhere, no More fold
    await expect(page.getByTestId('send-many-schedule')).toHaveText(/^Send all \d+$/);
    await expect(page.getByTestId('send-many-schedule-at')).toBeVisible();
    for (const id of ['send-many-more', 'send-many-when', 'send-many-pace-steady', 'send-many-pace-line'])
      await expect(page.getByTestId(id)).toHaveCount(0);
    await expect(page.getByTestId('send-many')).not.toContainText(/pace|spread|over \d+ days/i);
    await expect(page.getByTestId('send-many-row').first().getByTestId('draft-channel')).toHaveAttribute(
      'data-channel',
      'gmail',
    );
    // a message opens to be read and changed in place
    await page
      .getByTestId('send-many-row')
      .first()
      .getByRole('button', { name: /^Change the message to / })
      .click();
    await expect(page.getByTestId('send-many-editor')).toBeVisible();
    // no dash and no exclamation mark in what the page says
    const text = await page.getByTestId('send-many').innerText();
    expect(text.split('\n').filter((l) => /[—–]|!(?!=)/.test(l))).toEqual([]);
    // the plan grows while the demo still finds addresses: read the count once it has settled
    const n = await settledCount(page);
    await page.getByTestId('send-many-schedule').click();
    // six is under Gmail's and LinkedIn's own daily limits: no question first, they go
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('send-many-confirm')).toHaveCount(0);
    await expect(page.getByTestId('send-many-done')).toContainText(/sent/);
    await expect(page.getByTestId('send-many-done-note')).toHaveCount(0);
    // nothing was set up for later: Drafts has no Scheduled list and the outbox holds nothing
    expect(await queuedRows(page)).toEqual([]);
    await page.goto('inbox');
    await expect(page.getByTestId('drafts-scheduled')).toHaveCount(0);
    expect(n).toBeGreaterThan(0);
  });

  test('Schedule send beside Send all: one time for every email, shown under Scheduled with Change and Cancel', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 4);
    const n = await settledCount(page);
    // the clock opens a small picker: two quick picks, a date and a time, one Schedule button
    await page.getByTestId('send-many-schedule-at').click();
    const picker = page.getByTestId('send-many-schedule-at-picker');
    await expect(picker).toBeVisible();
    // the page's clock reads Tuesday 6 October, 10:00: tomorrow morning is Wednesday 8:00, Monday the 12th after it
    await expect(picker.getByTestId('schedule-pick-tomorrow')).toHaveText(/Tomorrow morning\s*Wed 8:00 am/);
    await expect(picker.getByTestId('schedule-pick-monday')).toHaveText(/Monday morning\s*Mon 8:00 am/);
    await expect(picker.getByTestId('schedule-date')).toHaveValue('2026-10-07');
    await expect(picker.getByTestId('schedule-time')).toHaveValue('08:00');
    expect(await picker.innerText()).not.toMatch(/[—–!]/);
    // a time already gone is refused in place, and nothing is scheduled
    await picker.getByTestId('schedule-date').fill('2026-10-06');
    await picker.getByTestId('schedule-time').fill('09:00');
    await picker.getByTestId('schedule-confirm').click();
    await expect(picker.getByTestId('schedule-error')).toHaveText('Pick a time later than now.');
    expect(await queuedRows(page)).toEqual([]);
    // Escape closes it, and it opens again
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await page.getByTestId('send-many-schedule-at').click();
    // a typed time: Thursday 8 October, 9:30
    await picker.getByTestId('schedule-date').fill('2026-10-08');
    await picker.getByTestId('schedule-time').fill('09:30');
    await picker.getByTestId('schedule-confirm').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    // every email at that one time, nothing spread; the LinkedIn ones (if any) stay drafts and the page says so
    const rows = await queuedRows(page);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(n);
    const at = new Date(2026, 9, 8, 9, 30).toISOString();
    for (const r of rows) {
      expect(r.sendAt).toBe(at);
      expect(r.pickedTime).toBe(true);
    }
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      `${rows.length} ${rows.length === 1 ? 'email' : 'emails'} scheduled for Thu, Oct 8, 9:30 am`,
    );
    if (rows.length < n)
      await expect(page.getByTestId('send-many-done-linkedin')).toContainText('only emails can be scheduled');
    // Drafts: the Scheduled list, every email on the one day
    await page.getByTestId('send-many-see-queue').click();
    await expect(page.getByTestId('drafts-scheduled')).toBeVisible();
    await expect(page.getByTestId('queue-next')).toHaveText(
      `${rows.length} ${rows.length === 1 ? 'email' : 'emails'} scheduled`,
    );
    const items = page.getByTestId('scheduled-item');
    await expect(items).toHaveCount(rows.length);
    await expect(page.getByTestId('queue-day')).toHaveCount(1);
    await expect(page.getByTestId('scheduled-move')).toHaveCount(0);
    // the time changes from the same picker
    await items.first().getByTestId('scheduled-change-time').click();
    await page.getByTestId('schedule-pick-tomorrow').click();
    await expect(page.getByTestId('queue-day')).toHaveCount(rows.length > 1 ? 2 : 1);
    // Cancel makes one a draft again; Cancel all the rest
    await items.first().getByTestId('scheduled-cancel').click();
    await expect(items).toHaveCount(rows.length - 1);
    if (rows.length > 1) await page.getByTestId('queue-cancel-all').click();
    await expect(page.getByTestId('scheduled-item')).toHaveCount(0);
    expect(await queuedRows(page)).toEqual([]);
  });

  test('people already talking are left out and the page says so; Discard is one click with Undo (PL-1, PL-8)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await page.goto('people?view=list&f=chats');
    await page.getByTestId('people-more').click();
    await page.getByTestId('people-select').click();
    await page.getByTestId('people-select-all').click();
    // said here, before the page opens
    await expect(page.getByTestId('people-selection-note')).toContainText('already talking', {
      timeout: 30_000,
    });
    await page.getByTestId('people-write-selected').click();
    await expect(page.getByTestId('send-many')).toBeVisible();
    const aside = page.getByTestId('send-many-aside');
    await expect(aside.locator('summary')).toContainText('already talking');
    await aside.locator('summary').click();
    for (const name of ['Hannah Brooks', 'Omar Haddad', 'Ethan Park', 'Maya Chen']) {
      await expect(aside).toContainText(name);
      await expect(page.getByTestId('send-many-row').filter({ hasText: name })).toHaveCount(0);
    }
    // the people who are not in a conversation get their messages; the page says how many
    await expect(page.getByTestId('send-many-schedule')).toBeEnabled({ timeout: 60_000 });
    const heading = await page.getByRole('heading', { name: /^Messages? to \d+ people?$/ }).innerText();
    const count = Number(heading.match(/\d+/)?.[0]);
    expect(count).toBeGreaterThan(0);
    // Discard: one click, and Undo in the toast brings the batch back
    await page.getByTestId('send-many-discard').click();
    await expect(page.getByTestId('toasts')).toContainText('Discarded');
    await page.getByTestId('toasts').getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('send-many')).toBeVisible();
    // Drafts lists no batch rows: a batch waits on its own page, never as a line in Drafts
    await page.goto('inbox');
    await expect(page.getByTestId('drafts-batch')).toHaveCount(0);
  });

  test("the student's own message, filled in per person", async ({ page }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    // six from the end: some of them cannot be reached, and the shared message is offered once two can be written
    await pickRecruitersOrEveryone(page, 6);
    await page.getByTestId('send-many-mode-own').click();
    // one editor in place of the list
    await expect(page.getByTestId('send-many-messages')).toHaveCount(0);
    await page.getByTestId('send-many-template-body').fill('Hi {first}, a quick question about {company}.');
    await page.getByTestId('send-many-insert-title').click();
    await expect(page.getByTestId('send-many-template-body')).toHaveValue(/\{title\}/);
    // it reads as the first person will get it (the first name in place of the field)
    const preview = page.getByTestId('send-many-preview');
    await expect(preview).toContainText('a quick question about', { timeout: 20_000 });
    await expect(preview).not.toContainText('{first}', { timeout: 20_000 });
    // and each message, filled in, is there to change by hand
    await page.getByTestId('send-many-mode-orbit').click();
    const row = page.getByTestId('send-many-row').first();
    await expect(row).not.toContainText('{first}', { timeout: 20_000 });
    await expect(row).toContainText('a quick question about');
  });

  test('a group funnel: three times offered and the follow-up left to Orbit, kept with the batch', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 2);
    await expect(page.getByTestId('send-many-schedule')).toBeEnabled({ timeout: 60_000 });
    await page.getByTestId('send-many-schedule').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    const kept = await page.evaluate(async () => {
      const open = indexedDB.open('orbit');
      const idb: IDBDatabase = await new Promise((res) => {
        open.onsuccess = () => res(open.result);
      });
      const rows: { replyFunnels?: { interested: string; followUp?: string; personIds: string[] }[] }[] =
        await new Promise((res) => {
          const r = idb.transaction('settings').objectStore('settings').getAll();
          r.onsuccess = () => res(r.result);
        });
      return rows.flatMap((r) => r.replyFunnels ?? []);
    });
    expect(kept.at(-1)).toMatchObject({ interested: 'slots' });
    expect(kept.at(-1)!.followUp).toBeUndefined();
    expect(kept.at(-1)!.personIds.length).toBeGreaterThan(0);
  });

  test('the calls: what is coming, what happened, and the outreach in three numbers', async ({ page }) => {
    await loadDemo(page);
    await page.goto('chats');
    await expect(page.getByTestId('chats-funnel')).toContainText('Written to');
    await expect(page.getByTestId('chats-upcoming').getByTestId('chats-row').first()).toBeVisible();
    const earlier = page.getByTestId('chats-earlier').getByTestId('chats-row');
    await expect(earlier).toHaveCount(10);
    await page.getByTestId('chats-more-earlier').click();
    expect(await earlier.count()).toBeGreaterThan(10);
    // the open call is in the address: a reload keeps it
    await earlier.nth(3).getByTestId('chats-row-open').click();
    const id = await earlier.nth(3).getAttribute('data-person-id');
    await page.reload();
    await expect(page.getByTestId('chats-detail')).toHaveAttribute('data-person-id', id!);
  });
});

const PEOPLE = [
  { name: 'Priya Shah', org: 'Stripe', title: 'University Recruiter' },
  { name: 'Sam Lee', org: 'Ramp', title: 'Technical Recruiter' },
  { name: 'Noor Haddad', org: 'Figma', title: 'Talent Acquisition' },
];

async function signedInWithRecruiters(page: Page): Promise<{ api: FakeOrbitApi; ids: string[] }> {
  const api = await withFakeApi(page);
  api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
  withReplies(api, { id: api.state.user.id, firstName: api.state.user.firstName ?? 'Maya' }, []);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  const at = '2026-10-01T12:00:00.000Z';
  const ids = PEOPLE.map(() => crypto.randomUUID());
  api.state.pages.push({
    changes: {
      people: PEOPLE.map((p, i) => ({
        id: ids[i],
        displayName: p.name,
        currentOrganizationRaw: p.org,
        currentTitle: p.title,
        userId: api.state.user.id,
        primaryEmail: `${p.name.split(' ')[0]!.toLowerCase()}@${p.org.toLowerCase()}.com`,
        emails: [`${p.name.split(' ')[0]!.toLowerCase()}@${p.org.toLowerCase()}.com`],
        sources: ['gmail'],
        tieScore: 20,
        tieBand: 'weak',
        interactionCount: 2,
        lastInteractionAt: at,
        createdAt: at,
        updatedAt: at,
      })),
    },
  });
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  return { api, ids };
}

/** Signed in with the three recruiters, on Send to many with all three picked and every message written. */
async function sendManyToRecruiters(page: Page): Promise<{ api: FakeOrbitApi; ids: string[] }> {
  const r = await signedInWithRecruiters(page);
  await page.goto('people?view=list&f=recruiters');
  await expect(page.getByTestId('people-row')).toHaveCount(3);
  await page.getByTestId('people-more').click();
  await page.getByTestId('people-select').click();
  await page.getByTestId('people-select-all').click();
  await expect(page.getByTestId('people-selected-count')).toHaveText('3 selected');
  await page.getByTestId('people-write-selected').click();
  await expect(page.getByTestId('send-many')).toBeVisible();
  await expect(page.getByTestId('send-many')).toContainText('Messages to 3 people');
  await expect(page.getByTestId('send-many-schedule')).toHaveText('Send all 3', { timeout: 60_000 });
  await expect(page.getByTestId('send-many-schedule')).toBeEnabled({ timeout: 60_000 });
  return r;
}

test.describe('Send to many, on an account (plan 38)', () => {
  test('the server writes each draft and sends each email on the press; the group goes up, no reply switch', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { api, ids } = await sendManyToRecruiters(page);
    // Orbit never answers on its own, and there is no pace to pick
    await expect(page.getByTestId('send-many-auto-replies')).toHaveCount(0);
    await expect(page.getByTestId('send-many-more')).toHaveCount(0);
    await page.getByTestId('send-many-schedule').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('3 emails sent');
    // the batch is named for who it went to
    await expect(page.getByTestId('send-many-done')).toContainText('Recruiters,');
    // each one composed on the server, then approved there to go now: no time of Orbit's, nothing paced. The end page
    // shows at once; the sends go on behind it
    await expect
      .poll(() => api.calls.filter((c) => c.route === '/drafts/approve').length, { timeout: 30_000 })
      .toBe(3);
    const composed = api.calls.filter((c) => c.route === '/drafts/compose');
    expect(composed.map((c) => c.body.personId).sort()).toEqual([...ids].sort());
    const approved = api.calls.filter((c) => c.route === '/drafts/approve');
    expect(approved).toHaveLength(3);
    for (const c of approved) {
      expect(c.body.sendAt).toBeUndefined();
      expect(c.body.paced).toBeUndefined();
      expect(c.body.pickedTime).toBeUndefined();
    }
    const settings = api.calls.filter((c) => c.route === '/settings/profile').map((c) => c.body);
    // nothing hands the replies to Orbit behind the student's back
    expect(settings.some((b) => 'autoReplies' in b || 'autoKinds' in b)).toBe(false);
    const funnels = settings.flatMap((b) => (b.replyFunnels as { personIds: string[] }[] | undefined) ?? []);
    expect(funnels.at(-1)?.personIds.sort()).toEqual([...ids].sort());
    // nothing waits under Scheduled
    await page.goto('inbox');
    await expect(page.getByTestId('drafts-scheduled')).toHaveCount(0);
  });

  test('Send on one row: a long message reads whole, goes alone, and then the bar sends only the rest', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { api } = await sendManyToRecruiters(page);
    const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');
    const first = page.getByTestId('send-many-row').first();
    await first.getByRole('button', { name: /^Change the message to / }).click();
    const box = first.getByTestId('send-many-editor-body');
    const long = Array.from(
      { length: 8 },
      (_, i) =>
        `Paragraph ${i + 1}: I have been following the work your team does on payments for small shops, and I would like to hear how you got started.`,
    ).join('\n\n');
    await box.fill(long);
    // the whole message is in view: nothing left to scroll to inside the box
    const { scroll, client, overflow } = await box.evaluate((el) => ({
      scroll: el.scrollHeight,
      client: el.clientHeight,
      overflow: getComputedStyle(el).overflowY,
    }));
    expect(scroll - client).toBeLessThanOrEqual(1);
    expect(overflow).toBe('hidden');
    // Send, beside Done, sends this one alone
    await first.getByTestId('send-many-row-send').click();
    await expect(first.getByTestId('send-many-went')).toHaveText('Sent', { timeout: 30_000 });
    expect(approvals()).toHaveLength(1);
    expect(approvals()[0]!.body.body).toBe(long);
    // the row stays, calm; the others are still drafts, and the bar counts only them
    await expect(page.getByTestId('send-many-row')).toHaveCount(3);
    await expect(first.getByTestId('send-many-remove')).toHaveCount(0);
    await expect(page.getByTestId('send-many-schedule')).toHaveText('Send all 2');
    // coming back shows it as sent, not as a draft
    await page.goto('inbox');
    await page.goBack();
    await expect(page.getByTestId('send-many-row')).toHaveCount(3, { timeout: 60_000 });
    await expect(page.getByTestId('send-many-went')).toHaveCount(1);
    await expect(page.getByTestId('send-many-schedule')).toHaveText('Send all 2');
    await page.getByTestId('send-many-schedule').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('3 emails sent');
    // the end page shows at once; the last two sends go on behind it
    await expect.poll(() => approvals().length, { timeout: 30_000 }).toBe(3);
    expect(new Set(approvals().map((c) => c.body.draftId)).size).toBe(3);
  });

  test('Schedule send on an account: the server holds every email for the one time picked, marked as the student own', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { api } = await sendManyToRecruiters(page);
    const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');
    await page.getByTestId('send-many-schedule-at').click();
    await page.getByTestId('schedule-pick-tomorrow').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      '3 emails scheduled for Wed, Oct 7, 8:00 am',
    );
    // one time for all three, the student's own (the server keeps it as theirs and sends at it)
    const at = new Date(2026, 9, 7, 8, 0).toISOString();
    expect(approvals()).toHaveLength(3);
    for (const c of approvals()) {
      expect(c.body.sendAt).toBe(at);
      expect(c.body.pickedTime).toBe(true);
      expect(c.body.paced).toBeUndefined();
    }
    // the queue shows the server's held emails, on one day
    await page.getByTestId('send-many-see-queue').click();
    const items = page.getByTestId('scheduled-item');
    await expect(items).toHaveCount(3);
    await expect(page.getByTestId('queue-day')).toHaveCount(1);
    // a new time asks the server again, still the student's own
    await items.first().getByTestId('scheduled-change-time').click();
    await page.getByTestId('schedule-pick-monday').click();
    await expect.poll(() => approvals().length).toBe(4);
    expect(approvals()[3]!.body).toMatchObject({
      sendAt: new Date(2026, 9, 12, 8, 0).toISOString(),
      pickedTime: true,
    });
    await expect(page.getByTestId('queue-day')).toHaveCount(2);
    // Send now: it goes at once
    await items.first().getByTestId('scheduled-send-now').click();
    await expect.poll(() => approvals().length).toBe(5);
    expect(approvals()[4]!.body.sendAt).toBeUndefined();
    expect(approvals()[4]!.body.pickedTime).toBeUndefined();
    // Cancel asks the server to stop one still waiting for its time, and it is a draft again
    // (the row sent now left on the press; the fake server's clock is ahead of the page's, so it is listed again)
    await expect(items).toHaveCount(3);
    await items.last().getByTestId('scheduled-cancel').click();
    await expect.poll(() => api.calls.filter((c) => c.route === '/drafts/cancel').length).toBe(1);
    await expect(items).toHaveCount(2);
  });
});

test.describe('Send to many, LinkedIn and email together (an account)', () => {
  test('one press sends the email and both LinkedIn messages now, each the student tap; nothing paced', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await withFakeApi(page);
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    api.state.linkedin.status = 'active';
    api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
    api.state.user.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const at = '2026-10-01T12:00:00.000Z';
    const who = [
      { name: 'Priya Shah', email: 'priya@stripe.com' },
      { name: 'Sam Lee', slug: 'sam-lee' },
      { name: 'Noor Haddad', slug: 'noor-haddad' },
      { name: 'Zed Park' },
    ];
    api.state.pages.push({
      changes: {
        people: who.map((p) => ({
          id: crypto.randomUUID(),
          displayName: p.name,
          currentOrganizationRaw: 'Stripe',
          currentTitle: 'Engineer',
          userId: api.state.user.id,
          ...(p.email ? { primaryEmail: p.email, emails: [p.email] } : { emails: [] }),
          ...(p.slug
            ? {
                linkedinSlug: p.slug,
                linkedinUrl: `https://www.linkedin.com/in/${p.slug}`,
                linkedinConnectedOn: '2025-02-01',
              }
            : {}),
          sources: ['gmail'],
          tieScore: 20,
          tieBand: 'weak',
          interactionCount: 0,
          createdAt: at,
          updatedAt: at,
        })),
      },
    });
    await page.goto('');
    await page.getByTestId('landing-login').click();
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
    await page.goto('people?view=list');
    await expect(page.getByTestId('people-row')).toHaveCount(4, { timeout: 30_000 });
    await page.getByTestId('people-more').click();
    await page.getByTestId('people-select').click();
    await page.getByTestId('people-select-all').click();
    await page.getByTestId('people-write-selected').click();
    await expect(page.getByTestId('send-many')).toBeVisible();
    // three can be reached: Priya by email, Sam and Noor on LinkedIn; Zed has neither and is one quiet line
    const rows = page.getByTestId('send-many-row');
    await expect(rows).toHaveCount(3, { timeout: 30_000 });
    await expect(rows.filter({ hasText: 'Priya Shah' })).toHaveAttribute('data-channel', 'gmail');
    await expect(rows.filter({ hasText: 'Sam Lee' })).toHaveAttribute('data-channel', 'linkedin');
    await expect(rows.filter({ hasText: 'Noor Haddad' })).toHaveAttribute('data-channel', 'linkedin');
    await expect(page.getByTestId('send-many-aside').locator('summary')).toHaveText(
      '1 left out: no LinkedIn or email',
    );
    const send = page.getByTestId('send-many-schedule');
    await expect(send).toHaveText('Send all 3', { timeout: 60_000 });
    await expect(send).toBeEnabled({ timeout: 60_000 });
    // no pace line and no paced pop-up
    await expect(page.getByTestId('send-many-pace-line')).toHaveCount(0);
    await send.click();
    await expect(page.getByRole('dialog', { name: /LinkedIn messages/ })).toHaveCount(0);
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('1 email sent, 2 sent on LinkedIn');
    await expect(page.getByTestId('paced-progress')).toHaveCount(0);
    // the end page shows at once; the sends go on behind it
    const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');
    await expect.poll(() => approvals().length, { timeout: 30_000 }).toBe(3);
    const approved = approvals();
    // each LinkedIn message is the student's own tap, now: confirmed, no time, not paced
    const linkedIn = approved.filter((c) => c.body.confirm === true);
    expect(linkedIn).toHaveLength(2);
    for (const c of approved) {
      expect(c.body.paced).toBeUndefined();
      expect(c.body.sendAt).toBeUndefined();
    }
    await page.goto('inbox');
    await expect(page.getByTestId('drafts-scheduled')).toHaveCount(0);
  });
});
