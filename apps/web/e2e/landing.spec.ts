import { expect, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';
import { prep } from './helpers';

test.describe('Landing page', () => {
  test('the company line says only what is true: no Live, no student count, no placeholder, and no button', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const line = page.getByTestId('trusted-by');
    await expect(line).toContainText('Where students want to work');
    await expect(line).not.toContainText(/\bLive\b|With offers|Trusted by|Used by/);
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
    await line.getByTestId('trusted-companies').hover();
    await expect(line.locator('.trusted-climb').first()).toHaveCSS('animation-play-state', 'paused');
  });

  test('the headline turns through its words, and a search is answered under the box', async ({ page }) => {
    await prep(page, { clock: false });
    await page.goto('');
    const word = page.getByTestId('lp-next-word');
    await expect(word).toContainText('investor');
    await expect(word).toContainText('cofounder', { timeout: 8_000 });
    // Enter on an empty box searches for the word in the headline
    const box = page.getByTestId('lp-search');
    const sheet = page.getByTestId('lp-peek');
    await page.getByTestId('lp-search-go').click();
    await expect(box).toHaveValue(/^(cofounders|mentors|recruiters|hiring managers|investors)$/);
    await expect(sheet.getByTestId('lp-peek-row').first()).toBeVisible();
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

  test('the search box answers as you type, says it is a sample, and a press starts setup', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const box = page.getByTestId('lp-search');
    const sheet = page.getByTestId('lp-peek');
    await box.click();
    await expect(sheet).toHaveCount(0);
    await box.pressSequentially('investors in fint');
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Sample network');
    await expect(page.getByTestId('lp-peek-row').first()).toContainText('Fintech Investor');
    // the whole sheet is on the screen
    const bottom = await page.evaluate(() => window.innerHeight);
    await expect
      .poll(async () => {
        const b = await sheet.boundingBox();
        return b ? b.y + b.height : 9999;
      })
      .toBeLessThanOrEqual(bottom);
    await box.fill('designers at figma');
    await expect(page.getByTestId('lp-peek-row').first()).toContainText('Figma');
    await expect(page.getByTestId('lp-peek-row').first()).toContainText(/\d ways? in/);
    // made-up people too are never named here
    await expect(sheet).not.toContainText(/Priya|Omar|Ava/);
    await box.press('Escape');
    await expect(sheet).toHaveCount(0);
    // Enter brings the answers back
    await box.press('Enter');
    await expect(page.getByTestId('lp-peek-row').first()).toContainText('Figma');
    await box.fill('recruiters');
    await page.getByTestId('lp-peek-row').first().click();
    await expect(page).toHaveURL(/onboarding/);
  });

  test('with a server, the answers are the real ones and Enter stays with them', async ({ page }) => {
    const api = await withFakeApi(page);
    api.state.peek = [
      { title: 'Partner', company: 'Ribbit Capital', domain: 'ribbitcap.com', ways: 2 },
      { title: 'Software Engineer', company: 'Stripe', domain: 'stripe.com', ways: 1 },
    ];
    await page.goto('');
    const box = page.getByTestId('lp-search');
    await box.click();
    await box.fill('partner');
    const sheet = page.getByTestId('lp-peek');
    await expect(sheet).toContainText('Ribbit Capital');
    await expect(sheet).toContainText('1 person within reach');
    await expect(sheet).toContainText('2 ways in');
    await expect(sheet).not.toContainText('Sample network');
    await box.press('Enter');
    await expect(sheet).toBeVisible();
    await box.fill('zzz');
    await expect(sheet).toContainText('Nobody like that yet');
  });

  test('scrolling goes through the companies one by one, the list staying put, and a press searches there', async ({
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
    await figma.click();
    await expect(page.getByTestId('lp-search')).toHaveValue('Figma');
    await expect(page.getByTestId('lp-search')).toBeInViewport();
    await expect(page.getByTestId('lp-peek-row').first()).toContainText('Figma');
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
    // every company in the big list has someone behind it
    for (const name of await page.getByTestId('lp-places').getByRole('button').allInnerTexts()) {
      await page.getByTestId('lp-search').fill(name.trim());
      await expect(page.getByTestId('lp-peek-row').first()).toContainText(name.trim());
    }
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
    // the hero still offers the demo
    await expect(page.getByRole('button', { name: /try the demo/i }).first()).toBeVisible();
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
