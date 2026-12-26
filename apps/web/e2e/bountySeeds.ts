import { expect, type Page } from '@playwright/test';
import { seedBounty } from '../src/test/fakeBounties';
import { ME, member } from '../src/test/fakeCommunity';
import { type FakeOrbitApi, pullBountyChats, withFriend, withSchoolGroup } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { DEMO_TIME } from './helpers';

/** What the bounty specs start from: a student in Stanford, its members, and the page's clock on both sides. */

export const NOW = new Date(DEMO_TIME).getTime();
export const DAY = 86_400_000;
export const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
/** A YYYY-MM-DD day, from the page's today. */
export const day = (n: number) => {
  const d = new Date(NOW + n * DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const MEMBERS = [
  { name: 'Priya Raman', gradYear: 2026, shares: 41 },
  { name: 'Leo Marchetti', gradYear: 2027, shares: 64 },
  { name: 'Dana Whitfield', gradYear: 2026, shares: 28 },
  { name: 'Sam Okoye', gradYear: 2028, shares: 12 },
  { name: 'Grace Lindqvist', gradYear: 2027, shares: 33, isFriend: true },
];
const as = (i: number, elo: number) => member(`u_stanford_${i}`, MEMBERS[i - 1]!.name, elo);
export const PRIYA = as(1, 1062);
export const LEO = as(2, 1024);
export const DANA = as(3, 1130);
export const SAM = as(4, 1000);
export const GRACE = as(5, 1015);
export { ME };

/** Signed in, in the Stanford group, on the Friends page. */
export async function openFriends(
  page: Page,
  seed: (api: FakeOrbitApi) => void = () => undefined,
  at = 'friends',
): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page, { now: NOW });
  withFriend(api, { id: api.state.user.id, firstName: api.state.user.firstName ?? 'Maya' });
  withSchoolGroup(api, 'stanford', { members: MEMBERS, proof: 'email', joined: true });
  seed(api);
  pullBountyChats(api, NOW);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  await page.goto(at);
  await expect(page.getByTestId('friends-groups')).toBeVisible({ timeout: 20_000 });
  return api;
}

export async function openDrawer(page: Page) {
  await page.locator('[data-testid="group-card"][data-group="stanford"]').getByTestId('group-open').click();
  const panel = page.getByTestId('group-members-panel');
  await panel.getByRole('tab', { name: 'Bounties' }).click();
  await expect(panel.getByTestId('bounty-head')).toBeVisible();
  return panel;
}

/** The same drawer, on what the student asked and offered on. */
export async function openYours(page: Page) {
  const panel = await openDrawer(page);
  await panel.getByTestId('bounties-tab-yours').click();
  return panel;
}

/** The page checks the server for news, as it does when the student comes back to the tab. */
export const news = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

export const stanford = { slug: 'stanford' as const };

/** Someone else's bounty, nobody the student knows about helping by name. */
export const figma = (api: FakeOrbitApi, over: Partial<Parameters<typeof seedBounty>[1]> = {}) =>
  seedBounty(
    api.state.community,
    {
      ...stanford,
      ask: 'A product designer at Figma',
      company: 'Figma',
      bio: 'Senior in design, choosing between two offers. Fifteen minutes with someone on the team would help a lot.',
      reward: 35,
      author: PRIYA,
      createdAt: ago(70),
      neededBy: day(10),
      ...over,
    },
    [
      { helper: LEO, note: 'I interned there last summer', at: ago(30) },
      { helper: SAM, note: 'My cousin is on the brand team', at: ago(20) },
    ],
    new Date(NOW),
  );

/** The student's own, with two helpers and something unread. */
export const stripe = (api: FakeOrbitApi, over: Partial<Parameters<typeof seedBounty>[1]> = {}) =>
  seedBounty(
    api.state.community,
    {
      ...stanford,
      ask: 'A PM on the Stripe payments team',
      company: 'Stripe',
      bio: 'Junior in CS. I built a checkout for our campus store and want to see how the real one is run.',
      reward: 20,
      author: ME,
      createdAt: ago(50),
      neededBy: day(3),
      ...over,
    },
    [
      {
        helper: DANA,
        note: 'My roommate leads Payments there. Happy to ask.',
        at: ago(26),
        messages: [
          { from: 'asker', text: 'That would be great, thank you.', at: ago(25) },
          { from: 'asker', text: 'Could you ask them this week?', at: ago(24.9) },
          { from: 'helper', text: 'Sure. Send me two lines I can forward.', at: ago(2) },
        ],
        unread: 1,
      },
      { helper: LEO, note: 'I know a PM on Billing, close enough?', at: ago(22) },
    ],
    new Date(NOW),
  );
