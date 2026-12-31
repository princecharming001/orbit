/** The profile counts an Orbit account from the server's whole record, never from the browser's part of it. */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ on: true, calls: 0, answer: undefined as unknown }));
vi.mock('../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => server.on,
  callApi: async () => {
    server.calls++;
    return server.answer ? { ok: true, value: server.answer } : { ok: false, reason: 'error' };
  },
}));

import { db } from '../db/schema';
import {
  keptProfile,
  liveMarks,
  loadProfile,
  markAllSeen,
  ProfileHistoryError,
  recordEarned,
} from './profile';

const NOW = new Date('2026-12-16T15:00:00Z');
const DAY = 86_400_000;
const iso = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();
const sec = (d: number) => Math.floor((NOW.getTime() - d * DAY) / 1000);
const row = { userId: 'u', createdAt: iso(1), updatedAt: iso(1) };

const person = (id: string, displayName: string) =>
  db.people.put({
    ...row,
    id,
    displayName,
    nameNormalized: displayName.toLowerCase(),
    isHuman: true,
  } as never);
const touch = (id: string, personId: string, kind: string, d: number, refTable = 'messages') =>
  db.touchpoints.put({ ...row, id, personId, kind, occurredAt: iso(d), refTable, refId: id } as never);

beforeEach(async () => {
  for (const t of db.tables) await t.clear();
  server.on = true;
  server.calls = 0;
  server.answer = undefined;
  await db.kv.bulkPut([
    { key: 'serverSync.cursor', value: 'c1' },
    { key: 'serverSync.cursorUser', value: 'u' },
  ]);
  await db.users.put({ id: 'u', fullName: 'Ann Lee', createdAt: iso(200) } as never);
  await person('a', 'Avery Fox');
  await person('me2', 'Ann Lee');
});

describe('loadProfile for an Orbit account', () => {
  it('counts from the server record: a running conversation is not a new first message, their own mailbox is nobody', async () => {
    // all this browser holds of a year-long conversation is its last message
    await touch('t1', 'a', 'linkedin_out', 10);
    await touch('t2', 'me2', 'email_out', 9);
    server.answer = {
      self: ['me2'],
      people: [['a', sec(400)]],
      touches: [
        [0, 3, sec(10)],
        [0, 2, sec(200)],
        [0, 3, sec(400)],
      ],
    };
    const v = await loadProfile('u', NOW);
    expect(v.stats.funnel.reachedOut).toBe(0);
    expect(v.stats.headline.people).toBe(1);
    expect(v.stats.records.longestRelationship).toMatchObject({ personId: 'a', days: 390 });
    // asked once: the copy is used again for ten minutes
    await loadProfile('u', NOW);
    expect(server.calls).toBe(1);
  });

  it('lays the year out from what the student did, with a call only this browser knows of', async () => {
    await touch('t1', 'a', 'meeting', 4);
    server.answer = {
      self: [],
      people: [['a', sec(400)]],
      touches: [[0, 3, sec(10)]],
      // a mail in a thread that is not networking counts here, though it is no part of a relationship's story
      activity: [
        [0, sec(10)],
        [0, sec(12)],
        [1, sec(20)],
      ],
    };
    const { stats } = await loadProfile('u', NOW);
    expect(stats.heatmap.filter((d) => d.count).map((d) => [d.messages, d.meetings])).toEqual([
      [0, 1],
      [1, 0],
      [1, 0],
      [0, 1],
    ]);
    expect(stats.headline.meetings).toBe(2);
  });

  it('shows the last record at once while a new one is fetched, and nothing early when there is none', async () => {
    expect(await keptProfile('u', NOW)).toBeUndefined();
    const history = { self: [], people: [['a', sec(400)]], touches: [[0, 3, sec(10)]] };
    await db.kv.put({ key: 'profile-history:u', value: { at: Date.now() - 86_400_000, history } });
    // a day old: shown without asking the server
    expect((await keptProfile('u', NOW))?.stats.headline.people).toBe(1);
    expect(server.calls).toBe(0);
    // new enough: the page itself uses it, so there is nothing to show before
    await db.kv.put({ key: 'profile-history:u', value: { at: Date.now(), history } });
    expect(await keptProfile('u', NOW)).toBeUndefined();
  });

  it('says it could not load instead of counting from a part', async () => {
    await touch('t1', 'a', 'linkedin_out', 10);
    await expect(loadProfile('u', NOW)).rejects.toBeInstanceOf(ProfileHistoryError);
  });

  it('a browser-only student is counted from this browser, and no server is asked', async () => {
    server.on = false;
    await touch('t1', 'a', 'linkedin_out', 10);
    expect((await loadProfile('u', NOW)).stats.funnel.reachedOut).toBe(1);
    expect(server.calls).toBe(0);
  });

  it('takes back a medal recorded from the partial count, with its pin, and keeps the student’s own moment', async () => {
    const mark = (id: string, markKey: string, kind: string) =>
      db.profileMarks.put({ ...row, id, markKey, kind, tier: 1, at: iso(3) } as never);
    await mark('m1', 'the_bump', 'earned');
    await mark('m2', 'the_bump', 'pinned');
    await mark('m3', 'signed_offer', 'moment');
    await mark('m4', 'know_thyself', 'earned');
    server.answer = { self: [], people: [['a', sec(20)]], touches: [[0, 3, sec(20)]] };
    const v = await loadProfile('u', NOW);
    await recordEarned('u', v.medals);
    const left = (await liveMarks('u')).map((m) => `${m.markKey}:${m.kind}`).sort();
    expect(left).toContain('signed_offer:moment');
    // a medal for setting up an account: those are gone
    expect(left).not.toContain('know_thyself:earned');
    expect(left.some((x) => x.startsWith('the_bump'))).toBe(false);
  });

  it('a new browser records no medal before the account’s own marks have come down', async () => {
    server.answer = { self: [], people: [], touches: [] };
    await db.kv.delete('serverSync.cursor');
    const v = await loadProfile('u', NOW);
    // signed in with Google: Gmail is connected although this browser keeps no row for it
    expect(v.input.gmailConnected).toBe(true);
    const earned = v.medals.map((m) => ({ ...m, earned: m.id === 'first_contact' || m.earned }));
    expect(await recordEarned('u', earned)).toEqual([]);
    await markAllSeen('u');
    expect(await liveMarks('u')).toEqual([]);
    await db.kv.put({ key: 'serverSync.cursor', value: 'c1' });
    expect((await recordEarned('u', earned)).map((m) => m.id)).toContain('first_contact');
  });

  it('a new browser still filling up takes nothing back', async () => {
    await db.people.clear();
    await db.profileMarks.put({
      ...row,
      id: 'm1',
      markKey: 'the_bump',
      kind: 'earned',
      tier: 1,
      at: iso(3),
    } as never);
    server.answer = { self: [], people: [['a', sec(20)]], touches: [[0, 3, sec(20)]] };
    await recordEarned('u', (await loadProfile('u', NOW)).medals);
    expect((await liveMarks('u')).map((m) => m.id)).toContain('m1');
  });
});
