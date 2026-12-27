/**
 * The worst of own-records-edges.test.ts with the real browser sync on both sides (the harness of
 * own-records-devices.test.ts): an answer that never arrived, and a removal another device had not heard of.
 */
import '../../../apps/web/src/test/setup.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../../apps/web/src/db/schema.ts';
import { adoptAccountUser } from '../../../apps/web/src/engine/accountMode.ts';
import {
  flushQueue,
  installOutboxHooks,
  pullNow,
  resetServerSyncForTests,
} from '../../../apps/web/src/engine/serverSync.ts';
import { setOrbitApiFetchForTests } from '../../../apps/web/src/integrations/orbitApi.ts';
import { leaveFakeApi, signInToFakeApi } from '../../../apps/web/src/test/account.ts';
import { createFakeOrbitApi } from '../../../apps/web/src/test/fakeOrbitApi.ts';
import type { User } from '../../../packages/core/src/types.ts';
import { newId } from '../../../packages/core/src/util/ids.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
const at = '2026-12-20T12:00:00.000Z';

// the Mac may be busy: a slow run is not a finding
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let t: TestDb;
let h: (r: Request) => Promise<Response>;
let offline = false;
/** the server does what it was sent, and its answer never arrives */
let lost = false;
beforeAll(async () => {
  t = await freshDb();
  h = makeApiHandler({
    env: {
      googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
      googleClientSecret: 'client-secret-placeholder',
      googleRedirectUri: `${BASE}/auth/google/callback`,
      sessionSecret: SECRET,
      appUrl: 'https://princecharming001.github.io/orbit',
    },
    db: t.db,
    fetch: async () => new Response('{}'),
    take: memoryTake(),
    pullLagMs: 0,
  });
  installOutboxHooks();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  offline = false;
  lost = false;
  await wipeDatabase();
});
afterEach(async () => {
  // a change still being noted is written before the next test puts this database away
  await flushQueue();
  await leaveFakeApi();
});

// ---- a student with two devices ----------------------------------------------------------------------------------------

type Kept = Map<string, { key: unknown; value: unknown }[]>;

async function putAway(): Promise<Kept> {
  await flushQueue();
  const kept: Kept = new Map();
  for (const table of db.tables) {
    const rows: { key: unknown; value: unknown }[] = [];
    await table.toCollection().each((value, c) => rows.push({ key: c.primaryKey, value }));
    kept.set(table.name, rows);
  }
  return kept;
}

/** Written past the hooks: this is the database as it was, not something the student did. */
async function takeOut(kept: Kept): Promise<void> {
  await wipeDatabase();
  for (const table of db.tables) {
    const rows = kept.get(table.name) ?? [];
    if (rows.length) await rawPut(table, rows);
  }
}

async function rawPut(table: (typeof db.tables)[number], rows: { key: unknown; value: unknown }[]) {
  await new Promise<void>((resolve, reject) => {
    const tx = (db.backendDB() as IDBDatabase).transaction(table.name, 'readwrite');
    const store = tx.objectStore(table.name);
    for (const r of rows)
      store.keyPath == null ? store.put(r.value, r.key as IDBValidKey) : store.put(r.value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Rows that were in this browser before Orbit sent them anywhere: nothing about them is queued. */
async function heldHere(table: string, ...rows: Record<string, unknown>[]) {
  await rawPut(
    db.table(table),
    rows.map((value) => ({ key: value.id, value })),
  );
}

async function signIn(userId: string): Promise<User> {
  const token = (await createSession(t.db, { secret: SECRET }, userId)).accessToken;
  const fake = createFakeOrbitApi();
  const { api, user } = await signInToFakeApi({ user: { ...fake.state.user, id: userId } });
  setOrbitApiFetchForTests(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = /\/sync\/(push|pull)$/.exec(url)?.[0];
    if (!route) return api.fetch(input, init);
    if (offline) throw new TypeError('fetch failed');
    const answer = await h(
      new Request(`${BASE}${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: init?.body as string,
      }),
    );
    if (lost) throw new TypeError('fetch failed');
    return answer;
  });
  return user;
}

async function twoDevices() {
  const userId = await makeUser(t.db);
  const [p] = await t.db.sql<{ id: string }>`
    insert into orbit.people (user_id, display_name, name_norm) values (${userId}::uuid, 'Dana Lee', 'dana lee')
    returning id::text as id`;
  const user = await signIn(userId);
  const start = await putAway();
  const devices: Record<'a' | 'b', Kept> = { a: start, b: start };
  let on: 'a' | 'b' | undefined;
  /** Do this on that device. */
  const use = async <T>(name: 'a' | 'b', fn: () => Promise<T>): Promise<T> => {
    if (on !== name) {
      if (on) devices[on] = await putAway();
      await takeOut(devices[name]);
      resetServerSyncForTests();
      on = name;
    }
    return fn();
  };
  /** That device pushes and pulls; twice, as a page left open does. */
  const sync = (name: 'a' | 'b') =>
    use(name, async () => {
      await flushQueue();
      for (let i = 0; i < 2; i++) expect(await pullNow(userId)).toMatchObject({ ok: true });
      expect(await db.outbox.toArray()).toEqual([]);
    });
  return { userId, user, person: p!.id, use, sync };
}

describe('an answer that never arrived', () => {
  it('a reminder ticked off on the second device is not opened again by the first one sending it twice', async () => {
    const s = await twoDevices();
    const ai = newId('ai');
    await s.use('a', async () => {
      await db.actionItems.add({ id: ai, userId: s.userId, text: 'Call', status: 'open', createdAt: at });
      await flushQueue();
      lost = true;
      await pullNow(s.userId);
      lost = false;
      expect(await db.outbox.count()).toBeGreaterThan(0);
    });
    await s.sync('b');
    await s.use('b', async () => {
      const [there] = await db.actionItems.toArray();
      expect(there).toMatchObject({ text: 'Call', status: 'open' });
      await db.actionItems.update(there!.id, { status: 'done' });
    });
    await s.sync('b');
    await s.sync('a');
    await s.sync('b');
    await s.use('b', async () => expect((await db.actionItems.toArray())[0]!.status).toBe('done'));
  });

  it('a reminder removed on the second device does not come back', async () => {
    const s = await twoDevices();
    await s.use('a', async () => {
      await db.actionItems.add({
        id: newId('ai'),
        userId: s.userId,
        text: 'Call',
        status: 'open',
        createdAt: at,
      });
      await flushQueue();
      lost = true;
      await pullNow(s.userId);
      lost = false;
    });
    await s.sync('b');
    await s.use('b', async () => db.actionItems.delete((await db.actionItems.toArray())[0]!.id));
    await s.sync('b');
    await s.sync('a');
    await s.sync('b');
    await s.use('b', async () => expect(await db.actionItems.count()).toBe(0));
  });
});

describe('what both browsers held from before', () => {
  it.each([
    [
      'actionItems',
      { text: 'Send the deck', status: 'open', sourceTable: 'notes', sourceId: 'n1', createdAt: at },
    ],
    ['targetCompanies', { nameRaw: 'Stripe', priority: 2, status: 'researching' }],
  ])(
    '%s: one removed on the first device does not come back when the second first opens',
    async (table, row) => {
      const s = await twoDevices();
      // each browser made its own, under its own id
      const id = newId('x');
      await s.use('a', () => heldHere(table, { id, userId: s.userId, ...row }));
      await s.use('b', () => heldHere(table, { id: newId('x'), userId: s.userId, ...row }));
      await s.sync('a');
      await s.use('a', () => db.table(table).delete(id));
      await s.sync('a');
      await s.sync('b');
      await s.sync('a');
      await s.use('a', async () => expect(await db.table(table).count()).toBe(0));
    },
  );
});
