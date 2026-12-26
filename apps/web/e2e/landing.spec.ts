import { expect, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';
import { prep } from './helpers';

test.describe('Landing page', () => {
  test('the companies go by in two rows, one each way: no student count, no placeholder, and no button', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const line = page.getByTestId('trusted-by');
    await expect(line).toContainText('Used by teams at');
    await expect(line).not.toContainText(/\bLive\b|With offers/);
    await expect(line.getByTestId('trusted-companies')).toBeVisible();
    await expect(page.getByTestId('trusted-count')).toHaveCount(0);
    await expect(line).not.toContainText(/\d{1,3},\d{3}\s+students/);
    // nothing on the page claims a number of students, and no real person's photo or credit is shown
    await expect(page.getByTestId('lp-students-line')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/XXX|Altman|Musk/);
    await expect(page.getByTestId('photo-credit')).toHaveCount(0);
    // the people on the cards are the sample network's, and the page says so
    await expect(page.getByTestId('lp-superconnectors')).toContainText('sample people');
    // the logos move with nothing to press; resting the pointer on them stops them
    await expect(line.getByRole('button')).toHaveCount(0);
    const rows = line.locator('.trusted-climb');
    await expect(rows).toHaveCount(2);
    const at = () =>
      rows.evaluateAll((all) => all.map((r) => new DOMMatrix(getComputedStyle(r).transform).e));
    const [a, b] = await at();
    await expect.poll(async () => (await at())[0]! - a!).toBeLessThan(0);
    await expect.poll(async () => (await at())[1]! - b!).toBeGreaterThan(0);
    await line.getByTestId('trusted-companies').hover();
    for (const row of await rows.all()) await expect(row).toHaveCSS('animation-play-state', 'paused');
  });

  test('the headline turns through its words, and nothing opens under the search box', async ({ page }) => {
    await prep(page, { clock: false });
    await page.goto('');
    const word = page.getByTestId('lp-next-word');
    await expect(word).toContainText('investor');
    await expect(word).toContainText('cofounder', { timeout: 8_000 });
    // the words stand still while something is typed, and no list comes down over the circles
    const box = page.getByTestId('lp-search');
    await box.fill('investors in fintech');
    await expect(page.locator('[role="search"]').getByRole('button')).toHaveCount(1);
    await box.fill('');
    // a person's card, far down the page, says Follow and has photos of the work across its top
    const person = page.getByTestId('lp-superconnector').first();
    const card = person.getByRole('button');
    await card.scrollIntoViewIfNeeded();
    // their own picture is in front of the photos above it, at rest and with the pointer on the card
    const own = person.locator('img').last();
    const inFront = () =>
      own.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + 10) === el;
      });
    await expect.poll(inFront).toBe(true);
    await person.hover();
    await expect.poll(inFront).toBe(true);
    await expect(person).toContainText('Stripe · 77.1K connections');
    await expect(card).toHaveText('Follow');
    await expect(card).toHaveAccessibleName('Follow Maya Chen');
    const covers = await person.locator('img[src*="covers/"]').evaluateAll((all) =>
      Promise.all(
        all.map(async (i) => {
          await (i as HTMLImageElement).decode();
          return (i as HTMLImageElement).naturalWidth;
        }),
      ),
    );
    expect(covers).toEqual([220, 220]);
    // following someone needs an account, so it starts one
    await card.click();
    await expect(page).toHaveURL(/onboarding/);
  });

  test('Enter and the arrow in the search box start setup', async ({ page }) => {
    await prep(page);
    for (const go of ['Enter', 'arrow']) {
      await page.goto('welcome');
      await page.getByTestId('lp-search').fill('investors in fintech');
      if (go === 'Enter') await page.getByTestId('lp-search').press('Enter');
      else await page.getByTestId('lp-search-go').click();
      await expect(page).toHaveURL(/onboarding/);
    }
  });

  test('scrolling goes through the companies one by one, the list staying put, and a press goes to its turn', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const places = page.getByTestId('lp-places');
    const heading = places.getByRole('heading');
    const { top, all } = await places.evaluate((el) => ({
      top: el.getBoundingClientRect().top + window.scrollY,
      all: el.clientHeight - window.innerHeight,
    }));
    const names = (await places.getByRole('button').allInnerTexts()).map((n) => n.trim());
    const seen: string[] = [];
    const heights = new Set<number>();
    for (const [i] of names.entries()) {
      await page.evaluate((y) => window.scrollTo(0, y), top + (all * (i + 0.5)) / names.length);
      await expect(places.locator('[data-lit]')).toHaveText(names[i]!);
      seen.push((await places.locator('[data-lit]').innerText()).trim());
      heights.add(Math.round((await heading.boundingBox())!.y));
    }
    expect(seen).toEqual(names);
    expect(heights.size).toBe(1);
    const figma = places.getByRole('button', { name: /Figma/ });
    await figma.hover();
    await expect(figma).toHaveAttribute('data-lit', 'true');
    await expect(places.getByTestId('lp-places-people')).toContainText('Hannah Brooks');
    // pressing a name goes to its turn in the scroll, up or down the list, and leaves the search box alone
    for (const i of [1, 5, 0, names.length - 1]) {
      await places.getByRole('button').nth(i).click();
      await expect
        .poll(async () =>
          Math.abs((await page.evaluate(() => window.scrollY)) - (top + (all * (i + 0.5)) / names.length)),
        )
        .toBeLessThan(2);
      await page.mouse.move(1270, 400);
      await expect(places.locator('[data-lit]')).toHaveText(names[i]!);
    }
    await expect(page.getByTestId('lp-search')).toHaveValue('');
  });

  test('the people are followed by the questions, and every link in the bar and the footer has somewhere to go', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    await expect(page.locator('#how, #privacy')).toHaveCount(0);
    const people = await page.getByTestId('lp-superconnectors').boundingBox();
    const questions = await page.locator('#faq').boundingBox();
    expect(Math.abs(people!.y + people!.height - questions!.y)).toBeLessThan(2);
    const missing = await page
      .locator('a[href^="#"]')
      .evaluateAll((links) =>
        links.map((a) => a.getAttribute('href')!).filter((h) => !document.getElementById(h.slice(1))),
      );
    expect(missing).toEqual([]);
  });

  test('at 320 px the page does not scroll sideways and Sign up is whole', async ({ page }) => {
    await prep(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('');
    const actions = page.getByTestId('landing-actions');
    await expect(actions.getByRole('button', { name: 'Sign up' })).toBeVisible();
    const box = await actions.getByRole('button', { name: 'Sign up' }).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // no demo is offered anywhere on the page
    await expect(page.getByRole('button', { name: /^get started$/i }).first()).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/demo/i);
  });

  test('a phone has Log in in the bar itself, whole beside Sign up and the menu', async ({ page }) => {
    await withFakeApi(page);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto('');
      const login = page.getByTestId('landing-login');
      await expect(login).toBeVisible();
      const [a, b, c] = [
        await login.boundingBox(),
        await page.getByTestId('landing-actions').getByRole('button', { name: 'Sign up' }).boundingBox(),
        await page.getByTestId('landing-menu').boundingBox(),
      ];
      expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x + 1);
      expect(b!.x + b!.width).toBeLessThanOrEqual(c!.x + 1);
      expect(c!.x + c!.width).toBeLessThanOrEqual(width);
      const word = await page.getByRole('link', { name: 'ORBIT', exact: true }).first().boundingBox();
      expect(word!.x + word!.width).toBeLessThanOrEqual(a!.x + 1);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/bar-${width}.png` });
    }
  });
});
