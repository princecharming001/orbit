import 'fake-indexeddb/auto';
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { upsertPerson } from '../../engine/people';
import { ToastProvider } from '../../ui';
import { PersonNoteCard } from './PersonNoteCard';

/**
 * NU-9, PL-14, PL-34: the person page's note says "Save note" (not "Save and update Orbit"); a note records a note,
 * and one opened for a call says what it moved, with Undo.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });
// jsdom has no layout: the card scrolls its box into view when opened for a call
HTMLElement.prototype.scrollIntoView = () => {};

const user: User = {
  id: 'u1',
  email: 'ravi.jain@umich.edu',
  fullName: 'Ravi Jain',
  firstName: 'Ravi',
  lastName: 'Jain',
  school: 'University of Michigan',
  majors: ['Computer Science'],
  timezone: 'America/New_York',
  onboardingStep: 11,
  onboardingCompletedAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
};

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
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});
beforeEach(async () => {
  await wipeDatabase();
  await db.users.put(user);
});

async function open(personId: string, firstName: string, focus?: true | string) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const p = (await db.people.get(personId))!;
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <PersonNoteCard
            user={user}
            person={{ id: p.id, firstName, displayName: p.displayName, notes: p.notes }}
            focus={focus}
            tz="America/New_York"
          />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  await settle();
}

function type(text: string) {
  const box = q('person-note-text') as HTMLTextAreaElement;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  return act(async () => {
    set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const chatFor = async (personId: string, stage: 'replied' | 'completed') => {
  const at = '2026-09-20T12:00:00.000Z';
  await db.chats.add({
    id: `c-${personId}`,
    userId: user.id,
    personId,
    stage,
    stageEnteredAt: at,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: at,
    updatedAt: at,
  });
  return `c-${personId}`;
};

describe('the note on the person page (PL-34, NU-9)', () => {
  it('the button says Save note', async () => {
    const hannah = (
      await upsertPerson({
        userId: user.id,
        displayName: 'Hannah Brooks',
        email: 'h@figma.com',
        source: 'gmail',
      })
    ).person;
    await open(hannah.id, 'Hannah');
    await type('Likes the product course she took.');
    await until(() => !!q('person-note-done'), 'the Save note button');
    expect(q('person-note-done')!.textContent).toBe('Save note');
    expect(document.body.textContent).not.toContain('update Orbit');
  });

  it('a plain note saves without moving the chat, and the toast has no Undo to offer', async () => {
    const hannah = (
      await upsertPerson({
        userId: user.id,
        displayName: 'Hannah Brooks',
        email: 'h@figma.com',
        source: 'gmail',
      })
    ).person;
    const chatId = await chatFor(hannah.id, 'replied');
    await open(hannah.id, 'Hannah');
    await type('Met at the career fair, said to email in the fall');
    await until(() => !!q('person-note-done'), 'the Save note button');
    await act(async () => q('person-note-done')!.click());
    await until(() => (q('toasts')?.textContent ?? '').includes('Saved'), 'the Saved toast');
    expect((await db.chats.get(chatId))!.stage).toBe('replied');
    expect(q('toasts')!.textContent).not.toContain('Moved');
    expect(q('toasts')!.textContent).not.toContain('Undo');
  });

  it('a note opened for a call says what it moved, and Undo puts the chat back', async () => {
    const hannah = (
      await upsertPerson({
        userId: user.id,
        displayName: 'Hannah Brooks',
        email: 'h@figma.com',
        source: 'gmail',
      })
    ).person;
    const chatId = await chatFor(hannah.id, 'replied');
    await open(hannah.id, 'Hannah', '2026-10-01T15:00:00.000Z');
    await type('Nov 21 call\nShe suggested a product course.');
    await until(() => !!q('person-note-done'), 'the Save note button');
    await act(async () => q('person-note-done')!.click());
    await until(
      () => (q('toasts')?.textContent ?? '').includes('Moved Hannah to Completed'),
      'the moved toast',
    );
    expect((await db.chats.get(chatId))!.stage).toBe('completed');
    const undo = [...document.querySelectorAll<HTMLElement>('[data-testid="toasts"] button')].find(
      (b) => b.textContent === 'Undo',
    );
    expect(undo).toBeTruthy();
    await act(async () => undo!.click());
    await until(() => (q('toasts')?.textContent ?? '').includes('Kept as a note only'), 'the Undo answer');
    expect((await db.chats.get(chatId))!.stage).toBe('replied');
  });
});
