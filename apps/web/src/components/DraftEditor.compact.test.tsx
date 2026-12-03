import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { draftTypedMessage } from '../engine/brief';
import { SessionProvider, useSession } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { ToastProvider } from '../ui';
import { DraftEditor } from './DraftEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

// the draft goes out from Orbit, so the editor knows which address it sends from
vi.mock('../engine/send', async (orig) => ({
  ...(await orig<typeof import('../engine/send')>()),
  emailSendsFromOrbit: async () => true,
}));

/**
 * PL-43: the chat's composer has one Send button; the address it sends from is on the button, not a line beside it.
 * PL-23: a newer toast about the draft's wording replaces the earlier one, so there is one Undo, never two.
 */

const PERSON_ID = 'p_3c7e1a52-9b0d-4f6e-8a14-2d5b7c9e0f31';
let user: User;
let draftId: string;

const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};

function Harness({ id }: { id: string }) {
  const { user: me } = useSession();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return (
    <DraftEditor
      draft={draft}
      compact
      thread
      approveLabel="Send to Jo"
      onApprove={async () => undefined}
      onCancel={() => {}}
    />
  );
}

async function mount() {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <SessionProvider>
          <ToastProvider>
            <Harness id={draftId} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!host.querySelector('textarea'), 'the editor');
  await settle();
  return {
    host,
    q: (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`),
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

const typeInto = (box: HTMLTextAreaElement, text: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
const undoButtons = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="toasts"] button')].filter((b) =>
    /undo/i.test(b.textContent ?? ''),
  );
const buttonNamed = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.trim() === text);

beforeEach(async () => {
  await wipeDatabase();
  ({ user } = (await signInToFakeApi()) as unknown as { user: User });
  const at = '2026-11-20T12:00:00.000Z';
  await db.people.put({
    id: PERSON_ID,
    userId: user.id,
    displayName: 'Jo Park',
    firstName: 'Jo',
    lastName: 'Park',
    nameNormalized: 'jo park',
    primaryEmail: 'jo.park@beta.io',
    emails: ['jo.park@beta.io'],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  draftId = (await draftTypedMessage(user, PERSON_ID, 'gmail', 'Hi Jo, a question about your team.'))!.id;
});
afterEach(async () => {
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe("the chat's composer (PL-43)", () => {
  it('has no "Sends from" line beside Send: the address is on the button', async () => {
    const ui = await mount();
    expect(ui.q('draft-sends-from')).toBeNull();
    expect(ui.host.textContent).not.toContain('Sends from');
    expect(ui.host.textContent).not.toContain('Reset');
    expect(buttonNamed(ui.host, 'Send to Jo')?.getAttribute('title')).toBe(`Sends from ${user.email}`);
    ui.unmount();
  });

  it('Reset shows only once the text was changed', async () => {
    const ui = await mount();
    await typeInto(ui.host.querySelector('textarea')!, 'Hi Jo, something else entirely.');
    expect(buttonNamed(ui.host, 'Reset')).toBeTruthy();
    ui.unmount();
  });
});

describe('one Undo for the draft wording at a time (PL-23)', () => {
  it('a second Reset replaces the first toast: one Undo on screen', async () => {
    const ui = await mount();
    const box = () => ui.host.querySelector('textarea')!;
    await typeInto(box(), 'Hi Jo, something else entirely.');
    await act(async () => buttonNamed(ui.host, 'Reset')!.click());
    expect(document.body.textContent).toContain('Back to the suggested text.');
    expect(undoButtons()).toHaveLength(1);
    await typeInto(box(), 'Hi Jo, a third wording.');
    await act(async () => buttonNamed(ui.host, 'Reset')!.click());
    expect(undoButtons()).toHaveLength(1);
    ui.unmount();
  });
});
