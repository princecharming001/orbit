import { expect, type Page, test } from '@playwright/test';
import type { FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo } from './helpers';

/**
 * Discover's Refresh gives an entirely new list of people. With an Orbit account (the fake orbit-api) the network has
 * nobody new left, so Refresh asks Orbit's server, which finds people for the student's goals on LinkedIn: twice in a
 * row two different sets, and with nobody left anywhere the list stays and the page says so plainly. In the demo the
 * new set comes from the browser's own (mock) LinkedIn. Nothing leaves the test.
 */

const FIRSTS = ['Maya', 'Omar', 'Lena', 'Caleb', 'Jordan', 'Nadia', 'Theo', 'Ines'];
const LASTS = ['Haddad', 'Novak', 'Weber', 'Okafor'];
/** People LinkedIn finds for the goals: software engineers at Stripe, second degree, all with real names. */
const found = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    memberId: `ACo${i}`,
    name: `${FIRSTS[i % FIRSTS.length]} ${LASTS[Math.floor(i / FIRSTS.length) % LASTS.length]}`,
    headline: 'Software Engineer at Stripe',
    distance: 2,
    mutualCount: 4,
    profileUrl: `https://www.linkedin.com/in/found-${i}`,
  }));

/** Two people the student knows at Stripe: the whole of their network that fits the goals. */
function seedNetwork(api: FakeOrbitApi) {
  const u = api.state.user.id;
  const at = '2026-10-05T12:00:00.000Z';
  const person = (id: string, name: string) => ({
    id,
    userId: u,
    displayName: name,
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Stripe',
    sources: ['gmail'],
    tieScore: 60,
    tieBand: 'warm',
    strength: 0.6,
    lastInteractionAt: at,
    interactionCount: 8,
    createdAt: at,
    updatedAt: at,
  });
  api.state.pages.push({
    changes: {
      people: [
        person('5f0c1d2e-3a4b-4c5d-8e6f-000000000001', 'Priya Shah'),
        person('5f0c1d2e-3a4b-4c5d-8e6f-000000000002', 'Sam Lee'),
      ],
    },
  });
}

/** Signed in to an account that finished setup elsewhere, LinkedIn linked on the server, goals set. */
async function signedIn(page: Page, pool: number): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.linkedin.status = 'active';
  api.state.linkedin.relations = 120;
  api.state.linkedin.discover = found(pool);
  seedNetwork(api);
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  // the student's goals: software engineering, Stripe on the list (what Discover's searches are built from)
  await page.evaluate(async (userId) => {
    const db = (window as unknown as { __orbitDb: Record<string, { put(x: unknown): Promise<unknown> }> })
      .__orbitDb;
    await db.goals!.put({
      userId,
      cycleLabel: 'Summer 2027',
      targetRoles: ['Software Engineering Intern'],
      targetFunctions: ['swe'],
      targetIndustries: [],
      targetLocations: [],
      ambition: 2,
    });
    await db.targetCompanies!.put({
      id: 'tc_e2e_stripe',
      userId,
      nameRaw: 'Stripe',
      priority: 1,
      status: 'researching',
    });
  }, api.state.user.id);
  // the network is in this browser before Discover ranks it
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          (
            window as unknown as { __orbitDb: Record<string, { count(): Promise<number> }> }
          ).__orbitDb.people!.count(),
        ),
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(2);
  return api;
}

/** The names of everyone on the page: the picks, the new people and the people in the network. */
async function names(page: Page): Promise<string[]> {
  const all = await page
    .locator(
      '[data-testid="found-card"] a[id^="found-"], [data-testid="rec-card"] [data-testid="rec-name"], [data-testid="suggest-card"] .min-w-0 > p.font-medium, [data-testid="suggest-card"] .min-w-0 > a.font-medium',
    )
    .allInnerTexts();
  return [...new Set(all.map((n) => n.trim()).filter(Boolean))].sort();
}

/** The people the student saved: they stay on Discover through a Refresh, by design. */
async function saved(page: Page): Promise<string[]> {
  return (
    await page
      .locator('[data-testid="rec-card"]:has([aria-pressed="true"]) [data-testid="rec-name"]')
      .allInnerTexts()
  ).map((n) => n.trim());
}

async function refresh(page: Page) {
  await page.getByTestId('discover-refresh').click();
  const note = page.getByTestId('discover-refresh-note');
  await expect(note).toBeVisible({ timeout: 60_000 });
  return (await note.innerText()).trim();
}

test.describe('Discover Refresh with an Orbit account', () => {
  test('Refresh twice gives two different sets of people, found on the server', async ({ page }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page, 40);
    await page.goto('discover');
    // the network people come first, as before
    await expect(page.getByTestId('rec-card').or(page.getByTestId('suggest-card')).first()).toBeVisible({
      timeout: 30_000,
    });
    // the server's first page can be drawn before the network people on a slow machine: wait for both of them
    await expect
      .poll(() => names(page), { timeout: 30_000 })
      .toEqual(expect.arrayContaining(['Priya Shah', 'Sam Lee']));
    const start = await names(page);
    // an Orbit account then loads its first page from the server on its own; Refresh is counted from after it
    await expect(page.getByTestId('discover-loading')).toHaveCount(0, { timeout: 30_000 });
    const n0 = api.state.linkedin.discoverAsks?.length ?? 0;

    const firstNote = await refresh(page);
    expect(firstNote).toMatch(/^\d+ new (people|person) for you\.$/);
    await expect(page.getByTestId('found-card').or(page.getByTestId('suggest-card')).first()).toBeVisible();
    const one = await names(page);
    expect(one.length).toBeGreaterThan(0);
    // an entirely new list: nobody from before
    expect(one.filter((n) => start.includes(n))).toEqual([]);
    expect(api.state.linkedin.discoverAsks).toHaveLength(n0 + 1);

    const secondNote = await refresh(page);
    expect(secondNote).toMatch(/^\d+ new (people|person) for you\.$/);
    const two = await names(page);
    expect(two.length).toBeGreaterThan(0);
    expect(two.filter((n) => one.includes(n))).toEqual([]);
    // the second ask told the server who had been shown
    const asked = api.state.linkedin.discoverAsks![n0 + 1]!.exclude as string[];
    expect(asked.length).toBeGreaterThan(0);
    for (const t of [firstNote, secondNote]) expect(t).not.toMatch(/[–—!]/);
  });

  test('with nobody left anywhere the list stays and the page says so plainly', async ({ page }) => {
    test.setTimeout(180_000);
    await signedIn(page, 0);
    await page.goto('discover');
    await expect(page.getByTestId('rec-card').or(page.getByTestId('suggest-card')).first()).toBeVisible({
      timeout: 30_000,
    });
    const before = await names(page);
    expect(before.length).toBeGreaterThan(0);
    // each Refresh runs the next searches; once every one has run out, the plain line
    let note = '';
    for (let i = 0; i < 5; i++) {
      note = await refresh(page);
      expect(note).not.toMatch(/new (people|person) for you/);
      // the list never moved
      expect(await names(page)).toEqual(before);
      if (/seen everyone/.test(note)) break;
    }
    expect(note).toBe(
      'You have seen everyone Orbit can find for now. New people come as your network grows.',
    );
  });

  test('a server that does not answer: a calm line, and the list stays', async ({ page }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page, 20);
    api.state.linkedin.discoverReason = 'error';
    await page.goto('discover');
    await expect(page.getByTestId('rec-card').or(page.getByTestId('suggest-card')).first()).toBeVisible({
      timeout: 30_000,
    });
    const before = await names(page);
    const note = await refresh(page);
    expect(note).toMatch(/did not answer just now\. These are still your best matches\./);
    expect(await names(page)).toEqual(before);
  });
});

test.describe('Discover Refresh in the demo', () => {
  test('Refresh gives a new set from LinkedIn connected in the browser', async ({ page }) => {
    test.setTimeout(180_000);
    await loadDemo(page);
    await page.goto('discover');
    await page.getByTestId('discover-connect-button').click();
    await expect(page.getByTestId('found-card').first()).toBeVisible({ timeout: 30_000 });
    // let the first page of new people settle
    await expect(page.getByTestId('discover-loading')).toHaveCount(0, { timeout: 30_000 });
    const before = await names(page);
    const note = await refresh(page);
    expect(note).toMatch(/^\d+ new (people|person) for you\.$/);
    const after = await names(page);
    expect(after.length).toBeGreaterThan(0);
    const kept = await saved(page);
    expect(after.filter((n) => before.includes(n) && !kept.includes(n))).toEqual([]);
  });
});
