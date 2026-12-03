/**
 * The plan for the job named while setting up shows on the first home screen, whichever of the two reads finishes
 * first: what was kept for it, or whether the network is in. (A slow read of the kept plan used to leave the plan
 * unbuilt for good: the effect never ran again once the network was already in.)
 */
import 'fake-indexeddb/auto';
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { CurrentJobPlan } from './CurrentJobPlan';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 600; i++) {
    if (await fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let user: User;

async function mount(networkIn: boolean) {
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <CurrentJobPlan networkIn={networkIn} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
}

/** the kept plan is read after the student and their goals are known (as on a busy device) */
function slowKeptRead(ms = 150) {
  const real = db.kv.get.bind(db.kv);
  vi.spyOn(db.kv, 'get').mockImplementation(((key: string) =>
    String(key).startsWith('currentJob:plan:')
      ? new Promise((r) => setTimeout(r, ms)).then(() => real(key))
      : real(key)) as never);
}

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await db.users.update(user.id, { onboardingCompletedAt: new Date().toISOString() });
  await db.goals.put({
    userId: user.id,
    cycleLabel: 'Summer',
    targetRoles: [],
    targetFunctions: [],
    targetIndustries: [],
    targetLocations: [],
    ambition: 2,
    currentJob: { text: 'Princeton SYNAPSE' },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  act(() => root?.unmount());
  host?.remove();
});

describe('the plan for the job named while setting up', () => {
  it('is built and shown when the network is already in at the first render', async () => {
    await mount(true);
    await until(() => !!q('target-plan'), 'the plan card');
    expect(q('current-job-plan')).not.toBeNull();
  });

  it('is built and shown when the read of what was kept is the slowest thing on the screen', async () => {
    slowKeptRead();
    await mount(true);
    await until(() => !!q('target-plan'), 'the plan card');
  });

  it('waits for the network, then builds and shows it', async () => {
    await mount(false);
    await settle(20);
    expect(q('target-plan')).toBeNull();
    await act(async () =>
      root!.render(
        <MemoryRouter>
          <SessionProvider>
            <ToastProvider>
              <CurrentJobPlan networkIn />
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      ),
    );
    await until(() => !!q('target-plan'), 'the plan card');
  });

  it('Not now holds on the next visit even when the read of what was kept is slow', async () => {
    await mount(true);
    await until(() => !!q('target-plan'), 'the plan card');
    const notNow = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Not now');
    await act(async () => notNow!.click());
    await until(() => !q('target-plan'), 'the plan to go');
    act(() => root?.unmount());
    host?.remove();
    slowKeptRead();
    await mount(true);
    await settle(60);
    expect(q('target-plan')).toBeNull();
    const row = (await db.kv.get(`currentJob:plan:${user.id}`))?.value as { dismissed?: boolean } | undefined;
    expect(row?.dismissed).toBe(true);
  });

  it('Not now keeps it away on the next visit', async () => {
    await mount(true);
    await until(() => !!q('target-plan'), 'the plan card');
    const notNow = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Not now');
    await act(async () => notNow!.click());
    await until(() => !q('target-plan'), 'the plan to go');
    act(() => root?.unmount());
    host?.remove();
    await mount(true);
    await settle(30);
    expect(q('target-plan')).toBeNull();
  });
});
