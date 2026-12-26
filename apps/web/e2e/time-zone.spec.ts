import { expect, type Page, test } from '@playwright/test';
import { loadDemo, openDrafts, openProfileForm, prep, prepDeckTo } from './helpers';

/**
 * Times a student reads or sends (audit F-6). A message or Prep never prints a zone abbreviation ("UTC", "EST"), the
 * profile zone is a real place for a student in Ithaca whatever the browser says (the headless browser says UTC), and
 * a browser in Michigan, which reports America/Detroit, shows as Eastern time. The headless browser's own zone is UTC,
 * so the Eastern cases set one with `timezoneId`.
 */

const ABBREVIATION = /\b(UTC|GMT|[ECMP][SD]T)\b/;

/** The text of the Drafts page and of the Prep deck's call card, the two places the audit found a zone word. */
async function timesShown(page: Page) {
  await openDrafts(page);
  // the cards are written as the page opens: wait for one that names a time
  await expect(page.locator('main')).toContainText(/\d(:\d\d)?(am|pm)\b/, { timeout: 30_000 });
  const drafts = await page.locator('main').innerText();
  await page.getByTestId('coming-up-prep').first().click();
  const deck = await prepDeckTo(page, 'call');
  const call = await deck.innerText();
  await page.getByTestId('prep-close').click();
  return { drafts, call };
}

async function zoneInSettings(page: Page) {
  await openProfileForm(page);
  const select = page.locator('[data-testid="zone-picker"] select');
  await expect(select).toBeVisible();
  return {
    value: await select.inputValue(),
    label: await select.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent ?? ''),
  };
}

/** A new student through setup, with no people file, to the chat home. */
async function setUpStudent(page: Page, school: string, email: string) {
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
  await page.getByTestId('ob-email').fill(email);
  await page.getByTestId('ob-school').fill(school);
  await page.getByTestId('ob-school').press('Escape');
  await page.getByTestId('ob-year').selectOption({ index: 4 });
  await page.getByRole('button', { name: /^continue$/i }).click();
  await page.getByTestId('ob-aim').fill('A summer internship at a bank or a startup');
  await page.getByTestId('ob-fn-pm').click();
  await page.getByRole('button', { name: /^continue$/i }).click();
  await page.getByRole('button', { name: /^continue$/i }).click(); // companies
  await page.getByTestId('ob-skip').click();
  await page.getByTestId('ob-ready-open').click();
  await expect(page.getByTestId('greeting')).toContainText(/Hey Sam/, { timeout: 30_000 });
}

test.describe('an Eastern browser', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('the demo writes times without a zone abbreviation, and the profile zone is Eastern', async ({
    page,
  }) => {
    // built here, in this browser's zone: the saved copy of the demo was made in another one
    await loadDemo(page, { fresh: true });
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(
      'America/New_York',
    );
    const { drafts, call } = await timesShown(page);
    // the scheduling drafts name a time, and never in letters
    expect(drafts).toMatch(/\b\d{1,2}(:\d\d)?(am|pm)\b/);
    expect(drafts).not.toMatch(ABBREVIATION);
    // the call card has the day and the clock, in the student's own zone, with no word after it
    expect(call).toMatch(/\d{1,2}:\d\d (AM|PM)/);
    expect(call).not.toMatch(ABBREVIATION);
    const zone = await zoneInSettings(page);
    expect(zone.value).toBe('America/New_York');
    expect(zone.label).toBe('Eastern time (New York)');
  });
});

test.describe('a browser that reports UTC', () => {
  test.use({ timezoneId: 'UTC' });

  test('the demo writes no UTC in a message or in Prep, and Settings shows a place, not UTC', async ({
    page,
  }) => {
    await loadDemo(page, { fresh: true });
    const { drafts, call } = await timesShown(page);
    expect(drafts).not.toMatch(ABBREVIATION);
    expect(call).not.toMatch(ABBREVIATION);
    const zone = await zoneInSettings(page);
    expect(zone.label).not.toMatch(/UTC|Choose/);
    expect(zone.value).toBe('America/New_York');
  });

  test('a new student at Cornell is Eastern from the school, whatever the browser says', async ({ page }) => {
    await setUpStudent(page, 'Cornell University', 'sam@cornell.edu');
    const zone = await zoneInSettings(page);
    expect(zone.value).toBe('America/New_York');
    expect(zone.label).toBe('Eastern time (New York)');
    // what is stored is a real zone, so a message written from it names no UTC
    const stored = await page.evaluate(
      () =>
        new Promise<string>((resolve, reject) => {
          const open = indexedDB.open('orbit');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const all = open.result.transaction('users').objectStore('users').getAll();
            all.onsuccess = () => resolve(String(all.result[0]?.timezone));
          };
        }),
    );
    expect(stored).toBe('America/New_York');
  });
});

test.describe('a browser in Michigan', () => {
  test.use({ timezoneId: 'America/Detroit' });

  test('shows as Eastern time and keeps the zone the browser gave', async ({ page }) => {
    await setUpStudent(page, 'University of Michigan', 'sam@umich.edu');
    const zone = await zoneInSettings(page);
    expect(zone.value).toBe('America/New_York');
    expect(zone.label).toBe('Eastern time (New York)');
    // a zone the browser knew is never replaced
    const stored = await page.evaluate(
      () =>
        new Promise<string>((resolve, reject) => {
          const open = indexedDB.open('orbit');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const all = open.result.transaction('users').objectStore('users').getAll();
            all.onsuccess = () => resolve(String(all.result[0]?.timezone));
          };
        }),
    );
    expect(stored).toBe('America/Detroit');
  });
});
