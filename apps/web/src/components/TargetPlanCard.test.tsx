/**
 * The plan's card for a company that is not a target yet (a plan shown from "I'm applying to Stripe" in the chat):
 * looking at the plan adds nothing, and one button makes the company a target, with Undo.
 */
import 'fake-indexeddb/auto';
import type { TargetPlan, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { planFromInput } from '../engine/targetPlan';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { TargetPlanCard } from './TargetPlanCard';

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

async function mount(plan: TargetPlan) {
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <TargetPlanCard plan={plan} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('target-plan'), 'the plan card');
}

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await db.users.update(user.id, { onboardingCompletedAt: new Date().toISOString() });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('a plan for a company that is not a target', () => {
  it('says so and offers one button; the click makes it a target, and Undo takes it off again', async () => {
    const r = await planFromInput(user, 'Software Engineer Intern at Stripe', new Date(), {
      addTarget: false,
    });
    if (!r.ok) throw new Error(r.message);
    expect(await db.targetCompanies.count()).toBe(0);
    await mount(r.plan);
    await until(() => !!q('target-plan-not-target'), 'the line that says it is not a target');
    expect(q('target-plan-not-target')!.textContent).toContain('Stripe is not one of your targets.');
    expect(q('target-plan-make-target')!.textContent?.trim()).toBe('Make Stripe a target');
    // showing the card added nothing
    expect(await db.targetCompanies.count()).toBe(0);
    await act(async () => q('target-plan-make-target')!.click());
    await until(async () => (await db.targetCompanies.count()) === 1, 'the target');
    expect(await db.targetCompanies.get(r.plan.targetCompanyId)).toMatchObject({
      nameRaw: 'Stripe',
      role: 'Software Engineer Intern',
    });
    await until(() => (q('toasts')?.textContent ?? '').includes('Stripe is a target now.'), 'the toast');
    // a target now: the offer is gone
    await until(() => !q('target-plan-not-target'), 'the offer to go');
    const undo = [...q('toasts')!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Undo')!;
    await act(async () => undo.click());
    await until(async () => (await db.targetCompanies.count()) === 0, 'the target to be taken off');
    await until(() => !!q('target-plan-make-target'), 'the button to come back');
  });

  it('a company that is a target shows no such line', async () => {
    const r = await planFromInput(user, 'Software Engineer Intern at Stripe', new Date());
    if (!r.ok) throw new Error(r.message);
    await mount(r.plan);
    await settle(30);
    expect(q('target-plan-not-target')).toBeNull();
  });
});
