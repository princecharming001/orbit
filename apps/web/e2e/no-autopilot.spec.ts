import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { loadDemo } from './helpers';

/**
 * Autopilot is gone (Orbit never sends on its own). The built app says nothing of it, the old Settings addresses land
 * on the section that holds what is left, and the chat answers an ask for it with one honest line.
 */

/** Every file of the build a browser loads: the pages and the scripts. */
function builtText(): { file: string; text: string }[] {
  const dist = path.resolve(process.cwd(), 'dist');
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/\.(js|html|css|json|webmanifest)$/.test(name))
        out.push({ file: path.relative(dist, full), text: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(dist);
  return out;
}

test('the built app says nothing of autopilot, the trust ladder or answering replies on its own', () => {
  const files = builtText();
  expect(files.some((f) => f.file.endsWith('.js'))).toBe(true);
  for (const { file, text } of files) {
    // a planned send keeps its old field name (`autopilot`) on the outbox row: that property is not words anyone reads
    const words = text.replace(/\??\.autopilot\b/g, '').replace(/([{,])autopilot:/g, '$1');
    expect(words.match(/auto-?pilot/gi), file).toBeNull();
    expect(words.match(/trust ladder/gi), file).toBeNull();
    expect(words.match(/Answer simple replies/gi), file).toBeNull();
    expect(words.match(/What Orbit has earned/gi), file).toBeNull();
    expect(words.match(/Tomorrow's batch/gi), file).toBeNull();
    expect(words.match(/Sent for you/gi), file).toBeNull();
  }
});

test('the old Settings addresses land on Sending limits, Goals keeps the brief; warm-ups sit in LinkedIn', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await loadDemo(page);
  for (const old of ['autopilot', 'outreach', 'autonomy', 'sending', 'schedule', 'pace']) {
    await page.goto(`settings/${old}`);
    // the pace and the daily limits have a section of their own (PL-20), shown at its card
    await expect(page, old).toHaveURL(/\/settings\/limits#sending-limits$/);
    await expect(page.getByTestId('limits-advanced'), old).toBeInViewport();
  }
  // Goals keeps the goals and the morning brief, and no longer holds the limits
  await page.goto('settings/goals');
  await expect(page.getByTestId('settings-morning')).toBeVisible();
  await expect(page.getByTestId('limits-advanced')).toHaveCount(0);
  // no section is called Autopilot, on a wide screen or in the phone's menu
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).not.toContainText(/autopilot/i);
  const options = await page.getByTestId('settings-section-select').locator('option').allTextContents();
  expect(options).toContain('Goals');
  expect(options).toContain('Sending limits');
  expect(options.join(' ')).not.toMatch(/autopilot/i);
  // a link from the chat to a pace setting keeps its spot
  await page.goto('settings/limits#sending-limits');
  await expect(page).toHaveURL(/\/settings\/limits#sending-limits$/);
  // the warm-ups are in LinkedIn's panel; the old address opens it
  await page.goto('settings/warm-ups');
  await expect(page).toHaveURL(/\/settings\/integrations#warm-ups$/);
  await expect(
    page.getByTestId('settings-linkedin-live-panel').getByTestId('settings-warmups'),
  ).toBeVisible();
  // the owner's rule changed: one press of Warm up and Orbit runs it (AUTO_WARMUP_ENABLED in core is on again), so
  // the "Run warm-ups for me" switch is back, and on unless the student turns it off
  await expect(page.getByTestId('settings-warmup-auto')).toBeChecked();
});

test('asked to turn on autopilot, the chat says in one line that Orbit drafts and the student sends', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await loadDemo(page);
  await page.getByTestId('composer-input').fill('turn on autopilot');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Orbit does not send on its own. It drafts, and you send.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('result-needs_confirmation')).toHaveCount(0);
});
