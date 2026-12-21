/**
 * The Profile page's marks for a signed-in student (20270109_orbit_profile_marks, orbit-api PUSH and PULL
 * profile_marks): a medal first seen earned, a pin and a self-reported moment go up through /sync/push and come down on
 * the student's other devices through /sync/pull; taking one back (deletedAt) comes down as a deletion; a bad kind or
 * rank is refused; nobody else's marks are reachable. Nothing here sends anything.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const APP = 'https://princecharming001.github.io/orbit';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const handler = () =>
  makeApiHandler({
    env: {
      googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
      googleClientSecret: 'client-secret-placeholder',
      googleRedirectUri: `${BASE}/auth/google/callback`,
      sessionSecret: SECRET,
      appUrl: APP,
    },
    db: t.db,
    fetch: async () => new Response('{}'),
    take: memoryTake(),
    pullLagMs: 0,
  });

async function student() {
  const userId = await makeUser(t.db);
  const token = (await createSession(t.db, { secret: SECRET }, userId)).accessToken;
  return { userId, token };
}

const call = async <T>(h: (r: Request) => Promise<Response>, path: string, token: string, body: unknown) => {
  const r = await h(
    new Request(`${BASE}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: r.status, body: (await r.json()) as T };
};

type PushResult = {
  results: { ok: boolean; row?: Record<string, unknown>; error?: { code: string }; dropped?: string[] }[];
};
type PullResult = {
  changes: Record<string, Record<string, unknown>[]>;
  deleted: Record<string, string[]>;
  cursor: string;
};

const mark = (id: string, over: Record<string, unknown> = {}) => ({
  table: 'profile_marks',
  op: 'upsert',
  id,
  row: { markKey: 'heard_back', kind: 'earned', tier: 1, at: '2026-12-01T12:00:00.000Z', ...over },
});

describe('profile marks', () => {
  it('go up, come down, and a mark taken back comes down as a deletion', async () => {
    const h = handler();
    const s = await student();
    const earned = crypto.randomUUID();
    const pin = crypto.randomUUID();
    const moment = crypto.randomUUID();
    const up = await call<PushResult>(h, '/sync/push', s.token, {
      changes: [
        mark(earned),
        mark(pin, { kind: 'pinned', rank: 1, tier: null }),
        mark(moment, { markKey: 'got_referral', kind: 'moment', tier: null, at: '2026-11-20T00:00:00.000Z' }),
      ],
    });
    expect(up.status).toBe(200);
    expect(up.body.results.every((r) => r.ok)).toBe(true);
    const first = await call<PullResult>(h, '/sync/pull', s.token, { tables: ['profile_marks'] });
    const rows = first.body.changes.profile_marks ?? [];
    expect(rows.map((r) => r.id).sort()).toEqual([earned, pin, moment].sort());
    expect(rows.find((r) => r.id === pin)).toMatchObject({ markKey: 'heard_back', kind: 'pinned', rank: 1 });
    expect(rows.find((r) => r.id === moment)).toMatchObject({ kind: 'moment', markKey: 'got_referral' });
    expect(rows[0]).not.toHaveProperty('deletedAt');

    await call<PushResult>(h, '/sync/push', s.token, {
      changes: [mark(pin, { kind: 'pinned', rank: 1, tier: null, deletedAt: '2026-12-02T00:00:00.000Z' })],
    });
    const next = await call<PullResult>(h, '/sync/pull', s.token, {
      tables: ['profile_marks'],
      cursor: first.body.cursor,
    });
    expect(next.body.deleted.profile_marks).toEqual([pin]);
    // pinned again after it was taken back: a new live row is allowed
    const again = await call<PushResult>(h, '/sync/push', s.token, {
      changes: [mark(crypto.randomUUID(), { kind: 'pinned', rank: 2, tier: null })],
    });
    expect(again.body.results[0]?.ok).toBe(true);
  });

  it('a second browser recording the same medal replaces the first mark instead of failing', async () => {
    const h = handler();
    const s = await student();
    const one = crypto.randomUUID();
    const two = crypto.randomUUID();
    await call<PushResult>(h, '/sync/push', s.token, { changes: [mark(one)] });
    const first = await call<PullResult>(h, '/sync/pull', s.token, { tables: ['profile_marks'] });
    const up = await call<PushResult>(h, '/sync/push', s.token, { changes: [mark(two, { tier: 2 })] });
    expect(up.body.results[0]?.ok).toBe(true);
    const next = await call<PullResult>(h, '/sync/pull', s.token, {
      tables: ['profile_marks'],
      cursor: first.body.cursor,
    });
    expect(next.body.deleted.profile_marks).toEqual([one]);
    expect((next.body.changes.profile_marks ?? []).map((r) => [r.id, r.tier])).toEqual([[two, 2]]);
    // one that arrives already taken back leaves the live one alone
    await call<PushResult>(h, '/sync/push', s.token, {
      changes: [mark(crypto.randomUUID(), { deletedAt: '2026-12-02T00:00:00.000Z' })],
    });
    const live = await t.db.sql<{ id: string }>`
      select id from orbit.profile_marks where user_id = ${s.userId}::uuid and deleted_at is null`;
    expect(live.map((r) => r.id)).toEqual([two]);
  });

  it('refuses a kind or rank it does not know', async () => {
    const h = handler();
    const s = await student();
    const bad = await call<PushResult>(h, '/sync/push', s.token, {
      changes: [
        mark(crypto.randomUUID(), { kind: 'bought' }),
        mark(crypto.randomUUID(), { kind: 'pinned', rank: 9 }),
      ],
    });
    expect(bad.body.results.map((r) => r.ok)).toEqual([false, false]);
  });

  it("keeps one student's marks from another", async () => {
    const h = handler();
    const me = await student();
    const them = await student();
    const id = crypto.randomUUID();
    await call<PushResult>(h, '/sync/push', them.token, { changes: [mark(id)] });
    // another student writing under the same id does not touch theirs
    const steal = await call<PushResult>(h, '/sync/push', me.token, {
      changes: [mark(id, { deletedAt: '2026-12-03T00:00:00.000Z' })],
    });
    expect(steal.body.results[0]?.ok).toBe(false);
    const mine = await call<PullResult>(h, '/sync/pull', me.token, { tables: ['profile_marks'] });
    expect((mine.body.changes.profile_marks ?? []).map((r) => r.id)).not.toContain(id);
    const [row] = await t.db.sql<{ deleted_at: string | null }>`
      select deleted_at from orbit.profile_marks where id = ${id}::uuid`;
    expect(row?.deleted_at).toBeNull();
  });
});
