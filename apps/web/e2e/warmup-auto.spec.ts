import { expect, type Page, test } from '@playwright/test';
import { advanceWarmup, type FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * The automated LinkedIn warm-up. A student signed in to an Orbit account, with LinkedIn connected, starts a warm-up
 * for a stranger in one click (the person's page, the pipeline card): no dialog opens, the button works in place, a
 * toast says what happens today with a way to the plan, and the card turns to running. The steps that post no words
 * start at once; the comment Orbit drafted waits for the student's OK on the plan and the person's page (Post this
 * comment, Edit, Skip), and what they approve is exactly what is sent. The person's page shows each step as Orbit runs
 * it, then "Warmed up", and the first message is offered on Drafts. Stop works on the person's page and on Drafts;
 * the setting turns it all off. The server is the in-memory fake: nothing here reaches LinkedIn.
 */

const PRIYA = '5c2a9e74-3b1f-4d86-a0c7-91e4f2b6d899';
const DRAFTED = 'Did the week one rule hold once the team passed twenty people?';
/** the browser's clock in these tests (helpers.ts): a Tuesday morning */
const BROWSER_NOW = new Date('2026-10-06T10:00:00').getTime();
const STARTED = "Warm-up started. Orbit views Priya's profile today.";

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

/** From Priya's page: one click on Start warm-up, and no dialog in the way. */
async function startOnPage(page: Page) {
  await openPriya(page);
  const start = page.getByTestId('person-start-warmup');
  await expect(start).toBeVisible({ timeout: 45_000 });
  await expect(start).toHaveText('Start warm-up');
  await start.click();
  await expect(page.getByTestId('toasts')).toContainText(STARTED, { timeout: 20_000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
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
  test('one click on the person page starts it with no dialog; the comment waits for the OK; the page follows the run to "Warmed up"', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await startOnPage(page);
    // the plan was made and started in one call, and no words were approved by the click
    expect(api.calls.filter((c) => c.route === '/warmups/go')).toHaveLength(1);
    expect(
      api.calls.filter((c) => c.route === '/warmups/preview' || c.route === '/warmups/start'),
    ).toHaveLength(0);
    expect(api.state.warmups.started).toHaveLength(1);
    expect(api.state.warmups.started[0]!.personId).toBe(PRIYA);
    expect(api.state.warmups.started[0]!.comment).toBeUndefined();
    await expect(page.getByTestId('person-start-warmup')).toHaveCount(0);

    // the person's page: Orbit is running it; the drafted comment waits for the OK, with Post, Edit and Skip
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-running')).toHaveText('Orbit is running it');
    await expect(card.getByTestId('warmup-step-view_profile')).toContainText('Orbit views their profile');
    await expect(card.getByTestId('warmup-step-view_profile')).toContainText('Today');
    const waiting = card.getByTestId('warmup-comment-ok');
    await expect(waiting.getByTestId('warmup-comment-draft')).toHaveText(DRAFTED);
    await expect(waiting).toContainText('only if you OK it');
    await expect(card.getByTestId('warmup-stop')).toBeVisible();
    await noShouting(page, 'warmup-card');

    // the student rewrites the comment and approves it: exactly those words reach the server
    const mine = 'We tried day-two changes on my team project. Did it hold once you passed twenty people?';
    await waiting.getByTestId('warmup-comment-edit').click();
    await waiting.getByTestId('warmup-comment-text').fill(mine);
    await waiting.getByTestId('warmup-comment-post').click();
    await expect(card.getByTestId('warmup-approved-comment')).toContainText(mine, { timeout: 20_000 });
    expect(api.state.warmups.approved).toEqual([{ warmupId: api.state.warmups.runs[0]!.id, comment: mine }]);

    // Drafts lists it under Coming up, with no step card for the student
    await page.goto('inbox');
    const upcoming = page.getByTestId('upcoming-warmup');
    await expect(upcoming).toContainText('Priya Rao');
    await expect(upcoming).toContainText('Orbit is warming up');
    await expect(page.getByTestId('warmup-steps')).toHaveCount(0);

    // the pipeline card shows the run, with nothing to do by hand
    await page.goto('people?view=board');
    const pipe = page.locator('[data-testid="card-warmup"][data-auto="running"]');
    await expect(pipe).toHaveCount(1, { timeout: 15_000 });
    await expect(pipe).toContainText(/Warm-up · 0 of 3 · next (today|Tue)/);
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

  test('from Write to: Warm up first starts it at once; Skip leaves the comment out; Stop stops it on the server', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    await openPriya(page);
    await page.getByTestId('person-write').click();
    await expect(page.getByTestId('warmup-choice-auto')).toContainText(
      'Orbit does it for you from your LinkedIn',
    );
    await page.getByTestId('warmup-first').click();
    // the choice closes once it has started; no second dialog, and the toast says what happens today
    await expect(page.getByTestId('warmup-choice')).toBeHidden({ timeout: 20_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('toasts')).toContainText(STARTED);
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-running')).toBeVisible({ timeout: 20_000 });
    await card.getByTestId('warmup-comment-skip').click();
    await expect(card).toContainText('No comment, as you chose.', { timeout: 20_000 });
    expect(api.state.warmups.approved).toEqual([{ warmupId: api.state.warmups.runs[0]!.id, comment: null }]);
    await expect(card.getByTestId('warmup-comment-ok')).toHaveCount(0);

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
    await startOnPage(page);
    await page.goto('inbox');
    const upcoming = page.getByTestId('upcoming-warmup');
    await expect(upcoming).toContainText('Orbit is warming up');
    await upcoming.getByTestId('upcoming-warmup-stop').click();
    await expect(page.getByTestId('upcoming-warmup')).toHaveCount(0, { timeout: 20_000 });
    expect(api.state.warmups.stopped).toHaveLength(1);
  });

  test('someone with no recent post gets the profile view only, and the page says so', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    api.state.warmups.post = null;
    await startOnPage(page);
    expect(api.state.warmups.runs[0]!.steps.map((s) => s.kind)).toEqual(['view_profile']);
    // the profile view, then the plan says why there is no like or comment, then the message that waits for Send
    await expect(page.getByTestId('warmup-progress').locator('li')).toHaveCount(3);
    await expect(page.getByTestId('warmup-step-no_post')).toContainText('No like or comment');
    await expect(page.getByTestId('warmup-step-message')).toContainText('ready for you to send');
    await expect(page.getByTestId('warmup-comment-ok')).toHaveCount(0);
  });

  test('a refusal says what to do, in place: Connect for a LinkedIn that needs a sign-in, Retry after a failure', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    await openPriya(page);
    const start = page.getByTestId('person-start-warmup');
    await expect(start).toBeVisible({ timeout: 45_000 });
    api.state.warmups.refuseOnce = 'sign_in';
    await start.click();
    const toasts = page.getByTestId('toasts');
    await expect(toasts).toContainText('Connect LinkedIn to let Orbit run warm-ups.', { timeout: 20_000 });
    await expect(toasts.getByRole('button', { name: 'Connect' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(api.state.warmups.runs).toHaveLength(0);
    // the server fails twice in a row: one quiet retry, then one plain sentence and Retry, never its own words
    api.state.warmups.failOnce = 503;
    api.state.warmups.refuseOnce = 'busy';
    await start.click();
    await expect(toasts).toContainText('Could not start it. Try again.', { timeout: 20_000 });
    await expect(toasts).not.toContainText('upstream');
    await toasts.getByRole('button', { name: 'Retry' }).click();
    await expect(toasts).toContainText(STARTED, { timeout: 20_000 });
    expect(api.state.warmups.runs).toHaveLength(1);
  });

  test('"Run warm-ups for me" off brings back the reminders', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    // the switch sits in LinkedIn's panel, in Integrations
    await page.goto('settings/integrations');
    await page.getByTestId('settings-linkedin-live-open').click();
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
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
    await expect(page.getByText('Open on LinkedIn').first()).toBeVisible({ timeout: 20_000 });
  });

  test('the pipeline card: a hand-run warm-up shows "3 steps" and a real Start button; one click and it runs', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    // a warm-up the student does by hand (the setting was off when it began); a link to it opens LinkedIn's panel
    await page.goto('settings/integrations#warm-ups');
    const toggle = page.getByTestId('settings-warmup-auto');
    await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
    await toggle.click();
    await expect.poll(() => api.state.profile.warmUpAuto, { timeout: 20_000 }).toBe(false);
    await openPriya(page);
    await page.getByTestId('person-write').click();
    await page.getByTestId('warmup-first').click();
    await expect(page).toHaveURL(/\/inbox\?person=/, { timeout: 20_000 });
    // Orbit may run warm-ups again
    await page.goto('settings/integrations');
    await page.getByTestId('settings-linkedin-live-open').click();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => api.state.profile.warmUpAuto, { timeout: 20_000 }).toBeUndefined();

    await page.goto('people?view=board');
    const line = page.getByTestId('card-warmup');
    await expect(line).toHaveAttribute('data-auto', 'manual', { timeout: 20_000 });
    await expect(line).toContainText('Warm-up · 3 steps');
    // one segment and one node per step, then the first message; a node names its step and day on hover
    await expect(line.getByTestId('warmup-bar-segment')).toHaveCount(4);
    const nodes = line.getByTestId('warmup-bar-node');
    await expect(nodes).toHaveCount(4);
    await expect(nodes.nth(3)).toHaveAttribute(
      'aria-label',
      /^Then your (connection request and )?first message/,
    );
    await nodes.nth(0).hover();
    await expect(page.getByRole('tooltip')).toHaveText("View Priya's profile · today");
    await expect(nodes.nth(0)).toHaveAttribute('aria-label', "View Priya's profile · today");
    const box = await nodes.nth(0).boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(24);
    // a real button, at least 32px tall, not a bare link
    const start = line.getByTestId('card-warmup-hand-over');
    await expect(start).toHaveText('Start');
    expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(32);
    expect(await start.evaluate((el) => el.tagName)).toBe('BUTTON');

    await start.click();
    await expect(page.getByTestId('toasts')).toContainText(STARTED, { timeout: 20_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // the board stays put, and the card turns to Orbit's run
    await expect(page).toHaveURL(/\/people\?view=board/);
    await expect(line).toHaveAttribute('data-auto', 'running', { timeout: 20_000 });
    await expect(line).toContainText(/Warm-up · 0 of 3 · next (today|Tue)/);
    await expect(line.getByTestId('card-warmup-hand-over')).toHaveCount(0);
    expect(api.calls.filter((c) => c.route === '/warmups/go')).toHaveLength(1);
    // the comment's node says it waits for the OK, also by keyboard focus
    await nodes.nth(2).focus();
    await expect(page.getByRole('tooltip')).toHaveText('Comment on that post · waiting for your OK');
    // See plan, from the toast, opens the plan
    await page.getByTestId('toasts').getByRole('button', { name: 'See plan' }).click();
    await expect(page.getByTestId('warmup-plan-view')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('warmup-plan-status')).toHaveText('Orbit is running it');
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
    await expect(li.getByTestId('settings-linkedin-live-state')).toHaveText('Connected', {
      timeout: 30_000,
    });
    await page.goto(personUrl);
    await expect(card.getByTestId('warmup-hand-over')).toHaveText('Start warm-up');
    await card.getByTestId('warmup-hand-over').click();
    // one click: no dialog, and it runs
    await expect(card.getByTestId('warmup-running')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('toasts')).toContainText('Warm-up started.');
    const steps = await card
      .getByTestId('warmup-progress')
      .locator('li[data-testid^="warmup-step-"]')
      .count();
    expect(steps).toBeGreaterThanOrEqual(2);
    await expect(card.getByTestId('warmup-step-message')).toBeVisible();
    // a drafted comment waits for the OK: the sample student approves it as it is
    if (await card.getByTestId('warmup-comment-ok').count()) {
      await card.getByTestId('warmup-comment-post').click();
      await expect(card.getByTestId('warmup-approved-comment')).toBeVisible({ timeout: 20_000 });
    }
    const runSteps = steps - 1 - (await card.getByTestId('warmup-step-no_post').count());

    // each tap runs the next step; after the last one the person is warmed up and the student is told
    for (let i = 0; i < runSteps; i++) {
      await card.getByTestId('warmup-demo-next').click();
      if (i < runSteps - 1)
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
    await startOnPage(page);

    // the pipeline card: the warm-up line opens the plan
    await page.goto('people?view=board');
    const line = page.locator('[data-testid="card-warmup"][data-auto="running"]');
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
    // the drafted comment, waiting for the OK, with Post this comment, Edit and Skip
    const comment = plan.getByTestId('warmup-plan-step-comment_post').getByTestId('warmup-plan-comment');
    await expect(comment).toContainText(DRAFTED);
    await expect(comment.getByTestId('warmup-comment-post')).toHaveText('Post this comment');
    await expect(comment.getByTestId('warmup-comment-edit')).toHaveText('Edit');
    await expect(comment.getByTestId('warmup-comment-skip')).toHaveText('Skip');
    // the plan's header has the same segmented bar
    await expect(plan.getByTestId('warmup-bar-node')).toHaveCount(4);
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
