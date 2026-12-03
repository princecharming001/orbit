import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { draftTypedMessage } from '../engine/brief';
import { SessionProvider, useSession } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { ToastProvider } from '../ui';
import { DraftEditor, noteGoes } from './DraftEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The button names the person from the first frame (CA-21: "Email to Priya Ahmed" had a button that read "Send to
 * them" while the others read "Send to Priya"), and the label over a connection note matches the button under it.
 */

const PERSON_ID = 'p_5d2a8c10-3e7b-4f19-9a46-1c8e0b7d2f53';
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

function Harness({ id, personName }: { id: string; personName?: string }) {
  const { user: me } = useSession();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return <DraftEditor draft={draft} personName={personName} thread onApprove={async () => undefined} />;
}

async function mount(personName?: string) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/people/priya']}>
        <SessionProvider>
          <ToastProvider>
            <Harness id={draftId} personName={personName} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!host.querySelector('textarea'), 'the editor');
  await settle();
  return {
    host,
    buttons: () => [...host.querySelectorAll<HTMLElement>('button, a')].map((b) => b.textContent ?? ''),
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
    displayName: 'Priya Ahmed',
    firstName: '',
    lastName: 'Ahmed',
    nameNormalized: 'priya ahmed',
    primaryEmail: 'priya.ahmed@beta.io',
    emails: ['priya.ahmed@beta.io'],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  draftId = (await draftTypedMessage(user, PERSON_ID, 'gmail', 'Hi Priya, a question about your team.'))!.id;
});
afterEach(async () => {
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('the send button names the person', () => {
  it('uses the first word of the name when the record has no first name', async () => {
    const ui = await mount();
    expect(ui.buttons().some((b) => /^(Send|Open email) to Priya$/.test(b.trim()))).toBe(true);
    expect(ui.buttons().join('|')).not.toMatch(/to them/);
    ui.unmount();
  });

  it('uses the name the card already knows when the record is not there', async () => {
    await db.people.delete(PERSON_ID);
    const ui = await mount('Priya Ahmed');
    expect(ui.buttons().some((b) => /^(Send|Open email) to Priya$/.test(b.trim()))).toBe(true);
    expect(ui.buttons().join('|')).not.toMatch(/to them/);
    ui.unmount();
  });
});

describe('the label over a connection note', () => {
  it('says what Send does: from Orbit, or the student sends it on LinkedIn', () => {
    expect(noteGoes(true)).toBe('Sends now');
    expect(noteGoes(false)).toBe('You send it on LinkedIn');
    expect(noteGoes(undefined)).toBe('');
  });
});
