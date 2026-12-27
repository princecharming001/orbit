/**
 * A saved note on the person's Timeline (audit V-1): a note that only names them shows with its words, Edit and
 * Delete, and Undo keeps it visible.
 */
import 'fake-indexeddb/auto';
import type { MeetingNote, Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { ingestNote } from '../../engine/notes';
import { SessionProvider, useSession } from '../../state/session';
import { ToastProvider } from '../../ui';
import { ownNoteEntries, TimelineNote } from './TimelineNote';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 600; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement | null | undefined) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
  await settle(4);
};
const toastButton = (label: string) =>
  [...(q('toasts')?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label);

/** The page's wiring: the person's notes read live, one row each. */
function Rows({ personId }: { personId: string }) {
  const { user } = useSession();
  const person = useLiveQuery(() => db.people.get(personId), [personId]);
  const notes =
    useLiveQuery(() => db.notes.filter((n) => n.personIds.includes(personId)).toArray(), [personId]) ?? [];
  if (!user || !person) return null;
  return (
    <ol>
      {ownNoteEntries(notes, person.notes, '✎').map((n) => (
        <TimelineNote
          key={n.noteId}
          user={user}
          noteId={n.noteId}
          text={n.text}
          when="Dec 3, 2026"
          icon={n.icon}
        />
      ))}
    </ol>
  );
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let user: User;
let note: MeetingNote;

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await db.users.update(user.id, { onboardingCompletedAt: new Date().toISOString() });
  const at = '2026-01-01T00:00:00.000Z';
  await db.people.add({
    id: 'aisha',
    userId: user.id,
    displayName: 'Aisha Khan',
    firstName: 'Aisha',
    lastName: 'Khan',
    nameNormalized: 'aisha khan',
    emails: [],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  note = await ingestNote((await db.users.get(user.id))!, {
    text: 'Met Aisha at the career fair, said to email in the fall.',
    source: 'manual',
    personIds: ['aisha'],
  });
  await setCurrentUserId(user.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <Rows personId="aisha" />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!q('timeline-note'), 'the note row');
});
afterEach(async () => {
  // what Undo started (filing the note again) finishes before the next test wipes the database
  await settle(40);
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
});

describe('a note that only mentions someone', () => {
  it('shows on the timeline with its words, Edit and Delete', () => {
    expect(note.noteKind).toBe('mention');
    expect(q('timeline-note-body')!.textContent).toBe(
      'Note: Met Aisha at the career fair, said to email in the fall.',
    );
    expect(q('timeline-note-edit')!.textContent).toBe('Edit');
    expect(q('timeline-note-delete')!.textContent).toBe('Delete');
  });

  it('Edit rewrites it, Save keeps it on the page, Undo puts the old words back', async () => {
    await click(q('timeline-note-edit'));
    const box = q('timeline-note-text') as HTMLTextAreaElement;
    expect(box.value).toContain('career fair');
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(box, 'Met Aisha at the fair. Email her in October.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click([...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Save'));
    await until(() => q('timeline-note-body')?.textContent?.includes('in October') ?? false, 'the new words');
    expect((await db.notes.get(note.id))!.rawText).toBe('Met Aisha at the fair. Email her in October.');
    await click(toastButton('Undo'));
    await until(
      () => q('timeline-note-body')?.textContent?.includes('said to email in the fall') ?? false,
      'the old words',
    );
  });

  it('Delete removes it, says so, and Undo brings it back', async () => {
    await click(q('timeline-note-delete'));
    await until(() => !q('timeline-note'), 'the row to go');
    expect(await db.notes.get(note.id)).toBeUndefined();
    // the row goes as soon as the note is gone; the words follow a moment later
    await until(() => q('toasts')?.textContent?.includes('Note deleted.') ?? false, 'the words that say so');
    await click(toastButton('Undo'));
    await until(() => !!q('timeline-note'), 'the row to come back');
    expect((await db.notes.get(note.id))!.rawText).toContain('career fair');
  });
});

describe('which notes are rows', () => {
  const n = (over: Partial<MeetingNote>) =>
    ({
      id: 'n',
      source: 'manual',
      occurredAt: '2026-12-03T10:00:00.000Z',
      rawText: 'Likes jazz.',
      matchStatus: 'auto',
      ...over,
    }) as MeetingNote;
  it('the student own notes, not a notetaker and not words already in the one Notes box', () => {
    const rows = ownNoteEntries(
      [
        n({ id: 'a' }),
        n({ id: 'b', source: 'fathom' }),
        n({ id: 'c', rawText: 'Already in the box.' }),
        n({ id: 'd', matchStatus: 'rejected' }),
        n({ id: 'e', rawText: '   ' }),
      ],
      'Already  in the box.\nand more',
      '✎',
    );
    expect(rows.map((r) => r.noteId)).toEqual(['a']);
  });
});
