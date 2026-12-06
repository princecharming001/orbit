import 'fake-indexeddb/auto';
import type { Person, User } from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db, wipeDatabase } from '../../db/schema';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { DuplicatesLine } from './Duplicates';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

const NOW = new Date('2026-12-07T15:00:00Z');
let user: User;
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
const qa = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

function person(id: string, name: string, over: Partial<Person> = {}): Person {
  const [firstName = '', ...rest] = name.split(' ');
  return {
    id,
    userId: user.id,
    displayName: name,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.1,
    interactionCount: 1,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-11-17T00:00:00.000Z',
    updatedAt: '2026-11-17T00:00:00.000Z',
    ...over,
  };
}

beforeEach(async () => {
  await wipeDatabase();
  document.body.innerHTML = '';
  const ds = buildDemoDataset({ now: NOW });
  user = { ...ds.user, id: 'u-dup-line', email: 'ria@ucla.edu', fullName: 'Ria Shah', firstName: 'Ria' };
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await setCurrentUserId(user.id);
});

async function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/people']}>
        <SessionProvider>
          <ToastProvider>
            <DuplicatesLine />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
  return () => {
    act(() => root.unmount());
    host.remove();
  };
}

describe('possible duplicates on People', () => {
  it('shows nothing when there is nothing to ask', async () => {
    await db.people.bulkPut([person('p_a', 'Michael Chen')]);
    const unmount = await mount();
    await settle(20);
    expect(q('people-duplicates')).toBeNull();
    unmount();
  });

  it('one quiet line opens the pairs Orbit could not decide, and an answer settles it', async () => {
    await db.people.bulkPut([
      person('p_a', 'Michael Chen', {
        primaryEmail: 'michaelchen@gmail.com',
        emails: ['michaelchen@gmail.com'],
      }),
      person('p_b', 'Michael Chen', {
        linkedinUrl: 'https://www.linkedin.com/in/michael-chen-42',
        linkedinSlug: 'michael-chen-42',
      }),
    ]);
    await db.merges.put({
      id: 'mrg_mc',
      userId: user.id,
      personAId: 'p_a',
      personBId: 'p_b',
      score: 0.8,
      features: {},
      status: 'pending',
      createdAt: '2026-11-17T00:00:00.000Z',
    });
    const unmount = await mount();
    await until(() => !!q('people-duplicates'), 'the duplicates line');
    expect(q('people-duplicates')!.textContent).toBe('1 possible duplicate');
    await act(async () => q('people-duplicates')!.click());
    await until(() => !!q('people-duplicates-dialog'), 'the dialog');
    expect(qa('merge-record')).toHaveLength(2);
    await act(async () => q('people-duplicate-keep')!.click());
    await until(() => !q('people-duplicates') && !q('people-duplicates-dialog'), 'the line to go');
    expect((await db.merges.get('mrg_mc'))?.status).toBe('rejected');
    unmount();
  });
});
