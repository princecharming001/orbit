import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../state/session';
import { InShellNotFound, STATIC_PAGES, StaticPageRedirect, staticPagePath } from './NotFound';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the plain HTML pages next to the app', () => {
  it('are the privacy policy, the terms, the about page and the Claude page, served as folders with a slash at the end', () => {
    expect([...STATIC_PAGES]).toEqual(['privacy', 'terms', 'about', 'claude']);
    expect(staticPagePath('privacy', '/orbit/')).toBe('/orbit/privacy/');
    expect(staticPagePath('terms', '/')).toBe('/terms/');
    // a base written without its last slash gives the same address
    expect(staticPagePath('about', '/orbit')).toBe('/orbit/about/');
  });
});

describe('an address written without the slash at the end', () => {
  const replace = vi.fn();
  const realLocation = window.location;
  afterEach(() => {
    replace.mockReset();
    Object.defineProperty(window, 'location', { value: realLocation, configurable: true });
  });
  const open = async (pathname: string) => {
    Object.defineProperty(window, 'location', { value: { pathname, replace }, configurable: true });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SessionProvider>
            <StaticPageRedirect page="privacy" />
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    return { host, done: () => act(() => root.unmount()) };
  };

  it('is sent to the page itself, in the form that works', async () => {
    const { done } = await open('/orbit/privacy');
    expect(replace).toHaveBeenCalledWith(staticPagePath('privacy'));
    await done();
  });

  it('is not sent round again when the app is served for the address with the slash', async () => {
    const { host, done } = await open('/orbit/privacy/');
    expect(replace).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="not-found-page"]')).not.toBeNull();
    await done();
  });
});

describe('an unknown address for someone signed in (F-17)', () => {
  it('is answered inside the shell, with one way back to Orbit and no dashes or shouting', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/company/zzz']}>
          <InShellNotFound />
        </MemoryRouter>,
      );
    });
    const page = host.querySelector('[data-testid="not-found-page"]')!;
    expect(page.textContent).toContain("We can't find that page");
    expect(page.querySelector('a')?.getAttribute('href')).toBe('/');
    expect(page.querySelector('a')?.textContent).toBe('Back to Orbit');
    // it is a block for the shell's page column, not the bare page with its own main
    expect(page.closest('main')).toBeNull();
    expect(page.textContent).not.toMatch(/[—–!]/);
    act(() => root.unmount());
    host.remove();
  });
});
