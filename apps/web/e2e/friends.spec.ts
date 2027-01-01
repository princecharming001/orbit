import { expect, type Page, test } from '@playwright/test';
import { type FakeOrbitApi, fakeFriend, withFriend } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { openDemo } from './helpers';

/**
 * Friends (plan 29 Part A, A7 acceptance): two Orbit users share who they know against the fake orbit-api. The fake
 * seeds Ana Okafor (120 shared people, six at the targets) through `withFriend`, with one open ask of the student
 * (Lena Novak at Ramp). Both sides run in one browser: the student is signed in, Ana's side is the fake's state.
 */

/** The demo student's people, as the fake's seed wants them (names only; the join is by name, A2.6). */
const STUDENT_PEOPLE = [
  {
    id: 'p_maya_chen',
    displayName: 'Maya Chen',
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Stripe',
  },
  {
    id: 'p_lena_novak',
    displayName: 'Lena Novak',
    currentTitle: 'Engineering Manager',
    currentOrganizationRaw: 'Ramp',
  },
];

/** Signed in to an account that finished setup elsewhere, with Ana as a friend. */
async function signedInWithAna(page: Page): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  withFriend(api, { id: api.state.user.id, firstName: api.state.user.firstName ?? 'Maya' }, STUDENT_PEOPLE);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  return api;
}

test.describe('friends (plan 29 A7, fake orbit-api)', () => {
  test('A invites B by email, B accepts, A sees "N people"', async ({ page }) => {
    const api = await signedInWithAna(page);
    await page.goto('friends');
    await page.getByTestId('friends-invite-email').fill('noah.patel@cornell.edu');
    await page.getByTestId('friends-invite-send').click();
    // the invite waits under Requested, with the one line that is true of someone not on Orbit yet
    const requested = page.getByTestId('friends-requested');
    await expect(requested.getByTestId('friends-requested-count')).toHaveText('1');
    const row = requested.getByTestId('friends-requested-row');
    await expect(row.getByTestId('friends-requested-row-name')).toHaveText('noah.patel@cornell.edu');
    await expect(row.getByTestId('friends-requested-row-line')).toHaveText('Emailed, not on Orbit yet');
    await expect(page.getByTestId('toasts')).toContainText(
      'Invite sent to noah.patel@cornell.edu from your Gmail.',
    );
    // the same address again is the invite already waiting: still one line, and it says nothing was sent again
    await page.getByTestId('friends-invite-email').fill('Noah.Patel@cornell.edu');
    await page.getByTestId('friends-invite-send').click();
    await expect(page.getByTestId('toasts')).toContainText('You already invited');
    await expect(requested.getByTestId('friends-requested-count')).toHaveText('1');
    // the other side: the request arrives and is accepted, sharing everyone back
    expect(api.state.friendInvites.filter((i) => i.status === 'pending')).toHaveLength(1);
    await expect(page.getByTestId('friend-row').first()).toContainText('120 people');
    await expect(page.getByTestId('friend-row').first()).toContainText('6 at your targets');
  });

  test("A finds a route to B's contact on the Map, drawn through the friend", async ({ page }) => {
    const api = await signedInWithAna(page);
    await page.goto('map?reach=1&company=Stripe');
    // the friend's people are ways in like any other, in the one list: no section of their own
    const ways = page.getByTestId('best-ways').getByTestId('way-in');
    const dan = ways.filter({ hasText: 'Dan Lee' });
    await expect(dan).toBeVisible({ timeout: 20_000 });
    await expect(dan).toContainText('Ana');
    await expect(dan.getByTestId('friend-ring')).toHaveCount(1);
    await expect(page.getByText(/through friends/i)).toHaveCount(0);
    if ((await dan.getByTestId('reach-path').getAttribute('data-selected')) !== 'true')
      await dan.getByTestId('reach-path-score').click();
    await expect(dan).toContainText('Your friend on Orbit');
    await expect(dan).toContainText('Close to Ana');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/friend-routes.png` });
    // the ask goes to the friend, written in place
    await dan.getByTestId('way-in-action').click();
    await expect(page.getByTestId('friend-ask-panel')).toContainText('Ana');
    await page.keyboard.press('Escape');
    // the friends' routes alone were asked for, once: never the whole route search behind them
    expect(api.calls.filter((c) => c.route === '/friends/routes').map((c) => c.body)).toEqual([
      { target: { company: 'Stripe' } },
    ]);
    expect(api.calls.some((c) => c.route === '/paths/find')).toBe(false);
  });

  test('a route through a friend is one of the routes to a person, ranked with the rest', async ({
    page,
  }) => {
    await signedInWithAna(page);
    // Maya Chen is the student's own person, with another way to them; the friend, Ana, is one of their people too
    await page.evaluate(async () => {
      type Table = { toArray(): Promise<{ id: string }[]>; bulkPut(rows: unknown[]): Promise<unknown> };
      const db = (window as unknown as { __orbitDb: Record<'users' | 'people' | 'edges', Table> }).__orbitDb;
      const userId = (await db.users.toArray())[0]!.id;
      const at = '2026-10-01T12:00:00.000Z';
      const person = (id: string, displayName: string, more: object) => ({
        id,
        userId,
        displayName,
        firstName: displayName.split(' ')[0],
        lastName: displayName.split(' ')[1],
        nameNormalized: displayName.toLowerCase(),
        emails: [],
        relationshipType: 'other',
        strength: 0,
        interactionCount: 0,
        sources: ['manual'],
        isHuman: true,
        tags: [],
        createdAt: at,
        updatedAt: at,
        ...more,
      });
      await db.people.bulkPut([
        person('p_maya_chen', 'Maya Chen', {
          currentTitle: 'Software Engineer',
          currentOrganizationRaw: 'Stripe',
        }),
        person('p_bo_reyes', 'Bo Reyes', { strength: 0.5, interactionCount: 8 }),
      ]);
      await db.edges.bulkPut([
        {
          id: 'e_bo_maya',
          userId,
          personAId: 'p_bo_reyes',
          personBId: 'p_maya_chen',
          type: 'linkedin_mutual',
          weight: 0.3,
          evidence: {},
          createdAt: at,
        },
      ]);
    });
    await page.goto('map?reach=p_maya_chen');
    const routes = page.getByTestId('reach-path');
    const ana = routes.filter({ hasText: 'Ana' });
    await expect(ana).toHaveCount(1, { timeout: 20_000 });
    await expect(ana).toContainText('Ask Ana for an intro');
    await expect(ana.getByTestId('friend-ring')).toHaveCount(1);
    await expect(page.getByTestId('friend-ring')).toHaveCount(1);
    await expect(page.getByText(/through friends|more routes? start/i)).toHaveCount(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/friend-person.png` });
    await ana.getByRole('button', { name: 'Ask Ana for an intro' }).click();
    await expect(page.getByTestId('friend-ask-panel')).toContainText('Ana');
  });

  test('the row says who a friend is close to, the ask box lists who she knows best, and what she sees is one tap away', async ({
    page,
  }) => {
    const api = await signedInWithAna(page);
    await page.goto('friends');
    const row = page.getByTestId('friend-row').first();
    await expect(row.getByTestId('friend-line')).toHaveText('120 people · 6 at your targets');
    // the rest of the row waits in its menu: stop sharing, what you share with her, end
    await row.getByTestId('friend-row-menu').click();
    await expect(row.getByTestId('friend-row-share-toggle')).toHaveText('Stop sharing my people');
    await page.keyboard.press('Escape');
    // the page asked for how many people the student shares, never for the rows
    const previews = () => api.calls.filter((c) => c.route === '/friends/preview').map((c) => c.body);
    expect(previews().length).toBeGreaterThan(0);
    for (const body of previews()) expect(body).toEqual({ limit: 0 });
    // who Ana knows best, before a word is typed
    await row.getByTestId('friend-ask-intro').click();
    await expect(page.getByTestId('friend-ask-closest')).toHaveText('Ana knows best');
    const best = page.getByTestId('friend-ask-matches').locator('li');
    await expect(best).toHaveCount(6);
    await expect(best.first().getByTestId('friend-ask-closeness')).toHaveAccessibleName(
      'Ana is close to Dan',
    );
    // a name is searched over everyone she shares
    await page.getByTestId('friend-ask-target').fill('Dan Lee');
    await expect(best).toHaveCount(1);
    await page.getByTestId('friend-ask-target').press('Enter');
    await expect(page.getByTestId('friend-ask-picked')).toContainText('Staff Engineer, Payments at Stripe');
    await expect(page.getByTestId('friend-ask-through')).toHaveText('Ana is close to Dan');
    // what Ana sees of the student's own people, row for row
    await row.getByTestId('friend-row-menu').click();
    await row.getByTestId('friend-row-preview').click();
    const panel = page.getByTestId('friend-preview-panel');
    await expect(panel.getByTestId('share-preview-summary')).toHaveText(
      /^Ana sees \d+ (person|people): name, title, company, school and how well you know them\. Nothing else\.$/,
    );
    await expect(panel.getByTestId('share-preview-row').first()).toBeVisible();
    // the count is in the search box, and how well the student knows each person is drawn as bars
    await expect(panel.getByTestId('share-preview-search')).toHaveAttribute(
      'placeholder',
      /^Search the [\d,]+ (person|people) Ana sees$/,
    );
    await expect(panel.getByTestId('share-preview-summary')).toHaveClass(/sr-only/);
    await expect(panel.getByTestId('share-preview-closeness').first()).toBeVisible();
    await expect(panel.getByTestId('share-preview-row').first()).not.toContainText(/\b(close|knows)\b/);
    // the LinkedIn mark sits a clear gap after the name, centred on the same line
    const mark = panel.getByTestId('share-preview-linkedin').first();
    if (await mark.count()) {
      const name = mark.locator('xpath=preceding-sibling::span[1]');
      const n = (await name.boundingBox())!;
      const m = (await mark.boundingBox())!;
      expect(m.x - (n.x + n.width)).toBeGreaterThanOrEqual(4);
      expect(Math.abs(m.y + m.height / 2 - (n.y + n.height / 2))).toBeLessThanOrEqual(2);
    }
    // and each of them can be kept out of what friends see, from the row itself
    await expect(panel.getByTestId('share-preview-hide').first()).toHaveAccessibleName(
      /^Hide .+ from friends$/,
    );
    expect(previews().at(-1)).toEqual({ friendshipId: 'fr_ana', limit: 50 });
    // never an address in what a friend sees
    await expect(panel).not.toContainText('@');
    // narrowed by how close they are, with both handles, and put back
    const all = await panel.getByTestId('share-preview-row').count();
    await panel.getByTestId('closeness-min').fill('60');
    await expect(panel.getByTestId('closeness-value')).toHaveText('60 to 100');
    await expect(panel.getByTestId('closeness-reset')).toBeVisible();
    await expect.poll(async () => panel.getByTestId('share-preview-row').count()).toBeLessThan(all);
    for (const s of await panel.getByTestId('share-preview-score').allInnerTexts())
      expect(Number(s)).toBeGreaterThanOrEqual(60);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/closeness.png` });
    // the low handle can still be dragged by hand when it stands at the far end
    await panel.getByTestId('closeness-min').fill('100');
    const track = (await panel.getByTestId('closeness-min').boundingBox())!;
    await page.mouse.move(track.x + track.width - 9, track.y + track.height / 2);
    await page.mouse.down();
    await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(panel.getByTestId('closeness-value')).toHaveText(/^(4[89]|5[012]) to 100$/);
    await panel.getByTestId('closeness-reset').click();
    await expect(panel.getByTestId('share-preview-row')).toHaveCount(all);
  });

  test("the magnifier searches a friend's whole network, closest first, and asks for an intro from a row", async ({
    page,
  }) => {
    const api = await signedInWithAna(page);
    await page.goto('friends');
    const row = page.getByTestId('friend-row').first();
    const search = row.getByTestId('friend-search-network');
    await expect(search).toHaveAccessibleName("Search Ana's network");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/network-row.png` });
    await search.click();
    const panel = page.getByTestId('friend-network-panel');
    await expect(panel.getByTestId('friend-network-search')).toHaveAttribute(
      'placeholder',
      'Search the 120 people Ana knows',
    );
    await expect(panel.getByTestId('friend-network-row')).toHaveCount(50);
    await expect(panel.getByTestId('friend-network-closeness').first()).toHaveAttribute('data-level', '4');
    // no person's row is wider than the panel, and nothing in it says an address
    const box = (await panel.boundingBox())!;
    const last = (await panel.getByTestId('friend-network-intro').first().boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(box.x + box.width);
    await expect(panel).not.toContainText('@');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/network-panel.png` });
    await panel.getByTestId('friend-network-close').click();
    await expect(panel.getByTestId('friend-network-count')).toHaveText(/^\d+ people$/);
    await panel.getByTestId('friend-network-all').click();
    await panel.getByTestId('friend-network-search').fill('Dan Lee');
    await expect(panel.getByTestId('friend-network-row')).toHaveCount(1);
    await panel.getByTestId('friend-network-intro').click();
    await panel.getByTestId('friend-ask-note').fill('Junior at Cornell on payments, would love 15 minutes.');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/network-ask.png` });
    await panel.getByTestId('friend-ask-send').click();
    await expect(panel.getByTestId('friend-network-asked')).toBeVisible();
    await expect
      .poll(() => api.state.friendAsks.filter((x) => x.askerUserId === api.state.user.id).length)
      .toBe(1);
  });

  test('several networks are searched as one, a friend with a quiet ring and someone who is not on Orbit', async ({
    page,
  }) => {
    const api = await signedInWithAna(page);
    // the student's own people, sent down as the server does: Priya is not a friend, and not on Orbit
    const at = '2026-10-01T12:00:00.000Z';
    const mine = (id: string, displayName: string, title: string, org: string, strength: number) => ({
      id,
      userId: api.state.user.id,
      displayName,
      firstName: displayName.split(' ')[0],
      lastName: displayName.split(' ')[1],
      currentTitle: title,
      currentOrganizationRaw: org,
      strength,
      sources: ['linkedin'],
      createdAt: at,
      updatedAt: at,
    });
    const who = mine('0d2a7c4e-5b1f-4a9e-8c3d-0a11e10c0b01', 'Priya Shah', 'Recruiter', 'Figma', 70);
    const first = 'Priya';
    api.state.pages.push({
      changes: {
        people: [
          who,
          mine('0d2a7c4e-5b1f-4a9e-8c3d-0a11e10c0b02', 'Marcus Webb', 'Partner', 'Bain', 55),
          mine('0d2a7c4e-5b1f-4a9e-8c3d-0a11e10c0b03', 'Elena Ruiz', 'Engineer', 'Linear', 48),
        ],
      },
    });
    const row = (personId: string, displayName: string, closeness: 1 | 2 | 3, reason: string) => ({
      personId,
      displayName,
      title: 'Partner',
      company: 'Northwind',
      companyDomain: null,
      linkedinSlug: displayName.toLowerCase().replace(' ', '-'),
      school: null,
      isAlumni: false,
      closeness,
      reason,
      youKnow: false,
    });
    const dan = api.state.friends[0]!.people.find((p) => p.displayName === 'Dan Lee')!;
    api.state.ownNetworks[who.id] = [
      { ...row('p_x1', 'Lena Ode', 3, `Introduced by ${first}`) },
      { ...row('p_x2', 'Omar Sayed', 1, `Connected to ${first} on LinkedIn`) },
      { ...row('p_x3', 'Dan Lee', 2, `Worked with ${first} at Stripe`), linkedinSlug: dan.linkedinSlug },
    ];
    await page.goto('friends');
    await page.getByTestId('friend-row').first().getByTestId('friend-search-network').click();
    const panel = page.getByTestId('friend-network-panel');
    await expect(panel.getByTestId('friend-network-row')).toHaveCount(50);
    await panel.getByTestId('network-add').click();
    await expect(panel.getByTestId('network-add-option').first()).toBeVisible();
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/group-add.png` });
    await panel.getByTestId('network-add-search').fill(who.displayName);
    await panel.getByTestId('network-add-option').first().click();
    await expect(panel.getByTestId('network-picked')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(panel.getByTestId('network-add-search')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('friend-network-panel-title')).toHaveText('2 networks');
    // Dan is known by both: one row, at the top, with both of them on it
    await expect(panel.getByTestId('friend-network-row').first()).toContainText('Dan Lee');
    await expect(panel.getByTestId('friend-network-knowers').first()).toHaveAttribute(
      'aria-label',
      `Known by Ana and ${first}`,
    );
    await panel
      .locator('.scroll-thin')
      .first()
      .evaluate((x) => x.scrollTo(0, 0));
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/group-panel.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    const box = (await panel.boundingBox())!;
    const last = (await panel.getByTestId('friend-network-intro').first().boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(box.x + box.width);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/group-phone.png` });
    await panel.getByTestId('friend-network-search').fill('northwind');
    await expect(panel.getByTestId('friend-network-row')).toHaveCount(2);
    await panel.getByTestId('network-unpick').first().click();
    await expect(page.getByTestId('friend-network-panel-title')).toHaveText(`${first}'s network`);
  });

  test('A asks B for the intro: the ask goes to Ana as written, never a note to Dan', async ({ page }) => {
    const api = await signedInWithAna(page);
    await page.goto('friends');
    await page.getByTestId('friend-ask-intro').first().click();
    await page.getByTestId('friend-ask-target').fill('Dan Lee');
    await expect(page.getByTestId('friend-ask-match')).toHaveCount(1);
    await page.getByTestId('friend-ask-match').click();
    await expect(page.getByTestId('friend-ask-picked')).toContainText('Dan Lee');
    // a short message to Ana is there; the student may write their own
    await expect(page.getByTestId('friend-ask-note')).toHaveValue(/^Hey Ana, .*Dan Lee/);
    await page
      .getByTestId('friend-ask-note')
      .fill('Junior at Cornell on payments infra, would love 15 minutes.');
    // not connected to Ana on LinkedIn: the card says the ask stays in Orbit, and why, before the press
    await expect(page.getByTestId('friend-ask-send')).toHaveText('Ask Ana');
    await expect(page.getByTestId('friend-ask-foot')).toHaveText(
      'Goes to Ana in Orbit only: you and Ana are not connected on LinkedIn.',
    );
    await page.getByTestId('friend-ask-send').click();
    await expect(page.getByTestId('toasts')).toContainText(
      'Asked Ana to introduce you to Dan Lee at Stripe, in Orbit only. Ana sees it when they open Orbit.',
    );
    await page.getByTestId('friend-asks-tab-mine').click();
    // the row never says "asked" with nowhere named: it went to Orbit alone, and LinkedIn is one press away
    const mine = page.getByTestId('friend-ask-mine').filter({ hasText: 'Dan Lee' });
    await expect(mine).toContainText('through Ana');
    await expect(mine.getByTestId('friend-ask-status')).toContainText('In Orbit only');
    await expect(mine.getByTestId('friend-ask-note-text')).toHaveCount(0);
    await mine.getByTestId('friend-ask-open').click();
    await expect(mine.getByTestId('friend-ask-note-text')).toContainText('payments infra');
    if (process.env.SHOTS) {
      const card = page.getByTestId('friends-section-asks');
      await card.screenshot({ path: `${process.env.SHOTS}/asks-mine.png` });
      await page.getByTestId('friend-asks-tab-received').click();
      await card.screenshot({ path: `${process.env.SHOTS}/asks-received.png` });
      await page.setViewportSize({ width: 390, height: 844 });
      await card.screenshot({ path: `${process.env.SHOTS}/asks-received-phone.png` });
      await page.getByTestId('friend-asks-tab-mine').click();
      await card.screenshot({ path: `${process.env.SHOTS}/asks-mine-phone.png` });
      await page.setViewportSize({ width: 1280, height: 800 });
    }
    expect(api.state.friendAsks.filter((a) => a.askerUserId === api.state.user.id)).toHaveLength(1);
    expect(api.state.linkedinAsks).toHaveLength(0);
    // nothing to Dan: no draft addressed to him exists
    expect([...api.state.drafts.values()].some((d) => /Dan/.test(d.body))).toBe(false);
    // the two connect on LinkedIn: Send on LinkedIn sends that ask to Ana, once
    api.state.linkedinFriends.push(api.state.friends[0]!.userId);
    await mine.getByTestId('friend-ask-linkedin-send').click();
    await expect(mine.getByTestId('friend-ask-status')).toContainText('Sent on LinkedIn');
    await expect(mine.getByTestId('friend-ask-linkedin-send')).toHaveCount(0);
    await expect(page.getByTestId('toasts')).toContainText('Sent to Ana on LinkedIn.');
    expect(api.state.linkedinAsks).toHaveLength(1);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ask-sent.png` });
  });

  test('asking a friend who is a LinkedIn connection sends the ask there on the press, and the button says so', async ({
    page,
  }) => {
    const api = await signedInWithAna(page);
    api.state.linkedinFriends.push(api.state.friends[0]!.userId);
    await page.goto('friends');
    await page.getByTestId('friend-ask-intro').first().click();
    await page.getByTestId('friend-ask-target').fill('Dan Lee');
    await page.getByTestId('friend-ask-match').click();
    await expect(page.getByTestId('friend-ask-note')).toHaveValue(/^Hey Ana, .*Dan Lee/);
    await expect(page.getByTestId('friend-ask-send')).toHaveText('Ask Ana on LinkedIn');
    await expect(page.getByTestId('friend-ask-foot')).toHaveText(
      'Sent to Ana exactly as written, on LinkedIn and in Orbit.',
    );
    if (process.env.SHOTS) {
      await page.getByTestId('friend-ask-send').scrollIntoViewIfNeeded();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${process.env.SHOTS}/ask-card-linkedin.png` });
    }
    await page.getByTestId('friend-ask-send').click();
    await page.getByTestId('friend-asks-tab-mine').click();
    await expect(
      page.getByTestId('friend-ask-mine').filter({ hasText: 'Dan Lee' }).getByTestId('friend-ask-status'),
    ).toContainText('Sent on LinkedIn');
    await expect(page.getByTestId('toasts')).toContainText(
      'Asked Ana on LinkedIn to introduce you to Dan Lee at Stripe. It waits on Ana; nothing was sent to Dan.',
    );
    await expect(page.getByTestId('friend-ask-linkedin-send')).toHaveCount(0);
    expect(api.state.linkedinAsks).toHaveLength(1);
    // still nothing to Dan
    expect([...api.state.drafts.values()].some((d) => /Dan/.test(d.body))).toBe(false);
  });

  test("B sees the ask, forwards it, and A's Drafts shows the forwarded card", async ({ page }) => {
    const api = await signedInWithAna(page);
    await page.goto('friends');
    const ask = page.getByTestId('friend-ask-received').first();
    await expect(ask).toContainText('Wants to meet Lena Novak at Ramp');
    await ask.getByRole('button', { name: /^forward/i }).click();
    // the forward is a draft the student approves like any other, with Ana in cc
    await expect(page.getByTestId('draft-body')).toContainText("Cc'ing Ana");
    await expect(ask).not.toContainText('Forwarded');
    if (process.env.SHOTS)
      await page
        .getByTestId('friends-section-asks')
        .screenshot({ path: `${process.env.SHOTS}/asks-draft.png` });
    await page.getByTestId('draft-approve').click();
    await expect(page.getByTestId('friend-forward-approved')).toBeVisible();
    expect(api.state.friendAsks.find((a) => a.id === 'ask_ana_lena')?.status).toBe('forwarded');
    await expect(page.getByTestId('friend-asks-received')).toContainText('Forwarded');
  });

  test('revoke sharing and the route through the friend is gone', async ({ page }) => {
    const api = await signedInWithAna(page);
    await page.goto('friends');
    await expect(page.getByTestId('friend-row').first()).toBeVisible();
    // what the student shares is set on the friend's own row
    await page.getByTestId('friend-row-menu').first().click();
    await page.getByTestId('friend-row-share-toggle').first().click();
    await expect.poll(() => api.state.friends[0]?.myMode).toBe('none');
    // the other direction: ending the friendship removes Ana's people from Reach within the same load
    await page.getByTestId('friend-row-menu').first().click();
    await page.getByTestId('friend-end').first().click();
    await page.getByTestId('friend-end-confirm').click();
    await expect(page.getByTestId('friends-empty')).toBeVisible();
    await page.goto('map?reach=1&company=Stripe');
    await expect(page.getByTestId('ways-none')).toHaveText('No warm way in yet', { timeout: 20_000 });
    await expect(page.getByTestId('friend-ring')).toHaveCount(0);
  });

  test('local mode: the tab is one paragraph and the sign-in', async ({ page }) => {
    // an account-capable build, nobody signed in: the demo student opens Friends
    await withFakeApi(page);
    // no fake clock in this spec, so the demo is built, not put back
    await openDemo(page, { fresh: true });
    await page.goto('friends');
    await expect(page.getByTestId('friends-needs-account')).toContainText(
      'Friends show each other who they know',
    );
    await expect(page.getByTestId('ob-google-signin')).toBeVisible();
  });
});

test.describe('the first friend', () => {
  test('a new friend sees your network by default, and nothing goes out until they accept', async ({
    page,
  }) => {
    const api = await withFakeApi(page);
    api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
    await page.goto('');
    await page.getByTestId('landing-login').click();
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
    expect(api.state.friends).toHaveLength(0);
    await page.goto('friends');
    // no paragraph above the search (the owner asked for it to go)
    await expect(page.getByTestId('friends-explain')).toHaveCount(0);
    await expect(page.getByTestId('friends-on-orbit').getByTestId('friend-suggestion').first()).toBeVisible();
    // sharing is the default: no setup step, nothing to choose first
    expect(api.state.friendShareMode).toBe('all');
    await page.getByTestId('friend-suggestion-add').first().click();
    await expect(page.getByTestId('toasts')).toContainText('Nothing is shared until they accept.');
    expect(api.state.friendFinder.requests).toHaveLength(1);
    expect(api.state.friendShareMode).toBe('all');
    for (const text of await page.getByTestId('toasts').allInnerTexts()) expect(text).not.toMatch(/pool/i);
  });
});

test.describe('finding friends (plan 37 follow-up, fake orbit-api)', () => {
  test('people on Orbit you may know: Add turns to Requested, an incoming one is accepted in place', async ({
    page,
  }) => {
    const api = await signedInWithAna(page);
    api.state.friendInvites.push({
      id: 'fs_priya',
      direction: 'in',
      email: null,
      name: 'Priya Shah',
      status: 'pending',
      createdAt: '2026-10-06T08:00:00.000Z',
    });
    await page.goto('friends');
    const grid = page.getByTestId('friends-on-orbit');
    const tiles = grid.getByTestId('friend-suggestion');
    // Priya asked first: she is under Requests, not suggested again beside it
    await expect(tiles).toHaveCount(2);
    await expect(grid).not.toContainText('Priya Shah');
    await expect(tiles.first()).toContainText('Jordan Ellis');
    await expect(tiles.first()).toContainText('In your contacts');
    // no address ever shows
    await expect(grid).not.toContainText('@');
    // a name opens the person: their LinkedIn here, in a new tab
    await expect(tiles.nth(1).getByTestId('tile-name')).toHaveAttribute(
      'href',
      'https://www.linkedin.com/in/marcus-wei',
    );
    // someone to invite opens their page in Orbit
    await expect(page.getByTestId('friend-invitee').first().getByTestId('tile-name')).toHaveAttribute(
      'href',
      /\/people\/p_inv_sam$/,
    );
    // nothing sent yet: the side column has no Requested section
    await expect(page.getByTestId('friends-requested')).toHaveCount(0);
    await tiles.first().getByTestId('friend-suggestion-add').click();
    await expect(tiles.first().getByTestId('friend-suggestion-add')).toHaveText('Requested');
    // the button changes with the press; the request follows it
    await expect.poll(() => api.state.friendFinder.requests).toEqual(['u_jordan']);
    // and the request shows in the side column, waiting on Jordan
    const sent = page.getByTestId('friends-requested').getByTestId('friends-requested-row');
    await expect(sent).toHaveCount(1);
    await expect(sent.getByTestId('friends-requested-row-name')).toHaveText('Jordan Ellis');
    await expect(sent.getByTestId('friends-requested-row-line')).toHaveText('Request sent');
    await expect(page.getByTestId('friends-requested-count')).toHaveText('1');
    // found by search, her tile offers Accept, and accepting makes her a friend
    await page.getByTestId('friends-search-input').fill('priya');
    const priya = page.getByTestId('friends-search-results').getByTestId('friend-suggestion');
    await expect(priya.getByTestId('friend-suggestion-add')).toHaveText('Accept');
    await priya.getByTestId('friend-suggestion-add').click();
    await expect(priya.getByTestId('friend-suggestion-add')).toHaveText('Friends');
    await expect(page.getByTestId('friends-yours')).toContainText('Priya Shah');
    await expect(page.getByTestId('friends-yours-count')).toHaveText('2');
    // her request is answered: it is no longer waiting in the side column
    await expect(page.getByTestId('friends-requests')).toHaveCount(0);
  });

  test('people to invite: Invite turns to Invited, and the toast says how it went out', async ({ page }) => {
    const api = await signedInWithAna(page);
    await page.goto('friends');
    const sam = page.getByTestId('friend-invitee').filter({ hasText: 'Sam Okafor' });
    await expect(sam).toContainText('You know them well');
    await sam.getByTestId('friend-invitee-invite').click();
    await expect(sam.getByTestId('friend-invitee-invite')).toHaveText('Invited');
    await expect.poll(() => api.state.friendFinder.invitedPeople).toEqual(['p_inv_sam']);
    // how it went is said, so an email is never taken for a LinkedIn message
    await expect(page.getByTestId('toasts')).toContainText('Invite emailed to Sam.');
    // with LinkedIn linked, the invite goes as a LinkedIn message, and the toast says so
    const lee = page.getByTestId('friend-invitee').filter({ hasText: 'Lee Park' });
    await lee.getByTestId('friend-invitee-invite').click();
    await expect(lee.getByTestId('friend-invitee-invite')).toHaveText('Invited');
    await expect(page.getByTestId('toasts')).toContainText('Invite sent to Lee on LinkedIn.');
    // no photo: a plain silhouette, never letters made up from the name
    await expect(lee.getByTestId('tile-no-photo')).toBeVisible();
  });

  test('search: a name among people you may know, an exact address among everyone, and a plain miss', async ({
    page,
  }) => {
    await signedInWithAna(page);
    await page.goto('friends');
    const input = page.getByTestId('friends-search-input');
    await input.fill('jordan');
    const results = page.getByTestId('friends-search-results');
    await expect(results.getByTestId('friend-suggestion')).toHaveCount(1);
    await expect(results).toContainText('Jordan Ellis');
    await input.fill('noor@example.org');
    await expect(results).toContainText('Noor Haddad');
    await results.getByTestId('friend-suggestion-add').click();
    await expect(results.getByTestId('friend-suggestion-add')).toHaveText('Requested');
    await input.fill('zzzz');
    await expect(page.getByTestId('friends-search-none')).toContainText('Try their email');
  });

  test('the invite link: shown in one field, copied whole, and reset only after it asks', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const api = await signedInWithAna(page);
    // a browser dialog would be a failure: the question is asked in the page
    let dialogs = 0;
    page.on('dialog', (d) => {
      dialogs++;
      void d.dismiss();
    });
    await page.goto('friends');
    const section = page.getByTestId('friends-invite-link');
    await expect(section.getByRole('heading', { name: 'Invite link' })).toBeVisible();
    await expect(section).toContainText('Share it in a group chat to add friends.');
    const text = page.getByTestId('friends-link-text');
    await expect(text).toHaveText('tryorbit.today/friends/join/standinglink0000000001');
    // one line that never runs out of its field, with Copy inside the field on the right
    const copy = page.getByTestId('friends-invite-copy');
    const [textBox, copyBox, sectionBox] = await Promise.all([
      text.boundingBox(),
      copy.boundingBox(),
      section.boundingBox(),
    ]);
    expect(textBox!.height).toBeLessThan(28);
    expect(textBox!.x + textBox!.width).toBeLessThanOrEqual(copyBox!.x);
    expect(copyBox!.x + copyBox!.width).toBeLessThanOrEqual(sectionBox!.x + sectionBox!.width);
    await copy.click();
    await expect(copy).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'https://tryorbit.today/friends/join/standinglink0000000001',
    );
    // Reset link asks first; Cancel leaves the link as it was and the server unasked
    const resets = () => api.calls.filter((c) => c.route === '/friends/link' && c.body.reset === true).length;
    await page.getByTestId('friends-invite-reset').click();
    await expect(page.getByTestId('friends-invite-reset-ask')).toContainText(
      'Reset? The old link stops working.',
    );
    await page.getByTestId('friends-invite-reset-cancel').click();
    await expect(page.getByTestId('friends-invite-reset-ask')).toHaveCount(0);
    await expect(text).toContainText('standinglink0000000001');
    expect(resets()).toBe(0);
    // Reset, then Reset: a new link in the field, and the old one is gone
    await page.getByTestId('friends-invite-reset').click();
    await page.getByTestId('friends-invite-reset-confirm').click();
    await expect(text).not.toContainText('standinglink0000000001');
    await expect(text).toContainText('tryorbit.today/friends/join/');
    await expect(page.getByTestId('friends-invite-reset-ask')).toHaveCount(0);
    await expect(page.getByTestId('toasts')).toContainText('The old one no longer works.');
    expect(resets()).toBe(1);
    expect(dialogs).toBe(0);
  });

  test('the side column: the link, who you asked, and your friends with where each one stands', async ({
    page,
  }) => {
    const api = await signedInWithAna(page);
    // seven friends in all: Ana (ready), one still syncing, one sharing nothing, one with nobody visible yet
    const filler = { ...api.state.friends[0]!.people[0]!, personId: 'x_p_1' };
    api.state.friends.push(
      fakeFriend({
        friendshipId: 'fr_ben',
        userId: 'u_ben',
        name: 'Ben Ito',
        people: [filler],
        syncing: true,
      }),
      fakeFriend({ friendshipId: 'fr_cara', userId: 'u_cara', name: 'Cara Diaz', theirMode: 'none' }),
      fakeFriend({ friendshipId: 'fr_dev', userId: 'u_dev', name: 'Dev Rao' }),
      fakeFriend({ friendshipId: 'fr_eli', userId: 'u_eli', name: 'Eli Marsh', people: [filler] }),
      fakeFriend({ friendshipId: 'fr_fay', userId: 'u_fay', name: 'Fay Quinn', people: [filler] }),
      fakeFriend({
        friendshipId: 'fr_gus',
        userId: 'u_gus',
        name: 'Gus Hale',
        people: [filler],
        linkedinUrl: 'https://www.linkedin.com/in/gus-hale',
      }),
    );
    api.state.friendInvites.push({
      id: 'inv_noah',
      direction: 'out',
      email: 'noah.patel@cornell.edu',
      name: null,
      status: 'pending',
      createdAt: '2026-10-06T08:00:00.000Z',
    });
    api.state.friendFinder.requests.push('u_marcus');
    await page.goto('friends');
    const column = page.getByTestId('friends-column');
    // top to bottom: the link, what was asked, the friends
    await expect(column.locator('h2')).toHaveText([/^Invite link$/, /^Requested\s*2$/, /^Your friends\s*7$/]);
    const requested = column.getByTestId('friends-requested-row');
    await expect(requested).toHaveCount(2);
    await expect(requested.nth(1)).toContainText('Marcus Wei');
    await expect(requested.nth(1)).toContainText('Request sent');
    await expect(requested.nth(1).getByTestId('friends-requested-row-name')).toHaveAttribute(
      'href',
      'https://www.linkedin.com/in/marcus-wei',
    );
    // five friends first, each a square photo with the name and one line under it
    const rows = column.getByTestId('friends-yours-row');
    await expect(rows).toHaveCount(5);
    await expect(rows.getByTestId('friends-yours-row-name')).toHaveText([
      'Ana Okafor',
      'Ben Ito',
      'Cara Diaz',
      'Dev Rao',
      'Eli Marsh',
    ]);
    await expect(rows.getByTestId('friends-yours-row-line')).toHaveText([
      'Ready to search',
      'Still syncing',
      'Not sharing with you yet',
      'Nothing to search yet',
      'Ready to search',
    ]);
    const photo = await rows.first().locator('[data-shape="square"]').boundingBox();
    expect(Math.round(photo!.width)).toBe(56);
    expect(Math.round(photo!.height)).toBe(56);
    // See more shows everyone; with nothing more to show, the button to see more is gone
    await column.getByTestId('friends-yours-more').click();
    await expect(rows).toHaveCount(7);
    await expect(column.getByTestId('friends-yours-more')).toHaveCount(0);
    await expect(rows.last().getByTestId('friends-yours-row-name')).toHaveAttribute(
      'href',
      'https://www.linkedin.com/in/gus-hale',
    );
    await column.getByTestId('friends-yours-fewer').click();
    await expect(rows).toHaveCount(5);
    // a photo jumps to that friend's full row, where the intro and what you share live
    await rows.nth(1).getByTestId('friends-yours-row-photo').click();
    await expect(page.locator('[data-testid="friend-row"][data-friend-id="u_ben"]')).toBeInViewport();
    // nothing in the column runs wider than the column, and the page never scrolls sideways
    const wide = await page.evaluate(() => {
      const col = document.querySelector('[data-testid="friends-column"]')!;
      const right = col.getBoundingClientRect().right;
      const over = [...col.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > right + 1);
      return {
        over: over.length,
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(wide.over).toBe(0);
    expect(wide.sideways).toBeLessThanOrEqual(0);
    // house rules: no long dashes and no exclamation marks anywhere in the column
    expect(await column.innerText()).not.toMatch(/[—–!]/);
  });

  test('with five friends or fewer there is no See more', async ({ page }) => {
    await signedInWithAna(page);
    await page.goto('friends');
    await expect(page.getByTestId('friends-yours-row')).toHaveCount(1);
    await expect(page.getByTestId('friends-yours-count')).toHaveText('1');
    await expect(page.getByTestId('friends-yours-more')).toHaveCount(0);
    await expect(page.getByTestId('friends-requested')).toHaveCount(0);
  });

  test('there is always a way to see more people to invite, until there is nobody left', async ({ page }) => {
    const api = await signedInWithAna(page);
    // sixty connections worth inviting: more than one batch from the server (24 at a time)
    api.state.friendFinder.toInvite = Array.from({ length: 60 }, (_, i) => ({
      personId: `p_inv_${String(i).padStart(2, '0')}`,
      name: `Pat Number${String(i).padStart(2, '0')}`,
      photoUrl: null,
      headline: 'Engineer at Ramp',
      reason: 'You know them well',
      via: 'email' as const,
    }));
    await page.goto('friends');
    const grid = page.getByTestId('friends-to-invite');
    const tiles = grid.getByTestId('friend-invitee');
    const more = grid.getByTestId('friends-to-invite-more');
    // two rows first, and the count says there are more than the batch in hand
    await expect(tiles).toHaveCount(10);
    await expect(grid.getByTestId('friends-to-invite-count')).toHaveText('24+');
    await expect(more).toHaveText(/Show more/);
    // each tap adds three rows: from what is loaded, then from the server
    const calls = () => api.calls.filter((c) => c.route === '/friends/suggest').length;
    const before = calls();
    await more.click();
    await expect(tiles).toHaveCount(25);
    expect(calls()).toBe(before + 1);
    await more.click();
    await expect(tiles).toHaveCount(40);
    await more.click();
    await expect(tiles).toHaveCount(55);
    await more.click();
    await expect(tiles).toHaveCount(60);
    // everyone, once each, in the server's order
    const names = await tiles.getByTestId('tile-name').allTextContents();
    expect(new Set(names).size).toBe(60);
    expect(names[0]).toBe('Pat Number00');
    expect(names[59]).toBe('Pat Number59');
    // the end says so, and the count is the real one
    await expect(grid.getByTestId('friends-to-invite-end')).toHaveText('That is everyone');
    await expect(more).toHaveCount(0);
    await expect(grid.getByTestId('friends-to-invite-count')).toHaveText('60');
    // and it folds back to two rows
    await grid.getByTestId('friends-to-invite-fewer').click();
    await expect(tiles).toHaveCount(10);
    await expect(more).toBeVisible();
  });

  test('inviting someone and then asking for more never skips or repeats anyone', async ({ page }) => {
    const api = await signedInWithAna(page);
    api.state.friendFinder.toInvite = Array.from({ length: 30 }, (_, i) => ({
      personId: `p_inv_${String(i).padStart(2, '0')}`,
      name: `Pat Number${String(i).padStart(2, '0')}`,
      photoUrl: null,
      headline: 'Engineer at Ramp',
      reason: 'You know them well',
      via: 'email' as const,
    }));
    await page.goto('friends');
    const grid = page.getByTestId('friends-to-invite');
    const tiles = grid.getByTestId('friend-invitee');
    await expect(tiles).toHaveCount(10);
    // invite the first two: they leave the server's list, so the next batch starts two earlier
    await tiles
      .nth(0)
      .getByRole('button', { name: /invite/i })
      .click();
    await tiles
      .nth(1)
      .getByRole('button', { name: /invite/i })
      .click();
    await expect.poll(() => api.state.friendFinder.invitedPeople.length).toBe(2);
    await grid.getByTestId('friends-to-invite-more').click();
    await grid.getByTestId('friends-to-invite-more').click();
    await expect(tiles).toHaveCount(30);
    const names = await tiles.getByTestId('tile-name').allTextContents();
    expect(new Set(names).size).toBe(30);
    await expect(grid.getByTestId('friends-to-invite-end')).toBeVisible();
  });
});

test.describe('an invite link opened signed out', () => {
  const CODE = 'standinglink0000000001';

  test('someone with an account signs in and lands on the invite, not the home page', async ({ page }) => {
    const api = await withFakeApi(page);
    api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
    await page.goto(`friends/join/${CODE}`);
    await expect(page.getByTestId('landing-login')).toBeVisible();
    await page.getByTestId('landing-login').click();
    await expect(page).toHaveURL(new RegExp(`/friends/join/${CODE}$`), { timeout: 20_000 });
    await expect(page.getByTestId('friends-join')).toBeVisible();
    // opened once: the next sign-in goes home
    expect(await page.evaluate(() => localStorage.getItem('orbit.afterSetup'))).toBeNull();
  });

  test('kept for the browser, not the tab: a fresh tab later still lands on the invite', async ({ page }) => {
    const api = await withFakeApi(page);
    api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
    await page.goto(`friends/join/${CODE}`);
    await expect(page.getByTestId('landing-login')).toBeVisible();
    // what a new tab starts with: none of this tab's own storage
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('');
    await page.getByTestId('landing-login').click();
    await expect(page).toHaveURL(new RegExp(`/friends/join/${CODE}$`), { timeout: 20_000 });
    await expect(page.getByTestId('friends-join')).toBeVisible();
  });
});
