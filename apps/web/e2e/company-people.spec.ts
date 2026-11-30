import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * No warm path, no button to press: a company nobody in the network works at lists the people Orbit finds there on
 * LinkedIn by itself (the demo's LinkedIn is the connectors mock), in place, and nobody joins People until the
 * student acts on a row. Plaid is in the mock's search pool and nowhere in the demo's network.
 */
const SHOTS = '../../docs/qa/company-people';

type Db = {
  organizations: { put(o: object): Promise<unknown> };
  people: { toArray(): Promise<{ id: string; linkedinMemberId?: string }[]> };
  chats: { toArray(): Promise<{ personId: string }[]> };
  kv: {
    get(k: string): Promise<{ value: { searches?: number } } | undefined>;
    toArray(): Promise<{ key: string }[]>;
  };
};

async function addPlaid(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
    await db.organizations.put({
      id: 'org_e2e_plaid',
      name: 'Plaid',
      nameNormalized: 'plaid',
      domains: ['plaid.com'],
    });
    return 'org_e2e_plaid';
  });
}

/**
 * The people a LinkedIn search found who are in Orbit now (the mock's member ids), their chats, and today's Discover
 * searches. Counted by member id: connecting LinkedIn syncs the demo's own new connections in meanwhile.
 */
const counts = (page: Page) =>
  page.evaluate(async () => {
    const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
    const feed = (await db.kv.toArray()).find((r) => r.key.startsWith('discoverFeed:'));
    const searches = feed ? ((await db.kv.get(feed.key))?.value.searches ?? 0) : 0;
    const found = new Set(
      (await db.people.toArray())
        .filter((p) => (p.linkedinMemberId ?? '').startsWith('demo-search-'))
        .map((p) => p.id),
    );
    const chats = (await db.chats.toArray()).filter((c) => found.has(c.personId)).length;
    return { people: found.size, chats, searches };
  });

async function connectLinkedIn(page: Page) {
  await page.goto('settings/integrations');
  const card = page.getByTestId('settings-linkedin-live');
  await card.getByTestId('settings-linkedin-live-connect').click();
  await expect(card.getByTestId('settings-linkedin-live-status')).toContainText(/Connected/, {
    timeout: 60_000,
  });
}

test('a company with no warm path: people there, listed without a click, added only by an action', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await loadDemo(page);
  const orgId = await addPlaid(page);

  // LinkedIn not connected: one line and Connect, never a dead end
  await page.goto(`companies/${orgId}`);
  const connect = page.getByTestId('company-people-connect');
  await expect(connect).toContainText('Connect LinkedIn and Orbit finds people at Plaid.', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('company-people-connect-action')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/company-before-connect.png`, fullPage: true });

  await connectLinkedIn(page);
  const before = await counts(page);
  await page.goto(`companies/${orgId}`);
  const rows = page.getByTestId('company-people-row');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  expect(await rows.count()).toBeGreaterThan(1);
  // name to LinkedIn, the degree, one action and a quiet Save on each row
  await expect(rows.first().getByTestId('company-people-name')).toHaveAttribute(
    'href',
    /linkedin\.com\/in\//,
  );
  await expect(rows.first().getByTestId('company-people-degree')).toHaveText(/^(1st|2nd|3rd)$/);
  await expect(rows.first().getByTestId('company-people-action')).toHaveText(
    /^(Warm up|Write first message)$/,
  );
  await expect(rows.first().getByTestId('company-people-save')).toHaveText('Save');
  expect(await page.getByTestId('company-page').innerText()).not.toMatch(/[–—!]/);
  await page.screenshot({ path: `${SHOTS}/company-after.png`, fullPage: true });
  // looking added nobody, and took one of today's searches
  const looked = await counts(page);
  expect(looked.people).toBe(before.people);
  expect(looked.chats).toBe(before.chats);
  expect(looked.searches).toBe(before.searches + 1);

  // the answer is kept: another view of the company searches nothing
  await page.reload();
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  expect((await counts(page)).searches).toBe(looked.searches);

  // Save: in People, no pipeline card
  const first = rows.first();
  await first.getByTestId('company-people-save').click();
  await expect(first.getByTestId('company-people-open')).toBeVisible({ timeout: 15_000 });
  const saved = await counts(page);
  expect(saved.people).toBe(before.people + 1);
  expect(saved.chats).toBe(before.chats);

  // the Map's company view: the same list, from the same kept lookup
  await page.goto('map?reach=1&company=Plaid');
  const onMap = page.getByTestId('map-company-people');
  await expect(onMap.getByTestId('company-people-row').first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/map-company.png` });

  // the plan: nobody in the network there, so it lists the same people by itself; no Find button to press
  await page.getByTestId('company-plan').click();
  const plan = page.getByTestId('target-plan');
  await expect(plan.getByTestId('company-people-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(plan.getByText(/^Find people at/)).toHaveCount(0);
  await plan.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/plan-card.png` });
  expect((await counts(page)).searches).toBe(looked.searches);
});
