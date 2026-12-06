import { expect, type Page, test } from '@playwright/test';
import { openDemo } from './helpers';

declare global {
  interface Window {
    __cspViolations: string[];
  }
}

async function prep(page: Page) {
  await page.addInitScript(() => {
    window.open = () => null;
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  // Never let a test reach the real API: answer as Anthropic does for a bad key.
  await page.route('https://api.anthropic.com/**', (r) =>
    r.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        type: 'error',
        error: { type: 'authentication_error', message: 'invalid x-api-key' },
      }),
    }),
  );
}

async function loadDemo(page: Page) {
  await prep(page);
  // no fake clock here (the page runs as a visitor's does), so the demo is built, not put back
  await openDemo(page, { fresh: true });
}

test.describe('security', () => {
  test('the built app runs under its Content-Security-Policy without violations, and inline script is blocked', async ({
    page,
  }) => {
    await loadDemo(page);
    for (const path of [
      'people',
      'people?view=list',
      'people?view=companies',
      'map',
      'inbox',
      'settings/integrations',
      'settings/privacy',
      // old addresses redirect without tripping anything
      'today',
      'pipeline',
    ]) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
    }
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    // 'wasm-unsafe-eval' lets SQLite (WebAssembly) read an imported Messages file; it does not allow eval()
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client");
    expect(csp).toContain('connect-src');
    expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);

    const ran = await page.evaluate(async () => {
      const s = document.createElement('script');
      s.textContent = 'window.__injected = true';
      document.body.appendChild(s);
      await new Promise((r) => setTimeout(r, 50));
      return (window as unknown as { __injected?: boolean }).__injected ?? false;
    });
    expect(ran).toBe(false);
    expect((await page.evaluate(() => window.__cspViolations)).some((v) => v.startsWith('script-src'))).toBe(
      true,
    );
  });

  test('a key saved by an older build moves out of localStorage; Claude is built in, with no switches', async ({
    page,
  }) => {
    await loadDemo(page);
    await page.evaluate(() =>
      localStorage.setItem('orbit.prefs.v1', JSON.stringify({ anthropicApiKey: 'sk-ant-e2e' })),
    );
    // a link to Claude's settings opens its panel
    await page.goto('settings/integrations#claude');
    await expect(page.getByText('Key saved.')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('orbit.prefs.v1'))).toBeNull();
    // nothing to set: no key field, no per-feature switches, no limits
    await expect(page.getByLabel('Anthropic API key')).toHaveCount(0);
    await expect(page.getByTestId('ai-permissions')).toHaveCount(0);
    // the day's request count is gone on purpose: nobody acts on it
    await expect(page.getByTestId('ai-chat-row')).not.toContainText(/requests? today/);
    // the old key can be dropped for the built-in Claude. A test browser has no included Claude (Orbit does not
    // spend it on automated browsers), so the panel says the true thing: nothing is set up here
    await page.getByTestId('ai-remove-key').click();
    await expect(page.getByTestId('ai-remove-key')).toHaveCount(0);
    await expect(page.getByTestId('ai-chat-row')).toContainText('Orbit is not using AI in this copy');
  });
});
