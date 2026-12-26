import { expect, test } from '@playwright/test';
import { withFakeApi } from './fakeApi';
import { prep } from './helpers';

test.describe('Landing page', () => {
  test('the Prep deck works: Next, Back, a card from the list, the arrow keys and a swipe', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const deck = page.getByTestId('lp-prep');
    await deck.scrollIntoViewIfNeeded();
    await expect(deck).toHaveAttribute('data-step', '5');
    await expect(deck).toContainText('Your 30-second intro');
    await page.getByTestId('lp-prep-next').click();
    await expect(deck).toHaveAttribute('data-step', '6');
    await expect(deck).toContainText('Openers');
    await page.getByTestId('lp-prep-back').click();
    await page.getByTestId('lp-prep-back').click();
    await expect(deck).toHaveAttribute('data-step', '4');
    await page.getByTestId('lp-prep-jump').filter({ hasText: 'Questions' }).click();
    await expect(deck).toHaveAttribute('data-step', '7');
    // up to three questions tick
    const boxes = deck.getByRole('checkbox');
    for (let i = 0; i < 3; i++) await boxes.nth(i).check();
    await expect(boxes.nth(3)).toBeDisabled();
    await deck.focus();
    await page.keyboard.press('ArrowRight');
    await expect(deck).toHaveAttribute('data-step', '8');
    await deck.dispatchEvent('pointerdown', {
      pointerType: 'touch',
      clientX: 300,
      clientY: 300,
      bubbles: true,
    });
    await deck.dispatchEvent('pointerup', {
      pointerType: 'touch',
      clientX: 100,
      clientY: 305,
      bubbles: true,
    });
    await expect(deck).toHaveAttribute('data-step', '9');
    await expect(page.getByTestId('lp-prep-next')).toHaveText(/start over/i);
    await expect(deck).not.toHaveText(/[–—]/);
  });

  test('the company line says only what is true: no Live, no student count, no placeholder, and it can be stopped', async ({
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
    // the moving logos can be stopped
    const pause = line.getByTestId('trusted-pause');
    await expect(pause).toHaveAttribute('aria-pressed', 'false');
    await pause.click();
    await expect(pause).toHaveAttribute('aria-pressed', 'true');
    await expect(line.locator('.trusted-climb').first()).toHaveCSS('animation-play-state', 'paused');
  });

  test('the headline turns through its words, and a search from the top is answered by the sample map', async ({
    page,
  }) => {
    await prep(page, { clock: false });
    await page.goto('');
    const word = page.getByTestId('lp-next-word');
    await expect(word).toContainText('investor');
    await expect(word).toContainText('cofounder', { timeout: 8_000 });
    // typing holds the words still, and the search is run on the map
    const box = page.getByTestId('lp-search');
    await box.fill('investors');
    await box.press('Enter');
    await expect(page.getByTestId('landing-map-search')).toHaveValue('Alina Petrov');
    await expect(page.getByTestId('landing-map')).toBeInViewport();
    await expect(page.getByTestId('landing-map-result')).toContainText('Route 1');
    await expect(page.getByTestId('landing-map').getByText('Your turn')).toBeVisible();
    // a company works from the top too, and a card's button finds its person
    await box.fill('stripe');
    await page.getByTestId('lp-search-go').click();
    await expect(page.getByTestId('landing-map-legend')).toContainText('7 people at Stripe');
    await page.getByTestId('lp-superconnector').first().getByRole('button').click();
    await expect(page.getByTestId('landing-map-search')).toHaveValue('Maya Chen');
    // the feature row moves with its arrows
    const row = page.getByTestId('lp-reel-row');
    await page.getByTestId('lp-reel').getByRole('button', { name: 'More' }).click();
    await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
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
    // a whole question goes to the person on the map who fits it
    await box.press('Enter');
    await expect(page.getByTestId('landing-map-result')).toContainText('Route 1');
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

  test('the places list lights a name under the pointer, shows its people, and a press searches the map', async ({
    page,
  }) => {
    await prep(page);
    await page.goto('');
    const places = page.getByTestId('lp-places');
    await places.scrollIntoViewIfNeeded();
    const figma = places.getByRole('button', { name: /Figma/ });
    await figma.hover();
    await expect(figma).toHaveAttribute('data-lit', 'true');
    await expect(places.getByTestId('lp-places-people')).toContainText('Hannah Brooks');
    // the pointer holds the name: the list does not move on while it rests there
    await page.waitForTimeout(2600);
    await expect(figma).toHaveAttribute('data-lit', 'true');
    await figma.click();
    await expect(page.getByTestId('landing-map-legend')).toContainText('at Figma');
  });

  test('at 320 px the page does not scroll sideways and Get started is whole', async ({ page }) => {
    await prep(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('');
    const actions = page.getByTestId('landing-actions');
    await expect(actions.getByRole('button', { name: /get started/i })).toBeVisible();
    const box = await actions.getByRole('button', { name: /get started/i }).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // the hero still offers the demo
    await expect(page.getByRole('button', { name: /try the demo/i }).first()).toBeVisible();
  });

  test('a phone has Log in in the bar itself, whole beside Get started and the menu', async ({ page }) => {
    await withFakeApi(page);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto('');
      const login = page.getByTestId('landing-login');
      await expect(login).toBeVisible();
      const [a, b, c] = [
        await login.boundingBox(),
        await page
          .getByTestId('landing-actions')
          .getByRole('button', { name: /get started/i })
          .boundingBox(),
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
