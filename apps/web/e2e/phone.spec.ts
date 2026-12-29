import { expect, type Page, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';
import { openProfileForm, prep } from './helpers';

/**
 * Plan 40: setup asks for a phone number to text when Orbit is ready, with the country in the field, and Settings,
 * Profile keeps it. The text and the email are sent by the Orbit account's server, so this is account mode against the
 * fake orbit-api; a browser-only setup (no account) has nothing to send them with and never asks.
 */
async function upToPhone(page: Page) {
  const api = await withFakeApi(page);
  await page.goto('');
  await page
    .getByRole('button', { name: /^get started/i })
    .first()
    .click();
  // 18 or older, and the terms: setup does not go on without the tick
  await page.getByTestId('ob-age-terms').check();
  await page.getByTestId('ob-google-signin').click();
  await expect(page).toHaveURL(/\/onboarding\/1$/, { timeout: 20_000 });
  await page.getByTestId('ob-year').selectOption('2027');
  await page.getByRole('button', { name: /^continue$/i }).click();
  await page.getByTestId('ob-fn-pm').click();
  await page.getByRole('button', { name: /^continue$/i }).click();
  // the next step is on screen before its Continue is pressed: the last step has one of the same name
  await expect(page.getByTestId('ob-company')).toBeVisible();
  await page.getByRole('button', { name: /^continue$/i }).click(); // companies
  await page.getByTestId('ob-skip').click(); // LinkedIn
  await expect(page).toHaveURL(/\/onboarding\/phone$/);
  return api;
}

test.describe('a phone number for the "Orbit is ready" text (plan 40)', () => {
  test('setup takes a number with its country, and Settings, Profile shows it', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await upToPhone(page);
    const step = page.getByTestId('ob-phone');
    await expect(step).toContainText('Where should we text you?');
    await expect(page.getByTestId('ob-phone-skip')).toHaveText('Skip, just email me');
    // the country is in the field: the US first for a student in a US time zone
    await expect(page.getByTestId('phone-country')).toHaveAttribute('data-country', 'US');
    await expect(page.getByTestId('phone-country')).toContainText('+1');
    const save = page.getByTestId('ob-phone-save');
    await expect(save).toBeDisabled();
    // the list searches by name or code, and the keyboard picks
    await page.getByTestId('phone-country').click();
    await expect(page.getByTestId('phone-country-option').first()).toHaveAttribute('data-country', 'US');
    await page.getByTestId('phone-country-search').fill('+44');
    await expect(page.getByTestId('phone-country-option').first()).toHaveAttribute('data-country', 'GB');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('phone-country')).toHaveAttribute('data-country', 'GB');
    // a pasted number with its own code switches the country back
    await page.getByTestId('phone-input').fill('+1 415 555 0123');
    await expect(page.getByTestId('phone-country')).toHaveAttribute('data-country', 'US');
    await expect(page.getByTestId('phone-input')).toHaveValue('(415) 555-0123');
    await save.click();
    await expect(page.getByTestId('ob-ready')).toBeVisible();
    await page.getByTestId('ob-ready-open').click();
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
    // the account's server holds the number: it is what sends the text
    expect(api.state.notify).toMatchObject({ phone: '+14155550123', country: 'US', smsOn: true });
    await openProfileForm(page);
    const row = page.getByTestId('settings-phone');
    await expect(row.getByTestId('phone-input')).toHaveValue('(415) 555-0123');
    await expect(row.getByTestId('phone-country')).toHaveAttribute('data-country', 'US');
    await expect(row.getByTestId('settings-phone-sms-on')).toHaveAttribute('aria-checked', 'true');
    // a new number saves when the field is left
    await row.getByTestId('phone-input').fill('2079460958');
    await row.getByTestId('phone-country').click();
    await page.getByTestId('phone-country-search').fill('united k');
    await page.getByTestId('phone-country-option').first().click();
    await row.getByTestId('phone-input').blur();
    await expect(row.getByTestId('settings-phone-state')).toHaveText('Saved');
    await page.reload();
    await page.getByTestId('profile-edit').click();
    await expect(page.getByTestId('settings-phone').getByTestId('phone-country')).toHaveAttribute(
      'data-country',
      'GB',
    );
  });

  test('Skip keeps email only, and Settings offers the text once a number is there', async ({ page }) => {
    test.setTimeout(120_000);
    const api = await upToPhone(page);
    await page.getByTestId('ob-phone-skip').click();
    await expect(page.getByTestId('ob-ready')).toBeVisible();
    await page.getByTestId('ob-ready-open').click();
    await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 30_000 });
    await openProfileForm(page);
    const row = page.getByTestId('settings-phone');
    await expect(row.getByTestId('phone-input')).toHaveValue('');
    await expect(row.getByTestId('settings-phone-sms-on')).toBeDisabled();
    await expect(row.getByTestId('settings-phone-email-on')).toHaveAttribute('aria-checked', 'true');
    await expect(row).toContainText('add a number above first');
    // "Bring your friends", the one email about inviting people: on, and off everywhere once turned off here
    const friends = row.getByTestId('settings-friends-emails');
    await expect(friends).toHaveAttribute('aria-checked', 'true');
    await friends.click();
    await expect(friends).toHaveAttribute('aria-checked', 'false');
    await expect.poll(() => api.state.profile.friendsEmails).toBe(false);
    // which emails at all: Never takes the switches for single ones away with it
    const emails = row.getByLabel('Emails from Orbit');
    await expect(emails).toHaveValue('all');
    await emails.selectOption('people');
    await expect.poll(() => api.state.profile.emails).toBe('people');
    await emails.selectOption('none');
    await expect.poll(() => api.state.profile.emails).toBe('none');
    await expect(friends).toHaveCount(0);
    // the chat's card for "too many emails" lands here, lit
    await page.goto('settings/profile#emails');
    const spot = page.locator('[data-setting-flash="emails"]');
    await expect(spot).toHaveCount(1, { timeout: 8000 });
    await expect(spot).toBeInViewport();
  });

  test('Unsubscribe in an email works with nobody signed in', async ({ page }) => {
    await withFakeApi(page);
    const asked: string[] = [];
    await page.route('**/notify/stop?**', (r) => {
      asked.push(new URL(r.request().url()).searchParams.get('t') ?? '');
      return r.fulfill({ json: { ok: true }, headers: { 'access-control-allow-origin': '*' } });
    });
    await page.goto('email/stop?t=abc.def');
    await expect(page.getByRole('heading', { name: 'You’re unsubscribed' })).toBeVisible();
    expect(asked).toEqual(['abc.def']);
    await expect(page).toHaveURL(/\/email\/stop$/);
  });

  test('a browser-only setup has no phone step, and Settings has no phone row', async ({ page }) => {
    test.setTimeout(120_000);
    await prep(page);
    await page.goto('');
    await page
      .getByRole('button', { name: /^get started/i })
      .first()
      .click();
    await page.getByTestId('ob-age-terms').check();
    await page
      .getByTestId('ob-welcome')
      .getByRole('button', { name: /get started/i })
      .click();
    await page.getByTestId('ob-name').fill('Sam Okafor');
    await page.getByTestId('ob-email').fill('sam@umich.edu');
    await page.getByTestId('ob-school').fill('University of Michigan');
    await page.getByTestId('ob-school').press('Escape');
    await page.getByTestId('ob-year').selectOption({ index: 4 });
    await page.getByRole('button', { name: /^continue$/i }).click();
    await page.getByTestId('ob-fn-pm').click();
    await page.getByRole('button', { name: /^continue$/i }).click();
    await page.getByTestId('ob-company').fill('Goldman Sachs');
    await page.getByRole('button', { name: /^add$/i }).click();
    await page.getByRole('button', { name: /^continue$/i }).click();
    await page.getByTestId('ob-skip').click(); // LinkedIn
    // straight to the last step: no number is asked for, and nothing promises a text or an email
    await expect(page).toHaveURL(/\/onboarding\/5$/);
    await expect(page.getByTestId('ob-phone')).toHaveCount(0);
    await expect(page.getByTestId('ob-ready')).not.toContainText(/text you|email you/i);
    await page.getByTestId('ob-ready-open').click();
    await expect(page.getByTestId('greeting')).toContainText(/Hey Sam/, { timeout: 30_000 });
    await openProfileForm(page);
    // nothing can be sent from a browser alone, so Settings does not offer a phone number or a text at all
    await expect(page.getByTestId('settings-phone')).toHaveCount(0);
    await expect(page.getByTestId('phone-input')).toHaveCount(0);
  });
});
