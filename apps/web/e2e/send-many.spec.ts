import { expect, type Page, test } from '@playwright/test';
import { type FakeOrbitApi, withReplies } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * Plan 38: Send to many. Pick people on People, read the messages, and press one button; the pace and what happens on
 * a reply wait under More. The queue under Drafts shows every email by day with Send now, Next day and Cancel; a
 * group's funnel and the reply switch are kept; the Chats page opens on the week's calls. In the demo, and on the fake
 * account where the server writes and holds each email, and sends each LinkedIn message on its own tap.
 */

async function pickRecruitersOrEveryone(page: Page, n?: number) {
  await page.goto('people?view=list');
  await page.getByTestId('people-select').click();
  if (n === undefined) await page.getByTestId('people-select-all').click();
  else {
    const boxes = page.getByTestId('people-row-select');
    for (let i = 0; i < n; i++) await boxes.nth(i).check();
  }
  await expect(page.getByTestId('people-selection-bar')).toBeVisible();
  await page.getByTestId('people-write-selected').click();
  await expect(page.getByTestId('send-many')).toBeVisible();
}

test.describe('Send to many, in the demo (plan 38)', () => {
  test('select people, read the messages, a plan by day under the limit, schedule, and the queue', async ({
    page,
  }) => {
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
    // the plan waits under More: days, none over the pace's number, and a summary that says when the last one goes
    await page.getByTestId('send-many-more').click();
    const days = page.getByTestId('send-many-day');
    await expect(days.first()).toBeVisible();
    await expect(page.getByTestId('send-many-summary')).toContainText(/at most 8 a day/);
    // Gentle caps a day at 4
    await page.getByTestId('send-many-pace-gentle').click();
    await expect(page.getByTestId('send-many-summary')).toContainText(/at most 4 a day/);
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
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('send-many-done-first')).toContainText('The first email goes to');
    await page.getByTestId('send-many-see-queue').click();
    // the queue: by day, each with its count against the limit, the batch with its progress
    await expect(page.getByTestId('drafts-scheduled')).toBeVisible();
    await expect(page.getByTestId('queue-next')).toContainText(
      `${n} ${n === 1 ? 'email' : 'emails'} scheduled`,
    );
    await expect(page.getByTestId('queue-batch').first()).toContainText('to go');
    const items = page.getByTestId('scheduled-item');
    await expect(items).toHaveCount(n);
    // Next day moves one; Cancel makes one a draft again
    await items.first().getByTestId('scheduled-move').click();
    await expect(page.getByTestId('toasts')).toContainText('Moved to the next working day');
    await items.first().getByTestId('scheduled-cancel').click();
    await expect(items).toHaveCount(n - 1);
    // Cancel the rest empties the batch
    await page.getByTestId('queue-cancel-rest').first().click();
    await expect(page.getByTestId('scheduled-item')).toHaveCount(0);
  });

  test("the student's own message, filled in per person", async ({ page }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 3);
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

  test('a group funnel: the booking link reply and the follow-up are kept with the batch', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await pickRecruitersOrEveryone(page, 2);
    await page.getByTestId('send-many-more').click();
    await page.getByTestId('send-many-interested-link').click();
    await expect(page.getByTestId('send-many-link-reply')).toHaveValue(/\{link\}/);
    await page.getByTestId('send-many-follow-up').fill('Hi {first}, floating this back up.');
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
    expect(kept.at(-1)).toMatchObject({ interested: 'link', followUp: 'Hi {first}, floating this back up.' });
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
  test('each person goes the way Orbit can reach them; LinkedIn goes one tap at a time and is never planned', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await withFakeApi(page);
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    api.state.linkedin.status = 'active';
    api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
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
          ...(p.slug ? { linkedinSlug: p.slug, linkedinUrl: `https://www.linkedin.com/in/${p.slug}` } : {}),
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
      '1 could not be reached: no LinkedIn or email',
    );
    const send = page.getByTestId('send-many-schedule');
    await expect(send).toHaveText('Send all 3', { timeout: 60_000 });
    await expect(send).toBeEnabled({ timeout: 60_000 });
    await expect(page.getByTestId('send-many-pace-line')).toHaveText('LinkedIn messages go one tap each.');
    // x leaves someone out, and nothing is approved until the button
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(0);
    // the first press: the email planned for its time, and one LinkedIn message sent on this tap
    await send.click();
    await expect(send).toHaveText(/^Send to (Sam|Noor) on LinkedIn$/, { timeout: 30_000 });
    await expect(page.getByTestId('send-many-pace-line')).toHaveText('1 more on LinkedIn, one tap each.');
    let approved = api.calls.filter((c) => c.route === '/drafts/approve');
    expect(approved).toHaveLength(2);
    // the second press sends the last one
    await send.click();
    await expect(page.getByTestId('send-many-done')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('send-many-done')).toContainText('1 email scheduled, 2 sent on LinkedIn');
    approved = api.calls.filter((c) => c.route === '/drafts/approve');
    expect(approved).toHaveLength(3);
    // each LinkedIn message is a tap of its own, never a planned time; the email has its time
    const linkedIn = approved.filter((c) => c.body.confirm === true);
    expect(linkedIn).toHaveLength(2);
    for (const c of linkedIn) expect(c.body.sendAt).toBeUndefined();
    expect(approved.filter((c) => c.body.sendAt)).toHaveLength(1);
  });
});
