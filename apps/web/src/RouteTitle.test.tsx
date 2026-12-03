import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inviteCodeProblem } from './components/friends/inviteCode';
import { NotFoundPage } from './pages/NotFound';
import { RouteTitle, routeTitle, usePageName } from './RouteTitle';
import { SessionProvider } from './state/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the tab title follows the page', () => {
  it('names each page, then Orbit', () => {
    expect(routeTitle('/people', true)).toBe('People, Orbit');
    expect(routeTitle('/people/p_123', true)).toBe('Person, Orbit');
    expect(routeTitle('/companies/stripe', true)).toBe('Company, Orbit');
    expect(routeTitle('/map', true)).toBe('Map, Orbit');
    expect(routeTitle('/discover', true)).toBe('Discover, Orbit');
    expect(routeTitle('/roles', true)).toBe('Roles, Orbit');
    expect(routeTitle('/friends', true)).toBe('Friends, Orbit');
    expect(routeTitle('/friends/join/abcdefghijklmnopqrstuv', true)).toBe('Friends, Orbit');
    // the nav calls the inbox page Drafts
    expect(routeTitle('/inbox', true)).toBe('Drafts, Orbit');
    expect(routeTitle('/chats', true)).toBe('Conversations, Orbit');
    expect(routeTitle('/notes/new', true)).toBe('Add note, Orbit');
    expect(routeTitle('/send', true)).toBe('Send to many, Orbit');
    expect(routeTitle('/login', false)).toBe('Log in, Orbit');
    expect(routeTitle('/remove-me', false)).toBe('Remove me, Orbit');
  });

  it('is Home at "/" for a student and plain Orbit for a visitor', () => {
    expect(routeTitle('/', true)).toBe('Home, Orbit');
    expect(routeTitle('/', false)).toBe('Orbit');
    expect(routeTitle('/welcome', true)).toBe('Orbit');
  });

  it('names the Settings section, and the setup step', () => {
    expect(routeTitle('/settings', true)).toBe('Profile, Settings, Orbit');
    expect(routeTitle('/settings/goals', true)).toBe('Goals, Settings, Orbit');
    expect(routeTitle('/settings/limits', true)).toBe('Sending limits, Settings, Orbit');
    expect(routeTitle('/settings/integrations', true)).toBe('Integrations, Settings, Orbit');
    expect(routeTitle('/settings/style', true)).toBe('Writing style, Settings, Orbit');
    expect(routeTitle('/settings/privacy', true)).toBe('Data & privacy, Settings, Orbit');
    // an old address is sent on by the page, and the title follows it there
    expect(routeTitle('/settings/autopilot', true)).toBe('Settings, Orbit');
    expect(routeTitle('/onboarding/0', true)).toBe('Welcome, Set up, Orbit');
    expect(routeTitle('/onboarding/1', true)).toBe('About you, Set up, Orbit');
    expect(routeTitle('/onboarding/2', true)).toBe('What you want, Set up, Orbit');
    expect(routeTitle('/onboarding/3', true)).toBe('Add people, Set up, Orbit');
    // the older written questions are not steps now: the page sends them on, the title says only Set up
    expect(routeTitle('/onboarding/aim', true)).toBe('Set up, Orbit');
    expect(routeTitle('/onboarding/nonsense', true)).toBe('Set up, Orbit');
    // the plain pages written without their slash pass through to the page they lead to
    for (const p of ['/privacy', '/terms', '/about']) expect(routeTitle(p, false)).toBe('Orbit');
  });

  it('titles a profile with the name on it, never a dash or a bang', () => {
    expect(routeTitle('/people/p_123', true, 'Maya Chen')).toBe('Maya Chen, Orbit');
    expect(routeTitle('/people/p_123', true, 'Maya Chen!')).not.toMatch(/!/);
    // other pages ignore a name
    expect(routeTitle('/people', true, 'Maya Chen')).toBe('People, Orbit');
  });

  it('ignores case and a trailing slash, as the router does', () => {
    expect(routeTitle('/People/', true)).toBe('People, Orbit');
    expect(routeTitle('/Settings/Goals', true)).toBe('Goals, Settings, Orbit');
  });

  it('says so for an address with no page, and keeps the old redirects quiet', () => {
    expect(routeTitle('/nonexistent', true)).toBe('Page not found, Orbit');
    expect(routeTitle('/people/a/b', true)).toBe('Page not found, Orbit');
    expect(routeTitle('/today', true)).toBe('Orbit');
    expect(routeTitle('/drafts', true)).toBe('Orbit');
  });

  it('a person or company page says the name once it knows it (audit V-17)', () => {
    expect(routeTitle('/people/p_123', true, 'Hannah Brooks')).toBe('Hannah Brooks, Orbit');
    expect(routeTitle('/companies/stripe', true, 'Stripe')).toBe('Stripe, Orbit');
    // a name given for any other page is not used
    expect(routeTitle('/people', true, 'Hannah Brooks')).toBe('People, Orbit');
    expect(routeTitle('/map', true, 'Hannah Brooks')).toBe('Map, Orbit');
  });

  it('has no dash or exclamation mark in any title', () => {
    for (const p of ['/people', '/settings/privacy', '/onboarding/0', '/nonexistent'])
      expect(routeTitle(p, true)).not.toMatch(/[—–!]/);
  });
});

describe('RouteTitle in the app', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    document.title = 'Orbit';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('changes the document title as the page changes, and the 404 page says so', async () => {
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
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    // nobody is signed in: "/" is the start, and it has no page of its own in this little router
    expect(document.title).toBe('Orbit');
    await act(async () => go('/people'));
    expect(document.title).toBe('People, Orbit');
    await act(async () => go('/nonexistent'));
    expect(document.title).toBe('Page not found, Orbit');
    const page = host.querySelector('[data-testid="not-found-page"]')!;
    expect(page.textContent).toContain("We can't find that page");
    expect(page.textContent).toContain('The address may be mistyped, or the page may have moved.');
    const link = page.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/');
    expect(page.textContent).not.toMatch(/[—–!]/);
  });
});

describe('the person page names the tab (audit V-17)', () => {
  it('the title is the name while the page is open, and "Person" before it is read or after it closes', async () => {
    document.title = 'Orbit';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let go: (to: string) => void = () => undefined;
    function Nav() {
      const nav = useNavigate();
      go = (to) => nav(to);
      return null;
    }
    function PersonStub() {
      usePageName(' Hannah   Brooks ');
      return <p>Hannah</p>;
    }
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/people/p1']}>
          <SessionProvider>
            <RouteTitle />
            <Nav />
            <Routes>
              <Route path="/people/:id" element={<PersonStub />} />
              <Route path="/people" element={<p>People page</p>} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    expect(document.title).toBe('Hannah Brooks, Orbit');
    await act(async () => go('/people'));
    expect(document.title).toBe('People, Orbit');
    await act(async () => go('/people/p2'));
    expect(document.title).toBe('Hannah Brooks, Orbit');
    act(() => root.unmount());
    host.remove();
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
