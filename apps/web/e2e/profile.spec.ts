/**
 * Settings → Profile: the profile page over the demo (a mid-level student), the Edit profile sheet, a medal pinned to
 * the trophy case, and the page over a founder-sized network (7,600 people) staying quick. With SHOTS set, the three
 * states are saved as pictures for review.
 */
import { expect, type Page, test } from '@playwright/test';
import { loadDemo, openProfileForm } from './helpers';

const SHOTS = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  // the app scrolls inside its own frame: a tall window shows the whole page at once
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 4200 });
  await page.waitForTimeout(300);
  const box = await page.getByTestId('profile-page').boundingBox();
  const height = Math.min(4200, Math.ceil((box?.y ?? 0) + (box?.height ?? 4000) + 48));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: 0, y: 0, width: 1280, height } });
  if (size) await page.setViewportSize(size);
};

test.describe('Profile page', () => {
  test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });

  test('the demo student: numbers, a shape, a year, records, network and medals; the form in a sheet', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.goto('settings/profile');
    const profile = page.getByTestId('profile-page');
    await expect(profile).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('profile-level')).toContainText(
      /^Level \d+ · (Comet|Satellite|Moon|Planet|Star)/,
    );
    expect(
      Number((await page.getByTestId('stat-people').innerText()).match(/^[\d,]+/)?.[0]?.replace(/,/g, '')),
    ).toBeGreaterThan(20);
    await expect(page.getByTestId('hexagon')).toBeVisible();
    await expect(page.getByTestId('heatmap')).toBeVisible();
    await expect(page.getByTestId('funnel')).toContainText('Reached out');
    await expect(page.getByTestId('shelf').locator('[data-earned="true"]').first()).toBeVisible();
    await expect(page.getByTestId('next-up').getByRole('button')).toHaveCount(3);
    // the line above the year says what the day under the pointer held
    await expect(page.getByTestId('active-days')).toContainText(/\d+ active days?/);
    await page.getByTestId('heatmap').locator('[data-level]:not([data-level="0"])').last().hover();
    await expect(page.getByTestId('active-days')).toContainText(/^[A-Z][a-z]{2} \d+ · \d+ (message|meeting)/);
    await expect(page.getByTestId('medal-grid')).toHaveCount(0);
    // nothing runs off the side
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(page, 'profile-mid');

    // every medal is a click away, and one that is earned can be pinned to the front
    await page.getByTestId('all-medals').click();
    await shot(page, 'profile-all-medals');
    const earned = page.getByTestId('medal-grid').locator('button:has([data-earned="true"])').first();
    const id = (await earned.getAttribute('data-testid'))!.replace('medal-', '');
    await earned.click();
    await page.getByTestId('medal-pin').click();
    await page.getByTestId('medal-sheet-close').click();
    await expect(page.getByTestId(`pinned-${id}`)).toBeVisible();

    // the form, unchanged, in its sheet: a change saves and shows on the page
    await openProfileForm(page);
    await page.getByTestId('profile-name').fill('Jordan Demo-Lee');
    await expect(page.getByTestId('autosave')).toHaveAttribute('data-state', 'saved', { timeout: 10_000 });
    await shot(page, 'profile-edit-sheet');
    await page.getByTestId('profile-sheet-close').click();
    await expect(page.getByTestId('profile-name-heading')).toHaveText('Jordan Demo-Lee');
  });

  test('fits a phone: nothing runs off the side', async ({ page }) => {
    await loadDemo(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('settings/profile');
    await expect(page.getByTestId('profile-page')).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) {
      await page.setViewportSize({ width: 390, height: 2400 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/profile-phone.png` });
    }
  });

  test('a student with nothing yet sees an honest empty page', async ({ page }) => {
    await loadDemo(page);
    await page.evaluate(async () => {
      const db = (window as unknown as { __orbitDb: Record<string, { clear(): Promise<void> }> }).__orbitDb;
      for (const t of [
        'people',
        'chats',
        'events',
        'outbound',
        'touchpoints',
        'stageEvents',
        'introRequests',
        'integrations',
        'resumes',
        'targetCompanies',
        'profileMarks',
      ])
        await db[t]!.clear();
    });
    await page.goto('settings/profile');
    await expect(page.getByTestId('profile-page')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('stat-people')).toContainText(/^0/);
    await expect(page.getByTestId('stat-reply')).toContainText('–');
    await expect(page.getByTestId('records')).toHaveCount(0);
    await shot(page, 'profile-empty');
  });

  test('a founder-sized network (7,600 people) opens in a moment', async ({ page }) => {
    await loadDemo(page);
    await page.evaluate(async () => {
      const db = (
        window as unknown as {
          __orbitDb: {
            users: { toArray(): Promise<{ id: string }[]> };
            people: { bulkPut(rows: unknown[]): Promise<unknown> };
          };
        }
      ).__orbitDb;
      const userId = (await db.users.toArray())[0]!.id;
      const now = new Date().toISOString();
      const rows: unknown[] = [];
      for (let i = 0; i < 7600; i++) {
        const org = i % 3 === 0 ? undefined : i % 4 === 0 ? `Big Co ${i % 20}` : `Startup ${i}`;
        rows.push({
          id: `li-${i}`,
          userId,
          displayName: `Sync ${i}`,
          firstName: 'Sync',
          lastName: `${i}`,
          nameNormalized: `sync ${i}`,
          emails: [],
          currentOrganizationRaw: org,
          school: i % 9 === 0 ? 'University of Michigan' : undefined,
          relationshipType: 'unknown',
          strength: 0.2,
          tieScore: i % 50 === 0 ? 80 : 20,
          tieBand: i % 50 === 0 ? 'close' : 'faint',
          interactionCount: 0,
          sources: ['linkedin_csv'],
          isHuman: true,
          tags: [],
          createdAt: now,
          updatedAt: now,
        });
      }
      await db.people.bulkPut(rows);
    });
    const t0 = Date.now();
    await page.goto('settings/profile');
    await expect(page.getByTestId('profile-page')).toBeVisible({ timeout: 15_000 });
    const took = Date.now() - t0;
    expect(
      Number((await page.getByTestId('stat-people').innerText()).match(/^[\d,]+/)?.[0]?.replace(/,/g, '')),
    ).toBeGreaterThan(7600);
    expect(took).toBeLessThan(8000);
    await shot(page, 'profile-founder');
  });
});
