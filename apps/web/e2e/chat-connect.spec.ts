import { expect, type Page, test } from '@playwright/test';
import { DEMO_TIME, openDemo } from './helpers';

/**
 * Connecting LinkedIn and Gmail from the chat, and live LinkedIn (Unipile) plus warm intros (Village) across the app.
 * The demo runs on the mock connector, so connect, sync, mutual connections and warm intros all work with no keys
 * and no network; every test checks that nothing reached the connector proxy or the providers.
 */

/** A Tuesday morning (the demo is laid out on business days around "now"), no popups, and a log of requests. */
async function prep(page: Page): Promise<string[]> {
  await page.clock.install({ time: new Date(DEMO_TIME) });
  await page.addInitScript(() => {
    window.open = () => null;
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  const external: string[] = [];
  page.on('request', (r) => {
    // a call to the providers themselves; an app's logo from the icon service does not reach them
    const url = r.url();
    if (/orbit-connectors|unipile|village/i.test(url) && !url.startsWith('https://icons.duckduckgo.com/'))
      external.push(url);
  });
  return external;
}

/** Load the demo and wait for it, wherever the demo lands. */
async function loadDemo(page: Page): Promise<string[]> {
  const external = await prep(page);
  await openDemo(page);
  await expect(page.getByTestId('demo-banner')).toBeVisible();
  return external;
}

const composer = (page: Page) => page.getByTestId('composer-input');
async function ask(page: Page, text: string) {
  await expect(page.getByTestId('composer-stop')).toHaveCount(0);
  await composer(page).fill(text);
  await page.keyboard.press('Enter');
}

/** The chat home for the loaded account. */
async function chatHome(page: Page) {
  await page.goto('');
  await expect(page.getByTestId('greeting')).toBeVisible();
}

test.describe('Connect LinkedIn and Gmail, live LinkedIn and warm intros', () => {
  test.setTimeout(150_000);

  test('the demo: no connect strip, and the LinkedIn widget connects live with no popup', async ({
    page,
  }) => {
    const external = await loadDemo(page);
    await chatHome(page);
    await expect(page.getByTestId('chips')).toBeVisible();
    // the sample student has nothing to connect
    await expect(page.getByTestId('connect-strip')).toHaveCount(0);
    await ask(page, 'connect my linkedin');
    const widget = page.getByTestId('setup-linkedin');
    await expect(widget).toBeVisible();
    await expect(widget).toContainText('Connect your LinkedIn');
    // the export is the secondary path
    await expect(widget.getByTestId('linkedin-dropzone')).toHaveCount(0);
    await widget.getByTestId('linkedin-live-connect').click();
    await expect(widget.getByTestId('linkedin-done')).toContainText('4 people added', { timeout: 30_000 });
    await expect(widget.getByTestId('linkedin-live-connected')).toContainText('Synced live');
    await expect(widget).toContainText('LinkedIn is connected');
    await widget.getByTestId('linkedin-live-sync').click();
    await expect(widget.getByTestId('linkedin-done')).toContainText('0 people added', { timeout: 30_000 });
    expect(external).toEqual([]);
  });

  test('the demo: Settings connects, syncs and disconnects LinkedIn (live), and shows warm intros on', async ({
    page,
  }) => {
    const external = await loadDemo(page);
    await page.goto('settings/integrations');
    const card = page.getByTestId('settings-linkedin-live');
    await expect(card).toContainText('LinkedIn');
    await card.getByTestId('settings-linkedin-live-connect').click();
    await expect(card.getByTestId('settings-linkedin-live-state')).toHaveText('Connected', {
      timeout: 30_000,
    });
    // Manage opens LinkedIn's panel: where it stands in full, Sync now and Disconnect
    await card.getByTestId('settings-linkedin-live-manage').click();
    const panel = page.getByTestId('settings-linkedin-live-panel');
    await expect(panel.getByTestId('settings-linkedin-live-status')).toContainText(
      /Connected · \d+ connections · last synced/,
    );
    await panel.getByTestId('settings-linkedin-live-sync').click();
    await expect(page.getByTestId('toasts')).toContainText('LinkedIn synced: 0 new', { timeout: 30_000 });
    await panel.getByTestId('settings-linkedin-live-disconnect').click();
    const confirm = page.getByTestId('settings-linkedin-live-confirm');
    await expect(confirm).toContainText('Everyone already in Orbit stays');
    await page.getByTestId('settings-linkedin-live-confirm-disconnect').click();
    // the confirm closes and the panel stays: LinkedIn is not connected any more
    await expect(panel.getByTestId('settings-linkedin-live-status')).toHaveCount(0);
    await expect(panel.getByTestId('settings-linkedin-live-panel-connect')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(card.getByTestId('settings-linkedin-live-state')).toHaveCount(0);
    await expect(card.getByTestId('settings-linkedin-live-connect')).toBeVisible();
    // the people stay (the list shows everyone; the board only people with a chat)
    await page.goto('people?view=list');
    await expect(page.getByText('Priya Raman').filter({ visible: true }).first()).toBeVisible();
    // Village is no longer a Settings row
    await page.goto('settings/integrations');
    await expect(page.getByTestId('settings-warm-intros-status')).toHaveCount(0);
    expect(external).toEqual([]);
  });

  test('the demo: the routes card shows warm intros for a Stripe person and for Stripe itself', async ({
    page,
  }) => {
    const external = await loadDemo(page);
    await chatHome(page);
    await ask(page, 'warm intro to Daniel Okafor');
    const routes = page.getByTestId('result-routes').last();
    await expect(routes).toBeVisible();
    // the route the Warm-intro service also knows is drawn as the Map draws it, from You to Daniel, the service's word
    // on it said on the route (warmIntros introWay), never "warm" in one place only
    const warm = routes.getByTestId('reach-village').first();
    await expect(warm).toContainText(/Warm-intro service: (knows them|through one person|a long way in)/);
    const route = routes
      .getByTestId('reach-path')
      .filter({ has: page.getByTestId('reach-village') })
      .first();
    // a route that is not the open one opens on its ring, into the timeline from You
    if ((await route.getAttribute('data-selected')) !== 'true')
      await route.locator('[data-route-pick]').click();
    await expect(route.getByTestId('reach-you')).toBeVisible();
    await expect(route.getByTestId('reach-hop-name').last()).toHaveText('Daniel Okafor');
    await ask(page, 'warm intro to Stripe');
    const company = page.getByTestId('result-company').last();
    await expect(company).toBeVisible();
    // CH-15, and CA-20: a way in to Stripe leads with the answer, then draws each person it reaches once, each with how
    // the student gets to them, and keeps "Warm intros" for an intro that adds a person, so no intro repeats a row.
    // The five are the ones that fit what the student wants (F-3): Maya, who they know directly and who went to their
    // school, then the people she reaches who are alums (Priya Ahmed, Elena Garcia, Yuki Lopez) and Felix Garcia through
    // Ines. Amara, a product designer who is not an alum, is a warm intro on the map, not one of the five.
    await expect(company.getByTestId('company-intro-line')).toContainText(/way in/);
    const showAll = company.getByRole('button', { name: /^Show all/ });
    if (await showAll.count()) await showAll.click();
    const rows = company.getByTestId('company-ways').locator('li');
    const names = await rows.evaluateAll((els) => els.map((e) => e.querySelector('a')?.textContent ?? ''));
    expect(new Set(names).size).toBe(names.length);
    expect(names[0]).toBe('Maya Chen');
    for (const name of ['Maya Chen', 'Priya Ahmed', 'Elena Garcia', 'Yuki Lopez', 'Felix Garcia'])
      expect(names).toContain(name);
    // each name opens the profile, and the tie is on the row: how the student reaches them
    for (const row of await rows.all()) {
      await expect(row.locator('a').first()).toHaveAttribute('href', /\/people\/p/);
      await expect(row.getByTestId('company-way-how')).not.toBeEmpty();
    }
    // what is left under Warm intros repeats nobody above, and its path is drawn as faces joined by arrows,
    // ending at the company
    const warmRows = company.getByTestId('warm-intros').getByTestId('warm-intro');
    const left = await company.getByTestId('warm-intros').allInnerTexts();
    for (const name of names) expect(left.join(' '), `${name} again under Warm intros`).not.toContain(name);
    for (const intro of await warmRows.all())
      await expect(intro.getByTestId('warm-intro-path').getByRole('listitem').last()).toHaveText('Stripe');
    // the intros themselves are one tap away: the card's map button lists them, each path ending at Stripe
    await company.getByTestId('company-see-all').click();
    const intros = page.getByTestId('map-warm-intros').getByTestId('map-warm-intro');
    await expect(intros.first()).toContainText('→ Stripe', { timeout: 30_000 });
    await expect(intros.filter({ hasText: 'Amara Adeyemi' })).not.toHaveCount(0);
    expect(external).toEqual([]);
  });

  test('the demo: a person page shows mutual connections, and the map shows warm intros you can act on', async ({
    page,
  }) => {
    const external = await loadDemo(page);
    // p9 is Maya Chen at Stripe in the demo
    await page.goto('people/p9');
    const mutuals = page.getByTestId('person-mutuals');
    await expect(mutuals).toContainText('Mutual connections');
    // her closest Stripe colleagues by tie score: a LinkedIn-connected alum ranks above a single unanswered email
    await expect(mutuals.getByTestId('person-mutual').filter({ hasText: 'Priya Ahmed' })).toBeVisible();
    // p1 is Daniel Okafor at Stripe
    await page.goto('map?reach=p1');
    // Village's warm intros join the routes: a tag on the route through the same person, or a route of their own
    const tagged = page.getByTestId('reach-path').filter({ has: page.getByTestId('reach-village') });
    const extra = page.getByTestId('map-warm-intro');
    await expect(tagged.or(extra).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/^Warm intros/)).toHaveCount(0);
    const ask = (await tagged.count())
      ? tagged.first().getByTestId('reach-path-action')
      : extra.first().getByTestId('map-warm-intro-ask');
    await ask.click();
    // the request opens over the map, ready to read and send
    await expect(page.getByTestId('next-panel')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('next-panel-title')).toHaveText(/^Ask \w+ for an intro$/);
    await expect(page).toHaveURL(/\/map\?.*next=/);
    await page.goto('map?reach=1&company=Stripe');
    await expect(page.getByTestId('map-warm-intros').getByTestId('map-warm-intro').first()).toContainText(
      '→ Stripe',
      { timeout: 30_000 },
    );
    expect(external).toEqual([]);
  });

  test('a fresh account: the strip shows LinkedIn and Gmail missing, and Connect posts the widget', async ({
    page,
  }) => {
    const external = await prep(page);
    await page.goto('');
    await page.waitForFunction(() => !!(window as unknown as { __orbitDb?: unknown }).__orbitDb);
    await page.evaluate(async () => {
      const db = (
        window as unknown as {
          __orbitDb: Record<'users' | 'settings' | 'kv', { put(row: unknown): Promise<unknown> }>;
        }
      ).__orbitDb;
      const now = new Date().toISOString();
      await db.users.put({
        id: 'u_fresh',
        email: 'jamie@umich.edu',
        fullName: 'Jamie Fresh',
        firstName: 'Jamie',
        lastName: 'Fresh',
        school: 'University of Michigan',
        majors: [],
        timezone: 'America/New_York',
        onboardingStep: 11,
        onboardingCompletedAt: now,
        createdAt: now,
      });
      await db.settings.put({
        userId: 'u_fresh',
        briefTimeLocal: '07:00',
        briefChannels: ['in_app'],
        quietDays: [],
        weeklyOutreachTarget: 4,
        dailySendCapGmail: 15,
        dailySendCapLinkedin: 10,
        perPersonCooldownHours: 72,
        maxBumps: 2,
        tonePreset: 'warm',
        warmUpEnabled: true,
        warmUpDays: 4,
      });
      await db.kv.put({ key: 'currentUserId', value: 'u_fresh' });
    });
    await chatHome(page);
    const strip = page.getByTestId('connect-strip');
    await expect(strip).toBeVisible();
    await expect(strip).toContainText('Connect your apps');
    await expect(page.getByTestId('connect-status-linkedin')).toHaveText(/Not connected/);
    // this build has no Google sign-in set up: Gmail is coming soon, with nothing to press
    await expect(page.getByTestId('connect-status-google')).toHaveText(/Coming soon/);
    await expect(page.getByTestId('connect-gmail')).toHaveCount(0);
    // an empty account has no line under the greeting: the strip says what to connect
    await expect(page.getByTestId('home-status')).toHaveCount(0);
    await page.getByTestId('connect-linkedin').click();
    await expect(page.getByTestId('turn-user').last()).toHaveText('Connect my LinkedIn.');
    await expect(page.getByTestId('setup-linkedin')).toBeVisible();
    // with a Google client id set, Gmail can be connected, and Connect Gmail posts the Gmail widget
    await page.evaluate(() =>
      localStorage.setItem(
        'orbit.prefs.v1',
        JSON.stringify({ googleClientId: 'e2e.apps.googleusercontent.com' }),
      ),
    );
    await page.reload();
    await chatHome(page);
    await expect(page.getByTestId('connect-status-google')).toHaveText(/Not connected/);
    await page.getByTestId('connect-gmail').click();
    await expect(page.getByTestId('setup-google')).toBeVisible();
    // dismissed, it stays away
    await chatHome(page);
    await page.getByTestId('connect-strip-dismiss').click();
    await expect(page.getByTestId('connect-strip')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('greeting')).toBeVisible();
    await expect(page.getByTestId('connect-strip')).toHaveCount(0);
    expect(external).toEqual([]);
  });
});
