/**
 * Connecting Gmail through Composio (engine/googleConnect.ts), against the fake Orbit server: the setup step and the
 * Settings row, going out, coming back, and what is said when it did not work.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { missingService } from '../engine/googleConnect';
import { gmailNotConnected, googleSignedOut, refreshSyncStatus } from '../engine/serverSync';
import { refreshAccount, type SyncIntegration } from '../integrations/orbitApi';
import { SessionProvider, useSession } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { Onboarding } from './Onboarding';
import { STEP } from './onboardingSteps';
import { SettingsPage } from './Settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const G = 'https://www.googleapis.com/auth/';
let root: Root | undefined;
let api: FakeOrbitApi;
let where = '';

const settle = async (n = 25) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 8)));
};
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => {
  await act(async () => q(id)!.click());
  await settle();
};
const calls = (route: string) => api.calls.filter((c) => c.route === route);

function Ready({ children }: { children: React.ReactNode }) {
  return useSession().user ? children : null;
}
function Where() {
  const l = useLocation();
  where = `${l.pathname}${l.search}`;
  return null;
}
async function mount(path: string) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <ToastProvider>
            <Ready>
              <Where />
              <Routes>
                <Route path="/settings/:section?" element={<SettingsPage />} />
                <Route path="/onboarding/:step" element={<Onboarding />} />
              </Routes>
            </Ready>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
});
beforeEach(async () => {
  await wipeDatabase();
  const signed = await signInToFakeApi();
  api = signed.api;
  await setCurrentUserId(signed.user.id);
  await db.users.update(signed.user.id, { onboardingStep: STEP.linkedin });
  api.state.features = ['google_via_composio'];
  api.state.status.google = { status: 'active', backfill: null, scopes: ['openid', 'email'] };
  await refreshAccount();
  await refreshSyncStatus();
});
afterEach(async () => {
  if (root) act(() => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
  await leaveFakeApi();
  document.body.innerHTML = '';
});

describe('what is missing', () => {
  const row = (scopes: string[], via?: string, status = 'active') =>
    ({ scopes: scopes.map((s) => G + s), via, status }) as SyncIntegration;
  it('asks for mail first, then the calendar, and nothing of an account on Orbit’s own app', () => {
    expect(missingService(undefined)).toBe('mail');
    expect(missingService(row(['gmail.readonly']))).toBe('mail');
    expect(missingService(row(['gmail.readonly', 'gmail.send']))).toBeUndefined();
    expect(missingService(row(['gmail.readonly', 'gmail.send'], 'composio'))).toBe('calendar');
    expect(missingService(row(['gmail.readonly', 'gmail.send'], 'composio', 'needs_reauth'))).toBe('mail');
    // a name-only sign-in does not read as working mail
    expect(gmailNotConnected()).toBe(true);
    expect(googleSignedOut()).toBe(true);
  });
});

describe('Welcome, once signed in', () => {
  const state = (id: string) => q(id)?.dataset.state;

  it('has a button for Gmail and one for Calendar, connects nothing by itself, and goes on without them', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    await mount('/onboarding/0');
    expect(document.body.querySelector('h1')!.textContent).toBe('Welcome to Orbit');
    expect([state('ob-gmail'), state('ob-calendar')]).toEqual(['todo', 'later']);
    expect(calls('/google/connect/start')).toEqual([]);
    await click('ob-gmail');
    expect(calls('/google/connect/start')[0]!.body).toEqual({ from: 'welcome' });
  });

  it('is come back to, with a tick on what was connected', async () => {
    api.state.googleConnect = { status: 'connected', next: 'calendar' };
    await mount('/onboarding/0?connect=w1&status=success');
    expect(where).toBe('/onboarding/0');
    expect([state('ob-gmail'), state('ob-calendar')]).toEqual(['done', 'todo']);
  });
});

describe('the connect screen of setup', () => {
  const state = (id: string) => q(id)?.dataset.state;

  it('has Gmail, Calendar and LinkedIn together, with no explaining under them, and may be skipped', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    await mount('/onboarding/3');
    expect(document.body.querySelector('h1')!.textContent).toContain('Connect your accounts');
    expect([state('ob-gmail'), state('ob-calendar'), state('ob-linkedin-live')]).toEqual([
      'todo',
      'later',
      'todo',
    ]);
    expect(document.body.textContent).not.toMatch(/Composio|So Orbit knows/);
    await click('ob-gmail');
    expect(calls('/google/connect/start')[0]!.body).toEqual({ from: 'onboarding' });
    expect(assign).toHaveBeenCalledWith('https://connect.composio.test/link/ca_1');
    act(() => root!.unmount());
    await mount('/onboarding/3');
    await click('ob-skip');
    expect(where).toBe('/onboarding/phone');
  });

  it('is where Google sends a student back to: what came back is read, and the address cleaned', async () => {
    api.state.googleConnect = { status: 'connected', next: 'calendar' };
    await mount('/onboarding/mail?connect=s1&status=success&connected_account_id=ca_1');
    expect(where).toBe('/onboarding/mail');
    expect(calls('/google/connect/finish').map((c) => c.body)).toEqual([{ state: 's1' }]);
    expect([state('ob-gmail'), state('ob-calendar')]).toEqual(['done', 'todo']);
    await click('ob-skip');
    expect(where).toBe('/onboarding/phone');
  });

  it('has a tick on both once the calendar is in too', async () => {
    api.state.status.google = {
      status: 'active',
      backfill: null,
      via: 'composio',
      scopes: ['gmail.readonly', 'gmail.send', 'calendar.events'].map((s) => G + s),
    };
    await refreshSyncStatus();
    await mount('/onboarding/3');
    expect([state('ob-gmail'), state('ob-calendar')]).toEqual(['done', 'done']);
  });

  it('says which account to pick when another one was used', async () => {
    api.state.googleConnect = { status: 'wrong_account', email: 'maya@example.com' };
    await mount('/onboarding/mail?connect=s2');
    expect(q('ob-google-problem')!.textContent).toContain('Pick maya@example.com');
    expect(state('ob-gmail')).toBe('todo');
  });

  it('is LinkedIn alone where sign-in still brings Google', async () => {
    api.state.features = [];
    await refreshAccount();
    await mount('/onboarding/3');
    expect(q('ob-gmail')).toBeNull();
    expect(q('ob-linkedin-live')).not.toBeNull();
  });
});

describe('the Settings row', () => {
  it('says Gmail is not connected, and once connected offers Disconnect', async () => {
    await mount('/settings/integrations');
    expect(q('google-connect-state')!.textContent).toBe('Not connected');
    expect(q('google-via-account')).toBeNull();
    act(() => root!.unmount());
    api.state.googleConnect = { status: 'connected' };
    await mount('/settings/integrations?connect=s3');
    expect(q('google-connect-state')!.textContent).toBe('Connected');
    await click('google-connect-manage');
    expect(q('google-connect-start')).toBeNull();
    expect(q('google-connect-disconnect')).not.toBeNull();
  });

  it('is the row it always was where the feature is off', async () => {
    api.state.features = [];
    await refreshAccount();
    await mount('/settings/integrations');
    expect(q('google-connect')).toBeNull();
    expect(q('google-via-account')).not.toBeNull();
    expect(gmailNotConnected()).toBe(false);
  });
});
