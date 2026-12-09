import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inviteCodeProblem } from './components/friends/inviteCode';
import { NotFoundPage } from './pages/NotFound';
import { RouteTitle, SITE_TITLE } from './RouteTitle';
import { SessionProvider } from './state/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('RouteTitle in the app', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    document.title = 'Something else';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('keeps the tab title as Orbit on every page, and the 404 page still says so', async () => {
    let go: (to: string) => void = () => undefined;
    function Nav() {
      const nav = useNavigate();
      go = (to) => nav(to);
      return null;
    }
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <SessionProvider>
            <RouteTitle />
            <Nav />
            <Routes>
              <Route path="/people" element={<p>People page</p>} />
              <Route path="/settings/style" element={<p>Writing style</p>} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    expect(document.title).toBe(SITE_TITLE);
    await act(async () => go('/people'));
    expect(document.title).toBe('Orbit');
    await act(async () => go('/settings/style'));
    expect(document.title).toBe('Orbit');
    await act(async () => go('/nonexistent'));
    expect(document.title).toBe('Orbit');
    const page = host.querySelector('[data-testid="not-found-page"]')!;
    expect(page.textContent).toContain("We can't find that page");
    expect(page.textContent).toContain('The address may be mistyped, or the page may have moved.');
    const link = page.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/');
    expect(page.textContent).not.toMatch(/[—–!]/);
  });
});

describe('an invite link with a code that cannot be one', () => {
  it('is said so at once; a 22 letter and digit code is left to the server', () => {
    expect(inviteCodeProblem(undefined)).toBeUndefined();
    expect(inviteCodeProblem('standinglink0000000001')).toBeUndefined();
    expect(inviteCodeProblem('Zx81QqAbcdEfghIjklMnoP')).toBeUndefined();
    expect(inviteCodeProblem('BADCODE')).toBe(
      'This invite link is not complete. Ask your friend to send it again.',
    );
    expect(inviteCodeProblem('standinglink000000000!')).toMatch(/not complete/);
    expect(inviteCodeProblem('')).toMatch(/not complete/);
    expect(inviteCodeProblem('BADCODE')).not.toMatch(/[—–!]/);
  });
});
