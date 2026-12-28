import { expect, type Page, test } from '@playwright/test';
import { type FakeOrbitApi, withFriend, withSchoolGroup } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';

/**
 * School groups on the Friends tab, against the fake orbit-api: the cards, the button that turns into what joining
 * takes, a join that reads as done at once and goes back with the reason when the school cannot be shown, the trip to
 * Google with a school address and every way it can end, the members with an ask written in place, and leaving.
 */

const CLASSMATES = [
  {
    name: 'Dev Shah',
    gradYear: 2027,
    shares: 64,
    network: 7882,
    email: 'dev@berkeley.edu',
    linkedinUrl: 'https://www.linkedin.com/in/devshah',
  },
  { name: 'Priya Raman', gradYear: 2026, shares: 41 },
  { name: 'Leo Martins', gradYear: 2027, shares: 18 },
  { name: 'Hana Kim', gradYear: 2028, shares: 0 },
];

/** Signed in, with a Berkeley group the student can join by `seed`. */
async function signedIn(page: Page, seed: (api: FakeOrbitApi) => void): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  withFriend(api, { id: api.state.user.id, firstName: api.state.user.firstName ?? 'Maya' });
  seed(api);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  await page.goto('friends');
  await expect(page.getByTestId('friends-groups')).toBeVisible({ timeout: 20_000 });
  return api;
}

const card = (page: Page, slug: string) => page.locator(`[data-testid="group-card"][data-group="${slug}"]`);

/** Join, then what it turned into: the second press is taken once the button has settled. */
async function joinTwice(page: Page, slug: string, words: string) {
  const button = card(page, slug).getByTestId('group-join');
  await button.click();
  await expect(button).toHaveText(words);
  await page.waitForTimeout(450);
  await button.click();
}

const shot = async (page: Page, name: string) => {
  if (!process.env.GROUP_SHOTS) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${process.env.GROUP_SHOTS}/${name}.png`, fullPage: false });
};
if (process.env.GROUP_PHONE) test.use({ viewport: { width: 390, height: 844 } });

test.describe('school groups (fake orbit-api)', () => {
  test('join by school email: the button asks once more in its place, then the card reads joined at once', async ({
    page,
  }) => {
    const api = await signedIn(page, (a) => {
      withSchoolGroup(a, 'berkeley', { members: CLASSMATES, proof: 'email' });
      withSchoolGroup(a, 'stanford', {
        members: [{ name: 'Sam Ito', shares: 9 }],
        proof: 'none',
        yours: false,
      });
    });
    const berkeley = page.locator('[data-testid="group-card"][data-group="berkeley"]');
    const stanford = page.locator('[data-testid="group-card"][data-group="stanford"]');
    await expect(berkeley.getByTestId('group-line')).toHaveText('123 connections');
    await expect(stanford.getByTestId('group-line')).toHaveText('9 connections');
    await shot(page, '1-cards');
    const button = berkeley.getByTestId('group-join');
    const before = (await berkeley.boundingBox())!;
    // a double click is one press: nothing is shared by it
    await button.dblclick();
    await expect(button).toHaveText('Join Berkeley');
    expect(api.calls.filter((c) => c.route === '/friends/groups/join')).toHaveLength(0);
    // a press anywhere else turns it back
    await page.getByRole('heading', { name: 'Groups' }).click();
    await expect(button).toHaveText('Join');
    await joinTwice(page, 'berkeley', 'Join Berkeley');
    // only the button changed: the card is where it was, at the size it was
    expect(await berkeley.boundingBox()).toEqual(before);
    await expect(berkeley).toHaveAttribute('data-joined', 'true');
    await expect(page.getByTestId('toasts')).toContainText('You are in UC Berkeley.');
    await expect.poll(() => api.state.groups.find((g) => g.slug === 'berkeley')!.joined).toBe(true);
    await shot(page, '3-joined');
    // the members: whoever shares the most first, and an ask written in place
    await berkeley.getByTestId('group-open').click();
    const panel = page.getByTestId('group-members-panel');
    await expect(panel.getByTestId('group-members-line')).toHaveText(
      'You and 4 classmates · 123 people to reach',
    );
    // the student's own row first, marked You, then the classmates
    const rows = panel.getByTestId('group-member');
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toHaveAttribute('data-me', 'true');
    await expect(rows.first()).toContainText('You');
    await expect(rows.first().getByTestId('group-member-add')).toHaveCount(0);
    // a classmate's row: photo, name, network size, LinkedIn and Gmail marks that reach them, and Add
    const dev = rows.nth(1);
    await expect(dev.getByTestId('group-member-name')).toHaveText('Dev Shah');
    await expect(dev.getByTestId('group-member-line')).toHaveText("Class of '27 · 7.8K connections");
    await expect(dev.getByTestId('group-member-linkedin')).toHaveAttribute(
      'href',
      'https://www.linkedin.com/in/devshah',
    );
    await expect(dev.getByTestId('group-member-email')).toHaveAttribute('href', 'mailto:dev@berkeley.edu');
    await expect(dev.getByTestId('group-member-add')).toBeVisible();
    // no address or LinkedIn known: the marks are there, grey, and never a broken link
    await expect(rows.nth(2).getByTestId('group-member-email')).toHaveCount(0);
    await expect(rows.nth(2).getByTestId('group-member-linkedin')).toHaveCount(0);
    await expect(rows.nth(2).getByTitle('No LinkedIn link yet')).toBeVisible();
    await expect(rows.nth(2).getByTitle('Priya has not shared an email')).toBeVisible();
    // someone with nobody to search yet cannot be asked
    await expect(panel.getByTestId('group-member').last().getByTestId('group-member-ask')).toHaveCount(0);
    await shot(page, '4-members');
    await panel.getByTestId('group-member-ask').first().click();
    await expect(panel.getByTestId('friend-ask-closest')).toHaveText('Dev knows best');
    await panel.getByTestId('friend-ask-match').first().click();
    await panel.getByTestId('friend-ask-note').fill('Junior at Berkeley, fifteen minutes on your team?');
    await shot(page, '5-ask');
    await panel.getByTestId('friend-ask-send').click();
    await expect(page.getByTestId('toasts')).toContainText('Asked Dev to introduce you to');
    await expect.poll(() => api.state.friendAsks.filter((a) => a.group === 'Berkeley').length).toBe(1);
    // leaving asks once, then ends it
    await panel.getByTestId('group-leave').click();
    await expect(panel.getByTestId('group-leave-ask')).toContainText('Members stop seeing your people');
    await panel.getByTestId('group-leave-confirm').click();
    await expect(panel).toHaveCount(0);
    await expect(berkeley).toHaveAttribute('data-joined', 'false');
    await expect(page.getByTestId('toasts')).toContainText('You left UC Berkeley.');
    await expect.poll(() => api.state.groups.find((g) => g.slug === 'berkeley')!.joined).toBe(false);
  });

  test('a join the school cannot be shown for goes back, with the reason on the card', async ({ page }) => {
    const message =
      'This group is for UC Berkeley students and alumni. Connect your berkeley.edu Google account, then join.';
    await signedIn(page, (a) => {
      const g = withSchoolGroup(a, 'berkeley', { members: CLASSMATES, proof: 'email' });
      g.refuse = { status: 403, code: 'needs_proof', message };
    });
    const berkeley = page.locator('[data-testid="group-card"][data-group="berkeley"]');
    await joinTwice(page, 'berkeley', 'Join Berkeley');
    await expect(berkeley).toHaveAttribute('data-joined', 'false');
    await expect(berkeley.getByTestId('group-problem')).toContainText(message);
    // and pressing Join again now asks for the school's Google account
    const again = berkeley.getByTestId('group-join');
    await expect(again).toHaveText('Join');
    await again.click();
    await expect(again).toHaveText('Connect berkeley.edu');
    await expect(page.getByTestId('toasts')).toContainText('You are not in UC Berkeley yet.');
    await shot(page, '6-refused');
  });

  test('opened while the school is still being checked, the members wait for the answer', async ({
    page,
  }) => {
    const api = await signedIn(page, (a) => {
      withSchoolGroup(a, 'berkeley', { members: CLASSMATES, proof: 'email' });
    });
    // the check takes its time: the join is held until the test lets it through
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    await page.route('**/__fake-orbit-api/friends/groups/join', async (route) => {
      await held;
      await route.fallback();
    });
    const berkeley = page.locator('[data-testid="group-card"][data-group="berkeley"]');
    await joinTwice(page, 'berkeley', 'Join Berkeley');
    // joined at once on the card, and the student opens it before the server has answered
    await expect(berkeley).toHaveAttribute('data-joined', 'true');
    await berkeley.getByTestId('group-open').click();
    const panel = page.getByTestId('group-members-panel');
    await expect(panel.getByTestId('group-members-loading')).toBeVisible();
    await page.waitForTimeout(400);
    // nobody is asked for the members of a group the student is not in yet
    expect(api.calls.filter((c) => c.route === '/friends/groups/members')).toHaveLength(0);
    await expect(panel.getByTestId('group-members-failed')).toHaveCount(0);
    release();
    await expect(panel.getByTestId('group-member')).toHaveCount(5);
    await expect(panel.getByTestId('group-members-failed')).toHaveCount(0);
  });

  test('Connect stanford.edu: only the button changes, Google opens, and the student is back in the group', async ({
    page,
  }) => {
    const api = await signedIn(page, (a) => {
      withSchoolGroup(a, 'stanford', { members: CLASSMATES, proof: 'none', connections: 12_480 });
    });
    const stanford = card(page, 'stanford');
    const button = stanford.getByTestId('group-join');
    await expect(stanford.getByTestId('group-line')).toHaveText('12,480 connections');
    const from = { card: await stanford.boundingBox(), button: (await button.boundingBox())! };
    // the width while it changes, one reading a frame
    const widths = button.evaluate(
      (el) =>
        new Promise<number[]>((done) => {
          const seen: number[] = [];
          const read = () => {
            seen.push(el.getBoundingClientRect().width);
            if (seen.length < 45) requestAnimationFrame(read);
            else done(seen);
          };
          el.addEventListener('click', () => requestAnimationFrame(read), { once: true });
        }),
    );
    await button.click();
    const seen = await widths;
    await expect(button).toHaveText('Connect stanford.edu');
    const to = (await button.boundingBox())!;
    expect(await stanford.boundingBox()).toEqual(from.card);
    expect([to.x, to.y, to.height]).toEqual([from.button.x, from.button.y, from.button.height]);
    // it glides: never narrower than the reading before, with real steps in between, not one jump
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]! - 0.5);
    expect(seen.filter((w) => w > from.button.width + 2 && w < to.width - 2).length).toBeGreaterThan(4);
    // Google's screen, said yes to with a school account
    api.state.googleConnect = { status: 'joined', group: 'stanford' };
    await page.route('https://connect.composio.test/**', (route) =>
      route.fulfill({
        status: 302,
        headers: {
          location: new URL('friends?connect=st_1&status=success&connected_account_id=ca_1', page.url()).href,
        },
      }),
    );
    await page.waitForTimeout(450);
    await button.click();
    await expect(stanford).toHaveAttribute('data-joined', 'true', { timeout: 20_000 });
    await expect(stanford.getByTestId('group-open')).toHaveText('Open');
    await expect(page.getByTestId('toasts')).toContainText('You are in Stanford.');
    await expect(page).toHaveURL(/\/friends$/);
    expect(api.calls.filter((c) => c.route === '/google/connect/start').at(-1)!.body).toEqual({
      group: 'stanford',
    });
    // asked once, and never again on a reload
    await page.reload();
    await expect(stanford).toHaveAttribute('data-joined', 'true');
    expect(api.calls.filter((c) => c.route === '/google/connect/finish')).toHaveLength(1);
  });

  for (const [status, words, email] of [
    ['wrong_school', 'maya@gmail.com is not a stanford.edu address. Pick your school one.', 'maya@gmail.com'],
    ['in_use', 'That school address belongs to another Orbit account.', undefined],
    ['denied', 'Google did not confirm your school. Try again.', undefined],
    ['expired', 'That took too long. Try again.', undefined],
    ['failed', 'That did not go through. Try again.', undefined],
  ] as const)
    test(`back from Google with ${status}: the card says why, and the button is there to try again`, async ({
      page,
    }) => {
      const api = await signedIn(page, (a) => {
        withSchoolGroup(a, 'stanford', { members: CLASSMATES, proof: 'none' });
      });
      api.state.googleConnect = { status, group: 'stanford', ...(email ? { email } : {}) };
      await page.goto('friends?connect=st_2');
      const stanford = card(page, 'stanford');
      await expect(stanford.getByTestId('group-problem')).toHaveText(words, { timeout: 20_000 });
      await expect(stanford).toHaveAttribute('data-joined', 'false');
      await expect(stanford.getByTestId('group-join')).toHaveText('Join');
      await shot(page, `7-${status}`);
    });

  test('Hustlers University is open to anyone: its own mark, no school check, and Join is enough', async ({
    page,
  }) => {
    await signedIn(page, (a) => {
      withSchoolGroup(a, 'hustlers', {
        members: [
          { name: 'Rio Vance', shares: 22 },
          { name: 'Kai Moreno', shares: 7 },
        ],
        proof: 'open',
      });
    });
    const hustlers = page.locator('[data-testid="group-card"][data-group="hustlers"]');
    await expect(hustlers.getByTestId('group-crest').locator('img')).toBeVisible();
    await expect(hustlers.getByTestId('group-line')).toHaveText('29 connections');
    await shot(page, '6-hustlers-card');
    await joinTwice(page, 'hustlers', 'Join Hustlers');
    await expect(hustlers).toHaveAttribute('data-joined', 'true');
  });

  test('members: LinkedIn and Gmail on every row, in one column at its right edge, whatever else a row offers', async ({
    page,
  }) => {
    await signedIn(page, (a) => {
      a.state.linkedin.status = 'active';
      const link = (slug: string) => `https://www.linkedin.com/in/${slug}`;
      withSchoolGroup(a, 'hustlers', {
        members: [
          { name: 'Rio Vance', shares: 22, network: 1840, linkedinUrl: link('rio-vance') },
          { name: 'Kai Moreno', shares: 7, network: 612, linkedinUrl: link('kai-moreno'), isFriend: true },
          { name: 'Priya Nair', shares: 41, network: 3260, linkedinUrl: link('priya-nair') },
          { name: 'Theo Lindqvist', shares: 0, linkedinUrl: link('theo-lindqvist') },
          { name: 'Amara Osei', shares: 15, network: 980 },
        ],
        proof: 'open',
        joined: true,
      });
    });
    await page.locator('[data-testid="group-card"][data-group="hustlers"]').getByTestId('group-open').click();
    const panel = page.getByTestId('group-members-panel');
    const rows = panel.getByTestId('group-member');
    await expect(rows).toHaveCount(6);
    await expect(rows.first().getByTestId('group-member-linkedin')).toHaveAttribute('href', /maya-lin/);
    await shot(page, '9-hustlers-members');
    // the last two marks of a row, measured from the right edge of the list
    const at = await rows.evaluateAll((els) =>
      els.map((el) => {
        const edge = el.parentElement!.getBoundingClientRect().right;
        const marks = [...el.querySelectorAll('svg')].slice(-2);
        return marks.map((m) => Math.round((edge - m.getBoundingClientRect().right) * 2) / 2);
      }),
    );
    for (const row of at) expect(row).toEqual(at[0]);
    expect(at[0]![1]).toBeLessThanOrEqual(2);
  });

  test('a friend whose network is still coming in shows a moving bar, and says so to a screen reader', async ({
    page,
  }) => {
    await signedIn(page, (a) => {
      const f = withFriend(a, { id: 'u_anishka', firstName: 'Anishka' });
      f.syncing = true;
    });
    const rows = page.getByTestId('friends-yours-row');
    const syncing = rows.filter({ has: page.getByTestId('friend-sync-bar') });
    await expect(syncing).toHaveCount(1);
    await expect(syncing.getByTestId('friends-yours-row-line')).toContainText('Still syncing');
    await expect(syncing.locator('.sync-seg')).toHaveCount(5);
    // a friend who is ready keeps the plain line
    await expect(rows.filter({ hasText: 'Ready to search' }).getByTestId('friend-sync-bar')).toHaveCount(0);
    await shot(page, '8-friend-syncing');
  });
});
