/** Who a call is with, said by the student: the suggestions, the match in this browser and with an account, and undo. */
import type { CalendarEvent, Person } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';

const server = vi.hoisted(() => ({
  on: false,
  refuse: undefined as { status: number; message: string } | undefined,
  calls: [] as { route: string; body: unknown }[],
  pushes: 0,
}));
vi.mock('../integrations/orbitApi', async (real) => ({
  ...(await real<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => server.on,
  callApi: async (route: string, body: unknown) => {
    server.calls.push({ route, body });
    if (server.refuse) return { ok: false, reason: 'error', ...server.refuse };
    return { ok: true, value: route === '/people/merge' ? { mergeId: '7' } : { undone: true } };
  },
}));
vi.mock('./serverSync', async (real) => ({
  ...(await real<typeof import('./serverSync')>()),
  pullNow: async () => ({ ok: true, changed: 0, pages: 0, tables: [] }),
  pushOutbox: async () => {
    server.pushes++;
    return { ok: true, sent: 0, failed: 0, dropped: 0 };
  },
}));

import { canMatch, likelyFor, matchCall, matchesFor } from './callMatch';

const U = { id: 'u1', school: '' };
const H = '00000000-0000-4000-8000-000000000001';
const P = '00000000-0000-4000-8000-000000000002';

const person = (id: string, name: string, over: Partial<Person> = {}): Person => {
  const [firstName = '', ...rest] = name.split(' ');
  return {
    id,
    userId: U.id,
    displayName: name,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['calendar'],
    tags: [],
    isHuman: true,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...over,
  } as Person;
};
const handle = person(H, 'priyashah', {
  primaryEmail: 'priyashah@mail.test',
  emails: ['priyashah@mail.test'],
});
const priya = person(P, 'Priya Shah', {
  linkedinUrl: 'https://www.linkedin.com/in/priya-shah',
  linkedinSlug: 'priya-shah',
  primaryEmail: 'p.shah@northwind.test',
  emails: ['p.shah@northwind.test'],
  currentOrganizationRaw: 'Northwind',
});
const dan = person('d', 'Daniel Okafor', { strength: 90 });
const hidden = person('h', 'Priya Shahani', { hiddenAt: '2026-12-01T00:00:00Z' });
const all = [handle, priya, dan, hidden];
const names = (ps: Person[]) => ps.map((p) => p.displayName);

const event = (id: string, attendeePersonIds: string[]) =>
  ({
    id,
    userId: U.id,
    externalEventId: id,
    title: 'Coffee chat',
    startAt: '2026-12-24T22:00:00Z',
    endAt: '2026-12-24T22:30:00Z',
    status: 'confirmed',
    attendees: [],
    attendeePersonIds,
    isCoffeeChat: true,
  }) as unknown as CalendarEvent;
const on = async (id: string) => (await db.events.get(id))?.attendeePersonIds;

beforeEach(async () => {
  Object.assign(server, { on: false, refuse: undefined, calls: [], pushes: 0 });
  await wipeDatabase();
  await db.people.bulkAdd(all);
  await db.events.bulkAdd([event('ev', [H]), event('nobody', [])]);
});

describe('suggestions', () => {
  it('finds by name, by company, by address and by a name typed as one word; never the handle or a hidden person', () => {
    for (const q of ['pri', 'northwind', 'p.shah@', 'priyash'])
      expect(names(matchesFor(all, q, H)), q).toEqual(['Priya Shah']);
    expect(matchesFor(all, 'zzz', H)).toEqual([]);
  });
  it('knows who a handle probably is before anything is typed', () => {
    expect(names(likelyFor(all, handle))).toEqual(['Priya Shah']);
    expect(names(likelyFor(all, person('x', 'pshah22')))).toEqual(['Priya Shah']);
    expect(likelyFor(all, person('x', 'someone'))).toEqual([]);
    expect(likelyFor(all, undefined)).toEqual([]);
  });
  it('is offered for nobody and for someone without a profile', () => {
    expect([undefined, handle, priya].map(canMatch)).toEqual([true, true, false]);
  });
});

describe('matching', () => {
  it('moves the call to the person picked, and Undo puts the handle back', async () => {
    const r = await matchCall(U, { eventId: 'ev', personId: H }, { person: priya });
    expect(r).toMatchObject({ ok: true, name: 'Priya Shah' });
    expect(await on('ev')).toEqual([P]);
    expect(await db.people.get(H)).toBeUndefined();
    expect((await db.people.get(P))?.emails).toContain('priyashah@mail.test');
    expect(server.calls).toEqual([]);
    expect(r.ok && (await r.undo())).toBe(true);
    expect(await on('ev')).toEqual([H]);
    expect((await db.people.get(H))?.displayName).toBe('priyashah');
  });
  it('a call with nobody on it gets the person, and gives them back', async () => {
    const r = await matchCall(U, { eventId: 'nobody' }, { person: priya });
    expect(await on('nobody')).toEqual([P]);
    expect(r.ok && (await r.undo())).toBe(true);
    expect(await on('nobody')).toEqual([]);
  });
  it('with an account the server folds them first, and Undo tells it too', async () => {
    server.on = true;
    const r = await matchCall(U, { eventId: 'ev', personId: H }, { person: priya });
    expect(server.pushes).toBe(1);
    expect(server.calls).toEqual([{ route: '/people/merge', body: { keep: P, merge: H } }]);
    expect(await on('ev')).toEqual([P]);
    expect(r.ok && (await r.undo())).toBe(true);
    expect(server.calls[1]).toEqual({ route: '/people/unmerge', body: { mergeId: '7' } });
    expect(await on('ev')).toEqual([H]);
  });
  it('changes nothing when the server cannot', async () => {
    server.on = true;
    server.refuse = { status: 409, message: 'One of them has an Instagram or X account attached.' };
    const r = await matchCall(U, { eventId: 'ev', personId: H }, { person: priya });
    expect(r).toEqual({ ok: false, message: server.refuse.message });
    expect(await on('ev')).toEqual([H]);
    expect(await db.people.count()).toBe(all.length);
  });
});
