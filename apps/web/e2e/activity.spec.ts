import { expect, test } from '@playwright/test';
import { loadDemo } from './helpers';

/** Plan 23 §4.7: one quiet line says what Orbit is doing, and its popover answers "is it working?" in one look. */
test.describe('the status line', () => {
  test('a LinkedIn import shows on the line as it runs, and the line goes away when Orbit is up to date', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await loadDemo(page);
    await page.goto('settings/integrations');
    const line = page.getByTestId('activity-line');
    await expect(line).toBeAttached();
    // every text the line shows from here on, in order
    await page.evaluate(() => {
      const w = window as unknown as { __lines: string[] };
      w.__lines = [];
      const el = document.querySelector('[data-testid="activity-text"]');
      const note = () => {
        const t = document.querySelector('[data-testid="activity-text"]')?.textContent ?? '';
        if (t && w.__lines.at(-1) !== t) w.__lines.push(t);
      };
      note();
      new MutationObserver(note).observe(el?.closest('[data-testid="rail"]') ?? document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    const card = page.getByTestId('settings-linkedin-live');
    await card.getByTestId('settings-linkedin-live-connect').click();
    await expect(card.getByTestId('settings-linkedin-live-status')).toContainText(/Connected/, {
      timeout: 30_000,
    });
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __lines: string[] }).__lines.join(' | ')), {
        timeout: 30_000,
      })
      .toMatch(/Reading your LinkedIn|Reading LinkedIn profiles/);
    // with nothing left to do the line is gone: no "Up to date" filler in the sidebar
    await expect(line).toHaveAttribute('data-state', 'idle', { timeout: 60_000 });
    await expect(line).toBeHidden();
    await expect(page.getByTestId('activity-text')).toHaveCount(0);
    // nothing it said had a dash in it
    const said = await page.evaluate(() => (window as unknown as { __lines: string[] }).__lines);
    for (const t of said) expect(t).not.toMatch(/[–—]/);
  });

  test('LinkedIn signed out is an amber problem with Sign in again', async ({ page }) => {
    await loadDemo(page);
    await page.evaluate(async () => {
      const db = (
        window as unknown as {
          __orbitDb: {
            users: { toArray(): Promise<{ id: string }[]> };
            integrations: { put(row: unknown): Promise<unknown> };
          };
        }
      ).__orbitDb;
      const user = (await db.users.toArray())[0]!;
      await db.integrations.put({
        id: 'e2e-li',
        userId: user.id,
        provider: 'linkedin_live',
        externalAccountId: 'acc_e2e',
        status: 'active',
        scopes: [],
        syncState: {},
        lastSyncedAt: new Date().toISOString(),
        lastError: 'LinkedIn signed Orbit out. Sign in again to keep it current.',
        connectedAt: new Date().toISOString(),
      });
    });
    await page.goto('people');
    const line = page.getByTestId('activity-line');
    await expect(line).toHaveAttribute('data-state', 'problem', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('activity-text')).toHaveText('LinkedIn signed you out · Sign in again');
    await expect(page.getByTestId('activity-dot').first()).toHaveAttribute('data-state', 'problem');
    await line.click();
    const problem = page.getByTestId('activity-problem');
    await expect(problem).toContainText('LinkedIn signed you out');
    await problem.getByRole('link', { name: 'Sign in again' }).click();
    await expect(page).toHaveURL(/settings\/integrations/);
  });

  test('on a phone the line has its place at the top of the More sheet', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await loadDemo(page);
    await page.getByTestId('tab-more').click();
    const sheet = page.getByTestId('more-sheet');
    // shown while Orbit is working, hidden when there is nothing to say
    await expect(sheet.getByTestId('activity-line')).toBeAttached();
  });
});
