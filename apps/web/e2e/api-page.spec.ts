import { expect, test } from '@playwright/test';

const ADDRESS = 'https://mcp.tryorbit.today/mcp';

test.describe('the API/MCP page', () => {
  test('the bar leads to it from the landing page, and Overview leads back to its top', async ({ page }) => {
    await page.goto('');
    const bar = page.getByRole('navigation', { name: 'Page' });
    await expect(bar.getByRole('link')).toHaveText(['Overview', 'API/MCP']);
    // from the bottom of one page to the top of the other
    await page.evaluate(() => window.scrollTo(0, 1e6));
    await bar.getByRole('link', { name: 'API/MCP' }).click();
    await expect(page).toHaveURL(/\/api$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Use Orbit in Claude');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByRole('navigation', { name: 'Page' }).getByRole('link', { name: 'Overview' }).click();
    await expect(page.getByTestId('lp-search')).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    // and from lower down the main page itself
    await page.evaluate(() => window.scrollTo(0, 3000));
    await page.getByRole('navigation', { name: 'Page' }).getByRole('link', { name: 'Overview' }).click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('the address and the commands are copied whole', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('api');
    const copied = () => page.evaluate(() => navigator.clipboard.readText());
    await page.getByTestId('api-copy-address').click();
    await expect(page.getByTestId('api-copy-address')).toHaveAccessibleName('Copied');
    expect(await copied()).toBe(ADDRESS);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.getByRole('tab', { name: 'ChatGPT' }).click();
    await page.getByRole('tabpanel').getByRole('button', { name: 'Copy', exact: true }).click();
    await expect.poll(copied).toBe(ADDRESS);
    await expect(page.getByTestId('api-chatgpt')).toHaveAttribute('href', 'https://chatgpt.com/plugins');
    await page.getByRole('button', { name: 'Copy “Who should I follow up with today?”' }).click();
    await expect.poll(copied).toBe('Who should I follow up with today?');
    // the arrow keys go through the ways to connect, and round again
    await page.getByRole('tab', { name: 'ChatGPT' }).press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Any app' })).toBeFocused();
    await expect(page.getByTestId('api-code')).toHaveText(ADDRESS);
    await page.getByRole('tab', { name: 'Any app' }).press('ArrowRight');
    await page.getByRole('tab', { name: 'Code', exact: true }).press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Claude', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('Add to Claude opens Claude with Orbit filled in', async ({ page }) => {
    await page.goto('api');
    const href = await page.getByTestId('api-add').first().getAttribute('href');
    const to = new URL(href!);
    expect(to.origin).toBe('https://claude.ai');
    expect(to.searchParams.get('connectorUrl')).toBe(ADDRESS);
  });

  test('a phone has it in the menu, and nothing scrolls sideways', async ({ page }) => {
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('welcome');
      await page.getByTestId('landing-menu').click();
      await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'API/MCP' }).click();
      await expect(page.getByTestId('api-page')).toBeVisible();
      for (const way of ['Claude', 'ChatGPT', 'Any app', 'Code']) {
        await page.getByRole('tab', { name: way, exact: true }).click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
  });
});
