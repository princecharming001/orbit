import { expect, type Page, test } from '@playwright/test';
import { advanceWarmup, type FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * LinkedIn warm-ups are the student's own now. Orbit used to run the steps itself from the student's LinkedIn (view the
 * profile, like a post, leave a comment); that is switched off (AUTO_WARMUP_ENABLED in core, docs/pacing.md). A
 * student signed in with LinkedIn connected gets nothing that hands the steps to Orbit and no "Run warm-ups for me"
 * setting: "Start warm-up" starts the plan of steps they do by hand, each in Drafts on its day, with a link to
 * LinkedIn. A run Orbit had started before the switch shows as handed back, the steps left the student's. The server
 * is the in-memory fake: nothing here reaches LinkedIn.
 */

const PRIYA = '5c2a9e74-3b1f-4d86-a0c7-91e4f2b6d899';
/** the browser's clock in these tests (helpers.ts): a Tuesday morning */
const BROWSER_NOW = new Date('2026-10-06T10:00:00').getTime();
const HANDED_BACK = 'Orbit no longer does warm-up steps for you. The steps left are yours to do.';
const STARTED_BY_HAND = 'Warm-up started. The steps are yours, one a day in Drafts.';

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

/** From Priya's page: Write to, then Warm up first, the hand-run warm-up; it lands on Drafts with the first step. */
async function warmUpByHand(page: Page) {
  await openPriya(page);
  await page.getByTestId('person-write').click();
  const choice = page.getByTestId('warmup-choice');
  await expect(choice).toBeVisible();
  // nothing offers to let Orbit do it from the student's LinkedIn
  await expect(page.getByTestId('warmup-choice-auto')).toHaveCount(0);
  await expect(choice).not.toContainText('Orbit does it for you');
  await page.getByTestId('warmup-first').click();
  await expect(page).toHaveURL(/\/inbox\?person=/, { timeout: 20_000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

const noShouting = async (page: Page, testId: string) => {
  const text = (await page.getByTestId(testId).textContent()) ?? '';
  expect(text).not.toMatch(/[–—!]/);
};

test.describe('Warm-ups are done by hand', () => {
  test('LinkedIn connected: Start warm-up starts the steps by hand, no setting hands them to Orbit; so does Write to', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await openPriya(page);
    // one click, in place, no dialog: the plan of steps starts, and they are the student's
    const start = page.getByTestId('person-start-warmup');
    await expect(start).toBeVisible({ timeout: 45_000 });
    await expect(start).toHaveText('Start warm-up');
    await start.click();
    await expect(page.getByTestId('toasts')).toContainText(STARTED_BY_HAND, { timeout: 20_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const card = page.getByTestId('warmup-card');
    await expect(card).toContainText('LinkedIn warm-up');
    await expect(card.getByTestId('warmup-running')).toHaveCount(0);
    await expect(card.getByTestId('warmup-hand-over')).toHaveCount(0);
    // no call to the server's warm-up runner
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
    // Settings: the warm-ups stay in LinkedIn's panel, without "Run warm-ups for me"
    await page.goto('settings/warm-ups');
    await expect(
      page.getByTestId('settings-linkedin-live-panel').getByTestId('settings-warmups'),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('settings-warmup-auto')).toHaveCount(0);
  });

  test('Write to, then Warm up first: the steps by hand, with their links; Orbit calls nothing', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await warmUpByHand(page);
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
    await expect(page.getByText('Open on LinkedIn').first()).toBeVisible({ timeout: 20_000 });
  });

  test('the person page and the pipeline card: the steps by hand, each with its day; no Start, nothing Orbit runs', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await warmUpByHand(page);
    // the person page: the plan of steps with links, no hand-over and no simulated run
    await openPriya(page);
    const card = page.getByTestId('warmup-card');
    await expect(card).toContainText('LinkedIn warm-up');
    await expect(card.getByTestId('warmup-hand-over')).toHaveCount(0);
    await expect(card.getByTestId('warmup-running')).toHaveCount(0);
    await expect(card.getByTestId('warmup-demo-next')).toHaveCount(0);
    await expect(card.locator('a[title="Open on LinkedIn"]').first()).toBeVisible();
    await noShouting(page, 'warmup-card');

    // the pipeline card: "3 steps", one node per step then the first message, and no Start button
    await page.goto('people?view=board');
    const line = page.getByTestId('card-warmup');
    await expect(line).toHaveAttribute('data-auto', 'manual', { timeout: 20_000 });
    await expect(line).toContainText('Warm-up · 3 steps');
    await expect(line.getByTestId('warmup-bar-segment')).toHaveCount(4);
    const nodes = line.getByTestId('warmup-bar-node');
    await expect(nodes).toHaveCount(4);
    await expect(nodes.nth(3)).toHaveAttribute(
      'aria-label',
      /^Then your (connection request and )?first message/,
    );
    await nodes.nth(0).hover();
    await expect(page.getByRole('tooltip')).toHaveText("View Priya's profile · today");
    const box = await nodes.nth(0).boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(24);
    await expect(line.getByTestId('card-warmup-hand-over')).toHaveCount(0);

    // the plan from the card: by hand, every step the student's, the message waits for Send
    await line.getByTestId('card-warmup-open').click();
    const plan = page.getByTestId('warmup-plan-view');
    await expect(plan).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/people\?view=board/);
    await expect(plan.getByTestId('warmup-plan-status')).toHaveText('By hand');
    await expect(plan.getByTestId('warmup-plan-lead')).toHaveText(
      'You do these steps on LinkedIn. Each one shows up in Drafts on its day.',
    );
    await expect(plan.getByTestId('warmup-plan-hand-over')).toHaveCount(0);
    await expect(plan.getByTestId('warmup-plan-step-message')).toContainText('ready for you to send');
    await expect(plan).not.toContainText(/Orbit (views|likes|comments)/);
    await noShouting(page, 'warmup-plan-view');
    await page.keyboard.press('Escape');
    await expect(plan).toBeHidden();

    // Coming up on Drafts: a warm-up line, not "Orbit is warming up"; it opens the same plan
    await page.goto('inbox');
    const upcoming = page.getByTestId('upcoming-warmup');
    await expect(upcoming).toContainText('Priya Rao');
    await expect(upcoming).not.toContainText('Orbit is warming up');
    await page.getByTestId('upcoming-warmup-open').click();
    await expect(plan).toBeVisible({ timeout: 10_000 });
    await expect(plan.getByTestId('warmup-plan-status')).toHaveText('By hand');
    expect(api.calls.filter((c) => c.route.startsWith('/warmups/'))).toHaveLength(0);
  });

  test('a run Orbit started before the switch shows as handed back: the steps left are the student own', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await warmUpByHand(page);
    // the server still has a run it started for Priya before warm-ups went back to the student, the profile view done
    const at = (ms: number) => new Date(BROWSER_NOW + ms).toISOString();
    const step = (seq: number, kind: 'view_profile' | 'react_post' | 'comment_post', done: boolean) => ({
      id: crypto.randomUUID(),
      seq,
      kind,
      dueAt: at(seq * 86_400_000),
      status: done ? ('done' as const) : ('pending' as const),
      attempts: done ? 1 : 0,
      ...(done ? { ranAt: at(-3_600_000) } : {}),
    });
    const run = {
      id: crypto.randomUUID(),
      userId: api.state.user.id,
      personId: PRIYA,
      status: 'running' as const,
      post: {
        url: 'https://www.linkedin.com/posts/priya-rao_onboarding-activity-7332661864792854528-hcGT',
        excerpt: 'New analysts should ship something real in their first week.',
        topic: 'new analysts shipping in week one',
      },
      comment: null,
      steps: [step(0, 'view_profile', true), step(1, 'react_post', false), step(2, 'comment_post', false)],
      startedAt: at(-2 * 3_600_000),
      readyAt: at(4 * 86_400_000),
      updatedAt: at(-3_600_000),
    };
    api.state.warmups.runs.push(run);
    api.state.pages.push({ changes: { warmups: [JSON.parse(JSON.stringify(run))] } });
    api.state.status.marks = { ...api.state.status.marks!, changed: 'm1' };
    await openPriya(page);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Priya Rao', level: 1 })).toBeVisible({ timeout: 30_000 });
    // the browser shows it handed back at once, before the server's next step stops it
    const card = page.getByTestId('warmup-card');
    await expect(card.getByTestId('warmup-stopped-line')).toHaveText(HANDED_BACK, { timeout: 30_000 });
    await expect(card.getByTestId('warmup-running')).toHaveCount(0);
    await expect(card.locator('a[title="Open on LinkedIn"]').first()).toBeVisible();
    // and after the server stops it ('by_hand'), it says the same
    advanceWarmup(api, run.id, { stop: 'by_hand', at: at(86_400_000) });
    await page.reload();
    await expect(card.getByTestId('warmup-stopped-line')).toHaveText(HANDED_BACK, { timeout: 30_000 });
    // Drafts never says Orbit is warming up
    await page.goto('inbox');
    await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
    await expect(page.getByText('Orbit is warming up')).toHaveCount(0);
  });
});

test.describe('In the demo', () => {
  test('the sample student connects LinkedIn and the warm-up stays theirs: no Start warm-up, no simulated run', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await loadDemo(page);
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

    // connect the sample LinkedIn: still the steps by hand
    await page.goto('settings/integrations');
    const li = page.getByTestId('settings-linkedin-live');
    await li.getByTestId('settings-linkedin-live-connect').click();
    await expect(li.getByTestId('settings-linkedin-live-state')).toHaveText('Connected', {
      timeout: 30_000,
    });
    await page.goto(personUrl);
    await expect(card).toContainText('LinkedIn warm-up', { timeout: 30_000 });
    await page.waitForTimeout(3_000);
    await expect(card.getByTestId('warmup-hand-over')).toHaveCount(0);
    await expect(card.getByTestId('warmup-running')).toHaveCount(0);
    await expect(card.getByTestId('warmup-demo-next')).toHaveCount(0);
    await expect(card.locator('a[title="Open on LinkedIn"]').first()).toBeVisible();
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
    await expect(plan.getByTestId('warmup-plan-hand-over')).toHaveCount(0);
    await noShouting(page, 'warmup-plan-view');
  });
});
