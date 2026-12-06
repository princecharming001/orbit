/**
 * "Merged for you": one list from the two places a merge keeps its record (this browser, and Orbit's server with an
 * account), and one undo that takes it back wherever it was kept. The server here is a stand-in; what the real one
 * does is in supabase/tests/functions/unmerge-people.test.ts.
 */
import type { Person } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';

const server = vi.hoisted(() => ({
  on: false,
  merged: [] as { id: string; personId: string; mergedId: string; name: string; at: string; by: 'orbit' }[],
  unmerge: (_mergeId: string): { ok: boolean; status?: number; message?: string } => ({ ok: true }),
  calls: [] as string[],
  pulls: 0,
}));
vi.mock('../integrations/orbitApi', async (real) => ({
  ...(await real<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => server.on,
  callApi: async (route: string, body: { mergeId?: string }) => {
    server.calls.push(route);
    if (route === '/people/merged') return { ok: true, value: { merged: server.merged } };
    if (route === '/people/unmerge') {
      const r = server.unmerge(body.mergeId ?? '');
      return r.ok
        ? { ok: true, value: { undone: true, personId: 'x', restoredId: 'y' } }
        : { ok: false, reason: 'error', status: r.status, message: r.message ?? 'no' };
    }
    return { ok: false, reason: 'error', status: 404, message: 'no such route' };
  },
}));
vi.mock('./serverSync', () => ({
  pullNow: async () => {
    server.pulls++;
    return { ok: true, changed: 0, pages: 0, tables: [] };
  },
}));

import { mergedAgo, mergedForYou, undoMerged } from './merged';
import { dropOldMergeRecords } from './mergeUndo';
import { mergePeople } from './people';

const U = 'u1';
const NOW = new Date('2026-12-06T15:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

const person = (id: string, name: string, over: Partial<Person> = {}): Person => {
  const [firstName = '', ...rest] = name.split(' ');
  return {
    id,
    userId: U,
    displayName: name,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-11-10T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    ...over,
  };
};

beforeEach(async () => {
  await wipeDatabase();
  server.on = false;
  server.merged = [];
  server.unmerge = () => ({ ok: true });
  server.calls = [];
  server.pulls = 0;
  await db.people.bulkPut([
    person('p_avni', 'Avni Gupta', {
      primaryEmail: 'guptavni245@gmail.com',
      emails: ['guptavni245@gmail.com'],
    }),
    person('p_avni2', 'Avni Gupta', { linkedinSlug: 'avni-gupta-9a1b2c' }),
    person('p_dan', 'Dan Lee', { primaryEmail: 'dan@northwind.com', emails: ['dan@northwind.com'] }),
    person('p_dan2', 'Daniel Lee', { linkedinSlug: 'daniel-lee-77' }),
  ]);
});

describe('the list', () => {
  it('without an account: only what this browser merged, and the server is never asked', async () => {
    await mergePeople(U, 'p_avni', 'p_avni2', { by: 'system', now: ago(2) });
    await mergePeople(U, 'p_dan', 'p_dan2', { now: ago(1) });
    const list = await mergedForYou(U, { now: NOW });
    expect(list.map((m) => [m.name, m.by, !!m.localId, !!m.serverId])).toEqual([
      ['Dan Lee', 'student', true, false],
      ['Avni Gupta', 'orbit', true, false],
    ]);
    expect(server.calls).toEqual([]);
  });

  it("with an account: the server's merges join it, newest first, and one pair merged in both places is one row", async () => {
    server.on = true;
    await mergePeople(U, 'p_avni', 'p_avni2', { by: 'system', now: ago(2) });
    server.merged = [
      {
        id: '41',
        personId: 'p_dan',
        mergedId: 'p_dan2',
        name: 'Dan Lee',
        at: ago(1).toISOString(),
        by: 'orbit',
      },
      {
        id: '40',
        personId: 'p_avni',
        mergedId: 'p_avni2',
        name: 'Avni G',
        at: ago(3).toISOString(),
        by: 'orbit',
      },
      // past the 30 days: never listed, whatever the server sends
      {
        id: '12',
        personId: 'p_old',
        mergedId: 'p_old2',
        name: 'Old One',
        at: ago(31).toISOString(),
        by: 'orbit',
      },
    ];
    const list = await mergedForYou(U, { now: NOW });
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ name: 'Dan Lee', by: 'orbit', serverId: '41' });
    expect(list[0]?.localId).toBeUndefined();
    // the name as this browser has it, and both records
    expect(list[1]).toMatchObject({ name: 'Avni Gupta', serverId: '40' });
    expect(list[1]?.localId).toBeTruthy();
  });

  it('a server that cannot be reached (or is older than this route) leaves the browser list as it is', async () => {
    server.on = true;
    await mergePeople(U, 'p_avni', 'p_avni2', { by: 'system', now: ago(2) });
    server.merged = undefined as never;
    expect((await mergedForYou(U, { now: NOW })).map((m) => m.name)).toEqual(['Avni Gupta']);
  });
});

describe('undo', () => {
  it('in this browser: both people are back and the pair is marked different people', async () => {
    await mergePeople(U, 'p_avni', 'p_avni2', { by: 'system', now: ago(2) });
    expect(await db.people.get('p_avni2')).toBeUndefined();
    const [m] = await mergedForYou(U, { now: NOW });
    expect(await undoMerged(U, m!, { now: NOW })).toEqual({ status: 'undone' });
    expect((await db.people.get('p_avni2'))?.linkedinSlug).toBe('avni-gupta-9a1b2c');
    expect((await db.merges.toArray()).map((x) => [x.personAId, x.personBId, x.status])).toEqual([
      ['p_avni', 'p_avni2', 'rejected'],
    ]);
    expect(await mergedForYou(U, { now: NOW })).toEqual([]);
    expect(server.calls).toEqual([]);
    // a second try has nothing left to undo
    expect(await undoMerged(U, m!, { now: NOW })).toEqual({ status: 'gone' });
  });

  it('on the server: asked there, then pulled a moment later so the person split off comes down', async () => {
    server.on = true;
    const asked: string[] = [];
    server.unmerge = (id) => {
      asked.push(id);
      return { ok: true };
    };
    expect(await undoMerged(U, { serverId: '41' }, { now: NOW, pullAfterMs: 5 })).toEqual({
      status: 'undone',
    });
    expect(asked).toEqual(['41']);
    expect(server.pulls).toBe(0);
    await new Promise((r) => setTimeout(r, 30));
    expect(server.pulls).toBe(1);
  });

  it('merged in both places: both are undone', async () => {
    server.on = true;
    await mergePeople(U, 'p_avni', 'p_avni2', { by: 'system', now: ago(2) });
    server.merged = [
      {
        id: '40',
        personId: 'p_avni',
        mergedId: 'p_avni2',
        name: 'Avni Gupta',
        at: ago(2).toISOString(),
        by: 'orbit',
      },
    ];
    const [m] = await mergedForYou(U, { now: NOW });
    expect(await undoMerged(U, m!, { now: NOW, pullAfterMs: 5 })).toEqual({ status: 'undone' });
    expect(server.calls).toContain('/people/unmerge');
    expect(await db.people.get('p_avni2')).toBeDefined();
  });

  it('the server cannot be reached: nothing changes here either, and the words are passed on', async () => {
    server.on = true;
    await mergePeople(U, 'p_avni', 'p_avni2', { by: 'system', now: ago(2) });
    server.merged = [
      {
        id: '40',
        personId: 'p_avni',
        mergedId: 'p_avni2',
        name: 'Avni Gupta',
        at: ago(2).toISOString(),
        by: 'orbit',
      },
    ];
    server.unmerge = () => ({ ok: false, status: 503, message: 'Orbit could not be reached. Try again.' });
    const [m] = await mergedForYou(U, { now: NOW });
    expect(await undoMerged(U, m!, { now: NOW })).toEqual({
      status: 'failed',
      message: 'Orbit could not be reached. Try again.',
    });
    expect(await db.people.get('p_avni2')).toBeUndefined();
    expect(await mergedForYou(U, { now: NOW })).toHaveLength(1);
  });

  it('the server says it can no longer be undone: gone, not a failure', async () => {
    server.on = true;
    server.unmerge = () => ({ ok: false, status: 409, message: 'This merge can no longer be undone.' });
    expect(await undoMerged(U, { serverId: '40' }, { now: NOW })).toEqual({ status: 'gone' });
    expect(server.pulls).toBe(0);
  });
});

describe('what is kept to undo a merge', () => {
  it('goes after 30 days, and the merge leaves the list', async () => {
    await mergePeople(U, 'p_avni', 'p_avni2', { by: 'system', now: ago(31) });
    await mergePeople(U, 'p_dan', 'p_dan2', { by: 'system', now: ago(29) });
    const kept = () => db.kv.where('key').startsWith('merge.undo:').count();
    expect(await kept()).toBe(2);
    expect(await dropOldMergeRecords(NOW)).toBe(1);
    expect(await kept()).toBe(1);
    expect((await mergedForYou(U, { now: NOW })).map((m) => m.name)).toEqual(['Dan Lee']);
    // the audit rows stay: what Orbit did is still on record
    expect((await db.audit.toArray()).filter((a) => a.action === 'people.merge')).toHaveLength(2);
  });
});

describe('when a merge happened, in words', () => {
  it('says today, yesterday, days, then weeks', () => {
    expect(mergedAgo(ago(0.2).toISOString(), NOW)).toBe('today');
    expect(mergedAgo(ago(1.5).toISOString(), NOW)).toBe('yesterday');
    expect(mergedAgo(ago(2.1).toISOString(), NOW)).toBe('2 days ago');
    expect(mergedAgo(ago(6.9).toISOString(), NOW)).toBe('6 days ago');
    expect(mergedAgo(ago(8).toISOString(), NOW)).toBe('last week');
    expect(mergedAgo(ago(29).toISOString(), NOW)).toBe('4 weeks ago');
    // a clock a little ahead of the record never says anything odd
    expect(mergedAgo(ago(-1).toISOString(), NOW)).toBe('today');
  });
});
