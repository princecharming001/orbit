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

/**
 * A message that says a file is attached. Opened in the mail app, the file Orbit holds does not go with it, so the
 * student says they will attach it first, even when the draft carries one; the box for it is there until they do.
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
  return <DraftEditor draft={draft} thread onApprove={async () => undefined} />;
}

async function mount() {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/people/jo']}>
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
    q: (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`),
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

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
  draftId = (await draftTypedMessage(
    user,
    PERSON_ID,
    'gmail',
    "Hi Jo, thank you for your time. I've attached my resume so it's easy to pass along.",
  ))!.id;
});
afterEach(async () => {
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('a message that says a file is attached', () => {
  const open = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      /^open email to /i.test(b.textContent ?? ''),
    );

  it('waits for the student to say they will attach it before the mail app opens', async () => {
    const ui = await mount();
    expect(ui.q('draft-attach-confirm')).not.toBeNull();
    expect(open(ui.host)?.disabled).toBe(true);
    await act(async () => ui.q('draft-attach-confirm')!.click());
    expect(open(ui.host)?.disabled).toBe(false);
    ui.unmount();
  });

  it('still waits when the draft carries a file: the mail app opens without it', async () => {
    await db.outbound.update(draftId, {
      attachments: [{ id: 'f1', name: 'Resume.pdf', mimeType: 'application/pdf', size: 1000 }],
    });
    const ui = await mount();
    expect(ui.q('draft-attach-confirm')).not.toBeNull();
    expect(open(ui.host)?.disabled).toBe(true);
    await act(async () => ui.q('draft-attach-confirm')!.click());
    expect(open(ui.host)?.disabled).toBe(false);
    ui.unmount();
  });
});
