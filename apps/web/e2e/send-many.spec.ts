import { expect, type Page, test } from '@playwright/test';
import { type FakeOrbitApi, withReplies } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * Plan 38: Send to many. Pick people on People, read the messages, and press one button; the pace for the emails waits
 * under More, and nothing else does. The queue under Drafts shows every email by day with Send now, Next day and Cancel; a
 * group's funnel and the reply switch are kept; the Chats page opens on the week's calls. In the demo, and on the fake
 * account where the server writes and holds each email, and holds each LinkedIn message the one click paced for its
 * own time after a calm pop-up (the fake server: nothing is sent anywhere).
 */

async function pickRecruitersOrEveryone(page: Page, n?: number) {
  await page.goto('people?view=list');
  await page.getByTestId('people-select').click();
  if (n === undefined) await page.getByTestId('people-select-all').click();
  else {
    const boxes = page.getByTestId('people-row-select');
    await expect(boxes.first()).toBeVisible();
    // the people at the top are the open chats, and Send to many leaves anyone already talking out: pick from the end
    const total = await boxes.count();
    for (let i = 0; i < n; i++) await boxes.nth(total - 1 - i).check();
  }
  await expect(page.getByTestId('people-selection-bar')).toBeVisible();
  await page.getByTestId('people-write-selected').click();
  await expect(page.getByTestId('send-many')).toBeVisible();
}

test.describe('Send to many, in the demo (plan 38)', () => {
  test('select people, read the messages, the pace under More, schedule, and the queue', async ({ page }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 6);
    await expect(page.getByTestId('send-many-schedule')).toBeEnabled({ timeout: 60_000 });
    // the messages and one button: no numbered steps, and the pace is picked for them
    await expect(page.getByTestId('send-many-schedule')).toHaveText(/^Send all \d+$/);
    await expect(page.getByTestId('send-many-pace-steady')).toHaveCount(0);
    await expect(page.getByTestId('send-many-row').first().getByTestId('draft-channel')).toHaveAttribute(
      'data-channel',
      'gmail',
    );
    // the pace waits under More, Steady picked; it is all the fold holds (no start day, no day plan, no reply choices)
    await page.getByTestId('send-many-more').click();
    const fold = page.getByTestId('send-many-when');
    await expect(fold).toBeVisible();
    await expect(page.getByTestId('send-many-pace-steady')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('send-many-pace-steady')).toHaveText('Steady, up to 8 a day, weekdays');
    await expect(fold.getByRole('button')).toHaveCount(3);
    await expect(fold.locator('input, textarea, [role="switch"]')).toHaveCount(0);
    for (const id of ['send-many-start', 'send-many-plan', 'send-many-summary', 'send-many-replies'])
      await expect(page.getByTestId(id)).toHaveCount(0);
    await page.getByTestId('send-many-pace-gentle').click();
    await expect(page.getByTestId('send-many-pace-gentle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('send-many-pace-steady')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('send-many-pace-steady').click();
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
    // the plan grows while the demo still finds addresses: read the count once it has settled, so the number read is
    // the number scheduled (a read a moment before the last address was found said 1 and 6 went)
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
    await schedule.click();
    // more than the student's goal for the week (4 first messages): one plain question first
    if (n > 4) {
      await expect(page.getByTestId('send-many-confirm')).toContainText(
        'more than your goal of 4 first messages',
      );
      await page.getByTestId('send-many-confirm-send').click();
    }
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('send-many-done-first')).toContainText('The first email goes to');
    await page.getByTestId('send-many-see-queue').click();
    // the queue: one line with the count and Cancel all, then the emails by day with their times
    await expect(page.getByTestId('drafts-scheduled')).toBeVisible();
    await expect(page.getByTestId('queue-next')).toHaveText(`${n} ${n === 1 ? 'email' : 'emails'} scheduled`);
    const items = page.getByTestId('scheduled-item');
    await expect(items).toHaveCount(n);
    // Next day moves one; Cancel makes one a draft again
    await items.first().getByTestId('scheduled-move').click();
    await expect(page.getByTestId('toasts')).toContainText('Moved to the next working day');
    await items.first().getByTestId('scheduled-cancel').click();
    await expect(items).toHaveCount(n - 1);
    // Cancel all makes the rest drafts again
    await page.getByTestId('queue-cancel-all').click();
    await expect(page.getByTestId('scheduled-item')).toHaveCount(0);
  });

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

  test('above the goal the confirm has a way out: the first 4, or spread at the goal; Send all stays (V-18)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 8);
    const n = await settledCount(page);
    test.skip(n <= 4, 'the goal is 4 first messages a week; this run found no more than that');
    await page.getByTestId('send-many-schedule').click();
    const confirm = page.getByTestId('send-many-confirm');
    await expect(confirm).toContainText('more than your goal of 4 first messages');
    await expect(page.getByTestId('send-many-confirm-spread')).toHaveText('Spread them to match my goal');
    await expect(page.getByTestId('send-many-confirm-first')).toHaveText('Send the first 4');
    await expect(page.getByTestId('send-many-confirm-send')).toHaveText(`Send all ${n}`);
    await expect(page.getByTestId('send-many-confirm-not-now')).toHaveText('Not now');
    // the weeks it takes are read from the plan that would run
    await expect(confirm).toContainText(/Spread to match your goal, they take about \d+ weeks/);
    // no dash and no exclamation mark
    const text = await confirm.innerText();
    expect(text.split('\n').filter((l) => /[—–]|!(?!=)/.test(l))).toEqual([]);
    // the first 4 go; the rest stay drafts in the batch, and the page says so
    await page.getByTestId('send-many-confirm-first').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('send-many-done-note')).toContainText(
      `The other ${n - 4} are still in this batch. Nothing goes until you send them.`,
    );
    await page.getByTestId('send-many-see-queue').click();
    await expect(page.getByTestId('queue-next')).toHaveText('4 emails scheduled');
    await expect(page.getByTestId('scheduled-item')).toHaveCount(4);
  });

  test('"Spread them to match my goal" schedules every email, 4 a week (V-18)', async ({ page }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 8);
    const n = await settledCount(page);
    test.skip(n <= 4, 'the goal is 4 first messages a week; this run found no more than that');
    await page.getByTestId('send-many-schedule').click();
    await page.getByTestId('send-many-confirm-spread').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('send-many-done-note')).toContainText(
      /They go out over about \d+ weeks, 4 a week\./,
    );
    await page.getByTestId('send-many-see-queue').click();
    await expect(page.getByTestId('queue-next')).toHaveText(`${n} emails scheduled`);
    const items = page.getByTestId('scheduled-item');
    await expect(items).toHaveCount(n);
    // a goal of 4 a week is 2 a day at most: the queue lists many days, none of them holding more than 2
    const perDay = await page
      .getByTestId('queue-day')
      .evaluateAll((els) => els.map((e) => e.querySelectorAll('[data-testid="scheduled-item"]').length));
    expect(perDay.length).toBeGreaterThanOrEqual(Math.ceil(n / 2));
    expect(Math.max(...perDay)).toBeLessThanOrEqual(2);
  });

  test('people already talking are left out and the page says so; Discard is one click with Undo (PL-1, PL-8)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await page.goto('people?view=list&f=chats');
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
    // in Drafts the batch is one line with the same count, and its own Discard
    await page.goto('inbox');
    const line = page.getByTestId('drafts-batch');
    await expect(line).toHaveCount(1);
    await expect(line).toContainText(`to ${count} ${count === 1 ? 'person' : 'people'}`);
    await line.getByTestId('drafts-batch-discard').click();
    await expect(line).toHaveCount(0);
    await expect(page.getByTestId('toasts')).toContainText('Undo');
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

  test('the calls: a week on the Chats page, with the next week a click away', async ({ page }) => {
    await loadDemo(page);
    await page.goto('chats');
    await expect(page.getByTestId('chats-week')).toBeVisible();
    await expect(page.getByTestId('chats-week-call').first()).toBeVisible();
    await page.getByTestId('chats-week-next').click();
    await expect(page.getByTestId('chats-week')).toContainText(/Next week/);
    // a month, and a list of what is coming and what happened
    await page.getByTestId('chats-view-month').click();
    await expect(page.getByTestId('chats-month')).toBeVisible();
    await expect(page.getByTestId('chats-month-call').first()).toBeVisible();
    await page.getByTestId('chats-view-list').click();
    await expect(page.getByTestId('chats-list-upcoming')).toBeVisible();
    await expect(page.getByTestId('chats-list-call').first()).toBeVisible();
    // the choice is kept for the next visit
    await page.reload();
    await expect(page.getByTestId('chats-list')).toBeVisible();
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

test.describe('Send to many, on an account (plan 38)', () => {
  test('the server writes each draft and holds each email for its time; the reply switch and the group go up', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { api, ids } = await signedInWithRecruiters(page);
    await page.goto('people?view=list&f=recruiters');
    await expect(page.getByTestId('people-row')).toHaveCount(3);
    await page.getByTestId('people-select').click();
    await page.getByTestId('people-select-all').click();
    await expect(page.getByTestId('people-selected-count')).toHaveText('3 selected');
    await page.getByTestId('people-write-selected').click();
    await expect(page.getByTestId('send-many')).toBeVisible();
    await expect(page.getByTestId('send-many')).toContainText('Messages to 3 people');
    await page.getByTestId('send-many-more').click();
    // Orbit never answers on its own: there is no switch to hand the replies to it
    await expect(page.getByTestId('send-many-auto-replies')).toHaveCount(0);
    await expect(page.getByTestId('send-many-schedule')).toBeEnabled({ timeout: 60_000 });
    await page.getByTestId('send-many-schedule').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    // the batch is named for who it went to
    await expect(page.getByTestId('send-many-done')).toContainText('Recruiters,');
    // each one composed on the server, then approved there with its own time, all different, all ahead
    const composed = api.calls.filter((c) => c.route === '/drafts/compose');
    expect(composed.map((c) => c.body.personId).sort()).toEqual([...ids].sort());
    const approved = api.calls.filter((c) => c.route === '/drafts/approve');
    expect(approved).toHaveLength(3);
    const times = approved.map((c) => Date.parse(String(c.body.sendAt)));
    expect(new Set(times).size).toBe(3);
    // ahead of the page's clock (the tests run the app on 6 October 2026, 10:00)
    for (const t of times) expect(t).toBeGreaterThan(Date.parse('2026-10-06T10:00:00'));
    // one recruiter a company a day: three companies, so the day holds all three, spaced apart
    const settings = api.calls.filter((c) => c.route === '/settings/profile').map((c) => c.body);
    // and nothing hands the replies to Orbit behind the student's back
    expect(settings.some((b) => 'autoReplies' in b || 'autoKinds' in b)).toBe(false);
    const funnels = settings.flatMap((b) => (b.replyFunnels as { personIds: string[] }[] | undefined) ?? []);
    expect(funnels.at(-1)?.personIds.sort()).toEqual([...ids].sort());
    // the queue shows the server's held emails
    await page.getByTestId('send-many-see-queue').click();
    await expect(page.getByTestId('scheduled-item')).toHaveCount(3);
    // Next day asks the server for the new time
    await page.getByTestId('scheduled-item').first().getByTestId('scheduled-move').click();
    await expect.poll(() => api.calls.filter((c) => c.route === '/drafts/approve').length).toBe(4);
    // Cancel asks the server to stop it
    await page.getByTestId('scheduled-item').first().getByTestId('scheduled-cancel').click();
    await expect.poll(() => api.calls.filter((c) => c.route === '/drafts/cancel').length).toBe(1);
  });
});

test.describe('Send to many, LinkedIn and email together (an account)', () => {
  test('one click: the email scheduled as before, the LinkedIn messages paced after a calm pop-up, never a real send', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await withFakeApi(page);
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    api.state.linkedin.status = 'active';
    api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
    // the student's day is the browser's: the page's clock reads Tuesday 10:00 there, inside their daytime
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
    await expect(page.getByTestId('send-many-pace-line')).toHaveText(
      'LinkedIn messages go one at a time, a minute or two apart.',
    );
    const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');

    // the one click: a small pop-up first, with the count, the reason and the real estimate
    await send.click();
    const dialog = page.getByRole('dialog', { name: 'Sending 2 LinkedIn messages' });
    await expect(dialog).toBeVisible();
    const lines = dialog.getByTestId('paced-line');
    await expect(lines.nth(0)).toHaveText(
      'Orbit sends them one at a time, a minute or two apart, so they read like you wrote each one. Sending them all at once can look automated to LinkedIn.',
    );
    await expect(lines.nth(1)).toHaveText(/^The first goes now; the last about \d+ minutes? from now\.$/);
    await expect(dialog).toContainText('You can close this tab.');
    await expect(dialog.getByTestId('paced-day')).toHaveCount(1);
    // calm: no dash, no exclamation mark
    expect(await dialog.innerText()).not.toMatch(/[—–!]/);
    // Not now changes nothing
    await dialog.getByTestId('paced-not-now').click();
    await expect(dialog).toHaveCount(0);
    expect(approvals()).toHaveLength(0);

    // Send them: the email planned for its time, and both LinkedIn messages approved for their paced times
    await send.click();
    await page.getByTestId('paced-send').click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('send-many-done')).toContainText(
      '1 email scheduled, 2 LinkedIn messages on their way',
    );
    // the progress line: the first went at the click, the next a minute or two later
    await expect(page.getByTestId('paced-progress')).toHaveText(
      /^1 of 2 sent\. Next in about \d+ minutes?\.$/,
    );
    const approved = approvals();
    expect(approved).toHaveLength(3);
    const linkedIn = approved.filter((c) => c.body.confirm === true);
    expect(linkedIn).toHaveLength(2);
    // each one the student's own paced approval, with the time of the click and its own time
    for (const c of linkedIn) {
      expect(c.body.paced).toBe(true);
      expect(typeof c.body.clickedAt).toBe('string');
      expect(typeof c.body.sendAt).toBe('string');
    }
    const times = linkedIn.map((c) => Date.parse(String(c.body.sendAt))).sort((a, b) => a - b);
    // the first at the click, the second a random 45 to 120 seconds after it
    expect(times[0]! - Date.parse(String(linkedIn[0]!.body.clickedAt))).toBeLessThan(5_000);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(45_000);
    expect(times[1]! - times[0]!).toBeLessThanOrEqual(120_000);
    // the email went as before: a planned time, no confirmation
    expect(approved.filter((c) => c.body.confirm !== true && c.body.sendAt)).toHaveLength(1);

    // the waiting LinkedIn message is under Drafts, Scheduled next to the email, with Send now, Next day and Cancel
    await page.getByTestId('send-many-see-queue').click();
    await expect(page.getByTestId('queue-next')).toHaveText('1 email and 1 LinkedIn message scheduled');
    const items = page.getByTestId('scheduled-item');
    await expect(items).toHaveCount(2);
    const li = items.filter({ has: page.locator('[data-channel="linkedin"]') });
    await expect(li).toHaveCount(1);
    await expect(li.getByTestId('scheduled-send-now')).toBeVisible();
    await expect(li.getByTestId('scheduled-move')).toBeVisible();
    // Cancel asks the server to stop it
    await li.getByTestId('scheduled-cancel').click();
    await expect.poll(() => api.calls.filter((c) => c.route === '/drafts/cancel').length).toBe(1);
    await expect(page.getByTestId('queue-next')).toHaveText('1 email scheduled');
  });
});
