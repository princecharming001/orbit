import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixturePerson } from '../chat/testing/fixtures';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { MapPage } from './MapPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// the map measures itself: jsdom has neither of these
class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= NoResize;
if (!window.matchMedia)
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;

// and it draws on a canvas, which jsdom only complains about
HTMLCanvasElement.prototype.getContext = (() =>
  null) as unknown as typeof HTMLCanvasElement.prototype.getContext;

let host: HTMLDivElement;
let root: Root | undefined;
let userId: string;

const settle = async (n = 40) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};

function Where() {
  const loc = useLocation();
  return <span data-testid="where">{loc.pathname + loc.search}</span>;
}

async function mount(path: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <ToastProvider>
            <MapPage />
            <Where />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  const u = await createLocalUser({
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    onboardingCompletedAt: new Date().toISOString(),
  });
  userId = u.id;
  await setCurrentUserId(u.id);
  await db.people.put(fixturePerson(1, { userId, lastInteractionAt: new Date().toISOString() }));
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  document.body.innerHTML = '';
});

describe('a Map link with a company and no reach (F-17)', () => {
  it('is completed in place and the company is asked about, not ignored', async () => {
    await mount('/map?company=Nonexistent');
    const where = host.querySelector('[data-testid="where"]')!.textContent!;
    expect(where).toContain('reach=1');
    expect(where).toContain('company=Nonexistent');
    // the company the link names is what the panel is about (found or not)
    const panel = host.querySelector('[data-testid="map-panel"]')!;
    expect(panel.textContent).toMatch(/No one you know works there yet/);
    expect(panel.textContent).toContain('Nonexistent');
  });

  it('leaves a plain Map alone', async () => {
    await mount('/map');
    expect(host.querySelector('[data-testid="where"]')!.textContent).toBe('/map');
  });
});
