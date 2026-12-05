import { expect, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * The address under someone's name on their page: pressing it opens Orbit's own email to them in the composer on the
 * same page. It used to be a mailto link, which opened the computer's mail app with a blank message.
 */
test('a profile: the email address opens the draft in Orbit, not the mail app', async ({ page }) => {
  test.setTimeout(120_000);
  await loadDemo(page);
  await page.goto('people');
  // the first few people on the list: one of them has an address on their page
  const links = page.locator('main a[href*="/people/"]');
  await expect(links.first()).toBeVisible({ timeout: 30_000 });
  const hrefs = [
    ...new Set(
      await links.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? '')),
    ),
  ].slice(0, 12);
  const address = page.getByTestId('person-email');
  let opened = false;
  for (const href of hrefs) {
    await page.goto(href.replace(/^.*\/people\//, 'people/'));
    await expect(page.getByTestId('person-summary').or(page.getByTestId('person-write')).first()).toBeVisible(
      {
        timeout: 30_000,
      },
    );
    if (await address.count()) {
      opened = true;
      break;
    }
  }
  expect(opened, 'someone on the list has an address on their page').toBe(true);

  // a button that says what it does, and no link on the page that hands off to the mail app
  await expect(address).toHaveAttribute('title', /^Write an email to /);
  expect(await address.evaluate((el) => el.tagName)).toBe('BUTTON');
  await expect(page.locator('main a[href^="mailto:"]')).toHaveCount(0);
  const url = page.url();
  await address.click();
  // the draft opens in the composer on this page
  await expect(page.getByTestId('person-composer')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel('Message body')).toBeVisible();
  expect(page.url().split('?')[0]).toBe(url.split('?')[0]);
});
