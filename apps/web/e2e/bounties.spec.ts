import { expect, type Page, test } from '@playwright/test';
import { seedBounty } from '../src/test/fakeBounties';
import { actAs, type FakeOrbitApi } from '../src/test/fakeOrbitApi';
import {
  ago,
  DANA,
  day,
  figma,
  LEO,
  ME,
  NOW,
  news,
  openDrawer,
  openFriends,
  PRIYA,
  stanford,
  stripe,
} from './bountySeeds';

/**
 * Bounties in a school group (plan 52), against the fake orbit-api, which keeps the server's rules: several people
 * offer, each has a private chat with the asker, and the asker says who helped. Run on a desktop and on a phone.
 */

const world = (api: FakeOrbitApi) => api.state.community;
const refuse = (api: FakeOrbitApi, route: string, message: string, status = 409, code = 'refused') => {
  world(api).refuseOnce = { route, status, code, message };
};
const mineWithMe = (api: FakeOrbitApi) =>
  seedBounty(
    world(api),
    { ...stanford, ask: 'A product designer at Figma', author: PRIYA, createdAt: ago(40), reward: 35 },
    [
      {
        helper: ME,
        note: 'My roommate works there',
        at: ago(20),
        messages: [{ from: 'asker', text: 'Amazing, are you close?', at: ago(6) }],
        unread: 1,
      },
    ],
    new Date(NOW),
  );

/** Nothing on screen has a long dash or an exclamation mark, or runs past the side. */
async function clean(page: Page) {
  const seen = await page.evaluate(() => {
    const at = document.querySelector('[data-testid="group-members-panel"]') as HTMLElement | null;
    const block = document.querySelector('[data-testid="your-bounties"]') as HTMLElement | null;
    const labels = [...document.querySelectorAll('[data-testid="bounty"] *')].flatMap((e) => [
      e.getAttribute('aria-label'),
      e.getAttribute('title'),
      e.getAttribute('placeholder'),
    ]);
    return {
      text: [at?.innerText, block?.innerText, ...labels].filter(Boolean).join('\n'),
      wide: Math.max(
        document.documentElement.scrollWidth - window.innerWidth,
        ...[...document.querySelectorAll('[data-testid^="bounty-by-"], [data-testid^="bounty-"] button')].map(
          (e) => e.getBoundingClientRect().right - window.innerWidth,
        ),
      ),
    };
  });
  expect(seen.text).not.toMatch(/[—–!]/);
  expect(seen.text).not.toMatch(/play money/i);
  expect(seen.wide).toBeLessThanOrEqual(0);
}

for (const size of ['desktop', '390'] as const) {
  test.describe(`bounties, ${size}`, () => {
    test.use(
      size === '390'
        ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
        : { viewport: { width: 1280, height: 900 } },
    );

    test('an offer stands at once, a refusal puts the note back, and it can be taken back and made again', async ({
      page,
    }) => {
      const api = await openFriends(page, (a) => void figma(a));
      const panel = await openDrawer(page);
      const card = panel.getByTestId('bounty');
      await expect(card.getByTestId('bounty-status')).toHaveText('2 helping');
      await expect(card).not.toContainText('Leo');
      await card.getByTestId('bounty-help').click();
      await expect(card.getByTestId('bounty-offer-note')).toBeFocused();
      await card.getByTestId('bounty-offer-note').fill('I know a PM there');
      refuse(api, '/claim', 'You have offered a lot today.');
      await card.getByTestId('bounty-offer-send').click();
      await expect(card.getByTestId('bounty-problem')).toHaveText('You have offered a lot today.');
      await expect(card.getByTestId('bounty-offer-note')).toHaveValue('I know a PM there');
      await card.getByTestId('bounty-offer-send').click();
      await expect(card.getByTestId('bounty-status')).toHaveText('You offered');
      await expect(card.getByTestId('bounty-chat-preview')).toHaveText('You: I know a PM there');
      await clean(page);
      await card.getByTestId('bounty-withdraw').click();
      await expect(card.getByTestId('bounty-status')).toHaveText('You stepped back');
      await card.getByTestId('bounty-help').click();
      await card.getByTestId('bounty-offer-note').fill('Free again');
      await card.getByTestId('bounty-offer-send').click();
      await card.getByTestId('bounty-chat-toggle').click();
      // the one chat, with both notes
      await expect(card.getByTestId('bounty-message').filter({ hasText: 'I know a PM there' })).toBeVisible();
      await expect(card.getByTestId('bounty-message').filter({ hasText: 'Free again' })).toBeVisible();
      expect(world(api).bounties[0]!.claims.filter((c) => c.helper.userId === 'me')).toHaveLength(1);
    });

    test('the asker opens one of two chats, writes, and the reply arrives; the badge clears', async ({
      page,
    }) => {
      const api = await openFriends(page, (a) => void stripe(a));
      const badge = size === '390' ? page.getByTestId('tab-more-dot') : page.getByTestId('friends-badge');
      await expect(badge).toBeVisible();
      const block = page.getByTestId('your-bounties');
      const rows = block.getByTestId('bounty-chat-row');
      await expect(rows).toHaveCount(2);
      const dana = rows.filter({ hasText: 'Dana' });
      await expect(dana.getByTestId('bounty-chat-dot')).toBeVisible();
      await dana.getByTestId('bounty-chat-toggle').click();
      await expect(dana.getByTestId('bounty-message').first()).toHaveAttribute('data-kind', 'note');
      await expect(badge).toHaveCount(0);
      const box = dana.getByTestId('bounty-chat-write');
      await box.fill('Here they are');
      if (size === '390') await dana.getByTestId('bounty-chat-send').click();
      else {
        await box.press('Shift+Enter');
        await box.pressSequentially('and thanks');
        await box.press('Enter');
      }
      await expect(box).toHaveValue('');
      await expect(dana.getByTestId('bounty-message').last()).toContainText('Here they are');
      const claim = world(api).bounties[0]!.claims[0]!;
      await expect.poll(() => claim.messages.at(-1)!.body).toContain('Here they are');
      actAs(
        api,
        DANA,
        '/friends/bounties/chat/send',
        { claimId: claim.id, body: 'Forwarded it just now', clientId: 'd1' },
        NOW,
      );
      await news(page);
      await expect(dana.getByTestId('bounty-message').last()).toContainText('Forwarded it just now');
      await clean(page);
    });

    test('a message that did not go says why, and goes again unless the day’s limit is reached', async ({
      page,
    }) => {
      const api = await openFriends(page, (a) => void stripe(a));
      const dana = page
        .getByTestId('your-bounties')
        .getByTestId('bounty-chat-row')
        .filter({ hasText: 'Dana' });
      await dana.getByTestId('bounty-chat-toggle').click();
      refuse(api, '/send', 'Something went wrong.', 500, 'internal');
      await dana.getByTestId('bounty-chat-write').fill('Two lines');
      await dana.getByTestId('bounty-chat-send').click();
      await expect(dana.getByTestId('bounty-message-refused')).toContainText(
        'Not sent. Something went wrong.',
      );
      await clean(page);
      await dana.getByTestId('bounty-message-again').click();
      await expect(dana.getByTestId('bounty-message-refused')).toHaveCount(0);
      await expect.poll(() => world(api).bounties[0]!.claims[0]!.messages.at(-1)!.body).toBe('Two lines');
      refuse(api, '/send', 'At most 60 messages a day. Come back tomorrow.', 429, 'rate_limited');
      await dana.getByTestId('bounty-chat-write').fill('One more');
      await dana.getByTestId('bounty-chat-send').click();
      await expect(dana.getByTestId('bounty-message-refused')).toHaveText(
        'Not sent. At most 60 messages a day. Come back tomorrow.',
      );
      await expect(dana.getByTestId('bounty-message-again')).toHaveCount(0);
    });

    test('?chat= opens that chat and leaves the address; ?group= and bounty= open the drawer on one', async ({
      page,
    }) => {
      const api = await openFriends(page, (a) => {
        stripe(a);
        mineWithMe(a);
      });
      const [asked, helping] = world(api).bounties;
      const block = page.getByTestId('your-bounties');
      await page.goto(`friends?chat=${helping!.claims[0]!.id}`);
      await expect(block.getByTestId('bounty-chat-write')).toBeVisible();
      await expect(block.getByTestId('bounty-message').first()).toContainText('My roommate works there');
      await expect(page).toHaveURL(/friends$/);
      // read, the tab it was found on stays
      await expect(block.getByTestId('bounty')).toContainText('Figma');
      await page.goto(`friends?chat=${asked!.claims[1]!.id}`);
      await expect(block.getByTestId('bounty-message').first()).toContainText('I know a PM on Billing');
      await page.goto('friends?chat=nothing');
      await expect(page.getByText('That chat is not here anymore.')).toBeVisible();
      await page.goto(`friends?group=stanford&bounty=${helping!.id}`);
      await expect(
        page.getByTestId('group-members-panel').locator(`[data-bounty="${helping!.id}"]`),
      ).toBeInViewport();
      await expect(page).toHaveURL(/friends$/);
    });

    test('pass and bring back, then two helped and thanked, then reopened', async ({ page }) => {
      const api = await openFriends(page, (a) => void stripe(a));
      const panel = await openDrawer(page);
      const card = panel.getByTestId('bounty');
      const leo = card.getByTestId('bounty-chat-row').filter({ hasText: 'Leo' });
      await leo.getByTestId('bounty-chat-toggle').click();
      await leo.getByTestId('bounty-pass').click();
      await expect(leo.getByTestId('bounty-chat-closed')).toHaveText('You went another way');
      await expect(card.getByTestId('bounty-status')).toHaveText('1 helping');
      await leo.getByTestId('bounty-bring-back').click();
      await expect(leo.getByTestId('bounty-chat-write')).toBeVisible();
      await card.getByTestId('bounty-found').click();
      for (const i of [0, 1]) await card.getByTestId('bounty-tick').nth(i).click();
      await card.getByTestId('bounty-thanks').fill('You both made my week');
      await clean(page);
      await card.getByTestId('bounty-resolve-done').click();
      await expect(card).toHaveAttribute('data-status', 'done');
      await expect(card.getByTestId('bounty-status')).toHaveText('Dana and Leo helped');
      const b = world(api).bounties[0]!;
      await expect
        .poll(() => b.claims.map((c) => c.messages.at(-1)!.body))
        .toEqual(['You both made my week', 'You both made my week']);
      await card.getByTestId('bounty-reopen').click();
      await expect(card).toHaveAttribute('data-status', 'open');
      await expect(card.getByTestId('bounty-status')).toHaveText('2 helping');
    });

    test('the day: chosen in the form, moved once it passed, and kept open near the end', async ({
      page,
    }) => {
      const api = await openFriends(page, (a) => {
        stripe(a, { neededBy: day(-2) });
        seedBounty(
          world(a),
          { ...stanford, ask: 'A researcher at DeepMind', author: ME, createdAt: ago(18.5 * 24) },
          [],
          new Date(NOW),
        );
      });
      const panel = await openDrawer(page);
      const passed = panel.getByTestId('bounty').filter({ hasText: 'Stripe' });
      await expect(passed.getByTestId('bounty-notice')).toContainText('The day passed');
      await passed.getByTestId('bounty-move-day').click();
      // someone offered, so what is asked stays as it was
      const edit = panel.getByTestId('bounty-edit-form');
      await expect(edit.getByTestId('bounty-locked')).toBeVisible();
      await expect(edit.getByTestId('bounty-ask')).toHaveCount(0);
      await edit.getByTestId('bounty-by-week').click();
      await edit.getByTestId('bounty-save').click();
      await expect(passed.getByTestId('bounty-needed')).toHaveText('by Fri');
      await expect
        .poll(() => world(api).bounties.find((b) => b.ask.includes('Stripe'))!.neededBy)
        .toBe(day(3));
      const ends = panel.getByTestId('bounty').filter({ hasText: 'DeepMind' });
      await expect(ends.getByTestId('bounty-notice')).toContainText('Ends in 3 days');
      await ends.getByTestId('bounty-extend').click();
      await expect(ends.getByTestId('bounty-notice')).toHaveCount(0);
      await panel.getByTestId('bounty-new').click();
      await panel.getByTestId('bounty-ask').fill('Anyone at Ramp');
      await panel.getByTestId('bounty-by-day').fill(day(20));
      await expect(panel.getByTestId('bounty-by-own')).toHaveText('Oct 26');
      expect((await panel.getByTestId('bounty-by').boundingBox())!.height).toBeLessThan(56);
      await clean(page);
      await panel.getByTestId('bounty-post').click();
      await expect(
        panel.getByTestId('bounty').filter({ hasText: 'Ramp' }).getByTestId('bounty-needed'),
      ).toHaveText('by Oct 26');
    });

    test('from a chat: a friend request, an ask for the intro, a report and a block', async ({ page }) => {
      const api = await openFriends(page, (a) => void stripe(a));
      const block = page.getByTestId('your-bounties');
      const dana = block.getByTestId('bounty-chat-row').filter({ hasText: 'Dana' });
      await dana.getByTestId('bounty-chat-toggle').click();
      await dana.getByTestId('bounty-chat-add').click();
      await expect(dana.getByTestId('bounty-chat-requested')).toHaveText('Requested');
      await dana.getByTestId('bounty-chat-intro-open').click();
      await dana.getByTestId('friend-ask-match').first().click();
      await dana.getByTestId('friend-ask-send').click();
      await expect(dana.getByTestId('friend-ask-box')).toHaveCount(0);
      await expect.poll(() => api.routes()).toContain('/friends/asks');
      await dana.getByTestId('bounty-chat-menu').click();
      await page.getByTestId('bounty-report').click();
      await dana.getByTestId('bounty-chat-ask-yes').click();
      await expect(dana.getByTestId('bounty-chat-closed')).toHaveText('Reported');
      await expect.poll(() => world(api).bounties[0]!.claims[0]!.reported).toBe(true);
      const leo = block.getByTestId('bounty-chat-row').filter({ hasText: 'Leo' });
      await leo.getByTestId('bounty-chat-toggle').click();
      await leo.getByTestId('bounty-chat-menu').click();
      await page.getByTestId('bounty-block').click();
      await leo.getByTestId('bounty-chat-ask-yes').click();
      await expect(leo.getByTestId('bounty-chat-closed')).toHaveText('Blocked');
      await expect.poll(() => world(api).blocks.size).toBe(1);
      await expect(block.getByTestId('bounty-chat-problem')).toHaveCount(0);
      await clean(page);
    });

    test('for the others: who helped, and a report from the card', async ({ page }) => {
      await openFriends(page, (a) => {
        figma(a);
        seedBounty(
          world(a),
          { ...stanford, ask: 'A data scientist at Spotify', author: PRIYA, status: 'done', endedAt: ago(4) },
          [
            { helper: DANA, note: 'x', status: 'helped' },
            { helper: LEO, note: 'x', status: 'helped' },
          ],
          new Date(NOW),
        );
      });
      const panel = await openDrawer(page);
      const done = panel.getByTestId('bounty').filter({ hasText: 'Spotify' });
      await expect(done.getByTestId('bounty-status')).toHaveText('Dana and Leo helped');
      await expect(done.getByTestId('bounty-help')).toHaveCount(0);
      const card = panel.getByTestId('bounty').filter({ hasText: 'Figma' });
      await card.getByTestId('bounty-menu').click();
      await page.getByTestId('bounty-report-bounty').click();
      await expect(card.getByTestId('bounty-status')).toHaveText('Reported');
      await clean(page);
    });

    test('nothing yet, on the page and in the drawer', async ({ page }) => {
      await openFriends(page);
      const block = page.getByTestId('your-bounties');
      await expect(block.getByTestId('your-bounties-empty')).toContainText('see who needs an intro');
      // the first block at every width: above the search, the invite link and the friends
      const top = (await block.boundingBox())!;
      const column = (await page.getByTestId('friends-column').boundingBox())!;
      if (size === '390') expect(top.y + top.height).toBeLessThanOrEqual(column.y);
      else expect(top.x + top.width).toBeLessThanOrEqual(column.x);
      await block.getByTestId('your-bounties-asked').click();
      await expect(block.getByTestId('your-bounties-empty')).toContainText('Ask for an intro');
      await block.getByTestId('your-bounties-open').click();
      const panel = page.getByTestId('group-members-panel');
      await expect(panel.getByTestId('bounty-empty')).toContainText('No open bounties');
      await panel.getByTestId('bounties-tab-yours').click();
      await expect(panel.getByTestId('bounty-empty')).toContainText('Nothing of yours yet');
      await clean(page);
    });
  });
}
