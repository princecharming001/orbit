import { expect, type Page, test } from '@playwright/test';
import { withFriend } from '../src/test/fakeOrbitApi';
import { withFakeApi } from './fakeApi';
import { loadDemo, onlyNoChat } from './helpers';

/**
 * The student stays where they are: a friend is asked from the Map in a panel over it, a plan on the Map keeps the
 * way back to its company, an intro is asked from Discover and from a profile without a trip to the Map, the chat
 * keeps the conversation on screen, and Settings and Send to many lead back to the page they were opened from.
 */

const panel = (page: Page) => page.getByTestId('panel');

test.describe('Stay where you are', () => {
  test.setTimeout(150_000);
  test('a friend is asked from the Map in a panel: ready to send, sent there, the row says Asked, the Map is still the Map', async ({
    page,
  }) => {
    const api = await withFakeApi(page);
    withFriend(api, { id: api.state.user.id, firstName: api.state.user.firstName ?? 'Maya' }, [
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
    ]);
    api.state.user.onboarding = { completed_at: '2026-10-05T12:00:00.000Z' };
    await page.goto('');
    await page.getByTestId('landing-login').click();
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
    await page.goto('map?reach=1&company=Stripe');
    const ask = page.getByTestId('way-in').filter({ hasText: 'Dan Lee' }).getByTestId('way-in-action');
    await expect(ask).toHaveText('Ask Ana for an intro', { timeout: 25_000 });
    await ask.click();
    const sheet = page.getByTestId('friend-ask-sheet');
    await expect(sheet).toBeVisible();
    // on screen, with the person already filled in, and the Map still underneath
    await expect(sheet.getByTestId('friend-ask-picked')).toContainText('Dan Lee');
    await expect(sheet.getByTestId('friend-ask-send')).toBeInViewport();
    await expect(page).toHaveURL(/\/map\?reach=1&company=Stripe$/);
    // it opens ready to send: a short message to Ana is there, and the student can change it
    await expect(sheet.getByTestId('friend-ask-note')).toHaveValue(/^Hey Ana, .*Dan Lee/);
    await sheet
      .getByTestId('friend-ask-note')
      .fill('Junior at Cornell on payments infra, would love 15 minutes.');
    await sheet.getByTestId('friend-ask-send').click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('toasts')).toContainText('Asked Ana to introduce you to Dan');
    await expect(ask).toHaveText('Asked Ana');
    await expect(page).toHaveURL(/\/map\?reach=1&company=Stripe$/);
    expect(api.state.friendAsks.filter((a) => a.askerUserId === api.state.user.id)).toHaveLength(1);
  });

  test('a plan on the Map keeps the way back to its company, and drafting keeps the student on the plan', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('map?reach=1&company=Stripe');
    await expect(page.getByTestId('map-warm-intro-ask').first()).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('company-plan').click();
    await expect(page.getByTestId('target-plan-draft-all')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('map-plan-back')).toHaveText('Back to people at Stripe');
    await expect(page).toHaveURL(/company=Stripe&plan=1$/);
    // the link above the plan and the browser's Back both return to the company's people
    await page.getByTestId('map-plan-back').click();
    await expect(page.getByTestId('map-warm-intro-ask').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('target-plan-draft-all')).toHaveCount(0);
    await expect(page).toHaveURL(/\/map\?reach=1&company=Stripe$/);
    await page.getByTestId('company-plan').click();
    await expect(page.getByTestId('target-plan-draft-all')).toBeVisible({ timeout: 30_000 });
    await page.goBack();
    await expect(page.getByTestId('map-warm-intro-ask').first()).toBeVisible({ timeout: 20_000 });

    // Draft all: still on the plan, each drafted row offers Review, which opens the draft over the map
    await page.getByTestId('company-plan').click();
    await page.getByTestId('target-plan-draft-all').click();
    const review = page.getByTestId('target-plan-review').first();
    await expect(review).toBeVisible({ timeout: 60_000 });
    await expect(page).toHaveURL(/\/map\?/);
    await review.click();
    await expect(page.getByTestId('next-panel')).toBeVisible();
    await expect(page).toHaveURL(/\/map\?.*next=/);
  });

  test('an intro is asked from Discover and from a profile without a trip to the Map', async ({ page }) => {
    await loadDemo(page);
    await page.goto('discover');
    const intro = page.getByTestId('rec-intro').first();
    await intro.scrollIntoViewIfNeeded();
    await intro.click();
    await expect(page.getByTestId('next-panel')).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/discover\?next=/);
    await expect(page.getByTestId('next-panel-title')).toContainText('for an intro');
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/discover$/);

    // a profile: Find intro, the one button beside Write to, shows the routes under Who they know, and the ask opens
    // over the profile
    await page.goto('people/p66');
    await expect(page.getByTestId('person-more')).toHaveCount(0);
    await page.getByTestId('person-header').getByRole('button', { name: 'Find intro', exact: true }).click();
    await expect(page).toHaveURL(/\/people\/p66\?tab=connections$/);
    const routes = page.getByTestId('person-intros');
    await expect(routes.getByTestId('map-warm-intro-ask').first()).toBeVisible({ timeout: 20_000 });
    await expect(routes.getByTestId('person-intros-map')).toHaveAttribute('href', /\/map\?reach=p66$/);
    await routes.getByTestId('map-warm-intro-ask').first().click();
    await expect(page.getByTestId('next-panel')).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/people\/p66\?tab=connections&next=/);
  });

  test("the Map names the company's page, and that page leads back to the Map", async ({ page }) => {
    await loadDemo(page);
    await page.goto('map?reach=1&company=Stripe');
    await page.getByRole('link', { name: "Open Stripe's page" }).click();
    await expect(page.getByTestId('company-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('company-back-link')).toHaveText('Back to map');
    await page.getByTestId('company-back-link').click();
    await expect(page).toHaveURL(/\/map\?reach=1&company=Stripe$/);
  });

  test('Discover opens on people, with no search box; a link that names a company opens the Map on it', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('discover');
    await expect(page.getByTestId('discover-feed')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('main').getByRole('textbox')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Find an intro on the Map' })).toHaveCount(0);
    await page.goto('map?reach=1&q=Stripe');
    await expect(page.getByTestId('reach-input')).toHaveValue('Stripe');
    await expect(page.getByTestId('map-warm-intro-ask').first()).toBeVisible({ timeout: 20_000 });
  });

  test('the chat keeps the conversation: no panel beside a draft card, and Chats opens beside it', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.getByTestId('composer-input').fill('Draft a follow-up to Daniel Okafor');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('result-draft')).toBeVisible({ timeout: 30_000 });
    // the card is where the draft is read and sent: nothing opened beside it
    await page.waitForTimeout(1000);
    await expect(panel(page)).toHaveCount(0);

    await page.goto('');
    await page.getByTestId('chip-who-today').click();
    await expect(page.getByTestId('result-brief')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('brief-more').click();
    await expect(page.getByTestId('panel-title')).toHaveText('Drafts');
    // a page the panel could not show used to replace the chat
    await panel(page).getByTestId('coming-up-chats').click();
    await expect(page.getByTestId('panel-title')).toHaveText('Conversations');
    expect(page.url()).toContain('panel=%2Fchats');
    await expect(page.getByTestId('chat-thread')).toBeVisible();
    await expect(page.getByTestId('composer-input')).toBeVisible();
  });

  test('Settings and Send to many lead back to the page they were opened from', async ({ page }) => {
    await loadDemo(page);
    await page.goto('inbox');
    await expect(page.getByRole('heading', { name: 'Drafts', level: 1 })).toBeVisible();
    await page.getByRole('link', { name: 'Settings' }).first().click();
    await expect(page).toHaveURL(/\/settings/);
    await expect(page.getByTestId('settings-back-link')).toHaveText('Back to Drafts');
    // a second section on the way does not change where Back leads
    await page.getByRole('link', { name: 'Goals' }).first().click();
    await expect(page).toHaveURL(/\/settings\/goals/);
    await page.getByTestId('settings-back-link').click();
    await expect(page).toHaveURL(/\/inbox$/);
    // the sections are one stop in history: the browser's Back leaves Settings in one step too
    await page.getByRole('link', { name: 'Settings' }).first().click();
    await page.getByRole('link', { name: 'Goals' }).first().click();
    await expect(page).toHaveURL(/\/settings\/goals/);
    await page.goBack();
    await expect(page).toHaveURL(/\/inbox$/);

    await page.goto('people?view=list');
    await page.getByTestId('people-more').click();
    await page.getByTestId('people-select').click();
    await onlyNoChat(page);
    await page.getByTestId('people-row-select').nth(1).click();
    await page.getByTestId('people-row-select').nth(2).click();
    await page.getByRole('button', { name: /^Write to/ }).click();
    await expect(page).toHaveURL(/\/send\?batch=/);
    await expect(page.getByTestId('send-many')).toBeVisible();
    // the one press sends them all (the clock beside it schedules instead)
    await page.getByRole('button', { name: /^Send all/ }).click();
    // the end screen names the page this was opened from, and goes back to it
    await expect(page.getByTestId('send-many-back')).toHaveText('Back to People', { timeout: 30_000 });
    await page.getByTestId('send-many-back').click();
    await expect(page).toHaveURL(/\/people\?view=list$/);
  });
});
