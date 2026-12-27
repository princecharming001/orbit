import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { USAGE_NOTICE, UsageWatch } from './UsageWatch';

const ME = '0b7c2c52-6f0e-4f3e-9d43-0a1b2c3d4e5f';
const state = vi.hoisted(() => ({
  session: {} as Record<string, unknown>,
  account: {} as Record<string, unknown>,
  setWho: vi.fn(),
  track: vi.fn(),
}));
vi.mock('../state/session', () => ({ useSession: () => state.session }));
vi.mock('../state/useAccount', () => ({ useAccount: () => state.account }));
vi.mock('../lib/analytics', async (real) => ({
  ...(await real<typeof import('../lib/analytics')>()),
  setWho: state.setWho,
  track: state.track,
}));

const { ToastProvider } = await import('../ui');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
const close = () => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
};
const show = async (path: string) => {
  close();
  const at = document.body.appendChild(document.createElement('div'));
  root = createRoot(at);
  act(() =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider>
          <UsageWatch />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await act(() => new Promise((f) => setTimeout(f, 60)));
};
const says = () => document.body.textContent?.includes(USAGE_NOTICE);

beforeEach(() => {
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test0123456789abcdefghij');
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  close();
  vi.unstubAllEnvs();
});

const student = () => {
  state.session = { userId: ME, user: { id: ME, onboardingCompletedAt: '2026-12-01' } };
  state.account = { mode: true, signedIn: true, user: { id: ME } };
};

it('tells a student from before once, and never again', async () => {
  student();
  await show('/people/p_1');
  expect(says()).toBe(true);
  expect(state.setWho).toHaveBeenCalledWith({ kind: 'account', id: ME });
  expect(state.track).toHaveBeenCalledWith('$pageview', { page: '/people/:id' });
  await show('/people');
  expect(says()).toBe(false);
});

it('says nothing and counts nothing without a key', async () => {
  vi.stubEnv('VITE_POSTHOG_KEY', '');
  student();
  await show('/people');
  expect(says()).toBe(false);
  expect(state.track).not.toHaveBeenCalled();
});

it('a visitor on the front door is on the landing page; a profile kept in this browser is nobody', async () => {
  state.session = {};
  state.account = { mode: true, signedIn: false };
  await show('/');
  expect(state.setWho).toHaveBeenLastCalledWith({ kind: 'visitor' });
  expect(state.track).toHaveBeenCalledWith('$pageview', { page: '/welcome' });
  state.session = { userId: 'local', user: { id: 'local', onboardingCompletedAt: 'x' } };
  await show('/');
  expect(state.setWho).toHaveBeenLastCalledWith({ kind: 'none' });
});

it('waits while a sign-in is finishing', async () => {
  state.session = {};
  state.account = { mode: true, signedIn: true, user: { id: ME } };
  await show('/auth/done');
  expect(state.setWho).toHaveBeenLastCalledWith(undefined);
  expect(state.track).not.toHaveBeenCalled();
});
