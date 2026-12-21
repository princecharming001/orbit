import { expect, type Page, test } from '@playwright/test';
import { member } from '../src/test/fakeCommunity';
import { type FakeOrbitApi, withFriend, withSchoolGroup } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';

/**
 * The community inside a joined school group, against the fake orbit-api: forums by track with a thread for each
 * company, a helpful mark, and bounties paid in ELO that the asker stakes, the helper offers on and the asker settles.
 */

const CLASSMATES = [
  { name: 'Dev Shah', gradYear: 2027, shares: 64 },
  { name: 'Priya Raman', gradYear: 2026, shares: 41 },
];

async function open(
  page: Page,
  seed?: (api: FakeOrbitApi) => void,
): Promise<{ api: FakeOrbitApi; panel: ReturnType<Page['getByTestId']> }> {
  const api = await withFakeApi(page);
  withFriend(api, { id: api.state.user.id, firstName: api.state.user.firstName ?? 'Maya' });
  withSchoolGroup(api, 'berkeley', { members: CLASSMATES, proof: 'email', joined: true });
  seed?.(api);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  await page.goto('friends');
  await expect(page.getByTestId('friends-groups')).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-testid="group-card"][data-group="berkeley"]').getByTestId('group-open').click();
  const panel = page.getByTestId('group-members-panel');
  await expect(panel).toBeVisible();
  return { api, panel };
}

const shot = async (page: Page, name: string) => {
  if (!process.env.GROUP_SHOTS) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${process.env.GROUP_SHOTS}/${name}.png`, fullPage: false });
};
if (process.env.GROUP_PHONE) test.use({ viewport: { width: 390, height: 844 } });

test.describe('group community (fake orbit-api)', () => {
  test('forums: a track, a thread for the company, replies, and a helpful mark', async ({ page }) => {
    const { api, panel } = await open(page, (a) => {
      a.state.community.threads.push({
        id: 'th_seed',
        slug: 'berkeley',
        track: 'banking',
        company: 'Goldman Sachs',
        title: 'Goldman Sachs recruiting',
        startedBy: 'Dev Shah',
        list: [
          {
            id: 'po_seed',
            author: member('u_dev', 'Dev Shah', 1062),
            body: 'Superday is two rounds of three back to back. Know your deal stories cold.',
            createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
            voters: new Set(['u_x']),
          },
        ],
      });
    });
    await expect(panel.getByTestId('group-standing')).toBeVisible();
    await expect(panel.getByTestId('group-elo')).toHaveText('1000');
    await panel.getByRole('tab', { name: 'Forums' }).click();
    await expect(panel.getByTestId('forum-track')).toHaveCount(7);
    await expect(panel.locator('[data-track="banking"]').getByTestId('forum-track-count')).toHaveText(
      '1 thread',
    );
    await expect(panel.locator('[data-track="consulting"]').getByTestId('forum-track-count')).toHaveText(
      'No threads',
    );
    await shot(page, 'c1-tracks');
    await panel.locator('[data-track="banking"]').click();
    await expect(panel.getByTestId('forum-thread')).toHaveCount(1);
    await expect(panel.getByTestId('forum-thread').first()).toContainText('Goldman Sachs');
    await shot(page, 'c2-threads');
    await panel.getByTestId('forum-thread').first().click();
    await expect(panel.getByTestId('forum-post-item')).toHaveCount(1);
    await expect(panel.getByTestId('forum-post-item').first()).toContainText('Trusted');
    await shot(page, 'c3-thread');
    await panel.getByTestId('forum-helpful').first().click();
    await expect(panel.getByTestId('forum-helpful').first()).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByTestId('forum-helpful').first()).toContainText('2');
    await panel
      .getByTestId('forum-reply-body')
      .fill('Same for the analyst class: bring two spreads questions.');
    await panel.getByTestId('forum-reply-send').click();
    await expect(panel.getByTestId('forum-post-item')).toHaveCount(2);
    // your own post cannot be marked helpful
    await expect(panel.getByTestId('forum-helpful').last()).toBeDisabled();
    expect(api.state.community.threads[0]!.list).toHaveLength(2);
    // a new thread for another company, in another track
    await panel.getByTestId('forum-back').click();
    await panel.getByTestId('forum-back').click();
    await panel.locator('[data-track="consulting"]').click();
    await expect(panel.getByTestId('forum-empty')).toBeVisible();
    await panel.getByTestId('forum-new').click();
    await panel.getByTestId('forum-company').fill('McKinsey');
    await panel.getByTestId('forum-body').fill('Case prep: 30 live cases with a partner.');
    await panel.getByTestId('forum-post').click();
    await expect(panel.getByTestId('forum-thread-view')).toContainText('McKinsey');
    expect(api.state.community.threads.map((t) => t.company)).toEqual(['Goldman Sachs', 'McKinsey']);
  });

  test('bounties: stake ELO, a classmate offers, you choose, and the stake moves on Got the intro', async ({
    page,
  }) => {
    const { api, panel } = await open(page);
    await panel.getByRole('tab', { name: 'Bounties' }).click();
    await expect(panel.getByTestId('bounty-empty')).toBeVisible();
    await panel.getByTestId('bounty-new').click();
    await panel.getByTestId('bounty-ask').fill('Someone on the Stripe payments team');
    // the ask names the company: it is offered with its logo, and picking it fills the field
    await expect(panel.getByTestId('bounty-company-offer')).toHaveText('Stripe');
    await shot(page, 'c4-bounty-offer-company');
    await panel.getByTestId('bounty-company-offer').click();
    await expect(panel.getByTestId('bounty-company')).toHaveValue('Stripe');
    await expect(panel.getByTestId('bounty-company-offers')).toHaveCount(0);
    await panel.locator('[data-stake="30"]').click();
    await shot(page, 'c4-bounty-composer');
    await panel.getByTestId('bounty-post').click();
    await expect(panel.getByTestId('bounty')).toHaveCount(1);
    await expect(panel.getByTestId('bounty-reward')).toHaveText('+30');
    // the stake is held at once
    await expect(panel.getByTestId('group-elo')).toHaveText('970');
    // a classmate offers (the fake plays their side)
    api.state.community.bounties[0]!.offers.push({
      member: member('u_dev', 'Dev Shah', 1010),
      note: 'My roommate is on that team',
      mine: false,
    });
    api.state.community.bounties[0]!.offerCount = 1;
    await panel.getByRole('tab', { name: 'Forums' }).click();
    await panel.getByRole('tab', { name: 'Bounties' }).click();
    await expect(panel.getByTestId('bounty-offers')).toContainText('Dev Shah');
    await shot(page, 'c5-bounty-offer');
    await panel.getByTestId('bounty-pick').click();
    await expect(panel.getByTestId('bounty')).toContainText('Dev is helping');
    await panel.getByTestId('bounty-done').click();
    await expect(panel.getByTestId('bounty')).toHaveAttribute('data-status', 'done');
    await expect(panel.getByTestId('bounty-status')).toHaveText('Dev got the intro');
    await shot(page, 'c6-bounty-done');
    // an own bounty cancelled gives the stake back
    await panel.getByTestId('bounty-new').click();
    await panel.getByTestId('bounty-ask').fill('Anyone at Sequoia');
    await panel.getByTestId('bounty-post').click();
    await expect(panel.getByTestId('group-elo')).toHaveText('950');
    await panel.locator('[data-status="open"]').getByTestId('bounty-cancel').click();
    await expect(panel.getByTestId('group-elo')).toHaveText('970');
  });

  test('someone else’s bounty: I can help sends an offer once', async ({ page }) => {
    const { api, panel } = await open(page, (a) => {
      a.state.community.bounties.push({
        slug: 'berkeley',
        id: 'bo_seed',
        ask: 'An intro to a PM at Figma',
        company: 'Figma',
        reward: 40,
        status: 'open',
        author: member('u_priya', 'Priya Raman', 1030),
        mine: false,
        createdAt: new Date(Date.now() - 86_400_000).toISOString(),
        expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString(),
        offers: [],
        offerCount: 0,
        offered: false,
      });
    });
    await panel.getByRole('tab', { name: 'Bounties' }).click();
    await expect(panel.getByTestId('bounty-text')).toHaveText('An intro to a PM at Figma');
    await shot(page, 'c7-bounty-other');
    await panel.getByTestId('bounty-help').click();
    await shot(page, 'c8-bounty-help');
    await panel.getByTestId('bounty-offer-note').fill('I know a PM there');
    await panel.getByTestId('bounty-offer-send').click();
    await expect(panel.getByTestId('bounty-offered')).toBeVisible();
    expect(api.state.community.bounties[0]!.offered).toBe(true);
  });
});
