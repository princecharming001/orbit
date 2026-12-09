import { expect, type Page, test } from '@playwright/test';
import { commentCard } from '../src/test/fakeComments';
import type { FakeOrbitApi } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';

/**
 * Plan 46, Comments, end to end against the fake orbit-api: the owner has the tab (before it is launched) and a normal
 * account has neither the tab nor the page; a card shows the whole comment, Post sends the edited words and the card
 * moves to Posted; the tab title stays "Orbit". With SHOTS=<folder> the page is photographed at each step for review.
 */

async function signedIn(page: Page, o: { owner?: boolean; cards?: boolean } = {}): Promise<FakeOrbitApi> {
  const api = await withFakeApi(page);
  api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
  api.state.isOwner = o.owner ?? true;
  api.state.features = [];
  api.state.comments.lastLook = { at: new Date().toISOString(), found: 6, kept: 3 };
  if (o.cards !== false)
    api.state.comments.cards = [
      commentCard({
        author: { name: 'Maya Chen', role: 'Engineering Manager', company: 'Netflix' },
        ask: 'dm',
        summary:
          'Hiring machine learning interns for Summer 2027 on the personalization team, and asking people to send a DM.',
        draft:
          'The personalization team sounds like it owns a lot. Does an intern start on the data pipeline or go straight to the ranking models, and who do they pair with in the first month?',
      }),
      commentCard({
        author: { name: 'Jordan Ellis', role: 'University Recruiter', company: 'Stripe' },
        ask: 'apply',
        summary: 'Opening the Summer 2027 software engineering internship, with an application link.',
        draft:
          'Payments infrastructure is a hard place to start. Which of the intern projects from last summer shipped to users, and was it a team of interns or one person per project?',
        postedAt: new Date(Date.now() - 20 * 3_600_000).toISOString(),
        score: 62,
      }),
      commentCard({
        author: { name: 'Priya Natarajan', role: 'Data Science Manager', company: 'Spotify' },
        ask: 'refer',
        summary: 'Hiring data science interns and offering to refer people she hears from.',
        draft: undefined,
        draftNote: 'not_usable',
        postedAt: new Date(Date.now() - 50 * 3_600_000).toISOString(),
        score: 55,
      }),
    ];
  await page.goto('');
  await page.getByTestId('landing-login').click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
  return api;
}

const shot = async (page: Page, name: string, full = true) => {
  const dir = process.env.SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: full });
};

test('the owner has the tab; a card is read whole, edited and posted; the title stays Orbit', async ({
  page,
}) => {
  const api = await signedIn(page);
  await page.getByRole('link', { name: 'Comments' }).first().click();
  await expect(page).toHaveURL(/\/comments$/);
  await expect(page.getByTestId('comments-page')).toBeVisible();
  await expect(page).toHaveTitle('Orbit');
  await expect(page.getByTestId('comment-card')).toHaveCount(3);
  // the whole comment is on the card with no scrolling box
  const box = page.getByTestId('comment-text').first();
  const fits = await box.evaluate((el) => el.scrollHeight <= el.clientHeight + 2);
  expect(fits).toBe(true);
  await shot(page, 'ready-desktop');

  await page.getByTestId('comment-read').first().click();
  await expect(page.getByTestId('comment-post-body')).toContainText('DM me with your resume');
  await shot(page, 'ready-read-post');

  await box.fill(
    'Does an intern on personalization start on the pipeline or on ranking, and who do they pair with first?',
  );
  await page.getByTestId('comment-post').first().click();
  await expect(page.getByTestId('comment-card')).toHaveCount(2);
  expect(api.state.comments.cards.find((c) => c.status === 'posted')?.final).toMatch(
    /^Does an intern on personalization/,
  );
  await page.getByRole('tab', { name: /Posted/ }).click();
  await expect(page.getByTestId('comment-final')).toContainText('Does an intern on personalization');
  await shot(page, 'posted');
  await page.getByRole('tab', { name: /Ready/ }).click();
  await page.getByTestId('comment-skip').first().click();
  await page.getByRole('tab', { name: /Skipped/ }).click();
  await expect(page.getByTestId('comment-restore')).toBeVisible();
  await shot(page, 'skipped');
});

test('a normal account has no Comments tab, and its address says so in one line', async ({ page }) => {
  await signedIn(page, { owner: false });
  await expect(page.getByRole('link', { name: 'Comments' })).toHaveCount(0);
  await page.goto('comments');
  await expect(page.getByTestId('comments-off')).toBeVisible();
  await expect(page).toHaveTitle('Orbit');
});

test('first visit and the empty page read well', async ({ page }) => {
  const api = await signedIn(page, { cards: false });
  api.state.comments.lastLook = undefined;
  api.state.comments.arriving = [commentCard()];
  await page.getByRole('link', { name: 'Comments' }).first().click();
  await expect(page.getByTestId('comments-looking')).toBeVisible();
  await shot(page, 'first-look');
});

test('on a phone the card is one column with full width buttons', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedIn(page);
  await page.goto('comments');
  await expect(page.getByTestId('comment-card').first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  await shot(page, 'ready-phone');
});
