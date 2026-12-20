import { expect, type Page, test } from '@playwright/test';
import { SAMPLE_MORE } from '../src/engine/rolesSample';
import { createRolesSim } from '../src/engine/rolesSim';
import type { FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * Plan 44, Roles, end to end against the fake orbit-api (the same fake the unit tests use, its Roles routes answered
 * from the sample roles): the first visit with LinkedIn only, a resume only or both; a search filling in as it is
 * read; a reload showing the same matches; Save; "Find a way in" landing on the target's plan with the role filled;
 * a job link in the chat showing the plan with its score; the switch off hiding the tab, the tool and the card.
 *
 * Plan 47: every card has a number (a role not read closely shows the fit estimated from its listing); "For you" lists
 * at most two roles a company with "N more at X" under the list; a place filter leaves a long list.
 */

const LINK = 'https://boards.greenhouse.io/stripe/jobs/6120000';

/**
 * The year the made-up student graduates: two years from now, so they are a student (graduating more than a year
 * away) whenever the suite runs. The level comes from dates by the server's own rule (core `profileLevelOf`): a
 * graduation within a year is a new grad, who is shown entry roles and not internships.
 */
const GRAD = new Date().getFullYear() + 2;

/** Signed in to an account that finished setup elsewhere, with Roles on (or off) for it. */
async function signedIn(
  page: Page,
  opts: {
    roles?: boolean;
    step?: number;
    /** the wider sample too: the roles beyond the ones a search lists, which a filter and "N more at X" reach */
    more?: boolean;
    /** as on the live site: nothing in the page keeps a put-away feature on by hand (engine/features.ts) */
    live?: boolean;
  } = {},
): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  if (opts.live)
    await page.addInitScript(() => {
      (window as unknown as { __ORBIT_DEMO_FEATURES__?: string[] }).__ORBIT_DEMO_FEATURES__ = [];
    });
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.features = opts.roles === false ? [] : ['roles'];
  if (opts.step || opts.more)
    api.state.roles = createRolesSim({
      ...(opts.step ? { step: opts.step } : {}),
      ...(opts.more ? { more: SAMPLE_MORE } : {}),
      now: () => new Date('2026-10-06T10:00:00'),
    });
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  return api;
}

/** The student's own resume, as Orbit read it (the lines a resume upload leaves in the browser). */
async function seedResume(page: Page) {
  await page.evaluate(async (GRAD) => {
    const db = (
      window as unknown as {
        __orbitDb: Record<
          string,
          {
            put(x: unknown): Promise<unknown>;
            bulkPut(x: unknown[]): Promise<unknown>;
            toArray(): Promise<{ id: string }[]>;
          }
        >;
      }
    ).__orbitDb;
    const [u] = await db.users!.toArray();
    const userId = u!.id;
    await db.resumes!.put({
      id: 'r_e2e',
      userId,
      filename: 'Maya_Lin_Resume.pdf',
      text: '',
      isCurrent: true,
      createdAt: '2026-10-01T00:00:00.000Z',
      parsedAt: '2026-10-01T00:00:00.000Z',
    });
    await db.resumeFacets!.bulkPut([
      {
        id: 'rf_e2e_1',
        resumeId: 'r_e2e',
        kind: 'experience',
        title: 'Software Engineering Intern',
        organizationName: 'Brex',
        startDate: '2026-06-01',
        endDate: '2026-08-15',
        text: 'Built a reconciliation service in Go; wrote SQL reports for the finance team.',
        keywords: [],
        confirmed: true,
      },
      {
        id: 'rf_e2e_2',
        resumeId: 'r_e2e',
        kind: 'project',
        title: 'Campus marketplace',
        text: 'React and Postgres marketplace used by 800 students.',
        keywords: [],
        confirmed: true,
      },
      {
        id: 'rf_e2e_3',
        resumeId: 'r_e2e',
        kind: 'education',
        title: 'BS Computer Science',
        organizationName: 'Cornell University',
        endDate: `${GRAD}-05-31`,
        text: 'BS Computer Science.',
        keywords: [],
        confirmed: true,
      },
      {
        id: 'rf_e2e_4',
        resumeId: 'r_e2e',
        kind: 'skill_group',
        text: 'Go, Python, SQL, React, TypeScript',
        keywords: [],
        confirmed: true,
      },
    ]);
  }, GRAD);
}

/** The student's own LinkedIn profile as Orbit keeps it; `described`: its jobs say what they did. */
async function seedLinkedIn(page: Page, described: boolean) {
  await page.evaluate(
    async ([d, GRAD]) => {
      const db = (
        window as unknown as {
          __orbitDb: Record<
            string,
            { put(x: unknown): Promise<unknown>; toArray(): Promise<{ id: string }[]> }
          >;
        }
      ).__orbitDb;
      const [u] = await db.users!.toArray();
      await db.kv!.put({
        key: `self:linkedin:${u!.id}`,
        value: {
          readAt: new Date().toISOString(),
          v: 2,
          profile: {
            headline: 'Computer Science at Cornell',
            experience: [
              {
                title: 'Software Engineering Intern',
                company: 'Brex',
                current: false,
                start: '2026-06',
                end: '2026-08',
                ...(d ? { description: 'Built a reconciliation service for card transactions in Go.' } : {}),
              },
            ],
            education: [
              { school: 'Cornell University', degree: 'BS', field: 'Computer Science', end: String(GRAD) },
            ],
            throttled: [],
            skills: ['Go', 'SQL', 'TypeScript', 'React'],
          },
        },
      });
    },
    [described, GRAD] as const,
  );
}

/** Through the profile screen to the table, every role read. */
async function findRoles(page: Page) {
  await page.getByTestId('profile-read').click();
  await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('profile-find').click();
  await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('roles-reading')).toHaveCount(0, { timeout: 60_000 });
}

test.describe('Roles (plan 44, fake orbit-api)', () => {
  test('first visit with a resume only: what Orbit read, then the table', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    await seedResume(page);
    // the tab sits after Discover, with its briefcase
    const nav = page.getByRole('navigation', { name: 'Main' }).first();
    await expect(nav.getByRole('link', { name: 'Roles' })).toBeVisible();
    await nav.getByRole('link', { name: 'Roles' }).click();
    await expect(page.getByTestId('roles-first-visit')).toBeVisible();
    await expect(page.getByTestId('profile-use-resume')).toBeChecked();
    await expect(page.getByTestId('profile-use-linkedin')).toHaveCount(0);
    await page.getByTestId('profile-read').click();
    await expect(page.getByTestId('profile-where-line')).toHaveText(
      `Student, B.S. Computer Science, Cornell University, graduating May ${GRAD}`,
    );
    await expect(page.getByTestId('profile-note')).toHaveCount(0);
    // the first screen is short: Find roles is in view without scrolling, and the rest is behind More about you
    await expect(page.getByTestId('profile-find')).toBeInViewport();
    await expect(page.getByTestId('profile-kinds')).toBeInViewport();
    await expect(page.getByTestId('profile-level')).toBeHidden();
    await page.getByTestId('profile-find').click();
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('roles-reading')).toHaveCount(0, { timeout: 60_000 });
    expect(
      api.state.roleCalls.find((c) => c.route === '/roles/profile' && 'read' in c.body)?.body,
    ).toMatchObject({
      read: { resume: { skills: ['Go', 'Python', 'SQL', 'React', 'TypeScript'] } },
    });
    await expect(page.getByTestId('roles-coverage-line')).toHaveText(
      'Roles from 1,240 company boards, SimplifyJobs and your LinkedIn search.',
    );
    expect(await page.getByTestId('roles-page').innerText()).not.toMatch(/[—–!]/);
  });

  test('the profile screen: typing a place keeps the cursor and offers cities; a kind of role is added from suggestions', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signedIn(page);
    await seedResume(page);
    await page.goto('roles');
    await page.getByTestId('profile-read').click();
    await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 });
    const where = page.getByTestId('profile-places-input');
    await where.click();
    await page.keyboard.type('San Fr', { delay: 40 });
    // the field kept the cursor through every key (a field made anew on each key lost it)
    await expect(where).toBeFocused();
    await expect(where).toHaveValue('San Fr');
    await page
      .getByTestId('suggest-option')
      .filter({ hasText: /^San Francisco, CA$/ })
      .click();
    await expect(page.getByTestId('profile-places-chip')).toHaveText(['San Francisco, CA']);
    const before = await page.getByTestId('profile-kind').count();
    await page.getByTestId('profile-kind-add').click();
    await page.keyboard.type('quant', { delay: 30 });
    await page.getByTestId('suggest-option').filter({ hasText: 'Quantitative researcher' }).click();
    await expect(page.getByTestId('profile-kind')).toHaveCount(before + 1);
    await expect(page.getByTestId('profile-kind').last()).toContainText('Quantitative researcher');
    // work authorization is behind More about you, and the answer stays unchosen until the student gives it
    await expect(page.getByTestId('profile-sponsorship-no')).toBeHidden();
    await page.getByTestId('profile-more').locator('summary').click();
    await page.getByTestId('profile-sponsorship-no').click();
    await expect(page.getByTestId('profile-sponsorship-no')).toHaveAttribute('aria-pressed', 'true');
    expect(await page.getByTestId('roles-profile').innerText()).not.toMatch(/[—–!]/);
  });

  test('the list and the open role side by side: the way in first, a referral ask written in place', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signedIn(page);
    await seedResume(page);
    await page.evaluate(async () => {
      const db = (
        window as unknown as {
          __orbitDb: Record<
            string,
            { put(x: unknown): Promise<unknown>; toArray(): Promise<{ id: string }[]> }
          >;
        }
      ).__orbitDb;
      const [u] = await db.users!.toArray();
      const now = new Date().toISOString();
      await db.people!.put({
        id: 'p_dana',
        userId: u!.id,
        displayName: 'Dana Whitfield',
        firstName: 'Dana',
        lastName: 'Whitfield',
        nameNormalized: 'dana whitfield',
        emails: [],
        primaryEmail: 'dana@example.com',
        currentOrganizationRaw: 'Stripe',
        currentTitle: 'Software Engineer',
        relationshipType: 'friend',
        strength: 0.7,
        tieScore: 80,
        interactionCount: 5,
        sources: ['manual'],
        isHuman: true,
        tags: [],
        createdAt: now,
        updatedAt: now,
      });
    });
    await page.goto('roles');
    await findRoles(page);
    await expect(page.getByTestId('roles-split')).toBeVisible();
    // the first role is open beside the list at once
    await expect(page.getByTestId('roles-open').getByTestId('role-panel')).toBeVisible();
    const stripe = page.getByTestId('role-row').filter({ hasText: 'Stripe' }).first();
    await expect(stripe.getByTestId('role-path')).toContainText('Dana at Stripe can refer you');
    await stripe.click();
    const pane = page.getByTestId('roles-open');
    await expect(pane.getByTestId('role-panel-title')).toHaveText(/Stripe|Intern|Engineer/);
    await expect(pane.getByTestId('role-panel-known')).toContainText('Dana Whitfield');
    // Apply stands alone: no line beside it (plan 48)
    await expect(pane.getByTestId('role-panel-open-posting')).toBeVisible();
    await expect(pane.getByTestId('role-apply-where')).toHaveCount(0);
    await expect(pane.getByTestId('role-ask-referral')).toHaveText('Ask Dana to refer you');
    // someone they know is there: Orbit does not search LinkedIn by itself
    await expect(pane.getByTestId('role-find-looking')).toHaveCount(0);
    await expect(pane.getByTestId('role-way-in')).toHaveText('More people at Stripe');
    await pane.getByTestId('role-ask-referral').click();
    await expect(pane.getByTestId('role-way-draft')).toBeVisible({ timeout: 20_000 });
    await expect(pane.getByTestId('role-way-draft')).toContainText('Dana');
    // the student never left Roles
    await expect(page).toHaveURL(/\/roles/);
    // the way-in filter keeps only where they know someone
    await page.getByTestId('roles-min-fit').selectOption('0');
    await page.getByTestId('roles-way-in-filter').selectOption('known');
    for (const c of await page.getByTestId('role-company').allTextContents()) expect(c).toBe('Stripe');
    expect(await page.getByTestId('roles-page').innerText()).not.toMatch(/[—–!]/);
  });

  test('first visit with LinkedIn only: it reads, and says the profile lists roles but not what was done', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signedIn(page);
    await seedLinkedIn(page, false);
    await page.goto('roles');
    await expect(page.getByTestId('profile-use-linkedin')).toBeChecked();
    await expect(page.getByTestId('profile-use-resume')).toHaveCount(0);
    await page.getByTestId('profile-read').click();
    await expect(page.getByTestId('profile-note')).toHaveText(
      'Your LinkedIn profile lists your roles but not what you did in them. Add a resume for a closer read.',
    );
    await page.getByTestId('profile-find').click();
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('roles-note-linkedin')).toBeVisible();
  });

  test('first visit with both: both are read, the job descriptions with them', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page);
    await seedResume(page);
    await seedLinkedIn(page, true);
    await page.goto('roles');
    await expect(page.getByTestId('profile-use-linkedin')).toBeChecked();
    await expect(page.getByTestId('profile-use-resume')).toBeChecked();
    await findRoles(page);
    const read = api.state.roleCalls.find((c) => c.route === '/roles/profile' && 'read' in c.body)!.body as {
      read: { resume?: unknown; linkedin?: { positions: { description?: string }[] } };
    };
    expect(read.read.resume).toBeTruthy();
    expect(read.read.linkedin?.positions[0]?.description).toContain('reconciliation service');
    expect(api.state.roles.state().profile?.sources).toEqual(['resume', 'linkedin']);
  });

  test('the search fills in as it is read; a reload shows the same matches; Save keeps one', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page, { step: 3 });
    await seedResume(page);
    await page.goto('roles');
    await page.getByTestId('profile-read').click();
    await page.getByTestId('profile-find').click();
    const reading = page.getByTestId('roles-reading');
    await expect(reading).toContainText(/Reading \d+ roles against your profile/, { timeout: 15_000 });
    // every role is listed at once with the fit estimated from its listing, and firms up as it is read
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 15_000 });
    await expect(reading).toBeVisible();
    await expect(page.getByTestId('role-fit-rough')).toHaveCount(0);
    await expect(page.locator('[data-testid="role-fit"][data-estimated="true"]').first()).toBeVisible();
    await expect(reading).toHaveCount(0, { timeout: 90_000 });
    // read to the end: none is an estimate any more
    await expect(
      page.locator('[data-testid="roles-list"] [data-testid="role-fit"][data-estimated="true"]'),
    ).toHaveCount(0);
    const more = api.state.roleCalls.filter((c) => c.route === '/roles/more').length;
    expect(more).toBeGreaterThan(2);
    const titles = await page.getByTestId('role-title').allInnerTexts();
    await page.reload();
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 20_000 });
    expect(await page.getByTestId('role-title').allInnerTexts()).toEqual(titles);
    await expect(page.getByTestId('roles-read-when')).toContainText(/^Read /);
    // a reload asks for nothing new to be read
    expect(api.state.roleCalls.filter((c) => c.route === '/roles/more').length).toBe(more);
    const first = page.getByTestId('role-row').first();
    const id = await first.getAttribute('data-id');
    await first.getByTestId('role-save').click();
    await expect(first.getByTestId('role-save')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => api.state.roles.state().matches[id!]?.status).toBe('saved');
    await page.getByRole('tab', { name: /Saved/ }).click();
    await expect(page.getByTestId('role-row')).toHaveCount(1);
    await expect(page.getByTestId('role-row')).toHaveAttribute('data-id', id!);
  });

  test('while the first roles are read the list is its own shape in grey, never a spinner alone', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signedIn(page, { step: 3 });
    await seedResume(page);
    // the first list takes a moment, as it does on the server (every role comes with its estimate in that answer)
    await page.route('**/__fake-orbit-api/roles/search', async (route) => {
      await new Promise((r) => setTimeout(r, 2500));
      await route.fallback();
    });
    await page.goto('roles');
    await page.getByTestId('profile-read').click();
    await page.getByTestId('profile-find').click();
    const skeleton = page.getByTestId('roles-skeleton');
    await expect(skeleton).toBeVisible({ timeout: 15_000 });
    await expect(skeleton.locator('li')).toHaveCount(6);
    // beside it the open role stands in grey too, in the pane it will fill
    await expect(page.getByTestId('role-panel-skeleton')).toBeVisible();
    await expect(page.getByTestId('roles-reading')).toContainText(/Reading \d+ roles|Finding roles/);
    // each placeholder is a card's shape: the logo, the title and company, the ring, and two lines under them
    expect(await skeleton.locator('li').first().locator('.skeleton').count()).toBe(6);
    await expect(page.getByTestId('roles-page').locator('[aria-label="Loading"]')).toHaveCount(0);
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'test-results/roles-after-loading-1280.png' });
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 });
    await expect(skeleton).toHaveCount(0);
  });

  test('the open role finds people by itself and stays on Roles; Find a way in, from Companies, opens the role', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signedIn(page);
    await seedResume(page);
    await page.goto('roles');
    await findRoles(page);
    const stripe = page.getByTestId('role-row').filter({ hasText: 'Stripe' }).first();
    await stripe.getByTestId('role-title').click();
    const panel = page.getByTestId('role-panel');
    await expect(panel).toBeVisible();
    // the parts of the score are behind one click
    await expect(panel.getByTestId('role-panel-part')).toHaveCount(0);
    await panel.getByTestId('role-breakdown-toggle').click();
    await expect(panel.getByTestId('role-panel-part')).toHaveCount(4);
    // the posting's own lines, each checked when the profile shows it (plan 48)
    await expect(panel.getByTestId('role-panel-line').first()).toBeVisible();
    // no way in at Stripe: Orbit looks on LinkedIn by itself, with no click; this account has none connected
    await expect(panel.getByTestId('role-find-connect')).toHaveText(
      'Connect LinkedIn and Orbit finds people at Stripe.',
      { timeout: 20_000 },
    );
    await expect(panel.getByTestId('role-way-in')).toHaveCount(0);
    await expect(page).toHaveURL(/\/roles/);
    // Find a way in, from Companies: the role opens here, and Stripe is not made a target
    await page.getByRole('tab', { name: 'Companies' }).click();
    const row = page.getByTestId('roles-company-row').filter({ hasText: 'Stripe' }).first();
    await row.getByTestId('roles-company-way-in').click();
    await expect(page.getByTestId('role-panel-company')).toHaveText('Stripe');
    await expect(page).toHaveURL(/\/roles/);
    expect(
      await page.evaluate(async () => {
        const db = (window as unknown as { __orbitDb: { targetCompanies: { count(): Promise<number> } } })
          .__orbitDb;
        return db.targetCompanies.count();
      }),
    ).toBe(0);
  });

  test('switch off: no tab, no page, no chat tool and no card', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await signedIn(page, { roles: false });
    await expect(page.getByRole('link', { name: 'Roles' })).toHaveCount(0);
    await page.goto('roles');
    await expect(page.getByTestId('roles-off')).toBeVisible();
    await page.goto('');
    await expect(page.getByTestId('greeting')).toBeVisible();
    await page.getByTestId('composer-input').fill('What roles fit me?');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('composer-stop')).toHaveCount(0, { timeout: 20_000 });
    await page.waitForTimeout(500);
    await expect(page.getByTestId('result-roles')).toHaveCount(0);
    expect(api.state.roleCalls).toHaveLength(0);
  });

  test('put away: on the live site there is no tab and no page, even where the server offers Roles', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // the server says Roles is on for this account, as it does for the owner; the screen keeps it put away
    const api = await signedIn(page, { live: true });
    expect(api.state.features).toEqual(['roles']);
    await expect(page.getByRole('link', { name: 'Roles' })).toHaveCount(0);
    await page.goto('roles');
    await expect(page.getByTestId('roles-off')).toBeVisible();
    expect(api.state.roleCalls).toHaveLength(0);
  });
});

test.describe('Roles: a number on every card, two a company, a long list for a place (plan 47)', () => {
  test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });

  /** How many cards of the list each company has, the most of them. */
  const mostOfOneCompany = async (page: Page) => {
    const names = await page.getByTestId('roles-list').getByTestId('role-company').allTextContents();
    const n = new Map<string, number>();
    for (const c of names) n.set(c, (n.get(c) ?? 0) + 1);
    return Math.max(0, ...n.values());
  };

  test('at most two a company with "N more" under the list; every card has a number; a place leaves a long list', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const api = await signedIn(page, { more: true });
    await seedResume(page);
    await page.goto('roles');
    await findRoles(page);
    const list = page.getByTestId('roles-list');
    const rows = list.getByTestId('role-row');
    expect(await rows.count()).toBeGreaterThan(5);

    // every card has a number: no "?" ring anywhere
    await expect(page.getByTestId('role-fit-rough')).toHaveCount(0);
    await expect(list.getByTestId('role-fit')).toHaveCount(await rows.count());
    for (const score of await list.getByTestId('role-fit').allTextContents())
      expect(score).toMatch(/^\d{1,3}$/);

    // at most two roles a company, and under the list the companies that have more
    expect(await mostOfOneCompany(page)).toBeLessThanOrEqual(2);
    const stripeMore = page.getByTestId('roles-more-at-row').filter({ hasText: 'Stripe' });
    await expect(stripeMore).toHaveText(/^\d+ more at Stripe$/);
    const held = Number(/^\d+/.exec((await stripeMore.textContent()) ?? '')![0]);
    const stripeBefore = await rows.filter({ hasText: 'Stripe' }).count();
    await stripeMore.scrollIntoViewIfNeeded();
    await stripeMore.click();
    await expect(rows.filter({ hasText: 'Stripe' })).toHaveCount(stripeBefore + held, { timeout: 20_000 });
    await expect(page.getByTestId('roles-more-at-row').filter({ hasText: 'Stripe' })).toHaveCount(0);
    // the ones revealed came with an estimate, told apart quietly on the ring
    const estimated = list.locator('[data-testid="role-fit"][data-estimated="true"]');
    await expect(estimated.first()).toBeVisible();
    await expect(estimated.first()).toHaveAttribute(
      'title',
      /Estimated from the listing\. Orbit reads the posting closely when you open it\.$/,
    );
    await expect(page.getByTestId('role-fit-rough')).toHaveCount(0);

    // a place: one label a metro to pick, and a long list, not one role
    const place = page.getByTestId('roles-place');
    await expect(place.locator('option', { hasText: /^SF Bay Area$/ })).toHaveCount(1);
    await expect(place.locator('option', { hasText: /^San Francisco$/ })).toHaveCount(0);
    await place.selectOption('SF Bay Area');
    await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(20);
    await expect(page.getByTestId('role-fit-rough')).toHaveCount(0);
    await expect(list.getByTestId('role-fit')).toHaveCount(await rows.count());
    for (const facts of await list.getByTestId('role-facts').allTextContents())
      expect(facts).toMatch(/SF Bay Area| \+\d+\b/);
    for (const facts of await list.getByTestId('role-facts').allTextContents())
      expect(facts).not.toMatch(/San Francisco|San Jose|Palo Alto/);
    // listing them was free: asked for once, and no close read was made for the list
    expect(
      api.state.roleCalls.filter((c) => c.route === '/roles/list' && (c.body as { filter?: unknown }).filter)
        .length,
    ).toBe(2);
    expect(await page.getByTestId('roles-page').innerText()).not.toMatch(/[—–!]/);
    await page.screenshot({ path: 'test-results/roles-estimates.png' });

    // opening one that only has an estimate reads that one closely: its number firms up
    const card = rows
      .filter({ has: page.locator('[data-testid="role-fit"][data-estimated="true"]') })
      .first();
    const id = await card.getAttribute('data-id');
    await card.getByTestId('role-title').click();
    await expect
      .poll(
        () =>
          api.state.roleCalls.filter(
            (c) => c.route === '/roles/score' && (c.body as { matchId?: string }).matchId === id,
          ).length,
        { timeout: 20_000 },
      )
      .toBe(1);
    await expect(
      list.locator(`[data-testid="role-row"][data-id="${id}"] [data-testid="role-fit"]`),
    ).not.toHaveAttribute('data-estimated', 'true', { timeout: 20_000 });
  });
});

test.describe('Roles in the demo and the chat (plan 44 §2.6)', () => {
  test('the demo student: sample roles with no account; the chat finds roles and a job link shows the plan with its score', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await page.goto('roles');
    await expect(page.getByTestId('profile-use-linkedin')).toBeChecked();
    await expect(page.getByTestId('profile-use-resume')).toBeChecked();
    await findRoles(page);
    expect(await page.getByTestId('role-row').count()).toBeGreaterThan(3);
    // every card has a number, and the demo holds roles back two a company as the server does
    await expect(page.getByTestId('role-fit-rough')).toHaveCount(0);
    await expect(page.getByTestId('roles-more-at-row').first()).toHaveText(/^\d+ more at /);
    // the chat: the same table in a card
    await page.goto('');
    await expect(page.getByTestId('greeting')).toBeVisible();
    await page.getByTestId('composer-input').fill('What roles fit me?');
    await page.keyboard.press('Enter');
    const card = page.getByTestId('result-roles');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('role-row').first()).toBeVisible();
    // a job link: the plan for the posting, with how well the student fits it
    await expect(page.getByTestId('composer-stop')).toHaveCount(0, { timeout: 30_000 });
    await page.getByTestId('composer-input').fill(`here is a posting ${LINK}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('target-plan').last()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('plan-fit-score').last()).toHaveText(/^\d{1,3}$/, { timeout: 20_000 });
  });
});

test.describe('Find people, in the open role', () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

  test('the demo student: a role with no way in finds people on LinkedIn by itself, in the pane; looking adds nobody', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    // the demo's live LinkedIn, connected (its searches answer from the sample pool)
    await page.evaluate(async () => {
      const db = (
        window as unknown as {
          __orbitDb: {
            users: { toArray(): Promise<{ id: string }[]> };
            integrations: { put(row: unknown): Promise<unknown> };
          };
        }
      ).__orbitDb;
      const user = (await db.users.toArray())[0]!;
      await db.integrations.put({
        id: 'e2e-li',
        userId: user.id,
        provider: 'linkedin_live',
        externalAccountId: 'acc_e2e',
        status: 'active',
        scopes: [],
        syncState: {},
        lastSyncedAt: new Date().toISOString(),
        connectedAt: new Date().toISOString(),
      });
    });
    await page.goto('roles');
    await findRoles(page);
    await expect(page.getByTestId('roles-split')).toBeVisible();
    // the roles where the student has no one yet, at a company LinkedIn's sample pool has people at
    await page.getByTestId('roles-min-fit').selectOption('0');
    await page.getByTestId('roles-way-in-filter').selectOption('none');
    const row = page
      .getByTestId('role-row')
      .filter({ has: page.getByTestId('role-company').getByText(/^(Datadog|Plaid|Vercel|Linear)$/) })
      .first();
    const company = (await row.getByTestId('role-company').innerText()).trim();
    await row.click();
    const pane = page.getByTestId('roles-open');
    await expect(pane.getByTestId('role-panel-company')).toHaveText(company);
    const people = () =>
      page.evaluate(async () => {
        const db = (window as unknown as { __orbitDb: { people: { count(): Promise<number> } } }).__orbitDb;
        return db.people.count();
      });
    const before = await people();
    // no click: the pane looks on LinkedIn as it opens, and lists who it found
    const found = pane.getByTestId('role-panel-found');
    await expect(found.first()).toBeVisible({ timeout: 20_000 });
    await expect(pane.getByTestId('role-panel-way-none')).toHaveText(
      `No one you know is at ${company} yet. These people work there.`,
    );
    await expect(pane.getByTestId('role-way-in')).toHaveCount(0);
    await expect(pane.getByTestId('role-find-again')).toHaveText('Search again');
    // looking added nobody to People
    expect(await people()).toBe(before);
    expect(await found.count()).toBeLessThanOrEqual(5);
    await expect(page).toHaveURL(/\/roles/);
    await expect(found.first()).toContainText(company);
    await expect(found.first().getByTestId('role-find-profile')).toHaveAttribute(
      'href',
      /^https:\/\/www\.linkedin\.com\/in\//,
    );
    for (const b of await found.getByRole('button').allTextContents())
      expect(b).toMatch(/^(Write first message|Warm up)$/);
    expect(await pane.getByTestId('role-panel-way-in').innerText()).not.toMatch(/[—–!]/);
    await page.screenshot({ path: 'test-results/roles-find-inline.png' });
    // one action: only now does the person join Orbit, and what follows shows under their row, still on Roles
    await found.first().getByRole('button').click();
    await expect(
      found.first().getByTestId('role-way-draft').or(found.first().getByTestId('role-way-note')),
    ).toBeVisible({ timeout: 20_000 });
    expect(await people()).toBe(before + 1);
    await expect(page).toHaveURL(/\/roles/);
    await pane.getByTestId('role-panel-way-in').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/roles-find-inline-draft.png' });
  });
});

test.describe('Roles: a job link or a company in the search box (plan 48)', () => {
  test('a pasted link finds its role, tracking ignored; a company is fetched and only its roles are listed', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const api = await signedIn(page, { step: 20 });
    await seedResume(page);
    await page.goto('roles');
    await findRoles(page);
    const box = page.getByTestId('roles-search');
    await expect(box).toHaveAttribute('placeholder', 'Search title, company or skill, or paste a job link');
    // the link to a role already listed, as a share would send it
    await box.fill(`${LINK}/?utm_source=linkedin&gh_src=a1b2c3`);
    await expect(page.getByTestId('roles-search-line')).toHaveText('The role at that link');
    await expect(page.getByTestId('role-row')).toHaveCount(1);
    await expect(page.getByTestId('role-panel-title')).toHaveText('Software Engineer Intern');
    // the pane: where it is and what it pays as the card says them, the posting's own lines, Apply alone
    await expect(page.getByTestId('role-panel-facts')).toHaveText(/^New York \+1 · \$52 to \$58\/hr/);
    await expect(page.getByTestId('role-panel-ask')).toContainText('Comfortable writing SQL');
    await expect(page.getByTestId('role-apply-where')).toHaveCount(0);
    expect(api.state.roleCalls.filter((c) => c.route === '/roles/score' && c.body.url)).toHaveLength(0);
    // a company with its own careers site: its roles are fetched, and only its roles are listed
    await box.fill('google');
    await expect(page.getByTestId('role-company').first()).toHaveText('Google', { timeout: 30_000 });
    for (const c of await page.getByTestId('role-company').allInnerTexts()) expect(c).toBe('Google');
    // a link that is no posting: one calm line
    await box.fill('https://www.example.com/about');
    await expect(page.getByTestId('roles-search-line')).toHaveText(
      "That link did not open as a job posting. Try the posting's own page.",
    );
    await expect(page.getByTestId('role-row')).toHaveCount(0);
    expect(await page.getByTestId('roles-page').innerText()).not.toMatch(/[—!]/);
  });
});

test.describe('Roles profile on a phone (audit F-14)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('Find roles is on the first screen above the tab bar, and More about you opens the rest', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signedIn(page);
    await seedResume(page);
    await page.goto('roles');
    await page.getByTestId('profile-read').click();
    await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 });
    const find = page.getByTestId('profile-find');
    await expect(find).toBeInViewport();
    const button = (await find.boundingBox())!;
    const tabs = (await page.getByTestId('tab-more').boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(tabs.y);
    // the kinds of role come first; stage, levels, skills and work authorization wait behind More about you
    await expect(page.getByTestId('profile-kinds')).toBeInViewport();
    await expect(page.getByTestId('profile-sponsorship-yes')).toBeHidden();
    await page.getByTestId('profile-more').locator('summary').click();
    await page.getByTestId('profile-sponsorship-yes').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('profile-sponsorship-yes')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
