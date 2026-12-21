import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import type { FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';

/**
 * The find-people table in a chat card, signed in against the fake api, with a list like a real one: thirty new
 * people, long paths, a match and a button on every row. The card never cuts a column off (at 1280, at 700, on a
 * phone, beside a panel), nothing under it counts who is known or how far the reading got, a search over rows waits
 * under Orbit's comet without moving the table, the last card clears the composer, and the mail mark opens Orbit's
 * own draft in place. Screenshots are written only when CHAT_FIND_SHOTS names a folder.
 */
const SHOTS = process.env.CHAT_FIND_SHOTS;
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const P1 = '0b8f6a0e-1111-4c2e-8d1a-000000000001';
const P2 = '0b8f6a0e-1111-4c2e-8d1a-000000000002';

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
  api.state.status.counts = {
    people: 186,
    messages: 1240,
    threads: 300,
    ties: 410,
    goals: 0,
    chats: 0,
    drafts: 0,
  };
  api.state.pages.push({
    changes: {
      people: [
        person(P1, 'Priya Shah', 'Product Lead', 'Stripe', 78, 'strong'),
        person(P2, 'Sam Lee', 'Engineer', 'Ramp', 45, 'warm'),
      ],
    },
  });
}

const FIRST = ['Rhea', 'Jonas', 'Maya', 'Leo', 'Alexandria', 'Tom', 'Ines', 'Kofi', 'Yuki', 'Bartholomew'];
const LAST = [
  'Kapoor',
  'Weber',
  'Chen',
  'Grant',
  'Montgomery-Hughes',
  'Ito',
  'Duarte',
  'Mensah',
  'Lopez',
  'Fitzgerald',
];
const TITLES = [
  'Senior Product Manager',
  'Product Manager, Alexa Shopping',
  'Group Product Manager',
  'Founder',
];
const WHY = [
  'You both went to Cornell University and worked at Stripe',
  'Same student club: Cornell Venture Capital',
  'Open to talking with students about product careers',
];

/** Thirty new people at one company: every third has an address, and the ways in are of every kind and length. */
function sourced() {
  return Array.from({ length: 30 }, (_, i) => ({
    id: `rec_${i}`,
    name: `${FIRST[i % 10]} ${LAST[(i * 3) % 10]}`,
    title: TITLES[i % 4]!,
    org: i % 3 ? 'Amazon' : 'Amazon Web Services',
    linkedinUrl: `https://www.linkedin.com/in/p${i}`,
    source: 'unipile' as const,
    rank: 0.8,
    fit: 0.95 - i * 0.02,
    reach: 0.4,
    responsiveness: 0.5,
    reasons: [],
    headline: `${TITLES[i % 4]} at Amazon`,
    ...(i % 3 === 0
      ? { email: `p${i}@amazon.com`, emailConfidence: 'pattern' as const }
      : { emailStatus: 'not looked up' as const }),
    ...(i % 4 === 0
      ? {
          tier: 2 as const,
          bridge: { personId: P1, name: 'Priya Shah', score: 78 },
          why: 'Priya Shah worked with them at Stripe',
        }
      : i % 4 === 2
        ? { degree: 2 }
        : { tier: 3 as const, why: WHY[i % 3]! }),
  }));
}

async function signedIn(page: Page): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  seedNetwork(api);
  api.state.sourced = sourced();
  await page.goto('');
  await page
    .getByRole('button', { name: /^get started/i })
    .first()
    .click();
  await page.getByTestId('ob-age-terms').check();
  await page.getByTestId('ob-google-signin').click();
  await expect(page).toHaveURL(/\/onboarding\/1$/, { timeout: 20_000 });
  await page.getByTestId('ob-year').selectOption('2027');
  await page.getByRole('button', { name: /^continue$/i }).click();
  await page.getByTestId('ob-fn-pm').click();
  await page.getByRole('button', { name: /^continue$/i }).click();
  await page.getByTestId('ob-skip').click();
  await page.getByTestId('ob-phone-skip').click();
  await page.getByRole('button', { name: /open orbit/i }).click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
  return api;
}

/** Ask for product managers at Amazon and wait for the table in the answer. */
async function found(page: Page) {
  await page.getByTestId('composer-input').fill('find product managers at Amazon');
  await page.keyboard.press('Enter');
  const table = page.getByTestId('find-results').last();
  await expect(table).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('composer-stop')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('find-result')).toHaveCount(30);
  return table;
}

/** The card scrolled so its top is in view under the page's header. */
const toCard = (page: Page) =>
  page.evaluate(() => {
    const sc = document.querySelector('[data-testid="thread-scroll"]');
    const card = [...document.querySelectorAll('[data-testid="result-people-table"]')].pop();
    if (sc && card) sc.scrollTop += card.getBoundingClientRect().top - 110;
  });
const toEnd = (page: Page) =>
  page.evaluate(() => {
    const sc = document.querySelector('[data-testid="thread-scroll"]');
    if (sc) sc.scrollTop = sc.scrollHeight;
  });

/** Nothing in the table's box is wider than the box, and every shown cell of the first row ends inside it. */
async function fits(page: Page, at: string) {
  const table = page.getByTestId('find-results').last();
  const m = await table.evaluate((el) => {
    const row = el.querySelector('tbody tr')!;
    return {
      scroll: el.scrollWidth,
      client: el.clientWidth,
      right: el.getBoundingClientRect().right,
      cells: [...row.children]
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.width > 0)
        .map((r) => r.right),
    };
  });
  expect(m.scroll, `${at}: the table scrolls sideways ${JSON.stringify(m)}`).toBeLessThanOrEqual(
    m.client + 1,
  );
  for (const right of m.cells) expect(right, `${at}: a column is cut off`).toBeLessThanOrEqual(m.right + 1);
  await expect(table, at).not.toHaveAttribute('data-more', /.*/);
  // the match and the button are in view on the first row, inside the box
  const first = page.getByTestId('find-result').first();
  for (const part of [first.getByTestId('find-match'), first.getByTestId('find-add')]) {
    await expect(part, at).toBeVisible();
    const b = (await part.boundingBox())!;
    expect(b.x + b.width, at).toBeLessThanOrEqual(m.right + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth), at).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
}

test.describe('the find table in a chat card, with a long list', () => {
  test('fits the card at 1280, at 700, on a phone and beside a panel; nothing is said under it; it clears the composer', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signedIn(page);
    const table = await found(page);

    // the two lines that used to sit under the table are gone
    const card = page.getByTestId('result-people-table').last();
    await expect(page.getByTestId('find-split')).toHaveCount(0);
    await expect(card).not.toContainText('you already know');
    await expect(card).not.toContainText('Orbit has read');
    await expect(card).not.toContainText('Search again to read more');

    for (const [width, height, layout] of [
      [1280, 800, 'column'],
      [700, 800, 'column'],
      [390, 844, 'under'],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(table).toHaveAttribute('data-layout', new RegExp(`^${layout}`));
      await toCard(page);
      await fits(page, `${width}`);
      const first = page.getByTestId('find-result').first();
      // a long name or job is cut with an ellipsis inside its cell; the way in is in its column, or under the job
      await expect(first.getByTestId('find-name')).toBeVisible();
      await expect(
        layout === 'under'
          ? first.getByTestId('find-path-under').getByTestId('result-path')
          : first.getByTestId('result-path'),
      ).toBeVisible();
      await shot(page, `long-${width}`);

      // the last thing in the thread: at the end, the card's bottom is above the composer, not under it
      await toEnd(page);
      const cardBox = (await card.boundingBox())!;
      const dock = (await page.getByTestId('composer-dock').boundingBox())!;
      expect(cardBox.y + cardBox.height, `${width}: the card ends under the composer`).toBeLessThanOrEqual(
        dock.y,
      );
      await expect(page.getByTestId('find-result').last()).toBeInViewport();
      await shot(page, `long-${width}-end`);
    }

    // beside a panel at 1280 the chat column is narrow: the path moves under the name, and nothing is cut off
    await page.setViewportSize({ width: 1280, height: 800 });
    await toCard(page);
    await page.locator('a[data-testid="find-company"]').first().click();
    await expect(page.getByTestId('panel')).toBeVisible({ timeout: 15_000 });
    await expect(table).toHaveAttribute('data-layout', 'under');
    await toCard(page);
    await fits(page, 'beside a panel');
    await shot(page, 'long-1280-panel');
  });

  test('a search over rows already there: the comet, the rows dimmed in place, and the table does not move', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signedIn(page);
    const table = await found(page);
    await toCard(page);
    const before = (await table.boundingBox())!;

    // the next search is held until the test lets it go
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    await page.route('**/__fake-orbit-api/source/search*', async (route) => {
      await held;
      await route.fallback();
    });
    await page.getByTestId('find-filters').last().click();
    await page.getByTestId('filters-save').click();

    const busy = page.getByTestId('find-busy');
    await expect(busy).toBeVisible({ timeout: 10_000 });
    await expect(busy).toHaveText('Searching…');
    await expect(busy.getByTestId('find-comet')).toBeVisible();
    await expect(page.getByTestId('find-comet-edge')).toBeVisible();
    // the rows are still there, dimmed, and the table is where it was: nothing was put above it
    await expect(page.getByTestId('find-result')).toHaveCount(30);
    const during = (await table.boundingBox())!;
    expect(Math.abs(during.y - before.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(during.height - before.height)).toBeLessThanOrEqual(1);
    expect(await table.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.7');
    // it moves: the comet on its arc, and the one crossing the table's top edge
    const moving = () =>
      page.evaluate(() => ({
        arc: getComputedStyle(document.querySelector('[data-testid="find-comet"] .comet-arc')!).animationName,
        edge: getComputedStyle(document.querySelector('[data-testid="find-comet-edge"] .comet-edge-run')!)
          .animationName,
      }));
    expect(await moving()).toEqual({ arc: 'comet-arc', edge: 'comet-cross' });
    await shot(page, 'loading-1280');
    // with reduced motion asked for, the comet is there and still
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await moving()).toEqual({ arc: 'none', edge: 'none' });
    await expect(busy.getByTestId('find-comet')).toBeVisible();
    await shot(page, 'loading-1280-reduced-motion');
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    release();
    await expect(busy).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('find-comet-edge')).toHaveCount(0);
    await expect(page.getByTestId('find-count')).toHaveText('30 matches');
    expect(await table.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  });

  test('the mail mark opens the email to them in Orbit, over the chat: with an address, and after looking one up', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    await found(page);
    await toCard(page);
    const rows = page.getByTestId('find-result');
    const card = page.getByTestId('result-people-table').last();
    // no link anywhere in the card hands a message to the computer's mail app
    await expect(card.locator('a[href^="mailto:"]')).toHaveCount(0);
    const chatUrl = page.url();

    // someone with an address: the draft opens in a panel, they are saved on the way, and the chat stays put
    const rhea = rows.nth(0);
    await expect(rhea.getByTestId('find-email')).toHaveAttribute('title', /^Write to p0@amazon\.com/);
    await rhea.getByTestId('find-email').click();
    const panel = page.getByTestId('draft-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByTestId('draft-panel-person')).toHaveText('Rhea');
    await expect(panel).toContainText('Hi Rhea');
    expect(page.url()).toBe(chatUrl);
    expect(api.calls.filter((c) => c.route === '/source/add').at(-1)?.body).toMatchObject({
      recommendationIds: ['rec_0'],
    });
    await shot(page, 'email-draft-1280');
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(rows).toHaveCount(30);
    // pressed again, the same draft opens: never a second one
    await rhea.getByTestId('find-email').click();
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);

    // no address yet (the grey mark): the press looks it up, then opens the draft; the table stays in use meanwhile
    api.state.sourced.find((c) => c.id === 'rec_1')!.email = 'jonas@amazon.com';
    const jonas = rows.nth(1);
    await jonas.getByTestId('find-email-lookup').click();
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByTestId('draft-panel-person')).toHaveText('Jonas');
    await expect(jonas.getByTestId('find-email')).toHaveAttribute('title', /^Write to jonas@amazon\.com/);
    expect(api.calls.some((c) => c.route === '/source/email')).toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);

    // nothing found: the row says so, a line says so, and nothing opens
    const maya = rows.nth(2);
    await maya.getByTestId('find-email-lookup').click();
    await expect(maya.getByTestId('find-email-none')).toBeVisible();
    await expect(page.getByTestId('toasts')).toContainText(/No email found for .+ yet\./);
    await expect(panel).toHaveCount(0);
  });

  test('Connect in the card reads "Request sent" the moment Send request is pressed, before LinkedIn answers', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    api.state.linkedin.status = 'active';
    await found(page);
    await toCard(page);
    // LinkedIn is slow today: the save and the send each take seconds to answer
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    await page.route(/__fake-orbit-api\/(source\/add|source\/connect|drafts\/approve)/, async (route) => {
      await slow;
      await route.fallback();
    });
    const row = page.getByTestId('find-result').first();
    await expect(row.getByTestId('find-add')).toHaveText('Connect');
    await row.getByTestId('find-add').click();
    const composer = page.getByTestId('connect-composer');
    await expect(composer.getByTestId('connect-note')).toHaveValue(/Rhea/);
    await composer.getByTestId('connect-send').click();
    // at once: the composer is gone, the row says it went, and its button is gone
    await expect(composer).toHaveCount(0);
    await expect(row.getByTestId('find-requested')).toHaveText('Request sent', { timeout: 1500 });
    await expect(row.getByTestId('find-add')).toHaveCount(0);
    await shot(page, 'connect-sending');
    // LinkedIn answers: the row becomes the link to their page
    release();
    await expect(row.getByRole('link', { name: 'Request sent, open' })).toBeVisible({ timeout: 20_000 });
  });

  test('a refused request puts the row back to saved, with the reason in a toast', async ({ page }) => {
    test.setTimeout(180_000);
    const api = await signedIn(page);
    api.state.linkedin.status = 'active';
    api.state.linkedin.connectError = 'weekly_limit';
    await found(page);
    await toCard(page);
    const row = page.getByTestId('find-result').first();
    await row.getByTestId('find-add').click();
    const composer = page.getByTestId('connect-composer');
    await expect(composer.getByTestId('connect-note')).toHaveValue(/Rhea/);
    await composer.getByTestId('connect-note').fill('');
    await composer.getByTestId('connect-follow-up').fill('');
    await composer.getByTestId('connect-send').click();
    await expect(page.getByTestId('toasts')).toContainText('The request to Rhea did not go.', {
      timeout: 20_000,
    });
    await expect(row.getByRole('link', { name: 'Saved, open' })).toBeVisible();
    await expect(row.getByTestId('find-requested')).toHaveCount(0);
  });
});
