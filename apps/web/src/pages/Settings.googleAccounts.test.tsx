/**
 * Settings, Integrations: the student's Google accounts. With one account Google's row looks as it always did, with an
 * Add another Google account button; with several the panel lists them, the sign-in account marked Primary and
 * Disconnect on every other one. The browser's own Google connection (no Orbit account) has one account and no button.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GOOGLE_RETURN_TEXT } from '../components/GoogleAccounts';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { refreshSyncStatus } from '../engine/serverSync';
import { SessionProvider, useSession } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { FAKE_GOOGLE_PRIMARY_ID } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { SettingsPage } from './Settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const SECOND = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';

let host: HTMLDivElement;
let root: Root | undefined;
let where = '';
let api: FakeOrbitApi | undefined;

const settle = async (n = 25) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 8)));
};
// the panel opens in a layer over the page (a portal), so everything is looked for in the document
const q = (testId: string) => document.body.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const all = (sel: string) => [...document.body.querySelectorAll<HTMLElement>(sel)];
const click = async (el: HTMLElement | null) => {
  await act(async () => el!.click());
  await settle();
};
const calls = (route: string) => api!.calls.filter((c) => c.route === route);

function Ready({ children }: { children: React.ReactNode }) {
  return useSession().user ? children : null;
}
function Where() {
  const l = useLocation();
  where = `${l.pathname}${l.search}`;
  return null;
}

async function mount(path = '/settings/integrations') {
  host = document.createElement('div');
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
              </Routes>
            </Ready>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

/** An Orbit account (the fake server) whose /sync/status lists these added Google accounts after the sign-in one. */
async function serverUser(
  added: { id: string; email: string; status?: string }[] = [],
  over: { primaryStatus?: string } = {},
): Promise<User> {
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await setCurrentUserId(signedIn.user.id);
  api.state.status.googleAccounts = added.map((a) => ({
    id: a.id,
    email: a.email,
    status: a.status ?? 'active',
    lastSyncedAt: '2026-12-01T12:00:00.000Z',
  }));
  if (over.primaryStatus) api.state.status.google.status = over.primaryStatus;
  await refreshSyncStatus();
  return signedIn.user;
}

async function openGoogle() {
  await click(q('google-via-account-manage'));
}

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(async () => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  api = undefined;
  vi.unstubAllGlobals();
  await leaveFakeApi();
  document.body.innerHTML = '';
});

/** Plain words: no em or en dashes, no exclamation marks. */
const plain = (text: string) => expect(text).not.toMatch(/[–—!]/);

describe('one Google account', () => {
  beforeEach(async () => {
    await serverUser();
  });

  it('looks as it did: connected as the address, no list, no Primary, no Disconnect, and a way to add another', async () => {
    await mount();
    expect(q('google-via-account-state')!.textContent).toBe('Connected');
    await openGoogle();
    expect(q('google-via-account-status')!.textContent).toMatch(/^\s*Connected as .+@/);
    expect(q('google-account-list')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bPrimary\b/);
    expect(all('[data-testid*="-disconnect"]')).toHaveLength(0);
    expect(q('google-add')!.textContent).toBe('Add another Google account');
    plain(q('google-accounts')!.textContent ?? '');
  });

  it('adding opens Google in this window: the start route is asked, then the window goes to the address it gives', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    await mount();
    await openGoogle();
    await click(q('google-add'));
    expect(calls('/google/accounts/add/start')).toHaveLength(1);
    expect(calls('/google/accounts/add/start')[0]!.body).toEqual({});
    expect(assign).toHaveBeenCalledTimes(1);
    expect(String(assign.mock.calls[0]![0])).toContain('prompt=select_account');
  });
});

describe('several Google accounts', () => {
  const added = [
    { id: SECOND, email: 'school@state.edu' },
    { id: THIRD, email: 'work@acme.com' },
  ];

  it('lists each address, says Primary on the sign-in account only, and offers Disconnect on the others only', async () => {
    const user = await serverUser(added);
    await mount();
    await openGoogle();
    const items = all('[data-testid="google-account-list"] > li');
    expect(items.map((li) => li.getAttribute('data-testid'))).toEqual([
      `google-account-${FAKE_GOOGLE_PRIMARY_ID}`,
      `google-account-${SECOND}`,
      `google-account-${THIRD}`,
    ]);
    expect(q(`google-account-${FAKE_GOOGLE_PRIMARY_ID}-email`)!.textContent).toBe(user.email);
    expect(q(`google-account-${SECOND}-email`)!.textContent).toBe('school@state.edu');
    expect(q(`google-account-${FAKE_GOOGLE_PRIMARY_ID}-primary`)!.textContent).toBe('Primary');
    expect(q(`google-account-${SECOND}-primary`)).toBeNull();
    expect(q(`google-account-${THIRD}-primary`)).toBeNull();
    expect(all('[data-testid$="-primary"]')).toHaveLength(1);
    expect(q(`google-account-${FAKE_GOOGLE_PRIMARY_ID}-disconnect`)).toBeNull();
    expect(q(`google-account-${SECOND}-disconnect`)).toBeTruthy();
    expect(q(`google-account-${THIRD}-disconnect`)).toBeTruthy();
    // each one can be synced; the list replaces the single status line
    expect(all('[data-testid$="-sync"]')).toHaveLength(3);
    expect(q('google-via-account-status')).toBeNull();
    expect(q('google-add')).toBeTruthy();
    plain(q('google-accounts')!.textContent ?? '');
  });

  it('Disconnect asks first (the imported mail stays), then removes the account and lists the rest', async () => {
    await serverUser(added);
    await mount();
    await openGoogle();
    await click(q(`google-account-${SECOND}-disconnect`));
    expect(document.body.textContent).toContain('Imported mail stays.');
    expect(calls('/google/accounts/disconnect')).toHaveLength(0);
    // keeping it changes nothing
    await click(all('button').find((b) => b.textContent === 'Keep it') ?? null);
    expect(q(`google-account-${SECOND}-disconnect`)).toBeTruthy();
    await click(q(`google-account-${SECOND}-disconnect`));
    await click(q(`google-account-${SECOND}-disconnect-confirm`));
    expect(calls('/google/accounts/disconnect').map((c) => c.body)).toEqual([{ id: SECOND }]);
    expect(q(`google-account-${SECOND}`)).toBeNull();
    expect(q(`google-account-${THIRD}`)).toBeTruthy();
    expect(document.body.textContent).toContain('school@state.edu is disconnected. Imported mail stays.');
  });

  it('Sync now asks the server to sync that account alone', async () => {
    await serverUser(added);
    await mount();
    await openGoogle();
    await click(q(`google-account-${THIRD}-sync`));
    expect(calls('/google/sync').map((c) => c.body)).toEqual([{ mode: 'incremental', accountId: THIRD }]);
  });

  it('a signed-out added account says so and offers Reconnect, which asks for that address; the row asks for attention', async () => {
    await serverUser([{ id: SECOND, email: 'school@state.edu', status: 'needs_reauth' }]);
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    await mount();
    expect(q('google-via-account-state')!.textContent).toBe('Needs attention');
    await openGoogle();
    expect(q(`google-account-${SECOND}-status`)!.textContent).toMatch(/^Signed out by Google/);
    expect(q(`google-account-${SECOND}-sync`)).toBeNull();
    await click(q(`google-account-${SECOND}-reconnect`));
    expect(calls('/google/accounts/add/start').map((c) => c.body)).toEqual([
      { loginHint: 'school@state.edu' },
    ]);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('a signed-out sign-in account keeps the row Signed out and Sign in again, and has no Disconnect', async () => {
    await serverUser(added, { primaryStatus: 'needs_reauth' });
    await mount();
    expect(q('google-via-account-state')!.textContent).toBe('Signed out');
    await openGoogle();
    expect(q('google-via-account-signin')).toBeTruthy();
    expect(q(`google-account-${FAKE_GOOGLE_PRIMARY_ID}-disconnect`)).toBeNull();
    expect(q(`google-account-${FAKE_GOOGLE_PRIMARY_ID}-reconnect`)).toBeNull();
  });
});

describe('coming back from Google', () => {
  it('says how it went, once, and takes ?google= out of the address', async () => {
    await serverUser([{ id: SECOND, email: 'school@state.edu' }]);
    await mount('/settings/integrations?google=in_use');
    expect(document.body.textContent).toContain(GOOGLE_RETURN_TEXT.in_use!.text);
    expect(where).toBe('/settings/integrations');
  });

  it('has plain words for every outcome', () => {
    for (const k of [
      'added',
      'reconnected',
      'in_use',
      'already_connected',
      'too_many',
      'denied',
      'unverified',
      'failed',
    ])
      expect(GOOGLE_RETURN_TEXT[k]).toBeTruthy();
    for (const v of Object.values(GOOGLE_RETURN_TEXT)) plain(v.text);
  });
});

describe('the browser’s own Google connection (no Orbit account)', () => {
  it('has one account and no add button', async () => {
    await wipeDatabase();
    await Promise.all(db.tables.map((t) => t.clear()));
    const u = await createLocalUser({
      fullName: 'Sam Okafor',
      firstName: 'Sam',
      email: 'sam@cornell.edu',
      school: 'Cornell University',
      onboardingCompletedAt: new Date().toISOString(),
    });
    await setCurrentUserId(u.id);
    await db.integrations.put({
      id: 'g-local',
      userId: u.id,
      provider: 'google',
      externalAccountId: 'sam@cornell.edu',
      status: 'active',
      scopes: [],
      syncState: {},
      connectedAt: new Date().toISOString(),
    });
    await mount();
    expect(q('settings-google')).toBeTruthy();
    await click(q('settings-google-manage'));
    expect(q('settings-google-sync')).toBeTruthy();
    expect(q('google-add')).toBeNull();
    expect(q('google-accounts')).toBeNull();
    expect(q('google-via-account')).toBeNull();
    expect(document.body.textContent).not.toContain('Add another Google account');
  });
});
