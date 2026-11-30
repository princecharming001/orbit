import { expect, type Page, test } from '@playwright/test';
import { advanceWarmup, type FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * The automated LinkedIn warm-up. A student signed in to an Orbit account, with LinkedIn connected, starts a warm-up
 * for a stranger: the start sheet shows the whole plan and the comment Orbit drafted; Start sends the words in the box
 * as they are and asks nothing more; the person's page shows each step as Orbit runs it, then "Warmed up", and the
 * first message is offered on Drafts. Stop works on the person's page and on Drafts; the setting turns it all off.
 * The server is the in-memory fake: nothing here reaches LinkedIn.
 */

const PRIYA = '5c2a9e74-3b1f-4d86-a0c7-91e4f2b6d899';
const DRAFTED = 'Did the week one rule hold once the team passed twenty people?';
/** the browser's clock in these tests (helpers.ts): a Tuesday morning */
const BROWSER_NOW = new Date('2026-10-06T10:00:00').getTime();

async function signedIn(page: Page, linkedin: 'active' | 'not_connected' = 'active'): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  // the fake server's clock follows the browser's, so "Today" in the plan is today on the page
  api.advance(BROWSER_NOW - Date.now());
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.linkedin.status = linkedin;
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  const at = '2026-10-01T12:00:00.000Z';
  api.state.pages.push({
    changes: {
      people: [
        {
          id: PRIYA,
          displayName: 'Priya Rao',
          currentOrganizationRaw: 'Northwind',
          currentTitle: 'Head of Analytics',
          userId: api.state.user.id,
          linkedinUrl: 'https://www.linkedin.com/in/priya-rao',
          linkedinSlug: 'priya-rao',
          emails: [],
          sources: ['linkedin'],
          tieScore: 4,
          tieBand: 'faint',
          interactionCount: 0,
          createdAt: at,
          updatedAt: at,
        },
      ],
    },
  });
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  return api;
}

async function openPriya(page: Page) {
  await page.goto(`people/${PRIYA}`);
  await expect(page.getByRole('heading', { name: 'Priya Rao', level: 1 })).toBeVisible({ timeout: 30_000 });
}

/** From Priya's page: Write to her, choose the warm-up, and wait for the start sheet. */
async function openSheet(page: Page) {
  await openPriya(page);
  await page.getByTestId('person-write').click();
  await expect(page.getByTestId('warmup-choice-auto')).toContainText(
    'Orbit does it for you from your LinkedIn',
  );
  await page.getByTestId('warmup-first').click();
  const sheet = page.getByTestId('warmup-sheet');
  await expect(sheet).toBeVisible({ timeout: 20_000 });
  return sheet;
}

/** What the worker would do, then a reload so the app asks the server what changed. */
async function serverRuns(page: Page, api: FakeOrbitApi, o: Parameters<typeof advanceWarmup>[2]) {
  advanceWarmup(api, api.state.warmups.runs[api.state.warmups.runs.length - 1]!.id, o);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Priya Rao', level: 1 })).toBeVisible({ timeout: 30_000 });
}

const noShouting = async (page: Page, testId: string) => {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  expect(text).not.toMatch(/[–—!]/);
};

test.describe('Orbit runs the LinkedIn warm-up', () => {
  test('the sheet shows the plan and the comment; Start sends the edited words; the page follows the run to "Warmed up"', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    const sheet = await openSheet(page);
    // the whole plan, in plain words
    const lines = sheet.getByTestId('warmup-plan').locator('li');
    await expect(lines).toHaveCount(3);
    await expect(lines.nth(0)).toHaveText("Today: view Priya's profile.");
    await expect(lines.nth(1)).toHaveText(
      'Thursday: like their post: "New analysts should ship something real in their first week."',
    );
    await expect(lines.nth(2)).toHaveText('Friday: comment on that post.');
    await expect(sheet.getByTestId('warmup-comment-text')).toHaveValue(DRAFTED);
    await expect(sheet).toContainText('Orbit posts exactly these words.');
    await expect(sheet).toContainText('The message itself waits for your Send.');
    await noShouting(page, 'warmup-sheet');
    // nothing has started by looking
    expect(api.calls.filter((c) => c.route === '/warmups/start')).toHaveLength(0);

    // the student rewrites the comment, and that is what goes
    const mine = 'We tried day-two changes on my team project. Did it hold once you passed twenty people?';
    await sheet.getByTestId('warmup-comment-text').fill(mine);
    await sheet.getByTestId('warmup-start').click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    await expect(
      page.getByText('Warm-up started for Priya. Orbit runs it and tells you when it is done.'),
    ).toBeVisible();
    expect(api.state.warmups.started).toHaveLength(1);
    expect(api.state.warmups.started[0]!.comment).toBe(mine);
    expect(api.state.warmups.started[0]!.personId).toBe(PRIYA);

    // the person's page: Orbit is running it, with the approved words, and nothing asked of the student
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-running')).toHaveText('Orbit is running it');
    await expect(card.getByTestId('warmup-approved-comment')).toContainText(mine);
    await expect(card.getByTestId('warmup-step-view_profile')).toContainText('Orbit views their profile');
    await expect(card.getByTestId('warmup-step-view_profile')).toContainText('Today');
    await expect(card.getByTestId('warmup-stop')).toBeVisible();
    await noShouting(page, 'warmup-card');

    // Drafts lists it under Coming up, with no step card for the student
    await page.goto('inbox');
    const upcoming = page.getByTestId('upcoming-warmup');
    await expect(upcoming).toContainText('Priya Rao');
    await expect(upcoming).toContainText('Orbit is warming up');
    await expect(page.getByTestId('warmup-steps')).toHaveCount(0);

    // the pipeline card says Orbit runs it, with nothing to do by hand
    await page.goto('people?view=board');
    const pipe = page.getByTestId('card-warmup').filter({ hasText: 'Orbit is running it' });
    await expect(pipe).toHaveCount(1, { timeout: 15_000 });
    await expect(pipe).toHaveAttribute('data-auto', 'running');
    await expect(pipe.getByTestId('card-warmup-hand-over')).toHaveCount(0);

    // the server runs the profile view: the page shows it done
    await openPriya(page);
    await serverRuns(page, api, { at: new Date(BROWSER_NOW + 3 * 3_600_000).toISOString() });
    await expect(card.getByTestId('warmup-step-view_profile')).toContainText('Done', { timeout: 20_000 });
    await expect(card.getByTestId('warmup-step-react_post')).not.toContainText('Done');
    await expect(card.getByTestId('warmup-running')).toBeVisible();

    // the like and the comment run: warmed up, told once, first message offered
    await serverRuns(page, api, { steps: 2, at: new Date(BROWSER_NOW + 3 * 86_400_000).toISOString() });
    await expect(card.getByTestId('warmup-warmed')).toHaveText('Warmed up', { timeout: 20_000 });
    await expect(card.getByTestId('warmup-done-line')).toContainText('Your first message is ready to write.');
    await expect(card.getByTestId('warmup-stop')).toHaveCount(0);
    await expect(
      page.getByText('Orbit finished the warm-up for Priya. Your first message is ready to write.'),
    ).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => api.state.warmups.told.length, { timeout: 20_000 }).toBe(1);

    // the next step on Drafts is the first message; it is a draft, and nothing was sent
    await page.goto('inbox');
    await expect(page.getByText('Orbit finished the warm-up; ready to message Priya')).toBeVisible({
      timeout: 30_000,
    });
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(0);
    // opened again later, it is not said again
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(api.calls.filter((c) => c.route === '/warmups/told')).toHaveLength(1);
  });

  test('the comment can be left out, and Stop on the page stops it on the server', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    const sheet = await openSheet(page);
    await sheet.getByTestId('warmup-comment-switch').click();
    await expect(sheet.getByTestId('warmup-comment-text')).toHaveCount(0);
    await expect(sheet.getByTestId('warmup-comment-off')).toHaveText(
      'No comment will be posted. Orbit views the profile and likes the post.',
    );
    await expect(sheet.getByTestId('warmup-plan').locator('li')).toHaveCount(2);
    await sheet.getByTestId('warmup-start').click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    expect(api.state.warmups.started[0]!.comment).toBeNull();
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-running')).toBeVisible();
    await expect(card.getByTestId('warmup-step-comment_post')).toHaveCount(0);
    await expect(card).toContainText('No comment, as you chose.');

    await card.getByTestId('warmup-stop').click();
    await expect(
      page.getByText('Stopped the warm-up for Priya. Nothing more will be done on LinkedIn.'),
    ).toBeVisible({
      timeout: 20_000,
    });
    expect(api.state.warmups.stopped).toHaveLength(1);
    expect(api.state.warmups.runs[0]!.status).toBe('stopped');
    await expect(card.getByTestId('warmup-running')).toHaveCount(0);
    await expect(card.getByTestId('warmup-stopped-line')).toHaveText('You stopped this warm-up.');
    // gone from Drafts
    await page.goto('inbox');
    await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
    await expect(page.getByTestId('upcoming-warmup')).toHaveCount(0);
  });

  test('Stop on Drafts, where warm-ups are listed', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    const sheet = await openSheet(page);
    await sheet.getByTestId('warmup-start').click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    expect(api.state.warmups.started[0]!.comment).toBe(DRAFTED);
    await page.goto('inbox');
    const upcoming = page.getByTestId('upcoming-warmup');
    await expect(upcoming).toContainText('Orbit is warming up');
    await upcoming.getByTestId('upcoming-warmup-stop').click();
    await expect(page.getByTestId('upcoming-warmup')).toHaveCount(0, { timeout: 20_000 });
    expect(api.state.warmups.stopped).toHaveLength(1);
  });

  test('someone with no recent post gets the profile view only, and the sheet says so', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    api.state.warmups.post = null;
    const sheet = await openSheet(page);
    await expect(sheet.getByTestId('warmup-plan').locator('li')).toHaveCount(1);
    await expect(sheet.getByTestId('warmup-no-post')).toHaveText(
      'Priya has not posted lately, so this warm-up is the profile view only.',
    );
    await expect(sheet.getByTestId('warmup-comment-switch')).toHaveCount(0);
    await sheet.getByTestId('warmup-start').click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    expect(api.state.warmups.started[0]!.comment).toBeNull();
    // the profile view, then the plan says why there is no like or comment, then the message that waits for Send
    await expect(page.getByTestId('warmup-progress').locator('li')).toHaveCount(3);
    await expect(page.getByTestId('warmup-step-no_post')).toContainText('No like or comment');
    await expect(page.getByTestId('warmup-step-message')).toContainText('ready for you to send');
  });

  test('"Run warm-ups for me" off brings back the reminders', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    // the switch sits with LinkedIn, in Integrations
    await page.goto('settings/integrations');
    const toggle = page.getByTestId('settings-warmup-auto');
    await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect.poll(() => api.state.profile.warmUpAuto, { timeout: 20_000 }).toBe(false);

    await openPriya(page);
    await page.getByTestId('person-write').click();
    const choice = page.getByTestId('warmup-choice');
    await expect(choice).toBeVisible();
    await expect(page.getByTestId('warmup-choice-auto')).toHaveCount(0);
    await page.getByTestId('warmup-first').click();
    // the manual warm-up: no sheet, no call to the server, and the first step is the student's
    await expect(page).toHaveURL(/\/inbox\?person=/, { timeout: 20_000 });
    await expect(page.getByTestId('warmup-sheet')).toHaveCount(0);
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
    await expect(page.getByText('Open on LinkedIn').first()).toBeVisible({ timeout: 20_000 });
  });

  test('without LinkedIn connected the warm-up stays manual', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page, 'not_connected');
    await openPriya(page);
    await page.getByTestId('person-write').click();
    await expect(page.getByTestId('warmup-choice')).toBeVisible();
    await expect(page.getByTestId('warmup-choice-auto')).toHaveCount(0);
    await page.getByTestId('warmup-first').click();
    await expect(page).toHaveURL(/\/inbox\?person=/, { timeout: 20_000 });
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
  });
});

test.describe('The demo simulates the run, so it can be tried', () => {
  test('the sample student hands a manual warm-up to Orbit and watches it finish; nothing leaves the browser', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await loadDemo(page);
    // by default the demo's warm-up is the manual one: reminders with links
    await page.goto('people?view=board');
    const boardCard = page.getByTestId('chat-card-warming').first();
    await expect(boardCard).toBeVisible({ timeout: 30_000 });
    await boardCard.getByRole('link').first().press('Enter');
    await expect(page).toHaveURL(/\/people\//);
    const personUrl = page.url();
    const card = page.getByTestId('warmup-card');
    await expect(card).toContainText('LinkedIn warm-up');
    await expect(card.getByTestId('warmup-hand-over')).toHaveCount(0);
    await expect(card.locator('a[title="Open on LinkedIn"]').first()).toBeVisible();

    // connect the sample LinkedIn: now Orbit can run it
    await page.goto('settings/integrations');
    const li = page.getByTestId('settings-linkedin-live');
    await li.getByTestId('settings-linkedin-live-connect').click();
    await expect(li.getByTestId('settings-linkedin-live-status')).toContainText(/Connected/, {
      timeout: 30_000,
    });
    await page.goto(personUrl);
    await card.getByTestId('warmup-hand-over').click();
    const sheet = page.getByTestId('warmup-sheet');
    await expect(sheet).toBeVisible({ timeout: 20_000 });
    await expect(sheet.getByTestId('warmup-sheet-demo')).toHaveText(
      'This is the sample student. Nothing is posted anywhere.',
    );
    const steps = await sheet.getByTestId('warmup-plan').locator('li').count();
    expect(steps).toBeGreaterThanOrEqual(1);
    await sheet.getByTestId('warmup-start').click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    await expect(card.getByTestId('warmup-running')).toBeVisible({ timeout: 20_000 });
    // every step, and the first message last
    await expect(card.getByTestId('warmup-progress').locator('li')).toHaveCount(steps + 1);
    await expect(card.getByTestId('warmup-step-message')).toBeVisible();

    // each tap runs the next step; after the last one the person is warmed up and the student is told
    for (let i = 0; i < steps; i++) {
      await card.getByTestId('warmup-demo-next').click();
      if (i < steps - 1)
        await expect(card.getByTestId('warmup-progress').getByText(/^Done /)).toHaveCount(i + 1, {
          timeout: 20_000,
        });
    }
    await expect(card.getByTestId('warmup-warmed')).toHaveText('Warmed up', { timeout: 20_000 });
    await expect(page.getByTestId('person-stage')).toContainText('Warmed up');
    await expect(page.getByTestId('toasts')).toContainText('Orbit finished the warm-up for', {
      timeout: 20_000,
    });
    await expect(card.getByTestId('warmup-stop')).toHaveCount(0);
  });
});

test.describe('The plan, step by step, wherever a warm-up shows', () => {
  // the screenshot of the plan is taken at twice the pixels
  test.use({ deviceScaleFactor: 2 });

  test('a click on the pipeline card, on Coming up or on the person page shows every step with its day and time', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signedIn(page);
    const sheet = await openSheet(page);
    await sheet.getByTestId('warmup-start').click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });

    // the pipeline card: the warm-up line opens the plan
    await page.goto('people?view=board');
    const line = page.getByTestId('card-warmup').filter({ hasText: 'Orbit is running it' });
    await expect(line).toHaveCount(1, { timeout: 15_000 });
    await line.getByTestId('card-warmup-open').click();
    const plan = page.getByTestId('warmup-plan-view');
    await expect(plan).toBeVisible({ timeout: 10_000 });
    // the card's own link did not open the person
    await expect(page).toHaveURL(/\/people\?view=board/);
    await expect(plan.getByTestId('warmup-plan-status')).toHaveText('Orbit is running it');
    await expect(plan.getByTestId('warmup-plan-step-text')).toHaveText([
      "Orbit views Priya's profile",
      "Orbit likes Priya's post",
      'Orbit comments on that post',
      'Your connection request and first message are ready for you to send',
    ]);
    const when = plan.getByTestId('warmup-plan-when');
    await expect(when.nth(0)).toHaveText(/^Today, \d{1,2}:\d{2} (AM|PM)$/);
    await expect(when.nth(1)).toHaveText(/^Thursday, \d{1,2}:\d{2} (AM|PM)$/);
    await expect(when.nth(2)).toHaveText(/^Friday, \d{1,2}:\d{2} (AM|PM)$/);
    await expect(
      plan.getByTestId('warmup-plan-step-react_post').getByTestId('warmup-plan-post'),
    ).toContainText('New analysts should ship something real in their first week.');
    await expect(
      plan.getByTestId('warmup-plan-step-comment_post').getByTestId('warmup-plan-comment'),
    ).toContainText(DRAFTED);
    await expect(plan.getByTestId('warmup-plan-step-message')).toContainText(
      'Nothing goes out until you press Send.',
    );
    await expect(plan.getByTestId('warmup-plan-stop')).toBeVisible();
    await noShouting(page, 'warmup-plan-view');
    await page
      .getByRole('dialog', { name: 'Warm-up plan' })
      .screenshot({ path: 'test-results/warmup-plan-view.png' });
    await page.keyboard.press('Escape');
    await expect(plan).toBeHidden();

    // Coming up on Drafts
    await page.goto('inbox');
    await page.getByTestId('upcoming-warmup-open').click();
    await expect(plan).toBeVisible({ timeout: 10_000 });
    await expect(plan.getByTestId('warmup-plan-step-view_profile')).toContainText(
      "Orbit views Priya's profile",
    );
    // Open their profile goes to the person page and closes the plan
    await plan.getByTestId('warmup-plan-profile').click();
    await expect(page.getByRole('heading', { name: 'Priya Rao', level: 1 })).toBeVisible({ timeout: 30_000 });
    await expect(plan).toBeHidden();

    // the person page: "See the plan" on the warm-up card
    await page.getByTestId('warmup-card').getByTestId('warmup-see-plan').click();
    await expect(plan).toBeVisible();
    await expect(plan.locator('li[data-status]')).toHaveCount(4);
  });

  test("a warm-up done by hand: the steps are the student's, and the comment is not written yet", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loadDemo(page);
    await page.goto('people?view=board');
    const card = page.getByTestId('chat-card-warming').first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByTestId('card-warmup-open').click();
    const plan = page.getByTestId('warmup-plan-view');
    await expect(plan).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/people\?view=board/);
    await expect(plan.getByTestId('warmup-plan-status')).toHaveText('By hand');
    await expect(plan.getByTestId('warmup-plan-step-view_profile')).toHaveAttribute('data-status', 'done');
    await expect(plan.getByTestId('warmup-plan-step-react_post')).toContainText(
      /You react to one of .+ recent posts/,
    );
    await expect(plan.getByTestId('warmup-plan-comment-none')).toHaveText('Comment not written yet.');
    await expect(plan.getByTestId('warmup-plan-step-message')).toContainText('ready for you to send');
    await noShouting(page, 'warmup-plan-view');
  });
});
