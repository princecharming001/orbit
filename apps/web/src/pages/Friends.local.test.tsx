/**
 * NU-15 / F-23: Friends is an Orbit account feature. In a browser-only copy it is not in the nav; reached by an old link
 * it says what it is and that it needs an account, with one button that matches: the Map, where an intro can still be
 * found.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { FriendsPage } from './Friends';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

const settle = async (n = 20) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  const u = await createLocalUser({
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    onboardingCompletedAt: new Date().toISOString(),
  });
  await setCurrentUserId(u.id);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
});

describe('Friends in a browser-only Orbit', () => {
  it('says what Friends is and that it needs an account, and its one button goes to the Map', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <MemoryRouter initialEntries={['/friends']}>
          <SessionProvider>
            <ToastProvider>
              <FriendsPage />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    await settle();
    const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    expect(q('friends-no-server')).not.toBeNull();
    const line = q('friends-needs-account')?.textContent ?? '';
    expect(line).toContain('share your network');
    expect(line).toContain('needs an Orbit account');
    expect(line).toContain('keeps everything on your device');
    const go = q('friends-open-map')!;
    expect(go.textContent?.trim()).toBe('Find an intro on the Map');
    expect(go.getAttribute('href')).toBe('/map');
    // one button, and no sign-in for an account this copy cannot make
    expect(q('friends-open-people')).toBeNull();
    expect(q('ob-google-signin')).toBeNull();
    expect(host.textContent).not.toMatch(/[—–!]/);
  });
});
