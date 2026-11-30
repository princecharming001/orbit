import { expect, type Page, test } from '@playwright/test';
import { clippedLabels, loadDemo, openDrafts, prep } from './helpers';

/**
 * Anything on the page that reaches past the right edge of the screen, outside a box that scrolls sideways on purpose
 * (a carousel, the board): "tag: text" for each. The page itself may not scroll, so these are cut off for good.
 */
async function pastTheEdge(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const scrolls = (el: Element | null): boolean => {
      for (let p = el?.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === 'auto' || o === 'scroll') return p.tagName !== 'MAIN';
      }
      return false;
    };
    for (const el of document.querySelectorAll<HTMLElement>('main *')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= window.innerWidth + 1) continue;
      if (scrolls(el)) continue;
      found.push(`${el.tagName.toLowerCase()}: ${(el.textContent ?? '').trim().slice(0, 40)}`);
    }
    return found.slice(0, 10);
  });
}

/** Someone with a long name, a long company and a long-titled colleague who is a mutual connection. */
async function addLongPerson(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const db = (
      window as unknown as {
        __orbitDb: {
          users: { toArray(): Promise<{ id: string }[]> };
          people: { put(p: Record<string, unknown>): Promise<unknown> };
        };
      }
    ).__orbitDb;
    const userId = (await db.users.toArray())[0]!.id;
    const now = new Date().toISOString();
    const base = {
      userId,
      emails: [],
      relationshipType: 'unknown',
      interactionCount: 0,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    const company = 'Massachusetts Institute of Technology Lincoln Laboratory';
    await db.people.put({
      ...base,
      id: 'e2e-long',
      displayName: 'Christopher Ramaswamy Venkataraman',
      firstName: 'Christopher',
      lastName: 'Ramaswamy Venkataraman',
      nameNormalized: 'christopher ramaswamy venkataraman',
      currentOrganizationRaw: company,
      strength: 0.1,
    });
    await db.people.put({
      ...base,
      id: 'e2e-long-colleague',
      displayName: 'Bartholomew Papadopoulos-Fitzgerald',
      nameNormalized: 'bartholomew papadopoulos-fitzgerald',
      currentTitle: 'Principal Software Engineer, Machine Learning Infrastructure Platform',
      currentOrganizationRaw: company,
      strength: 0.5,
    });
    return 'e2e-long';
  });
}

/**
 * No name, title or status line is ever cut off or spills out of its card: the demo's board, Drafts and person page
 * at a wide screen, a laptop, a small laptop and a phone. A card too narrow for its labels wraps them instead.
 */
const WIDTHS = [
  { name: 'wide', width: 1680, height: 1000 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'small laptop', width: 1024, height: 768 },
  { name: 'phone', width: 390, height: 844 },
];

test.describe('Layout', () => {
  test('no card label is clipped, at any width', async ({ page }) => {
    test.setTimeout(240_000);
    await loadDemo(page);
    for (const size of WIDTHS) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto('people');
      await expect(page.locator('[data-testid^="chat-card-"]').first()).toBeVisible();
      expect(await clippedLabels(page, '[data-testid^="chat-card-"]'), `People board, ${size.name}`).toEqual(
        [],
      );
      await openDrafts(page);
      await expect(page.locator('[data-testid^="suggestion-"]').first()).toBeVisible();
      expect(await clippedLabels(page, '[data-testid^="suggestion-"]'), `Drafts, ${size.name}`).toEqual([]);
    }
  });

  test('no label on the landing page is clipped, at a wide screen, a small laptop and a phone', async ({
    page,
  }) => {
    await prep(page, { clock: false });
    const cards = [
      '[data-testid="lp-step"]',
      '[data-testid="lp-drafts"]',
      '[data-testid="lp-board-card"]',
      '[data-testid="lp-prep"]',
      '[data-testid="lp-promise"]',
    ].join(', ');
    for (const size of [
      { name: 'wide', width: 1440, height: 900 },
      { name: 'small laptop', width: 1024, height: 768 },
      { name: 'phone', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto('');
      await expect(page.getByTestId('lp-drafts')).toBeAttached();
      // every section fades in on first sight: scroll through the page so each one is laid out as a visitor sees it
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 400) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 20));
        }
      });
      await expect(page.getByTestId('lp-board-card').first()).toBeVisible();
      expect(await clippedLabels(page, cards), `Landing, ${size.name}`).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `Landing, ${size.name}`,
      ).toBeLessThanOrEqual(size.width);
    }
  });

  test('a long name and a long company never push a person page past a small phone', async ({ page }) => {
    await loadDemo(page);
    const id = await addLongPerson(page);
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 780 });
      await page.goto(`people/${id}`);
      await expect(page.getByRole('heading', { name: 'Christopher Ramaswamy Venkataraman' })).toBeVisible();
      await expect(page.getByText('Mutual connections').first()).toBeVisible();
      expect(await pastTheEdge(page), `Person page, ${width}px`).toEqual([]);
    }
  });

  test("a phone's month calendar keeps each call inside its day", async ({ page }) => {
    await loadDemo(page);
    await page.evaluate(() => localStorage.setItem('orbit:chats-view', 'month'));
    for (const width of [360, 390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('chats');
      const calls = page.getByTestId('chats-month-call');
      await expect(calls.first()).toBeVisible();
      const spills = await calls.evaluateAll((items) =>
        items.flatMap((li) => {
          const day = li.closest('ul')!.parentElement!.getBoundingClientRect();
          return [...li.querySelectorAll<HTMLElement>('*')]
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 1 && (r.left < day.left - 1 || r.right > day.right + 1);
            })
            .map((el) => (el.textContent ?? '').trim());
        }),
      );
      expect(spills, `Month, ${width}px`).toEqual([]);
    }
  });

  test('the People list shows each stage whole on a laptop', async ({ page }) => {
    await loadDemo(page);
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('people?view=list');
      await expect(page.getByTestId('list-stage').first()).toBeAttached();
      expect(
        await clippedLabels(page, '[data-select-box]:has([data-testid="list-stage"])'),
        `People list, ${width}px`,
      ).toEqual([]);
    }
  });

  test('the Temporary switch in a conversation sits above the thread, never over it', async ({ page }) => {
    await loadDemo(page);
    for (const width of [390, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('');
      await page.getByTestId('composer-input').fill('show my pipeline');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('chat-thread')).toBeVisible();
      const toggle = (await page.getByTestId('temporary-toggle').boundingBox())!;
      const thread = (await page.getByTestId('thread-scroll').boundingBox())!;
      expect(toggle.y + toggle.height, `Chat, ${width}px`).toBeLessThanOrEqual(thread.y + 1);
    }
  });

  test('Roles: no card label is clipped and nothing scrolls sideways, from a laptop down to a 330px phone', async ({
    page,
  }) => {
    // the demo and the first read of the roles take a while on a slow machine
    const slow = Number(process.env.ROLES_SHOTS_SLOW ?? 1);
    test.setTimeout(300_000 * slow);
    await loadDemo(page, { timeout: 90_000 * slow });
    await page.goto('roles');
    await page.getByTestId('profile-read').click();
    await expect(page.getByTestId('roles-profile')).toBeVisible({ timeout: 15_000 * slow });
    await page.getByTestId('profile-find').click();
    await expect(page.getByTestId('role-row').first()).toBeVisible({ timeout: 30_000 * slow });
    await expect(page.getByTestId('roles-reading')).toHaveCount(0, { timeout: 60_000 * slow });
    for (const width of [1280, 390, 370, 350, 330]) {
      await page.setViewportSize({ width, height: width > 800 ? 800 : 844 });
      await page.waitForTimeout(300);
      // the role opened at a wider width opens as a sheet once the window is a phone's: back to the list first
      if (await page.getByTestId('role-drawer').isVisible()) {
        await page.getByTestId('role-drawer-close').click();
        await expect(page.getByTestId('role-drawer')).toHaveCount(0);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `Roles, ${width}`,
      ).toBeLessThanOrEqual(width);
      expect(await clippedLabels(page, '[data-testid="role-row"]'), `Roles cards, ${width}`).toEqual([]);
      // the open role: its sections, at the same width
      await page.getByTestId('role-row').first().getByTestId('role-title').click();
      await expect(page.getByTestId('role-panel')).toBeVisible();
      await page.waitForTimeout(300);
      expect(
        await clippedLabels(page, '[data-testid="role-panel"] section, [data-testid="role-panel"] header'),
        `Open role, ${width}`,
      ).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `Open role, ${width}`,
      ).toBeLessThanOrEqual(width);
      if (width < 800) await page.getByTestId('role-drawer-close').click();
    }
  });
});
