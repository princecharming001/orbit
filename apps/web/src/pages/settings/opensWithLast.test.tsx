/**
 * The Voice page, the owner's dashboard and the feature switches open with what they showed last time and are read
 * again behind. The stop buttons are not kept at all: what they say is always the server's own.
 */
import type { User } from '@orbit/core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { SessionProvider } from '../../state/session';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import type { FakeOrbitApi } from '../../test/fakeOrbitApi';
import { holdAnswers } from '../../test/held';
import { ToastProvider } from '../../ui';
import { AdminSection } from './Admin';
import { ControlRows } from './Launch';
import { VoiceSection } from './Voice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let api: FakeOrbitApi;
let user: User;
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = await signInToFakeApi());
  api.state.isOwner = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await leaveFakeApi();
});

const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const q = (id: string) => all(id)[0] ?? null;
const settle = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
async function until(ok: () => boolean, tries = 80) {
  for (let i = 0; i < tries && !ok(); i++) await settle(15);
  expect(ok()).toBe(true);
}
const open = (ui: ReactNode) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>{ui}</ToastProvider>
      </MemoryRouter>,
    ),
  );
const close = () => act(async () => root.render(null));
describe('the Voice page opens with what it showed last time', () => {
  it('shows the voice at once the second time, and the server’s answer takes its place', async () => {
    api.state.voice = {
      cardProse: ['You greet with Hi and sign off with Thanks.'],
      notes: [],
      soundsLikeYou: 2.6,
      relearnedAt: '2026-10-01T03:00:00.000Z',
      relearnRequests: 0,
    };
    await setCurrentUserId(user.id);
    const page = (
      <SessionProvider>
        <VoiceSection />
      </SessionProvider>
    );
    await open(page);
    await until(() => !!q('voice-summary'));
    expect(q('voice-summary')!.textContent).toContain('You greet with Hi');
    await close();

    const held = holdAnswers(api);
    api.state.voice.cardProse = ['You greet with Hey and sign with your first name.'];
    await open(page);
    await until(() => !!q('voice-summary'));
    expect(q('voice-summary')!.textContent).toContain('You greet with Hi');
    expect(held.asked()).toContain('/voice');
    held.release();
    await until(() => !!q('voice-summary')?.textContent?.includes('You greet with Hey'));
  });
});

describe('the owner’s pages open with what they showed last time', () => {
  it('the dashboard is there at once in the same visit, and never written to the browser', async () => {
    await open(<AdminSection />);
    await until(() => !!q('admin-chart'));
    await close();
    expect((await db.kv.toArray()).some((r) => r.key.includes('admin:'))).toBe(false);
    const held = holdAnswers(api);
    await open(<AdminSection />);
    expect(q('admin-chart')).not.toBeNull();
    expect(held.asked()).toContain('/admin/overview');
    held.release();
    await close();

    // no longer the owner's: what was kept is dropped
    api.state.isOwner = false;
    await open(<AdminSection />);
    await until(() => !q('admin-chart'));
  });

  it('feature switches are there at once in the same visit; the stop buttons wait for the server', async () => {
    api.state.features = ['roles'];
    await open(<ControlRows />);
    await until(() => !!q('launch-feature-roles-switch') && !!q('launch-stop-sends-switch'));
    await close();

    const held = holdAnswers(api);
    api.state.features = [];
    await open(<ControlRows />);
    expect(q('launch-feature-roles-switch')?.getAttribute('aria-checked')).toBe('true');
    // the stop buttons say nothing until the server has
    expect(q('launch-stops')).toBeNull();
    expect(held.asked()).toEqual(expect.arrayContaining(['/admin/features', '/admin/switches']));
    held.release();
    await until(() => q('launch-feature-roles-switch')?.getAttribute('aria-checked') === 'false');
    expect(q('launch-stop-sends-switch')).not.toBeNull();
    await close();
    // kept for the visit only
    expect((await db.kv.toArray()).some((r) => r.key.startsWith('last:launch'))).toBe(false);

    // no longer the owner: the server refuses and the switches are gone, now and at the next opening
    api.state.isOwner = false;
    await open(<ControlRows />);
    await until(() => !q('launch-features'));
    await close();
    const again = holdAnswers(api);
    await open(<ControlRows />);
    expect(q('launch-features')).toBeNull();
    again.release();
  });
});
