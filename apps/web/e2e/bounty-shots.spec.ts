import { expect, type Locator, type Page, test } from '@playwright/test';
import { seedBounty } from '../src/test/fakeBounties';
import type { FakeOrbitApi } from '../src/test/fakeOrbitApi';
import {
  ago,
  DANA,
  day,
  figma,
  GRACE,
  LEO,
  ME,
  NOW,
  openDrawer,
  openFriends,
  PRIYA,
  SAM,
  stanford,
  stripe,
} from './bountySeeds';

/**
 * Pictures of every state of the bounty screens, for the owner to look at. Run with
 * `BOUNTY_SHOTS=/some/folder playwright test --project=app e2e/bounty-shots.spec.ts`; skipped otherwise.
 */
const OUT = process.env.BOUNTY_SHOTS;
test.skip(!OUT, 'pictures only: set BOUNTY_SHOTS to a folder');

/** one ask for each way a chat ends */
const ASKS = {
  resolved: 'An engineer at Notion',
  cancelled: 'A recruiter at Airbnb',
  expired: 'An analyst at Goldman Sachs',
  left: 'A PM at Duolingo',
  blocked: 'A designer at Pinterest',
  reported: 'Someone in research at Pfizer',
  former: 'A consultant at Bain',
  withdrawn: 'An engineer at Waymo',
} as const;

const world = (api: FakeOrbitApi) => api.state.community;
const at = new Date(NOW);

for (const size of ['desktop', '390'] as const) {
  test.describe(`bounty pictures, ${size}`, () => {
    test.use(
      size === '390'
        ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
        : { viewport: { width: 1280, height: 900 } },
    );
    const shot = async (page: Page, name: string, el?: Locator) => {
      if (el) await el.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await page.clock.runFor(700);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/${name}-${size}.png` });
    };

    test('someone else’s bounty', async ({ page }) => {
      await openFriends(page, (a) => {
        figma(a);
        seedBounty(
          world(a),
          {
            ...stanford,
            ask: 'An associate at Sequoia',
            reward: 50,
            author: SAM,
            createdAt: ago(100),
            neededBy: day(1),
          },
          [
            {
              helper: ME,
              note: 'I met one at a talk',
              status: 'passed',
              at: ago(80),
              line: 'Sam went another way',
            },
          ],
          at,
        );
        seedBounty(
          world(a),
          {
            ...stanford,
            ask: 'A data scientist at Spotify',
            reward: 15,
            author: GRACE,
            status: 'done',
            createdAt: ago(200),
            endedAt: ago(40),
          },
          [
            { helper: DANA, note: 'x', status: 'helped' },
            { helper: LEO, note: 'x', status: 'helped' },
          ],
          at,
        );
      });
      const panel = await openDrawer(page);
      const card = panel.getByTestId('bounty').filter({ hasText: 'Figma' });
      await shot(page, '01-open-not-claimed');
      await card.getByTestId('bounty-help').click();
      await card
        .getByTestId('bounty-offer-note')
        .fill('My roommate moved to their design systems team in June');
      await shot(page, '02-offering-with-note');
      await card.getByTestId('bounty-offer-send').click();
      await expect(card.getByTestId('bounty-withdraw')).toBeVisible();
      await shot(page, '03-claimed-by-me');
      await card.getByTestId('bounty-withdraw').click();
      await shot(page, '04-withdrawn');
      await shot(page, '05-passed', panel.getByTestId('bounty').filter({ hasText: 'Sequoia' }));
      await shot(page, '06-resolved-for-others', panel.getByTestId('bounty').filter({ hasText: 'Spotify' }));
    });

    test('an offer refused', async ({ page }) => {
      const api = await openFriends(page, (a) => void figma(a));
      const panel = await openDrawer(page);
      world(api).refuseOnce = {
        route: '/claim',
        status: 409,
        code: 'full',
        message: 'Eight people are already helping.',
      };
      await panel.getByTestId('bounty-help').click();
      await panel
        .getByTestId('bounty-offer-note')
        .fill('My roommate moved to their design systems team in June');
      await panel.getByTestId('bounty-offer-send').click();
      await expect(panel.getByTestId('bounty-problem')).toBeVisible();
      await shot(page, '07-offer-refused');
    });

    test('mine: helpers, edit, resolve, resolved', async ({ page }) => {
      await openFriends(page, (a) => void stripe(a));
      const panel = await openDrawer(page);
      const card = panel.getByTestId('bounty');
      await shot(page, '08-mine-two-helpers-unread');
      await card.getByTestId('bounty-edit').click();
      await shot(page, '09-mine-edit-locked');
      await card.getByTestId('bounty-edit-cancel').click();
      await card.getByTestId('bounty-cancel').click();
      await shot(page, '10-mine-cancel-question');
      await card.getByTestId('bounty-cancel-no').click();
      await card.getByTestId('bounty-found').click();
      await shot(page, '11-resolve-nobody-ticked');
      await card.getByTestId('bounty-tick').nth(0).check({ force: true });
      await card.getByTestId('bounty-tick').nth(1).check({ force: true });
      await card.getByTestId('bounty-thanks').fill('Talked to them both. This made my week.');
      await shot(page, '12-resolve-ticks-and-thanks');
      await card.getByTestId('bounty-resolve-done').click();
      await expect(card).toHaveAttribute('data-status', 'done');
      await shot(page, '13-mine-resolved');
    });

    test('mine: none yet, the day passed, ends soon, expired, hidden', async ({ page }) => {
      await openFriends(page, (a) => {
        seedBounty(
          world(a),
          {
            ...stanford,
            ask: 'Someone who moved from banking to climate',
            reward: 12,
            author: ME,
            createdAt: ago(5),
          },
          [],
          at,
        );
        stripe(a, { neededBy: day(-2) });
        seedBounty(
          world(a),
          {
            ...stanford,
            ask: 'A researcher at DeepMind',
            company: 'DeepMind',
            reward: 40,
            author: ME,
            createdAt: ago(18.5 * 24),
          },
          [{ helper: SAM, note: 'My lab works with one', at: ago(300) }],
          at,
        );
        seedBounty(
          world(a),
          {
            ...stanford,
            ask: 'A founder in Y Combinator',
            reward: 25,
            author: ME,
            status: 'expired',
            createdAt: ago(23 * 24),
            endedAt: ago(48),
          },
          [],
          at,
        );
        seedBounty(
          world(a),
          {
            ...stanford,
            ask: 'Anyone at Jane Street',
            reward: 30,
            author: ME,
            createdAt: ago(60),
            hidden: true,
          },
          [],
          at,
        );
      });
      const panel = await openDrawer(page);
      await panel.getByTestId('bounties-tab-yours').click();
      const of = (t: string) => panel.getByTestId('bounty').filter({ hasText: t });
      await shot(page, '14-mine-no-helpers', of('climate'));
      await shot(page, '15-mine-day-passed', of('Stripe').getByTestId('bounty-foot'));
      await shot(page, '16-mine-ends-soon', of('DeepMind').getByTestId('bounty-foot'));
      await shot(page, '17-mine-expired', of('Y Combinator').getByTestId('bounty-foot'));
      await shot(page, '18-mine-hidden', of('Jane Street').getByTestId('bounty-foot'));
    });

    test('the form', async ({ page }) => {
      await openFriends(page);
      const panel = await openDrawer(page);
      await shot(page, '19-drawer-open-empty');
      await panel.getByTestId('bounties-tab-yours').click();
      await shot(page, '20-drawer-yours-empty');
      await panel.getByTestId('bounty-new').click();
      await shot(page, '21-form-empty');
      await panel.getByTestId('bounty-ask').fill('A PM on the Stripe payments team');
      await panel
        .getByTestId('bounty-bio-new')
        .fill('Junior in CS. I built a checkout for our campus store.');
      await panel.getByTestId('bounty-by-day').fill(day(20));
      await shot(page, '22-form-day-picked');
    });

    test('the thread, asker', async ({ page }) => {
      const api = await openFriends(page, (a) => {
        const b = stripe(a);
        const c = b.claims[0]!;
        // a long talk, so there is something earlier
        c.messages.splice(
          1,
          0,
          ...Array.from({ length: 14 }, (_, i) => ({
            id: `old_${i}`,
            kind: 'text' as const,
            body: i % 2 ? 'Let me check with them tonight.' : 'Do you know which team they are on?',
            userId: i % 2 ? DANA.userId : 'me',
            createdAt: ago(25.9 - i * 0.05),
          })),
        );
      });
      const panel = await openDrawer(page);
      const row = panel.getByTestId('bounty-chat-row').filter({ hasText: 'Dana' });
      await row.getByTestId('bounty-chat-toggle').click();
      await expect(row.getByTestId('bounty-chat-write')).toBeVisible();
      await shot(page, '23-thread-with-earlier', row.getByTestId('bounty-chat-acts'));
      world(api).refuseOnce = {
        route: '/send',
        status: 500,
        code: 'internal',
        message: 'Something went wrong.',
      };
      await row
        .getByTestId('bounty-chat-write')
        .fill(
          'Hi, I am a junior at Stanford and built a checkout from scratch. Could we talk for fifteen minutes?',
        );
      await row.getByTestId('bounty-chat-send').click();
      await expect(row.getByTestId('bounty-message-refused')).toBeVisible();
      await shot(page, '24-thread-not-sent', row.getByTestId('bounty-chat-acts'));
      await row.getByTestId('bounty-message-again').click();
      await expect(row.getByTestId('bounty-message-refused')).toHaveCount(0);
      await row.getByTestId('bounty-chat-add').click();
      await expect(row.getByTestId('bounty-chat-requested')).toBeVisible();
      await shot(page, '25-thread-friend-requested', row.getByTestId('bounty-chat-acts'));
      await row.getByTestId('bounty-chat-menu').click();
      await shot(page, '26-thread-menu');
      await page.getByTestId('bounty-block').click();
      await shot(page, '27-thread-block-question', row.getByTestId('bounty-chat-ask'));
      await row.getByTestId('bounty-chat-ask-no').click();
      await row.getByTestId('bounty-chat-intro-open').click();
      await expect(row.getByTestId('friend-ask-match').first()).toBeVisible();
      await shot(page, '28-thread-ask-for-the-intro', row.getByTestId('bounty-chat-intro'));
      await row.getByTestId('friend-ask-close').click();
      await row.getByTestId('bounty-pass').click();
      await expect(row.getByTestId('bounty-bring-back')).toBeVisible();
      await shot(page, '29-thread-passed-bring-back', row.getByTestId('bounty-bring-back'));
    });

    test('a message past the day’s limit', async ({ page }) => {
      const api = await openFriends(page, (a) => void stripe(a));
      const panel = await openDrawer(page);
      const row = panel.getByTestId('bounty-chat-row').filter({ hasText: 'Dana' });
      await row.getByTestId('bounty-chat-toggle').click();
      world(api).refuseOnce = {
        route: '/send',
        status: 429,
        code: 'rate_limited',
        message: 'At most 60 messages a day. Come back tomorrow.',
      };
      await row.getByTestId('bounty-chat-write').fill('Here they are. Thank you for doing this.');
      await row.getByTestId('bounty-chat-send').click();
      await expect(row.getByTestId('bounty-message-refused')).toBeVisible();
      await shot(page, '24-thread-daily-limit', row.getByTestId('bounty-chat-acts'));
    });

    test('the thread, every way it can only be read', async ({ page }) => {
      const reasons = [
        'resolved',
        'cancelled',
        'expired',
        'left',
        'blocked',
        'reported',
        'former',
        'withdrawn',
      ] as const;
      await openFriends(page, (a) => {
        for (const why of reasons) {
          const status =
            why === 'resolved' ? 'done' : why === 'cancelled' || why === 'expired' ? why : 'open';
          const asker = why === 'withdrawn' ? ME : why === 'former' ? DANA : PRIYA;
          seedBounty(
            world(a),
            {
              ...stanford,
              ask: ASKS[why],
              reward: 18,
              author: asker,
              status,
              createdAt: ago(90),
              ...(status === 'open' ? {} : { endedAt: ago(3) }),
            },
            [
              {
                helper: asker === ME ? LEO : ME,
                note: 'I worked with one last year',
                at: ago(60),
                messages: [{ from: 'asker', text: 'Thanks, which team?', at: ago(50) }],
                status: why === 'withdrawn' ? 'withdrawn' : why === 'former' ? 'active' : 'closed',
                ...(why === 'withdrawn' || why === 'former' ? {} : { reason: why }),
              },
            ],
            at,
          );
        }
        world(a).former.add(DANA.userId);
      });
      const block = page.getByTestId('your-bounties');
      await block.getByTestId('your-bounties-helping').click();
      const all = block.getByTestId('your-bounties-all');
      if (await all.isVisible()) await all.click();
      for (const why of reasons) {
        if (why === 'withdrawn') await block.getByTestId('your-bounties-asked').click();
        const card = block.getByTestId('bounty').filter({ hasText: ASKS[why] });
        await card.getByTestId('bounty-chat-toggle').click();
        await expect(card.getByTestId('bounty-chat-closed')).toBeVisible();
        await shot(page, `30-read-only-${why}`, card.getByTestId('bounty-chat-closed'));
        await card.getByTestId('bounty-chat-toggle').click();
      }
    });

    test('the Friends page block, the badge and the system line', async ({ page }) => {
      await openFriends(page, (a) => {
        stripe(a);
        const b = figma(a);
        b.claims.push(
          ...seedBounty(
            { ...world(a), bounties: [] },
            { ...stanford, ask: b.ask, author: PRIYA },
            [
              {
                helper: ME,
                note: 'My roommate moved to their design systems team in June',
                at: ago(20),
                messages: [
                  { from: 'asker', text: 'Amazing. Is she someone you talk to often?', at: ago(6) },
                  { from: 'helper', text: 'We live together, so yes', at: ago(5) },
                  {
                    from: 'asker',
                    kind: 'system',
                    text: 'Priya asked for an intro to Hana Kim',
                    at: ago(1.2),
                    askId: 'ask_1',
                  },
                ],
                unread: 1,
                line: 'Priya asked for an intro to Hana Kim',
              },
            ],
            at,
          ).claims,
        );
      });
      const block = page.getByTestId('your-bounties');
      await expect(block.getByTestId('bounty')).toHaveCount(1);
      if (size === '390') {
        await page.getByTestId('tab-more').click();
        await shot(page, '31-friends-badge');
        await page.getByTestId('more-sheet').getByRole('button', { name: 'Close' }).click();
      }
      await shot(page, '32-friends-block-helping', block);
      await block.getByTestId('bounty-chat-toggle').click();
      await expect(block.getByTestId('bounty-open-ask')).toBeVisible();
      await shot(page, '33-thread-helper-system-line', block.getByTestId('bounty-foot'));
      await block.getByTestId('your-bounties-asked').click();
      await shot(page, '34-friends-block-you-asked', block);
    });

    test('empty on the Friends page', async ({ page }) => {
      await openFriends(page);
      const block = page.getByTestId('your-bounties');
      await expect(block.getByTestId('your-bounties-empty')).toBeVisible();
      await shot(page, '35-friends-block-helping-empty', block);
      await block.getByTestId('your-bounties-asked').click();
      await shot(page, '36-friends-block-asked-empty', block);
    });

    test('the settings switch', async ({ page }) => {
      await openFriends(page);
      await page.goto('settings');
      await page.getByRole('button', { name: 'Edit profile' }).click();
      const sw = page.getByTestId('settings-bounty-emails');
      await expect(sw).toBeVisible({ timeout: 15_000 });
      await shot(page, '37-settings-switch', sw);
    });
  });
}
