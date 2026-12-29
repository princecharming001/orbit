import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { useNextActions } from '../engine/nextActions';
import { refreshSyncStatus } from '../engine/serverSync';
import { SessionProvider } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { NextActionStrip } from './NextActionStrip';

/**
 * The owner's rule: a send through Orbit looks done the moment it is pressed. The tile's Send request shows "Request
 * sent" at once while LinkedIn's call is still out (here it never answers), and a send that waits out its undo
 * window keeps that same line with Undo beside it. The tile never says "Sending".
 */

const held = vi.hoisted(() => ({
  queued: false,
  undo: vi.fn(async () => true),
}));

vi.mock('../engine/connectDoIt', async (importOriginal) => {
  const real = await importOriginal<typeof import('../engine/connectDoIt')>();
  return {
    ...real,
    connectOffer: async () => 'send' as const,
    prepareConnectionRequest: async () => ({
      kind: 'ready' as const,
      request: {
        draftId: 'draft-1',
        fresh: false,
        first: 'Charlize',
        note: 'Hi Charlize, I am a student looking at payments infra. Could I ask you two questions?',
        followUp: 'Hey Charlize, thanks for accepting.',
        noteLimit: false,
      },
    }),
    // LinkedIn never answers: whatever the tile shows is what the student sees while it is out
    sendPreparedRequest: (
      _u: unknown,
      _p: unknown,
      _r: unknown,
      opts: { onQueued?: (id: string) => void } = {},
    ) => {
      if (held.queued) opts.onQueued?.('draft-1');
      return new Promise(() => {});
    },
  };
});

vi.mock('../engine/send', async (importOriginal) => {
  const real = await importOriginal<typeof import('../engine/send')>();
  return { ...real, undoQueued: held.undo };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '7c3e1f2a-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
let api: FakeOrbitApi;
let user: User;
let unmount: (() => void) | undefined;

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string, tries = 600) => {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement | null) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
};

function Strip() {
  const actions = useNextActions(user.id) ?? [];
  const people = useLiveQuery(() => db.people.where('userId').equals(user.id).toArray(), []) ?? [];
  return (
    <NextActionStrip
      actions={actions}
      byId={new Map(people.map((p) => [p.id, p]))}
      onOpen={() => undefined}
    />
  );
}

async function mount() {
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
      <MemoryRouter initialEntries={['/inbox']}>
        <SessionProvider>
          <ToastProvider>
            <Strip />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('strip-card'), 'the tile');
}

async function charlize() {
  const person = {
    id: P,
    userId: user.id,
    displayName: 'Charlize Dang',
    firstName: 'Charlize',
    lastName: 'Dang',
    nameNormalized: 'charlize dang',
    currentTitle: 'SWE',
    currentOrganizationRaw: 'Stripe',
    emails: [],
    linkedinSlug: 'charlize-dang',
    linkedinUrl: 'https://www.linkedin.com/in/charlize-dang',
    linkedinMemberId: 'ACoAACharlize',
    relationshipType: 'unknown',
    strength: 0.05,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
  } as Person;
  await db.people.put(person);
  api.state.pages.push({ changes: { people: [{ ...person }], chats: [] } });
}

/** Do it, the two boxes, Send request: as the student presses them */
async function pressSendRequest() {
  await click(q('strip-do'));
  await until(() => !!q('connect-composer'), 'the two boxes');
  await click(q('connect-send'));
}

beforeEach(async () => {
  held.queued = false;
  held.undo.mockClear();
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  await db.users.update(signedIn.user.id, {
    onboardingCompletedAt: new Date().toISOString(),
    timezone: 'America/New_York',
  });
  user = (await db.users.get(signedIn.user.id))!;
  api.state.linkedin.status = 'active';
  api.state.status.marks = { changed: 'm0', linkedin: 'l0', autopilot: 'a0' };
  await refreshSyncStatus();
});
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('Send request on the tile looks done at once', () => {
  it('says Request sent the moment it is pressed, while LinkedIn has not answered, and never Sending', async () => {
    await charlize();
    await mount();
    await pressSendRequest();
    // no waiting for the network: the very next frame has the done line
    expect(q('connect-sent')?.textContent).toMatch(/^Request sent to Charlize\./);
    expect(q('connect-sent')?.dataset.confirmed).toBeUndefined();
    expect(document.body.textContent).not.toMatch(/Sending/);
    await settle(20);
    expect(document.body.textContent).not.toMatch(/Sending/);
    expect(q('connect-sent')).not.toBeNull();
  });

  it('inside the undo window it keeps the sent line, with Undo beside it, never Sending again', async () => {
    held.queued = true;
    await charlize();
    await mount();
    await pressSendRequest();
    await until(() => !!q('connect-undo'), 'Undo');
    expect(q('connect-sent')?.textContent).toMatch(/^Request sent to Charlize\./);
    expect(q('connect-sending')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Sending/);
    await click(q('connect-undo'));
    expect(held.undo).toHaveBeenCalledWith(expect.objectContaining({ id: user.id }), 'draft-1');
  });
});
