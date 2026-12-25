/**
 * Opening People does each piece of work once, and only the work its view shows: the people are counted once (not once
 * before the chats are read and again after), nobody is put in order for a list the board does not show, and the
 * school list is asked for by "Your school" alone.
 */
import type { CoffeeChat, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { SessionProvider, useSession } from '../state/session';
import { ToastProvider } from '../ui';

const calls = vi.hoisted(() => ({ counts: [] as number[], lists: [] as number[], schools: 0 }));
vi.mock('../engine/search', async (real) => {
  const m = await real<typeof import('../engine/search')>();
  return {
    ...m,
    filterCounts: ((known, everyone, opts) => {
      calls.counts.push(everyone.length);
      return m.filterCounts(known, everyone, opts);
    }) as typeof m.filterCounts,
    filterPeople: ((people, opts) => {
      calls.lists.push(people.length);
      return m.filterPeople(people, opts);
    }) as typeof m.filterPeople,
  };
});
vi.mock('../data/schoolMatch', async (real) => {
  const m = await real<typeof import('../data/schoolMatch')>();
  return {
    ...m,
    loadSchoolIndex: () => {
      calls.schools++;
      return Promise.resolve();
    },
  };
});

import { People } from './People';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
const SignedIn = () => (useSession().user ? <People /> : null);
const settle = async (rounds = 30) => {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const open = async (address: string) => {
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[address]}>
        <SessionProvider>
          <ToastProvider>
            <SignedIn />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  await settle();
};

const PEOPLE = 40;

beforeEach(async () => {
  calls.counts = [];
  calls.lists = [];
  calls.schools = 0;
  await wipeDatabase();
  const user = await createLocalUser({ fullName: 'Sam Okafor', email: 'sam@umich.edu' });
  await setCurrentUserId(user.id);
  const at = new Date().toISOString();
  const people = Array.from({ length: PEOPLE }, (_, i) => ({
    id: `p${i}`,
    userId: user.id,
    displayName: `Ana Cruz${String.fromCharCode(97 + (i % 26))}`,
    firstName: 'Ana',
    lastName: 'Cruz',
    nameNormalized: 'ana cruz',
    emails: [`ana${i}@example.com`],
    primaryEmail: `ana${i}@example.com`,
    relationshipType: 'unknown',
    strength: 0.3,
    interactionCount: 2,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  })) as unknown as Person[];
  await db.people.bulkPut(people);
  await db.chats.put({
    id: 'c1',
    userId: user.id,
    personId: 'p0',
    stage: 'replied',
    createdAt: at,
    updatedAt: at,
  } as unknown as CoffeeChat);
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

it('the board counts everyone once, puts nobody in order and leaves the school list alone', async () => {
  await open('/people');
  expect(host.querySelector('[data-testid="pipeline-board"]')).toBeTruthy();
  // once with everyone; never a first time with the people and no chats yet
  expect(calls.counts.filter(Boolean)).toEqual([PEOPLE]);
  expect(calls.lists).toEqual([]);
  expect(calls.schools).toBe(0);
  // and the filter says how many each choice holds
  expect(host.querySelector('[data-testid="people-filter"] option[value="all"]')?.textContent).toBe(
    `Everyone (${PEOPLE})`,
  );
  expect(host.querySelector('[data-testid="people-filter"] option[value="chats"]')?.textContent).toBe(
    'With a chat (1)',
  );
});

it('the list puts everyone in order once', async () => {
  await open('/people?view=list');
  expect(host.querySelectorAll('[data-testid="people-row"]').length).toBe(PEOPLE);
  // (a pass over nobody while the page is still reading costs nothing)
  expect(calls.lists.filter(Boolean)).toEqual([PEOPLE]);
  expect(calls.counts.filter(Boolean)).toEqual([PEOPLE]);
  expect(calls.schools).toBe(0);
});

it('"Your school" asks for the school list', async () => {
  await open('/people?f=alumni');
  expect(calls.schools).toBe(1);
});
