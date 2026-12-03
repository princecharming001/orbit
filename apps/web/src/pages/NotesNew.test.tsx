/**
 * Add a note: the box has a real label for a screen reader (audit SH-19), and the "Who was this with?" list has a box
 * to narrow it that says when nobody matches (SH-34).
 */
import 'fake-indexeddb/auto';
import type { Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { NotesNew } from './NotesNew';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const at = '2026-10-06T10:00:00.000Z';
const NAMES = [
  'Ava Lindqvist',
  'Ben Okoro',
  'Chloe Park',
  'Dev Patel',
  'Elena Cohen',
  'Farah Nasser',
  'Gus Moreno',
  'Hana Kim',
  'Ivan Petrov',
  'Jada Brooks',
  'Kofi Mensah',
  'Lena Novak',
  'Marco Ricci',
  'Nia Johnson',
  'Omar Haddad',
];
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const type = async (el: HTMLElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeEach(async () => {
  localStorage.clear();
  await wipeDatabase();
  const user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await setCurrentUserId(user.id);
  await db.people.bulkAdd(
    NAMES.map((name, i) => {
      const [firstName = '', lastName = ''] = name.split(' ');
      return {
        id: `p${i}`,
        userId: user.id,
        displayName: name,
        firstName,
        lastName,
        nameNormalized: name.toLowerCase(),
        emails: [],
        tags: [],
        relationshipType: 'unknown',
        sources: ['manual'],
        isHuman: true,
        strength: 0.3,
        interactionCount: 1,
        createdAt: at,
        updatedAt: at,
      } as Person;
    }),
  );
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

async function open() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={['/notes/new']}>
        <SessionProvider>
          <ToastProvider>
            <NotesNew />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle(30);
}
const options = () =>
  [...(q('capture-person') as HTMLSelectElement).options].map((o) => o.textContent?.trim() ?? '');

describe('Add a note', () => {
  it('the note box has a label of its own, not only an example in the placeholder (SH-19)', async () => {
    await open();
    const box = q('capture-text') as HTMLTextAreaElement;
    expect(box.labels?.[0]?.textContent).toBe('Your note');
  });

  it('Save has room under it on every screen, so the floating morning brief never covers it (PL-16, NU-22)', async () => {
    await open();
    const row = q('capture-save')!.parentElement!;
    expect(row.className).toContain('pb-28');
    // not only on a phone: the brief's pill sits at the bottom right of a laptop screen too
    expect(row.className).not.toContain('md:pb-0');
  });

  it('the list of people can be narrowed by typing, and says when nobody matches (SH-34)', async () => {
    await open();
    expect(options()).toHaveLength(NAMES.length + 1);
    const filter = q('capture-person-filter') as HTMLInputElement;
    await type(filter, 'o');
    expect(options().length).toBeLessThan(NAMES.length + 1);
    expect(q('capture-person-none')).toBeNull();
    await type(filter, 'zzzz');
    expect(options()).toEqual(['Let Orbit figure it out']);
    expect(q('capture-person-none')!.textContent).toContain('Nobody in Orbit matches "zzzz"');
    await type(filter, 'omar');
    expect(options()).toEqual(['Let Orbit figure it out', 'Omar Haddad']);
    expect(q('capture-person-none')).toBeNull();
  });
});
