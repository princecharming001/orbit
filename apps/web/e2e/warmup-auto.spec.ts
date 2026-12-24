import { expect, type Page, test } from '@playwright/test';
import { advanceWarmup, type FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * One press of "Warm up" starts the warm-up, and Orbit runs it (AUTO_WARMUP_ENABLED in core, docs/pacing.md): a profile
 * view and a like on day 1, the connection request on day 2 with its note, and the follow-up a few minutes after they
 * accept. No dialog, no second press, nothing to approve: the press is the approval, and the note and the follow-up are
 * there to change from the first minute. Someone not active on LinkedIn gets no warm-up stages: one profile view and
 * the request the same day.
 *
 * The owner changed the rule these tests used to pin ("warm-ups are done by hand, Orbit calls nothing"): LinkedIn still
 * never sends on its own, except, among the rest, the warm-up the student started, its connection request included.
 * So the by-hand plan is now what a student gets only where Orbit cannot run it (LinkedIn not connected, the sample
 * student before connecting): the same two days, the steps theirs, and one line saying how Orbit would run it. Plans
 * already by hand are never started silently: "Run all" hands them over in one press.
 *
 * The server is the in-memory fake: nothing here reaches LinkedIn.
 */

const PRIYA = '5c2a9e74-3b1f-4d86-a0c7-91e4f2b6d899';
const BACH = '8d1f6b02-7c3e-4a59-b2d4-63a9e0c7f511';
/** the browser's clock in these tests (helpers.ts): a Tuesday morning */
const BROWSER_NOW = new Date('2026-10-06T10:00:00').getTime();
const CONNECT_LINE = 'Connect LinkedIn and Orbit runs this for you.';

async function signedIn(page: Page, linkedin: 'active' | 'not_connected' = 'active'): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  // the fake server's clock follows the browser's, so "today" in the plan is today on the page
  api.advance(BROWSER_NOW - Date.now());
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.linkedin.status = linkedin;
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  const at = '2026-10-01T12:00:00.000Z';
  const someone = (id: string, name: string, slug: string, title: string) => ({
    id,
    displayName: name,
    currentOrganizationRaw: 'Northwind',
    currentTitle: title,
    userId: api.state.user.id,
    linkedinUrl: `https://www.linkedin.com/in/${slug}`,
    linkedinSlug: slug,
    emails: [],
    sources: ['linkedin'],
    tieScore: 4,
    tieBand: 'faint',
    interactionCount: 0,
    createdAt: at,
    updatedAt: at,
  });
  api.state.pages.push({
    changes: {
      people: [
        someone(PRIYA, 'Priya Rao', 'priya-rao', 'Head of Analytics'),
        someone(BACH, 'Bach Tran', 'bach-tran', 'Analytics Lead'),
      ],
    },
  });
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  return api;
}

async function openPerson(page: Page, id: string, name: string) {
  await page.goto(`people/${id}`);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 30_000 });
}

/** The one press, from the person's page. Returns once the toast has answered. */
async function pressWarmUp(page: Page, id = PRIYA, name = 'Priya Rao') {
  await openPerson(page, id, name);
  const start = page.getByTestId('person-start-warmup');
  await expect(start).toBeVisible({ timeout: 45_000 });
  await expect(start).toHaveText('Warm up');
  await start.click();
  await expect(page.getByTestId('toasts')).toContainText(/Warm-up started|Not active on LinkedIn lately/, {
    timeout: 20_000,
  });
  // one press: no dialog, and nothing asks for a second one
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/**
 * With LinkedIn not connected a person's page has no Warm up button of its own: Write to offers the warm-up, by hand,
 * and says how Orbit would run it. It lands on Drafts with the first step.
 */
async function warmUpByHand(page: Page, id: string, name: string) {
  await openPerson(page, id, name);
  await expect(page.getByTestId('person-start-warmup')).toHaveCount(0);
  await page.getByTestId('person-write').click();
  const choice = page.getByTestId('warmup-choice');
  await expect(choice).toBeVisible();
  await expect(page.getByTestId('warmup-choice-auto')).toHaveCount(0);
  await expect(choice.getByTestId('warmup-choice-connect')).toContainText(CONNECT_LINE);
  await expect(choice).toContainText('then send the connection request tomorrow');
  await page.getByTestId('warmup-first').click();
  await expect(page).toHaveURL(/\/inbox\?person=/, { timeout: 20_000 });
}

const warmupCalls = (api: FakeOrbitApi, route?: string) =>
  api.calls.filter((c) => (route ? c.route === route : c.route.startsWith('/warmups/')));

const noShouting = async (page: Page, testId: string) => {
  const text = (await page.getByTestId(testId).first().textContent()) ?? '';
  expect(text).not.toMatch(/[–—!]/);
};

const boardCard = (page: Page, name: string) =>
  page.getByTestId('chat-card-warming').filter({ hasText: name });

test.describe('One press of Warm up and Orbit runs it', () => {
  test('the person page: it starts at once, says when the request goes, and the note and follow-up are there to edit', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await pressWarmUp(page);
    await expect(page.getByTestId('toasts')).toContainText(
      /Warm-up started\. The request goes (tomorrow|on \w+)\./,
    );
    await noShouting(page, 'toasts');
    // the one call that makes the plan and starts it, carrying the words the press approves
    await expect.poll(() => warmupCalls(api, '/warmups/go').length).toBe(1);
    const went = warmupCalls(api, '/warmups/go');
    const body = went[0]!.body as { needsRequest: boolean; note?: string; followUp?: string };
    expect(body.needsRequest).toBe(true);
    expect((body.note ?? '').length).toBeLessThanOrEqual(200);
    expect(body.followUp).toContain('Priya');
    expect(warmupCalls(api, '/warmups/preview')).toHaveLength(0);
    expect(warmupCalls(api, '/warmups/start')).toHaveLength(0);

    // the page shows Orbit running it: the steps with their times, ending with the request, then the follow-up
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-state')).toHaveAttribute('data-auto', 'running', {
      timeout: 20_000,
    });
    await expect(card.getByTestId('warmup-line')).toHaveText(/^Day 1 of 2 · request /);
    // the warm-up ends with the request, so the page offers no second way to send one beside Write
    await expect(page.getByTestId('person-start-warmup')).toHaveCount(0);
    await expect(page.getByTestId('connect-open')).toHaveCount(0);
    await expect(card.getByTestId('warmup-plan-step-text')).toHaveText([
      'View profile',
      'Like a post',
      'Connection request',
      'Follow-up',
    ]);
    await expect(card.getByTestId('warmup-plan-step-view_profile')).toHaveAttribute('data-who', 'orbit');
    await expect(card.getByTestId('warmup-follow-up-text')).toContainText('Priya');
    await expect(card.getByTestId('warmup-note')).toBeVisible();
    // nothing left for the student to start or do
    await expect(card.getByRole('button', { name: /^(start|do this step|done)/i })).toHaveCount(0);
    await expect(card.getByTestId('warmup-step-open')).toHaveCount(0);
    await expect(card.getByTestId('warmup-actions')).toHaveText('Send request nowStop warm-up');
    await noShouting(page, 'warmup-card');

    // Settings: the switch that hands warm-ups to Orbit is there, and on
    await page.goto('settings/warm-ups');
    const panel = page.getByTestId('settings-linkedin-live-panel').getByTestId('settings-warmups');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel).toContainText('Two days at most');
    await expect(panel.getByTestId('settings-warmup-auto')).toBeChecked();
    // the warm-up length is not a setting any more
    await expect(panel).not.toContainText(/working days|how long/i);
  });

  test('the pipeline card: no button on its face; it opens in place with the steps, the times and both texts to edit', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await pressWarmUp(page);
    await page.goto('people?view=board');
    const card = boardCard(page, 'Priya Rao');
    await expect(card.getByTestId('card-warmup')).toHaveAttribute('data-auto', 'running', {
      timeout: 30_000,
    });
    // the face: the name, the role, one line and the bar
    await expect(card.getByTestId('card-warmup-line')).toHaveText(/^Day 1 of 2 · request /);
    await expect(card.getByTestId('chat-next')).toHaveCount(0);
    await expect(card).not.toContainText(/Write first message|Start warm-up|Do this step/);
    const open = card.getByTestId('card-warmup-open');
    await expect(open).toHaveAttribute('aria-expanded', 'false');
    await expect(card.getByTestId('card-warmup-details')).toHaveCount(0);

    // it opens in place, from the keyboard too: no dialog, the board stays
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(open).toHaveAttribute('aria-expanded', 'true');
    const details = card.getByTestId('card-warmup-details');
    await expect(details).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/people\?view=board/);
    await expect(details.getByTestId('warmup-plan-step-text')).toHaveText([
      'View profile',
      'Like a post',
      'Connection request',
      'Follow-up',
    ]);
    await expect(details.getByTestId('warmup-plan-when')).toHaveCount(4);
    await expect(details.getByTestId('warmup-follow-up-text')).toContainText('Priya');
    await expect(details.getByTestId('warmup-actions')).toHaveText('Send request nowStop warm-up');
    await noShouting(page, 'card-warmup-details');

    // the note is changed in place and saves when the field is left: the edit is the new approval
    const before = api.state.warmups.words.length;
    const note = 'Hi Priya, your post on new analysts stayed with me. Glad to connect.';
    await details.getByTestId('warmup-note-text').click();
    const box = details.getByTestId('warmup-note-input');
    await box.fill(note);
    await expect(details.getByTestId('warmup-note-count')).toHaveText(`${note.length}/200`);
    await box.blur();
    await expect.poll(() => api.state.warmups.words.length).toBe(before + 1);
    expect(api.state.warmups.words.at(-1)).toMatchObject({ note });
    await expect(details.getByTestId('warmup-note-text')).toHaveText(note);
    // the card stayed open through the save
    await expect(open).toHaveAttribute('aria-expanded', 'true');

    // Send request now, from the same place
    await details.getByTestId('warmup-send-now').click();
    await expect.poll(() => api.state.warmups.nows.length).toBe(1);
    await expect(page.getByTestId('toasts')).toContainText(
      'Orbit sends Priya the request in the next few minutes.',
    );

    // Escape closes it; so does a second press
    await details.getByTestId('warmup-plan-stop').focus();
    await page.keyboard.press('Escape');
    await expect(card.getByTestId('card-warmup-details')).toHaveCount(0);
    await open.click();
    await expect(card.getByTestId('card-warmup-details')).toBeVisible();
    await open.click();
    await expect(card.getByTestId('card-warmup-details')).toHaveCount(0);

    // Coming up on Drafts says the same line, and nothing there asks the student to write
    await page.goto('inbox');
    const upcoming = page.getByTestId('upcoming-warmup');
    await expect(upcoming).toContainText('Priya Rao', { timeout: 20_000 });
    await expect(page.getByText(/write (the|your) first message/i)).toHaveCount(0);
  });

  test('two cards: one is open at a time; Stop takes the person out of the warm-up', async ({ page }) => {
    test.setTimeout(240_000);
    const api = await signedIn(page);
    await pressWarmUp(page);
    await pressWarmUp(page, BACH, 'Bach Tran');
    // the page answers before the server does, and one press was followed at once by a full reload: both still run
    const running = () => api.state.warmups.runs.filter((r) => r.status === 'running').map((r) => r.personId);
    await expect.poll(() => running().sort(), { timeout: 30_000 }).toEqual([PRIYA, BACH].sort());
    await page.goto('people?view=board');
    const priya = boardCard(page, 'Priya Rao');
    const bach = boardCard(page, 'Bach Tran');
    await expect(bach.getByTestId('card-warmup')).toHaveAttribute('data-auto', 'running', {
      timeout: 30_000,
    });
    await priya.getByTestId('card-warmup-open').click();
    await expect(page.getByTestId('card-warmup-details')).toHaveCount(1);
    await bach.getByTestId('card-warmup-open').click();
    await expect(page.getByTestId('card-warmup-details')).toHaveCount(1);
    await expect(bach.getByTestId('card-warmup-details')).toBeVisible();
    await expect(priya.getByTestId('card-warmup-open')).toHaveAttribute('aria-expanded', 'false');

    // Stop: a few seconds with Undo, then the run stops on the server and the card leaves Warming up
    await bach.getByTestId('warmup-plan-stop').click();
    await expect(page.getByTestId('toasts')).toContainText('Stopping the warm-up for Bach.');
    await expect
      .poll(() => api.state.warmups.runs.find((r) => r.personId === BACH)?.status, { timeout: 30_000 })
      .toBe('stopped');
    await expect(boardCard(page, 'Bach Tran')).toHaveCount(0, { timeout: 20_000 });
    expect(api.state.warmups.runs.find((r) => r.personId === PRIYA)?.status).toBe('running');
  });

  test('after the request goes the card says so, still with no button, and nothing asks for a first message', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await pressWarmUp(page);
    const find = () => api.state.warmups.runs.find((r) => r.personId === PRIYA);
    await expect.poll(() => !!find(), { timeout: 20_000 }).toBe(true);
    const run = find()!;
    // the view, the like and the request, as the server runs them
    advanceWarmup(api, run.id, { steps: 3, at: new Date(BROWSER_NOW + 14 * 60_000).toISOString() });
    await page.goto('people?view=board');
    await page.reload();
    const card = boardCard(page, 'Priya Rao');
    await expect(card.getByTestId('card-warmup-line')).toHaveText('Request sent · waiting', {
      timeout: 30_000,
    });
    await expect(card.getByTestId('chat-next')).toHaveCount(0);
    await expect(card).not.toContainText(/Write first message/);
    await card.getByTestId('card-warmup-open').click();
    const details = card.getByTestId('card-warmup-details');
    await expect(details.getByTestId('warmup-plan-step-connect')).toHaveAttribute('data-status', 'done');
    await expect(details.getByTestId('warmup-plan-step-connect').getByTestId('warmup-plan-when')).toHaveText(
      /^(Today|Yesterday|\w{3}), \w{3} \d{1,2} · /,
    );
    // the follow-up waits for the accept, and can still be changed
    await expect(details.getByTestId('warmup-plan-step-follow_up')).toContainText('after Priya accepts');
    await expect(details.getByTestId('warmup-follow-up-text')).toContainText('Priya');
    for (const gone of ['warmup-send-now', 'warmup-plan-stop', 'warmup-write-instead'])
      await expect(details.getByTestId(gone)).toHaveCount(0);
    await noShouting(page, 'card-warmup-details');

    // the person's page says the same, and Drafts has no first message to write for them
    await openPerson(page, PRIYA, 'Priya Rao');
    await expect(page.getByTestId('warmup-line')).toHaveText('Request sent · waiting', {
      timeout: 20_000,
    });
    await page.goto('inbox');
    await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
    await expect(page.getByText(/write (the|your) first message/i)).toHaveCount(0);
  });

  test('someone not active on LinkedIn gets no warm-up stages: one profile view, the request the same day, and it says why', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    api.state.warmups.activity = 'quiet';
    await pressWarmUp(page);
    await expect(page.getByTestId('toasts')).toContainText(
      /Not active on LinkedIn lately, so the request goes (today|tomorrow)\./,
    );
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-line')).toHaveText(
      /^Not active lately · request (today|tomorrow)/,
      { timeout: 20_000 },
    );
    await expect(card.getByTestId('warmup-plan-step-text')).toHaveText([
      'View profile',
      'Connection request',
      'Follow-up',
    ]);
    await page.goto('people?view=board');
    await expect(boardCard(page, 'Priya Rao').getByTestId('card-warmup-line')).toHaveText(
      /^Not active lately · request (today|tomorrow)/,
      { timeout: 30_000 },
    );
    // the verdict came with the run: the press for them reads Connect from then on, wherever it shows
    expect(api.state.warmups.runs.find((r) => r.personId === PRIYA)?.activity).toBe('quiet');
  });
});

test.describe('Where Orbit cannot run it, the steps are by hand, and by-hand plans are never started silently', () => {
  test('LinkedIn not connected: the press starts the by-hand plan and says how Orbit would run it', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page, 'not_connected');
    await warmUpByHand(page, PRIYA, 'Priya Rao');
    expect(warmupCalls(api)).toHaveLength(0);
    // the same two days, ending with the request, each step the student's with its link
    await openPerson(page, PRIYA, 'Priya Rao');
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-state')).toHaveAttribute('data-auto', 'manual');
    await expect(card.getByTestId('warmup-plan-step-connect')).toHaveAttribute('data-who', 'you');
    await expect(card.getByTestId('warmup-step-open').first()).toBeVisible();
    await expect(card.getByTestId('warmup-connect-line')).toContainText(CONNECT_LINE);
    await expect(card.getByTestId('warmup-send-now')).toHaveText('Send request now');

    // the pipeline card: whose turn it is, no Run all while LinkedIn is not connected
    await page.goto('people?view=board');
    const onBoard = boardCard(page, 'Priya Rao');
    await expect(onBoard.getByTestId('card-warmup')).toHaveAttribute('data-auto', 'manual', {
      timeout: 30_000,
    });
    await expect(onBoard.getByTestId('card-warmup-line')).toHaveText('Your turn · day 1 of 2');
    await expect(page.getByTestId('warmup-run-all-line')).toHaveCount(0);
    await onBoard.getByTestId('card-warmup-open').click();
    await expect(onBoard.getByTestId('warmup-connect-line')).toContainText(CONNECT_LINE);
    await noShouting(page, 'card-warmup-details');
    expect(warmupCalls(api)).toHaveLength(0);
  });

  test('by-hand plans, then LinkedIn connects: nothing starts by itself; Run all hands them to Orbit in one press', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const api = await signedIn(page, 'not_connected');
    await warmUpByHand(page, PRIYA, 'Priya Rao');
    await warmUpByHand(page, BACH, 'Bach Tran');
    // the student connects LinkedIn
    api.state.linkedin.status = 'active';
    api.state.status.marks = { changed: 'm1', linkedin: 'l1', autopilot: 'a0' };
    await page.goto('people?view=board');
    await page.reload();
    const line = page.getByTestId('warmup-run-all-line');
    await expect(line).toHaveText('Orbit can run these for youRun all 2', { timeout: 45_000 });
    // looking at the board started nothing
    expect(warmupCalls(api)).toHaveLength(0);
    await expect(boardCard(page, 'Priya Rao').getByTestId('card-warmup')).toHaveAttribute(
      'data-auto',
      'manual',
    );

    await page.getByTestId('warmup-run-all').click();
    await expect.poll(() => api.state.warmups.went.length, { timeout: 30_000 }).toBe(2);
    expect(new Set(api.state.warmups.went.map((w) => w.personId)).size).toBe(2);
    await expect(page.getByTestId('toasts')).toContainText('Orbit is running 2 warm-ups.');
    for (const name of ['Priya Rao', 'Bach Tran']) {
      await expect(boardCard(page, name).getByTestId('card-warmup')).toHaveAttribute('data-auto', 'running', {
        timeout: 30_000,
      });
      await expect(boardCard(page, name).getByTestId('chat-next')).toHaveCount(0);
    }
    await expect(line).toHaveCount(0);
  });
});

test.describe('In the demo', () => {
  test('the sample student: by hand until LinkedIn is connected, then Run it starts the run with its note and follow-up', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await loadDemo(page);
    await page.goto('people?view=board');
    const card = page.getByTestId('chat-card-warming').first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('card-warmup')).toHaveAttribute('data-auto', 'manual');
    // the seeded plan follows the new shape: it ends with the connection request
    await card.getByTestId('card-warmup-open').click();
    const details = card.getByTestId('card-warmup-details');
    await expect(details.getByTestId('warmup-plan-step-view_profile')).toHaveAttribute('data-status', 'done');
    await expect(details.getByTestId('warmup-plan-step-connect')).toHaveAttribute('data-who', 'you');
    await expect(details.getByTestId('warmup-connect-line')).toContainText(CONNECT_LINE);
    await expect(page.getByTestId('warmup-run-all-line')).toHaveCount(0);
    await noShouting(page, 'card-warmup-details');

    // connect the sample LinkedIn: Orbit offers to run it, and starts nothing by itself
    await page.goto('settings/integrations');
    const li = page.getByTestId('settings-linkedin-live');
    await li.getByTestId('settings-linkedin-live-connect').click();
    await expect(li.getByTestId('settings-linkedin-live-state')).toHaveText('Connected', {
      timeout: 30_000,
    });
    await page.goto('people?view=board');
    await expect(page.getByTestId('warmup-run-all')).toBeVisible({ timeout: 30_000 });
    const again = page.getByTestId('chat-card-warming').first();
    await expect(again.getByTestId('card-warmup')).toHaveAttribute('data-auto', 'manual');
    await again.getByTestId('card-warmup-open').click();
    await again.getByTestId('warmup-run-it').click();
    await expect(page.getByTestId('chat-card-warming').first().getByTestId('card-warmup')).toHaveAttribute(
      'data-auto',
      'running',
      { timeout: 30_000 },
    );
  });
});
