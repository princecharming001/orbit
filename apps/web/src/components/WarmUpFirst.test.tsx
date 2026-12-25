import type { OutboundMessage, Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { composeDraft } from '../engine/drafts';
import { refreshSyncStatus } from '../engine/serverSync';
import { SessionProvider } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { WarmUpFirst } from './WarmUpFirst';

/**
 * Asking for a message always gives the message. For someone known only from LinkedIn and never talked to, a warm-up
 * is one quiet button beside it, and pressing it keeps the draft.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '7a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';
const AT = '2026-11-16T15:00:00.000Z';
let api: FakeOrbitApi;
let user: User;
let unmount: (() => void) | undefined;

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const button = () => document.body.querySelector<HTMLElement>('[data-testid="draft-warm-up-first"]');

function Live({ id }: { id: string }) {
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  return draft ? <WarmUpFirst draft={draft} /> : null;
}

async function mount(id: string) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <Live id={id} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle(30);
}

async function draftFor(): Promise<OutboundMessage> {
  const r = await composeDraft(user, P, 'outreach');
  if (r.kind !== 'draft') throw new Error(`expected a draft, got ${r.kind}`);
  return r.draft;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T17:00:00Z'));
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await db.users.update(signedIn.user.id, { onboardingCompletedAt: AT, timezone: 'America/New_York' });
  user = (await db.users.get(signedIn.user.id))!;
  api.state.linkedin.status = 'active';
  await refreshSyncStatus();
  await db.people.put({
    id: P,
    userId: user.id,
    displayName: 'Priya Rao',
    firstName: 'Priya',
    lastName: 'Rao',
    nameNormalized: 'priya rao',
    emails: [],
    linkedinSlug: 'priya-rao',
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
  } as unknown as Person);
});

afterEach(async () => {
  unmount?.();
  unmount = undefined;
  vi.useRealTimers();
  await leaveFakeApi();
});

describe('a first message to someone known only from LinkedIn', () => {
  it('is drafted at once, with no warm-up started, and the option beside it', async () => {
    const draft = await draftFor();
    expect(draft.channel).toBe('linkedin');
    expect((await db.chats.where('personId').equals(P).toArray()).some((c) => c.stage === 'warming')).toBe(
      false,
    );
    await mount(draft.id);
    await until(() => !!button(), 'the option');
    expect(button()?.textContent).toBe('Warm up first');
  });

  it('pressing it starts the warm-up, keeps the draft, and the option goes', async () => {
    const draft = await draftFor();
    await mount(draft.id);
    await until(() => !!button(), 'the option');
    await act(async () => button()!.click());
    await until(() => !button(), 'the option to go');
    const chat = await db.chats.where('personId').equals(P).first();
    expect(chat?.stage).toBe('warming');
    expect((await db.outbound.get(draft.id))?.status).toBe('draft');
  });
});

describe('nothing shows where a warm-up does not suit', () => {
  it('with warm-ups off in Settings', async () => {
    await db.settings.update(user.id, { warmUpEnabled: false });
    await mount((await draftFor()).id);
    expect(button()).toBeNull();
  });

  it('for someone known not to be active on LinkedIn', async () => {
    await db.people.update(P, { linkedinActivity: { verdict: 'quiet', at: new Date().toISOString() } });
    await mount((await draftFor()).id);
    expect(button()).toBeNull();
  });

  it('for a message that is not the first, or goes by email', async () => {
    const draft = await draftFor();
    await db.outbound.update(draft.id, { kind: 'bump' });
    await mount(draft.id);
    expect(button()).toBeNull();
    await act(async () => {
      await db.outbound.update(draft.id, { kind: 'outreach', channel: 'gmail' });
    });
    await settle();
    expect(button()).toBeNull();
  });
});
