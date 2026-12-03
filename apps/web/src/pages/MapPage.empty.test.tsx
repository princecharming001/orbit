import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixturePerson } from '../chat/testing/fixtures';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { EMPTY_MAP_LINE, MapPage } from './MapPage';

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

const settle = async (n = 30) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={['/map']}>
        <SessionProvider>
          <ToastProvider>
            <MapPage />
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
    school: 'University of Michigan',
    onboardingCompletedAt: new Date().toISOString(),
  });
  userId = u.id;
  await setCurrentUserId(u.id);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  document.body.innerHTML = '';
});

describe('the map with nobody on it', () => {
  it('says in one line how it fills, offers Add a person and Import, and counts the school as 0', async () => {
    await mount();
    expect(q('map-legend-line')?.textContent).toBe(EMPTY_MAP_LINE);
    expect(EMPTY_MAP_LINE).toBe('People you add show up here by city and school.');
    const empty = q('map-empty')!;
    expect(empty).not.toBeNull();
    expect(empty.textContent).toMatch(/Add a person/);
    expect(empty.textContent).toMatch(/Import from LinkedIn/);
    // the school count is a number, not a bar that is still loading
    expect(q('map-count-alumni')?.textContent).toBe('0');
    expect(q('map-people-count')?.textContent).toBe('0 people');
    expect(`${EMPTY_MAP_LINE}`).not.toMatch(/[—!]/);
  });

  it('on a phone puts the two ways in under the line, where the first screen shows them, not in the panel below', async () => {
    // the side panel's drag handle is hidden below the wide layout: that is how the page knows it is narrow
    const narrow = document.createElement('style');
    narrow.textContent = '[role="separator"] { display: none; }';
    document.head.appendChild(narrow);
    try {
      await mount();
      const empty = q('map-empty')!;
      expect(empty).not.toBeNull();
      expect(host.querySelectorAll('[data-testid="map-empty"]')).toHaveLength(1);
      expect(q('map-panel')?.contains(empty)).toBe(false);
      expect(empty.textContent).toMatch(/Add a person/);
      expect(empty.textContent).toMatch(/Import from LinkedIn/);
    } finally {
      narrow.remove();
    }
  });

  it('says none of it once there is someone on the map', async () => {
    await db.people.put(fixturePerson(1, { userId, lastInteractionAt: new Date().toISOString() }));
    await mount();
    expect(q('map-empty')).toBeNull();
    expect(q('map-legend-line')?.textContent).not.toBe(EMPTY_MAP_LINE);
  });
});
