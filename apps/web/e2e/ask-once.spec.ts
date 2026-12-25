import { expect, type Page, type Request, test } from '@playwright/test';
import { type FakeOrbitApi, withFriend, withSchoolGroup } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';

/**
 * The same question is not sent to the server twice at the same moment. Each main page is opened in a signed-in
 * account against the fake orbit-api, every request is slowed a little (so two that the page sends together are on
 * their way together, as on a real line), and the requests are counted: no two with the same route and the same body
 * may be in flight at once. `ASK_ONCE_REPORT=1` prints every route a page asked and how often, and holds to nothing.
 */

const P1 = '0b8f6a0e-1111-4c2e-8d1a-000000000001';
const P2 = '0b8f6a0e-1111-4c2e-8d1a-000000000002';
const P3 = '0b8f6a0e-1111-4c2e-8d1a-000000000003';

/** How long every answer is held: longer than a page takes to mount all its parts. */
const LINE_MS = 250;

function seedNetwork(api: FakeOrbitApi) {
  const u = api.state.user.id;
  const at = '2026-10-05T12:00:00.000Z';
  const person = (id: string, name: string, title: string, org: string, score: number, band: string) => ({
    id,
    userId: u,
    displayName: name,
    currentTitle: title,
    currentOrganizationRaw: org,
    primaryEmail: `${name.split(' ')[0]!.toLowerCase()}@${org.toLowerCase()}.com`,
    emails: [`${name.split(' ')[0]!.toLowerCase()}@${org.toLowerCase()}.com`],
    sources: ['gmail'],
    tieScore: score,
    tieBand: band,
    tieExplanation: ['14 messages between you (6 from them)'],
    lastInteractionAt: at,
    interactionCount: 14,
    createdAt: at,
    updatedAt: at,
  });
  api.state.pages.push({
    changes: {
      people: [
        person(P1, 'Priya Shah', 'Product Lead', 'Stripe', 78, 'strong'),
        person(P2, 'Sam Lee', 'Engineer', 'Ramp', 45, 'warm'),
        person(P3, 'Dana Ruiz', 'Designer', 'Figma', 22, 'light'),
      ],
    },
  });
}

type Asked = { key: string; route: string; from: number; to: number };

/** Every request to the fake server from here on, with when it left and when its answer came. */
async function watch(page: Page): Promise<{ take: () => Asked[] }> {
  let log: Asked[] = [];
  const open = new Map<Request, Asked>();
  await page.route('**/__fake-orbit-api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*__fake-orbit-api/, '');
    if (!path.startsWith('/auth/google/')) {
      const a = {
        key: `${req.method()} ${path} ${req.postData() ?? ''}`,
        route: path,
        from: Date.now(),
        to: 0,
      };
      open.set(req, a);
      log.push(a);
      await new Promise((r) => setTimeout(r, LINE_MS));
    }
    await route.fallback();
  });
  const end = (req: Request) => {
    const a = open.get(req);
    if (a) a.to = Date.now();
  };
  page.on('requestfinished', end);
  page.on('requestfailed', end);
  return {
    take: () => {
      const all = log;
      log = [];
      return all;
    },
  };
}

/** The questions that were on their way twice at the same moment, each with how many times. */
function together(asked: Asked[]): string[] {
  const out = new Map<string, number>();
  for (const [i, a] of asked.entries())
    for (const b of asked.slice(i + 1))
      if (a.key === b.key && b.from < (a.to || Number.POSITIVE_INFINITY))
        out.set(a.key, (out.get(a.key) ?? 1) + 1);
  return [...out].map(([k, n]) => `${n}x ${k.slice(0, 160)}`);
}

/** A change is never shared: these are the reads a page may ask twice and get one answer for. */
const CHANGES = /\/(sync\/push|client-error|actions\/result|speed)$/;

const PAGES: { name: string; path: string; ready: (page: Page) => Promise<unknown> }[] = [
  { name: 'chat home', path: '', ready: (p) => expect(p.getByTestId('greeting')).toBeVisible() },
  {
    name: 'friends',
    path: 'friends',
    ready: (p) => expect(p.getByTestId('friend-row').first()).toBeVisible(),
  },
  {
    name: 'people list',
    path: 'people?view=list',
    ready: (p) => expect(p.getByText('Priya Shah').first()).toBeVisible(),
  },
  { name: 'people board', path: 'people?view=board', ready: (p) => p.waitForLoadState('networkidle') },
  {
    name: 'a person',
    path: `people/${P1}`,
    ready: (p) => expect(p.getByText('Priya Shah').locator('visible=true').first()).toBeVisible(),
  },
  { name: 'map', path: 'map', ready: (p) => expect(p.getByTestId('orbit-canvas')).toBeVisible() },
  {
    name: 'map, a company',
    path: 'map?reach=1&company=Stripe',
    ready: (p) => expect(p.getByTestId('orbit-canvas')).toBeVisible(),
  },
  {
    name: 'friends, what a friend sees',
    path: 'friends',
    ready: async (p) => {
      const row = p.getByTestId('friend-row').first();
      await row.getByTestId('friend-row-menu').click();
      await row.getByTestId('friend-row-preview').click();
      await expect(p.getByTestId('friend-preview-panel').getByTestId('share-preview-summary')).toBeAttached();
    },
  },
  {
    name: "friends, a friend's network",
    path: 'friends',
    ready: async (p) => {
      await p.getByTestId('friend-row').first().getByTestId('friend-search-network').click();
      await expect(
        p.getByTestId('friend-network-panel').getByTestId('friend-network-row').first(),
      ).toBeVisible();
    },
  },
  {
    name: 'friends, a group with its forum and bounties',
    path: 'friends',
    ready: async (p) => {
      await p.locator('[data-testid="group-card"][data-group="berkeley"]').getByTestId('group-open').click();
      const panel = p.getByTestId('group-members-panel');
      await expect(panel.getByTestId('group-member').first()).toBeVisible();
      await panel.getByRole('tab', { name: 'Forums' }).click();
      await expect(panel.getByTestId('forum-channel')).toBeVisible();
      await panel.getByRole('tab', { name: 'Bounties' }).click();
      await expect(panel.getByTestId('bounties')).toBeVisible();
    },
  },
  { name: 'drafts', path: 'drafts', ready: (p) => p.waitForLoadState('networkidle') },
  { name: 'discover', path: 'discover', ready: (p) => p.waitForLoadState('networkidle') },
  { name: 'settings', path: 'settings/integrations', ready: (p) => p.waitForLoadState('networkidle') },
];

test('no page asks the server the same question twice at the same moment', async ({ page }) => {
  test.setTimeout(240_000);
  const api = await withFakeApi(page);
  withFriend(api, { id: api.state.user.id, firstName: api.state.user.firstName ?? 'Maya' });
  withSchoolGroup(api, 'berkeley', {
    members: [{ name: 'Dev Shah', gradYear: 2027, shares: 6 }],
    proof: 'email',
    joined: true,
  });
  seedNetwork(api);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  const seen = await watch(page);
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  seen.take();

  const report = !!process.env.ASK_ONCE_REPORT;
  const twice: string[] = [];
  for (const at of PAGES) {
    // a full load of the address, the way a link or a reload opens it
    await page.goto(at.path);
    await at.ready(page);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);
    const asked = seen.take().filter((a) => !CHANGES.test(a.route));
    const dup = together(asked);
    if (report) {
      const counts = new Map<string, number>();
      for (const a of asked) counts.set(a.route, (counts.get(a.route) ?? 0) + 1);
      console.log(
        `ASKED ${at.name}: ${asked.length} requests; ${[...counts].map(([r, n]) => `${r} ${n}`).join(', ')}`,
      );
      for (const d of dup) console.log(`  TOGETHER ${at.name}: ${d}`);
      // when each question asked more than once left and landed, from the first request of the page
      const t0 = Math.min(...asked.map((a) => a.from));
      for (const a of asked)
        if ((counts.get(a.route) ?? 0) > 1)
          console.log(
            `  WHEN ${at.name}: ${a.route} left ${a.from - t0} ms, landed ${a.to ? a.to - t0 : '?'} ms`,
          );
    }
    twice.push(...dup.map((d) => `${at.name}: ${d}`));
  }
  if (!report) expect(twice).toEqual([]);
});
