import { expect, type Page, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * No warm path, no button to press: a company nobody in the network works at lists the people Orbit finds there on
 * LinkedIn by itself (the demo's LinkedIn is the connectors mock), in place, and nobody joins People until the
 * student acts on a row. Plaid is in the mock's search pool and nowhere in the demo's network. Each row has one
 * button and a circle to pick it; the picked are acted on from the menu Find people has ("Act on 3").
 */
const SHOTS = '../../docs/qa/company-people';

type Db = {
  organizations: { put(o: object): Promise<unknown> };
  people: { toArray(): Promise<{ id: string; linkedinMemberId?: string }[]> };
  chats: { toArray(): Promise<{ personId: string }[]> };
  outbound: { toArray(): Promise<{ personId: string; status: string }[]> };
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
    // every message to them, and those that are past a draft (approved, on their way, sent)
    const messages = (await db.outbound.toArray()).filter((o) => inOrbit.has(o.personId));
    const gone = messages.filter((o) => o.status !== 'draft').length;
    return { listed: listed.size, people: inOrbit.size, chats, searches, messages: messages.length, gone };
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
  // name to LinkedIn, the degree, a circle to pick them, and one button on each row: nothing else
  await expect(rows.first().getByTestId('company-people-name')).toHaveAttribute(
    'href',
    /linkedin\.com\/in\//,
  );
  await expect(rows.first().getByTestId('company-people-degree')).toHaveText(/^(1st|2nd|3rd)$/);
  await expect(rows.first().getByTestId('company-people-action')).toHaveText(
    /^(Warm up|Write first message)$/,
  );
  await expect(rows.first().getByRole('button')).toHaveCount(1);
  await expect(rows.first().getByRole('checkbox')).toHaveAccessibleName(/^Pick .+/);
  // nothing picked: no menu, and nothing about picks on the page
  await expect(page.getByTestId('company-people-act')).toHaveCount(0);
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

  // Add to To contact, from the pick menu: in People, with one pipeline card at To contact
  const first = rows.first();
  await first.getByTestId('company-people-pick').click();
  const actOn = page.getByTestId('company-people-act');
  await expect(actOn).toHaveText('Act on 1');
  await actOn.click();
  // a real menu: the arrow keys move in it, and Escape closes it and keeps the pick
  await expect(page.getByRole('menu')).toBeVisible();
  // Warm up is in the menu: the owner changed the rule, so Orbit runs warm-ups again once LinkedIn is connected
  // (AUTO_WARMUP_ENABLED in core is on), and one press starts it for the picked
  await expect(page.getByRole('menuitem')).toHaveText([
    'Add to To contact',
    'Message on LinkedIn',
    'EmailNo addresses',
    'Warm up',
  ]);
  await expect(page.getByTestId('company-people-act-pipeline')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('company-people-write-picked')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(actOn).toHaveText('Act on 1');
  await actOn.click();
  await page.getByTestId('company-people-act-pipeline').click();
  await expect(page.getByTestId('toasts')).toContainText(/Added .+ to To contact\./);
  // the row says so quietly beside the name, and keeps its button: they can still be written to from here
  await expect(first.getByTestId('company-people-open')).toHaveText('In People', { timeout: 60_000 });
  await expect(first.getByTestId('company-people-action')).toHaveText(/^(Warm up|Write)$/);
  // the pick stays after the add (as it always did for Add to pipeline); Escape clears it
  await expect(actOn).toHaveText('Act on 1');
  await page.keyboard.press('Escape');
  await expect(actOn).toHaveCount(0);
  const saved = await counts(page);
  expect(saved.people).toBe(1);
  expect(saved.chats).toBe(1);
  expect(saved.messages).toBe(0);

  // the Map's company view: the same people as the Map's own cards, from the same kept lookup
  await page.goto('map?reach=1&company=Plaid');
  const onMap = page.getByTestId('map-company-people');
  await expect(onMap.getByTestId('cold-card').first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/map-company.png` });

  // the plan: nobody in the network there, so it lists the same people by itself; no Find button to press
  await page.getByTestId('company-plan').click();
  const plan = page.getByTestId('target-plan');
  await expect(plan.getByTestId('company-people-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(plan.getByText(/^Find people at/)).toHaveCount(0);
  await plan.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/plan-card.png` });
  expect((await counts(page)).searches).toBe(looked.searches);

  // picking several, on a phone: the list keeps to the screen, and the picks can be cleared
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`companies/${orgId}`);
  await expect(rows.nth(2)).toBeVisible({ timeout: 30_000 });
  const list = page.getByTestId('company-people-list');
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByTestId('company-people-pick-all').click();
  const shown = await rows.count();
  await expect(actOn).toHaveText(`Act on ${shown}`);
  await expect(page.getByTestId('company-people-act-count')).toHaveText(`${shown} picked`);
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Escape clears them, as unticking does
  await page.keyboard.press('Escape');
  await expect(actOn).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });

  // quick presses on three rows, then Message on LinkedIn: Send to many opens with those three, each message there
  // to read, the new ones saved on the way with a card each. Nothing is sent.
  for (const i of [0, 1, 2]) await rows.nth(i).getByTestId('company-people-pick').click();
  await expect(actOn).toHaveText('Act on 3');
  const names = await rows.getByTestId('company-people-name').allInnerTexts();
  await actOn.click();
  await page.getByTestId('company-people-write-picked').click();
  await expect(page).toHaveURL(/\/send\?batch=.+&via=linkedin$/, { timeout: 30_000 });
  const msgs = page.getByTestId('send-many-row');
  await expect(msgs).toHaveCount(3, { timeout: 60_000 });
  for (const n of names.slice(0, 3)) await expect(msgs.filter({ hasText: n })).toHaveCount(1);
  for (const m of await msgs.all()) await expect(m).toHaveAttribute('data-channel', 'linkedin');
  await expect.poll(async () => (await counts(page)).messages, { timeout: 60_000 }).toBe(3);
  const after = await counts(page);
  expect(after.people).toBe(3);
  // a card each: the two new ones got theirs on the way, the one added before keeps hers
  expect(after.chats).toBeGreaterThanOrEqual(3);
  // three drafts, and none of them approved, on its way or sent
  expect(after.gone).toBe(0);
  expect(after.searches).toBe(looked.searches);
});
