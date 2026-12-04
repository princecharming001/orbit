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
    get(k: string): Promise<{ value: { searches?: number; people?: { memberId: string }[] } } | undefined>;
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
 * Of the people Orbit found at Plaid (the kept lookup), how many are in Orbit and how many have a chat, and today's
 * Discover searches. Counted by the found member ids: connecting LinkedIn syncs and enriches the demo's own people
 * meanwhile, which is none of this list's doing.
 */
const counts = (page: Page) =>
  page.evaluate(async () => {
    const db = (window as unknown as { __orbitDb: Db }).__orbitDb;
    const keys = (await db.kv.toArray()).map((r) => r.key);
    const feed = keys.find((k) => k.startsWith('discoverFeed:'));
    const searches = feed ? ((await db.kv.get(feed))?.value.searches ?? 0) : 0;
    const kept = keys.find((k) => k.startsWith('companyFinds:') && k.endsWith(':plaid'));
    const listed = new Set(
      ((kept ? (await db.kv.get(kept))?.value.people : undefined) ?? []).map((p) => p.memberId),
    );
    const inOrbit = new Set(
      (await db.people.toArray()).filter((p) => listed.has(p.linkedinMemberId ?? '')).map((p) => p.id),
    );
    const chats = (await db.chats.toArray()).filter((c) => inOrbit.has(c.personId)).length;
    return { listed: listed.size, people: inOrbit.size, chats, searches };
  });

async function connectLinkedIn(page: Page) {
  await page.goto('settings/integrations');
  const card = page.getByTestId('settings-linkedin-live');
  await card.getByTestId('settings-linkedin-live-connect').click();
  await expect(card.getByTestId('settings-linkedin-live-state')).toHaveText('Connected', {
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
  // the demo's people came from a LinkedIn file, so the line says so first (a student with no file is told what
  // Connect finds: CompanyPeopleFound.test.tsx)
  await expect(connect).toContainText(
    'Showing people from your LinkedIn file. Connect LinkedIn to also search people you are not connected to.',
    { timeout: 30_000 },
  );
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
  // looking added nobody of the ones it found, and took one of today's searches
  const looked = await counts(page);
  expect(looked.listed).toBeGreaterThanOrEqual(await rows.count());
  expect(looked.people).toBe(0);
  expect(looked.chats).toBe(0);
  expect(looked.searches).toBe(before.searches + 1);

  // the answer is kept: another view of the company searches nothing
  await page.reload();
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  expect((await counts(page)).searches).toBe(looked.searches);

  // Save: in People, no pipeline card
  const first = rows.first();
  await first.getByTestId('company-people-save').click();
  await expect(first.getByTestId('company-people-open')).toBeVisible({ timeout: 60_000 });
  const saved = await counts(page);
  expect(saved.people).toBe(1);
  expect(saved.chats).toBe(0);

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
