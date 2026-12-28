/** Signing out leaves Orbit; a session that is over by itself still leaves a true Account page and a way back in. */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { getCurrentUserId } from '../db/currentUser';
import { wipeDatabase } from '../db/schema';
import { clearSession, isSignedIn } from '../integrations/orbitApi';
import { SessionProvider } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { ToastProvider } from '../ui';
import { LogInPage } from './LogIn';
import { SettingsPage } from './Settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  await wipeDatabase();
  await signInToFakeApi();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await leaveFakeApi();
});

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 15)));
  expect(ok()).toBe(true);
}
const open = (at: string, home: ReactNode = <p data-testid="home">home</p>) =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={[at]}>
        <SessionProvider>
          <ToastProvider>
            <Routes>
              <Route path="/" element={home} />
              <Route path="/login" element={<LogInPage />} />
              <Route path="/settings/:section" element={<SettingsPage />} />
            </Routes>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );

it('Sign out ends the session, forgets who opens this browser and leaves Settings', async () => {
  await open('/settings/account');
  await until(() => !!q('settings-sign-out'));
  await act(async () => q('settings-sign-out')!.click());
  await until(() => !!q('home'));
  expect(isSignedIn()).toBe(false);
  expect(await getCurrentUserId()).toBeUndefined();
});

it('a session that ended by itself: the page says the account stays, and Log in opens', async () => {
  await clearSession();
  await open('/settings/account');
  await until(() => !!q('settings-log-in'));
  expect(host.textContent).not.toMatch(/kept nowhere else|Kept in this browser/);
  expect(host.textContent).toContain('Your account stays.');
  await act(async () => q('settings-log-in')!.click());
  await until(() => !!q('login'));
  expect(q('login')!.textContent).toContain('Continue with Google');
});
