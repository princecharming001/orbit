import { expect, type Page, test } from '@playwright/test';
import { member } from '../src/test/fakeCommunity';
import { type FakeOrbitApi, withFriend, withSchoolGroup } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';

/**
 * The community inside a joined school group, against the fake orbit-api: forums by track with a thread for each
 * company, a helpful mark, and bounties with a play-money value, that a helper offers on and the asker closes.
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
  test('forum: one channel sorted Hot, New or Top, votes up and down, answers, edit, delete, report, a new post', async ({
    page,
  }) => {
    const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const dev = member('u_dev', 'Dev Shah', 1062);
    const priya = member('u_priya', 'Priya Raman', 1015);
    const { api, panel } = await open(page, (a) => {
      a.state.community.threads.push(
        {
          id: 'th_gs',
          slug: 'berkeley',
          track: 'banking',
          company: 'Goldman Sachs',
          title: 'Goldman Sachs recruiting',
          startedBy: 'Dev Shah',
          createdAt: ago(72),
          list: [
            {
              id: 'po_op',
              author: dev,
              body: 'Superday is two rounds of three back to back. Know your deal stories cold.',
              createdAt: ago(72),
              voters: new Set(['u_x']),
            },
            {
              id: 'po_good',
              author: priya,
              body: 'They asked me to walk a DCF and pitch a stock in the same interview.',
              createdAt: ago(48),
              voters: new Set(['u_x', 'u_y', 'u_z']),
            },
            {
              id: 'po_answer',
              author: dev,
              body: 'Same for me, have one long and one short ready.',
              createdAt: ago(40),
              voters: new Set(),
              parentId: 'po_good',
            },
            {
              id: 'po_bad',
              author: member('u_x', 'Sam Lee'),
              body: 'Just network harder lol',
              createdAt: ago(30),
              voters: new Set(),
              downs: new Set(['u_a', 'u_b', 'u_c']),
            },
          ],
        },
        {
          id: 'th_ms',
          slug: 'berkeley',
          track: 'banking',
          company: 'Morgan Stanley',
          title: 'Morgan Stanley recruiting',
          startedBy: 'Priya Raman',
          createdAt: ago(2),
          list: [
            {
              id: 'po_ms',
              author: priya,
              body: 'HireVue went out this week for the summer analyst class.',
              createdAt: ago(2),
              voters: new Set(),
            },
          ],
        },
      );
    });
    // no score strip above the tabs
    await expect(
      panel.getByRole('tab', { name: 'Members' }).or(panel.getByRole('tab', { name: 'Classmates' })),
    ).toBeVisible();
    await expect(panel).not.toContainText('ELO');
    await panel.getByRole('tab', { name: 'Forums' }).click();
    // one channel: every post in the group, no tracks to pick, no line of instructions
    await expect(panel.getByTestId('forum-track')).toHaveCount(0);
    await expect(panel.getByTestId('forum-new')).toContainText('Ask the group');
    const threads = panel.getByTestId('forum-thread');
    await expect(threads).toHaveCount(2);
    // Hot: the post someone wrote in two hours ago beats the better one that went quiet a day ago
    await expect(threads.first().getByTestId('forum-thread-company')).toHaveText('Morgan Stanley');
    await expect(threads.first().getByTestId('forum-thread-author')).toHaveText('Priya Raman');
    await expect(threads.first().getByTestId('forum-snippet')).toContainText('HireVue went out');
    await shot(page, 'c1-channel');
    await panel.getByTestId('forum-sort-top').click();
    await expect(threads.first()).toContainText('Goldman Sachs');
    await expect(threads.first().getByTestId('forum-thread-score')).toHaveText('1');
    await shot(page, 'c2-threads');
    await panel.getByTestId('forum-sort-new').click();
    await expect(threads.first()).toContainText('Morgan Stanley');
    await panel.locator('[data-thread="th_gs"]').click();
    const view = panel.getByTestId('forum-thread-view');
    const items = view.getByTestId('forum-post-item');
    // the first post on top, then replies by Top with the answer under the one it answers, the voted-down one folded
    await expect(items).toHaveCount(4);
    await expect(items.nth(0)).toContainText('Superday is two rounds');
    await expect(items.nth(0)).toContainText('Trusted');
    await expect(items.nth(1)).toContainText('walk a DCF');
    await expect(view.locator('li[data-depth="1"]')).toContainText('one long and one short');
    await expect(items.nth(3)).toHaveAttribute('data-state', 'folded');
    await expect(view.getByTestId('forum-reply-count')).toHaveText('3 replies');
    await shot(page, 'c3-thread');
    await items.nth(3).getByTestId('forum-unfold').click();
    await expect(items.nth(3)).toContainText('network harder');
    // a vote shows at once: up, then down, then off
    const first = items.nth(0);
    await first.getByTestId('forum-helpful').click();
    await expect(first.getByTestId('forum-helpful')).toHaveAttribute('aria-pressed', 'true');
    await expect(first.getByTestId('forum-score')).toHaveText('2');
    await first.getByTestId('forum-downvote').click();
    await expect(first.getByTestId('forum-score')).toHaveText('0');
    await expect(first.getByTestId('forum-downvote')).toHaveAttribute('aria-pressed', 'true');
    await first.getByTestId('forum-downvote').click();
    await expect(first.getByTestId('forum-score')).toHaveText('1');
    // an answer to Priya's reply hangs under it
    await items.nth(1).getByTestId('forum-answer').click();
    await view.getByTestId('forum-answer-body').fill('Did they want a full model or the outline?');
    await view.getByTestId('forum-answer-send').click();
    await expect(view.locator('li[data-depth="1"]')).toHaveCount(2);
    expect(api.state.community.threads[0]!.list.at(-1)!.parentId).toBe('po_good');
    // a reply from the box at the foot, sent with Cmd or Ctrl + Enter
    await view.getByTestId('forum-reply-body').fill('Bring two spreads questions.');
    await view.getByTestId('forum-reply-body').press('ControlOrMeta+Enter');
    await expect(items).toHaveCount(6);
    const mine = view.locator('[data-testid="forum-post-item"]', { hasText: 'Bring two spreads questions.' });
    // your own post: no voting, but Edit and Delete
    await expect(mine.getByTestId('forum-helpful')).toBeDisabled();
    await mine.getByTestId('forum-post-menu').click();
    await page.getByTestId('forum-edit').click();
    await view.getByTestId('forum-edit-body').fill('Bring two spreads questions and one on rates.');
    await view.getByTestId('forum-edit-send').click();
    const edited = view.locator('[data-testid="forum-post-item"]', { hasText: 'one on rates' });
    await expect(edited.getByTestId('forum-edited')).toBeVisible();
    await edited.getByTestId('forum-post-menu').click();
    await page.getByTestId('forum-delete').click();
    await edited.getByTestId('forum-delete-yes').click();
    await expect(view).not.toContainText('one on rates');
    // someone else's post: Report, once
    await view
      .locator('[data-testid="forum-post-item"]', { hasText: 'network harder' })
      .getByTestId('forum-post-menu')
      .click();
    await page.getByTestId('forum-report').click();
    await expect
      .poll(() => api.state.community.threads[0]!.list.find((p) => p.id === 'po_bad')!.reported)
      .toBe(true);
    await shot(page, 'c3b-thread-after');
    // back in the list, the thread is read: no "new" badge
    await panel.getByTestId('forum-back').click();
    await expect(panel.locator('[data-thread="th_gs"]').getByTestId('forum-unread')).toHaveCount(0);
    // a new post: no track, and a company only if you want one
    await panel.getByTestId('forum-new').click();
    await panel.getByTestId('forum-new-post-body').fill('Anyone going to the career fair on Friday?');
    await shot(page, 'c2b-new-post');
    await panel.getByTestId('forum-new-post-send').click();
    await expect(panel.getByTestId('forum-thread-view')).toContainText('career fair');
    await expect(panel.getByTestId('forum-no-replies')).toBeVisible();
    await panel.getByTestId('forum-back').click();
    await panel.getByTestId('forum-new').click();
    // a dropdown: a few letters list companies with their logos, and the picked one's logo stands in the field
    await panel.getByTestId('forum-company').fill('mck');
    const option = page.getByTestId('suggest-option').filter({ hasText: 'McKinsey' }).first();
    await expect(option).toBeVisible();
    await shot(page, 'c2c-company-dropdown');
    await option.click();
    await expect(page.getByTestId('suggest-menu')).toHaveCount(0);
    await expect(panel.getByTestId('forum-company')).toHaveValue(/McKinsey/);
    await shot(page, 'c2d-company-picked');
    await panel.getByTestId('forum-new-post-body').fill('Case prep: 30 live cases with a partner.');
    await panel.getByTestId('forum-new-post-send').click();
    await expect(panel.getByTestId('forum-thread-view')).toContainText('McKinsey');
    await panel.getByTestId('forum-back').click();
    await expect(threads).toHaveCount(4);
    expect(api.state.community.threads.slice(2).map((t) => [t.track, t.company])).toEqual([
      ['general', ''],
      ['general', expect.stringContaining('McKinsey')],
    ]);
    await shot(page, 'c1b-channel-after');
  });

  test('bounties: a $1 to $50 value, a classmate offers, you choose, Got the intro closes it, and ELO never moves', async ({
    page,
  }) => {
    const { api, panel } = await open(page);
    await panel.getByRole('tab', { name: 'Bounties' }).click();
    await expect(panel.getByTestId('bounty-empty')).toBeVisible();
    // a short title and one line beside the button, not a ragged paragraph
    await expect(panel.getByTestId('bounty-head')).toContainText('Intro bounties');
    await shot(page, 'c4-bounty-head');
    await panel.getByTestId('bounty-new').click();
    await panel.getByTestId('bounty-ask').fill('Someone on the Stripe payments team');
    // the ask names the company: it is offered with its logo, and picking it fills the field
    await expect(panel.getByTestId('bounty-company-offer')).toHaveText('Stripe');
    await shot(page, 'c4-bounty-offer-company');
    await panel.getByTestId('bounty-company-offer').click();
    await expect(panel.getByTestId('bounty-company')).toHaveValue('Stripe');
    await expect(panel.getByTestId('bounty-company-offers')).toHaveCount(0);
    await panel.getByTestId('bounty-slider').fill('35');
    await expect(panel.getByTestId('bounty-worth')).toHaveText('$35');
    await shot(page, 'c4-bounty-composer');
    await panel.getByTestId('bounty-post').click();
    await expect(panel.getByTestId('bounty')).toHaveCount(1);
    await expect(panel.getByTestId('bounty-reward')).toHaveText('$35');
    expect(api.state.community.elo).toBe(1000);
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
    // an own bounty cancelled is off the list
    await panel.getByTestId('bounty-new').click();
    await panel.getByTestId('bounty-ask').fill('Anyone at Sequoia');
    await panel.getByTestId('bounty-post').click();
    await expect(panel.locator('[data-status="open"]')).toHaveCount(1);
    await panel.locator('[data-status="open"]').getByTestId('bounty-cancel').click();
    await expect(panel.locator('[data-status="open"]')).toHaveCount(0);
    expect(api.state.community.elo).toBe(1000);
  });

  test('a bio: written when asking, or added, changed and cleared on a bounty already up', async ({
    page,
  }) => {
    const { panel } = await open(page);
    await panel.getByRole('tab', { name: 'Bounties' }).click();
    await panel.getByTestId('bounty-new').click();
    // it opens ready to be written in, with nothing to post yet, and Cancel puts it away
    await expect(panel.getByTestId('bounty-ask')).toBeFocused();
    await expect(panel.getByTestId('bounty-post')).toBeDisabled();
    await shot(page, 'b0-composer-empty');
    await panel.getByTestId('bounty-new-cancel').click();
    await expect(panel.getByTestId('bounty-composer')).toHaveCount(0);
    await panel.getByTestId('bounty-new').click();
    await panel.getByTestId('bounty-ask').fill('Research Team');
    await shot(page, 'b1-composer');
    await panel
      .getByTestId('bounty-bio-new')
      .fill('Junior in CS. I want to work on protein models this summer.');
    await shot(page, 'b2-composer-filled');
    // the keyboard posts it from any field, and the opener is back once it is up
    await panel.getByTestId('bounty-bio-new').press('ControlOrMeta+Enter');
    await expect(panel.getByTestId('bounty-composer')).toHaveCount(0);
    await expect(panel.getByTestId('bounty-new')).toBeVisible();
    await expect(panel.getByTestId('bounty-bio')).toHaveText(
      'Junior in CS. I want to work on protein models this summer.',
    );
    await shot(page, 'b3-with-bio');
    // cleared, it asks for one again
    await panel.getByTestId('bounty-bio-open').click();
    await panel.getByTestId('bounty-bio-edit').fill('');
    await panel.getByTestId('bounty-bio-save').click();
    await expect(panel.getByTestId('bounty-bio')).toHaveCount(0);
    await expect(panel.getByTestId('bounty-bio-open')).toHaveText('Add a bio');
    await shot(page, 'b4-no-bio');
    // Escape drops the words and leaves the panel open
    await panel.getByTestId('bounty-bio-open').click();
    await shot(page, 'b5-adding');
    await panel.getByTestId('bounty-bio-edit').fill('Not this');
    await panel.getByTestId('bounty-bio-edit').press('Escape');
    await expect(panel.getByTestId('bounty-bio-edit')).toHaveCount(0);
    await expect(panel.getByTestId('bounty-bio')).toHaveCount(0);
    const long =
      'Berkeley junior studying CS and biology. I spent last summer in a protein folding lab and want to see how research works at a company. Fifteen minutes with anyone on the team would help me decide between a PhD and industry.';
    await panel.getByTestId('bounty-bio-open').click();
    await panel.getByTestId('bounty-bio-edit').fill(long);
    await shot(page, 'b6-writing');
    const save = (await panel.getByTestId('bounty-bio-save').boundingBox())!;
    const at = [save.x + save.width / 2, save.y + save.height / 2] as const;
    await page.mouse.click(...at);
    await expect(panel.getByTestId('bounty-bio')).toHaveText(long);
    // a second press on the same spot opens the bio again, and never cancels the bounty
    await page.mouse.click(...at);
    await expect(panel.getByTestId('bounty-bio-edit')).toHaveValue(long);
    await expect(panel.getByTestId('bounty-bio-save')).toBeDisabled();
    await expect(panel.getByTestId('bounty')).toHaveAttribute('data-status', 'open');
    await panel.getByTestId('bounty-bio-edit').press('Escape');
    await expect(panel.getByTestId('bounty-bio')).toHaveText(long);
    await expect(panel.getByTestId('bounty-bio-open')).toHaveText('Edit bio');
    await shot(page, 'b7-long-bio');
  });

  test('the company field opens on companies, never schools, and lists a school typed for once', async ({
    page,
  }) => {
    const at = '2026-10-01T12:00:00.000Z';
    const orgs = [
      ...Array(9).fill('UC Berkeley'),
      ...Array(4).fill('Berkeley'),
      ...Array(5).fill('UCLA'),
      ...Array(3).fill('Amazon'),
      ...Array(2).fill('Stripe'),
      'Figma',
    ];
    const { panel } = await open(page, (a) =>
      a.state.pages.push({
        changes: {
          people: orgs.map((org, i) => ({
            id: `0d2a7c4e-5b1f-4a9e-8c3d-0a11e10c1b${String(i).padStart(2, '0')}`,
            userId: a.state.user.id,
            displayName: `Person ${i}`,
            firstName: 'Person',
            lastName: String(i),
            currentTitle: 'Student',
            currentOrganizationRaw: org,
            strength: 40,
            sources: ['linkedin'],
            createdAt: at,
            updatedAt: at,
          })),
        },
      }),
    );
    await panel.getByRole('tab', { name: 'Bounties' }).click();
    await panel.getByTestId('bounty-new').click();
    await panel.getByTestId('bounty-company').click();
    const rows = page.getByTestId('suggest-option');
    await expect(rows).toHaveText([/Amazon/, /Stripe/, /Figma/]);
    await shot(page, 'c9-company-opening');
    await panel.getByTestId('bounty-company').fill('berk');
    await expect(rows.first()).toContainText('UC Berkeley');
    await expect(rows.first()).toContainText('13 people');
    expect(
      (await rows.allInnerTexts()).filter((t) => /^(UC )?Berkeley\b(?! Lab)/.test(t.trim())),
    ).toHaveLength(1);
    await shot(page, 'c9-company-berk');
  });

  test('someone else’s bounty: I can help sends an offer once', async ({ page }) => {
    const { api, panel } = await open(page, (a) => {
      a.state.community.bounties.push({
        slug: 'berkeley',
        id: 'bo_seed',
        ask: 'An intro to a PM at Figma',
        company: 'Figma',
        bio: 'Senior in design. I am choosing between two PM offers and would love a frank view.',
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
    await expect(panel.getByTestId('bounty-bio')).toContainText('Senior in design.');
    await expect(panel.getByTestId('bounty-bio-open')).toHaveCount(0);
    await shot(page, 'c7-bounty-other');
    await panel.getByTestId('bounty-help').click();
    await shot(page, 'c8-bounty-help');
    await panel.getByTestId('bounty-offer-note').fill('I know a PM there');
    await panel.getByTestId('bounty-offer-send').click();
    await expect(panel.getByTestId('bounty-offered')).toBeVisible();
    expect(api.state.community.bounties[0]!.offered).toBe(true);
  });
});
