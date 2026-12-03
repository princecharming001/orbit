import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { Landing } from './Landing';

// the landing page's map draws on a canvas, which jsdom does not have; these tests are about the header and buttons
vi.mock('../components/landing/NetworkDemo', () => ({ default: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Renders the landing page and records what the header actions show after every commit. */
async function headerStates(): Promise<string[]> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const seen: string[] = [];
  const record = () => {
    const el = host.querySelector('[data-testid="landing-actions"]');
    const text = el ? Array.from(el.querySelectorAll('button'), (b) => b.textContent ?? '').join(',') : '';
    if (seen[seen.length - 1] !== text) seen.push(text);
  };
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <Profiler id="landing" onRender={record}>
        <MemoryRouter>
          <SessionProvider>
            <Landing />
          </SessionProvider>
        </MemoryRouter>
      </Profiler>,
    );
  });
  // let every live query settle
  for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  record();
  act(() => root.unmount());
  host.remove();
  return seen;
}

describe('Landing header for a returning user (L26)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  it('never shows the first-visit buttons to someone with a finished profile', async () => {
    const u = await createLocalUser({
      fullName: 'Real Person',
      onboardingCompletedAt: new Date().toISOString(),
    });
    await setCurrentUserId(u.id);
    const seen = await headerStates();
    expect(seen.at(-1)).toBe('Open Orbit');
    for (const s of seen) expect(s).not.toMatch(/Try the demo|Get started/);
  });

  it('never shows the first-visit buttons to someone mid-setup', async () => {
    const u = await createLocalUser({ fullName: 'Real Person', onboardingStep: 3 });
    await setCurrentUserId(u.id);
    const seen = await headerStates();
    expect(seen.at(-1)).toBe('Continue setup');
    for (const s of seen) expect(s).not.toMatch(/Try the demo|Get started/);
  });

  it('shows the first-visit buttons when there is no profile', async () => {
    const seen = await headerStates();
    expect(seen.at(-1)).toBe('Try the demo,Get started');
  });
});

describe('Get started after a Log out (SH-40)', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  async function mount() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SessionProvider>
            <Landing />
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
    return { host, unmount: () => act(() => root.unmount()) };
  }
  const press = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
  const byText = (host: HTMLElement, text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === text);
  const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

  it('asks before making a second profile, and names the one saved here', async () => {
    await createLocalUser({
      fullName: 'Sam Okafor',
      email: 'sam@umich.edu',
      onboardingCompletedAt: new Date().toISOString(),
    });
    // logged out: nobody is the current profile
    const { host, unmount } = await mount();
    await press(byText(host, 'Get started'));
    await settle();
    const ask = document.querySelector('[data-testid="landing-saved-ask"]')!;
    expect(ask.textContent).toContain('Sam Okafor is saved in this browser');
    expect(ask.textContent).toContain('Log in to pick up where you left off');
    expect(await db.users.count()).toBe(1);
    expect(ask.textContent).not.toMatch(/[—–!]/);
    // the other way is a choice, and it makes the new profile
    await press(document.querySelector('[data-testid="landing-saved-new"]'));
    for (let i = 0; i < 10; i++) await settle();
    expect(await db.users.count()).toBe(2);
    unmount();
  });

  it('goes straight on when nothing is saved in this browser', async () => {
    const { host, unmount } = await mount();
    await press(byText(host, 'Get started'));
    for (let i = 0; i < 10; i++) await settle();
    expect(document.querySelector('[data-testid="landing-saved-ask"]')).toBeNull();
    expect(await db.users.count()).toBe(1);
    unmount();
  });

  it('replaces the home page in the history, so the browser Back from Welcome leaves setup', async () => {
    let where = '';
    let how = '';
    function Probe() {
      where = useLocation().pathname;
      how = useNavigationType();
      return null;
    }
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SessionProvider>
            <Probe />
            <Landing />
          </SessionProvider>
        </MemoryRouter>,
      );
    });
    for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
    await press(byText(host, 'Get started'));
    for (let i = 0; i < 10; i++) await settle();
    expect(where).toMatch(/^\/onboarding\//);
    // a push would leave "/" behind it, and "/" sends a student mid-setup straight back into setup
    expect(how).toBe('REPLACE');
    act(() => root.unmount());
    host.remove();
  });
});
