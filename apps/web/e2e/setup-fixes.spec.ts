import { expect, type Page, test } from '@playwright/test';
import { prep } from './helpers';

/**
 * Setup, in a browser (audit V-7, V-19 and F-22): a LinkedIn link or an email is never a target company, the people line
 * on the last screen adds up to what People shows, and the first and last screens say what holds a student back or
 * what is left out.
 */

/** From the landing page through setup's Welcome step to the You step. */
async function startSetup(page: Page) {
  await page.goto('');
  await page
    .getByRole('button', { name: /^get started/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/onboarding\/0$/);
  await page.getByTestId('ob-age-terms').check();
  await page
    .getByTestId('ob-welcome')
    .getByRole('button', { name: /get started/i })
    .click();
  await expect(page).toHaveURL(/\/onboarding\/1$/);
}

async function fillYou(page: Page, name: string, email: string, school = 'Cornell University') {
  await page.getByTestId('ob-name').fill(name);
  await page.getByTestId('ob-email').fill(email);
  await page.getByTestId('ob-school').fill(school);
  await page.getByTestId('ob-school').press('Escape');
  await page.getByTestId('ob-year').selectOption({ index: 4 });
  await page.getByRole('button', { name: /^continue$/i }).click();
  await expect(page).toHaveURL(/\/onboarding\/2$/);
}

const HEAD = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n';

test.describe('Setup', () => {
  test('Welcome says what holds Get started back, under the box it is about (F-22)', async ({ page }) => {
    await prep(page);
    await page.goto('');
    await page
      .getByRole('button', { name: /^get started/i })
      .first()
      .click();
    const welcome = page.getByTestId('ob-welcome');
    const go = welcome.getByRole('button', { name: /get started/i });
    await expect(go).toBeDisabled();
    const reason = page.getByTestId('ob-missing');
    await expect(reason).toHaveText('Tick the box to continue.');
    // above the button, below the box
    const [box, line, button] = await Promise.all([
      page.getByTestId('ob-age-terms').boundingBox(),
      reason.boundingBox(),
      go.boundingBox(),
    ]);
    expect(line!.y).toBeGreaterThan(box!.y);
    expect(line!.y).toBeLessThan(button!.y);
    await page.getByTestId('ob-age-terms').check();
    await expect(go).toBeEnabled();
    await expect(reason).toHaveCount(0);
  });

  test('a LinkedIn link or an email in the company box is turned away with one plain line (V-7)', async ({
    page,
  }) => {
    await prep(page);
    await startSetup(page);
    await fillYou(page, 'Sam Okafor', 'sam@cornell.edu');
    await page.getByTestId('ob-aim').fill('A summer internship at a bank or a startup');
    await page.getByTestId('ob-fn-pm').click();
    const company = page.getByTestId('ob-company');
    const error = page.getByTestId('ob-company-error');
    const add = page.getByRole('button', { name: /^add$/i });
    const next = page.getByRole('button', { name: /^continue$/i });

    // a link to a company page
    await company.fill('https://www.linkedin.com/company/stripe/');
    await expect(error).toHaveText('That looks like a link. Type the name of the company instead.');
    await expect(add).toBeDisabled();
    await expect(next).toBeDisabled();
    // Enter does not add it either
    await company.press('Enter');
    await expect(page.getByRole('button', { name: /remove/i })).toHaveCount(0);
    await expect(company).toHaveValue('https://www.linkedin.com/company/stripe/');

    // a link to the student's own profile goes where it belongs
    await company.fill('https://www.linkedin.com/in/sam-okafor-1a2b3c/');
    await expect(error).toHaveText('That looks like a LinkedIn link. Add it in Settings, Profile instead.');

    // an email address
    await company.fill('recruiter@stripe.com');
    await expect(error).toHaveText('That looks like an email address. Type the name of the company instead.');
    await expect(add).toBeDisabled();

    // a name that only ends like a site is a company
    await company.fill('Booking.com');
    await expect(error).toHaveCount(0);
    await expect(add).toBeEnabled();
    await add.click();
    await expect(page.getByRole('button', { name: /remove booking\.com/i })).toBeVisible();
    await expect(next).toBeEnabled();
    // nothing the student typed as a link was kept as a company
    await expect(page.getByRole('button', { name: /remove (https|www|recruiter)/i })).toHaveCount(0);

    // and a plain name still adds
    await company.fill('Figma');
    await add.click();
    await expect(page.getByRole('button', { name: /remove figma/i })).toBeVisible();
  });

  test('the people line says how many are hidden for want of a name, and People shows the same count (V-19)', async ({
    page,
  }) => {
    await prep(page);
    await startSetup(page);
    await fillYou(page, 'Sam Okafor', 'sam@cornell.edu');
    await page
      .getByTestId('ob-aim')
      .fill(
        'I am looking for a summer internship in consulting or finance, ideally in New York, with a return offer',
      );
    await page.getByTestId('ob-fn-pm').click();
    await page.getByRole('button', { name: /^continue$/i }).click();
    await expect(page).toHaveURL(/\/onboarding\/3$/);
    // Skip says what happens without the file
    await expect(page.getByTestId('ob-note')).toContainText(/add people one at a time/i);

    // five usable names, two that the People list hides (a handle with digits, a one-letter name)
    const rows = [
      'Priya,Raman,https://www.linkedin.com/in/priya-raman-a1,,Stripe,Software Engineer,12 Mar 2026',
      'Marcus,Lee,https://www.linkedin.com/in/marcus-lee-b2,,Goldman Sachs,Analyst,02 Feb 2026',
      'Elena,Petrova,https://www.linkedin.com/in/elena-petrova-c3,,McKinsey & Company,Consultant,03 Jan 2026',
      'Daniel,Kim,https://www.linkedin.com/in/daniel-kim-d4,,Figma,Designer,03 Jan 2026',
      'Hannah,Brooks,https://www.linkedin.com/in/hannah-brooks-e5,,Notion,Product Manager,03 Jan 2026',
      'Team7,Fan2,https://www.linkedin.com/in/team7-f6,,Ramp,Designer,01 Feb 2026',
      'Y,Q,https://www.linkedin.com/in/yq-g7,,Ramp,Intern,01 Jan 2026',
    ];
    await page.getByTestId('ob-linkedin').setInputFiles({
      name: 'Connections.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(HEAD + rows.join('\n') + '\n'),
    });
    const line = '7 added, 2 hidden because they have no usable name.';
    await expect(page.getByTestId('ob-linkedin-done')).toHaveText(line);
    await page.getByRole('button', { name: /^continue$/i }).click();

    // the last screen says the same, and its goal is cut at a whole word
    await expect(page).toHaveURL(/\/onboarding\/5$/);
    await expect(page.getByTestId('ob-ready-linkedin')).toContainText(line);
    const goal = (await page.getByTestId('ob-ready-goals').innerText()).replace(/\s+/g, ' ');
    const quoted = goal.match(/“([^”]*)”/)![1]!;
    expect(quoted.endsWith('…')).toBe(true);
    expect(quoted.length).toBeLessThanOrEqual(64);
    // every word before the dots is a whole word of the goal (the last may have lost its comma to them)
    const words =
      'I am looking for a summer internship in consulting or finance, ideally in New York, with a return offer'
        .split(' ')
        .map((w) => w.replace(/,$/, ''));
    for (const w of quoted.slice(0, -1).split(' ')) expect(words).toContain(w.replace(/,$/, ''));

    await page.getByRole('button', { name: /open orbit/i }).click();
    await expect(page.getByTestId('greeting')).toContainText(/Hey Sam/, { timeout: 30_000 });
    // People shows the five it can show: 7 added, 2 hidden
    await page.goto('people');
    await expect(page.locator('main')).toContainText(/5 people in your orbit/, { timeout: 15_000 });
  });
});
