/**
 * The suggestion strip's dismissals for a signed-in student (20261224_orbit_action_dismissals, orbit-api PUSH and
 * PULL action_dismissals): the X on a tile goes up through /sync/push, comes down on the student's other devices
 * through /sync/pull, Undo (deletedAt) comes down as a deletion, the same action can be put away again, and nobody
 * else's people or rows are reachable. Nothing here sends anything.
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
  const [p] = await t.db.sql<{ id: string }>`
    insert into orbit.people (user_id, display_name, name_norm, sources)
    values (${userId}::uuid, 'Isa Jailani', 'isa jailani', '{manual}') returning id`;
  return { userId, token, isa: p!.id };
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

const dismissal = (id: string, personId: string | null, over: Record<string, unknown> = {}) => ({
  table: 'action_dismissals',
  op: 'upsert',
  id,
  row: {
    actionKey: `first:${personId ?? 'nobody'}`,
    kind: 'email',
    personId,
    dismissedAt: '2026-12-01T12:00:00.000Z',
    ...over,
  },
});

describe('action dismissals', () => {
  it('goes up with /sync/push, comes down with /sync/pull, and Undo comes down as a deletion', async () => {
    const h = handler();
    const s = await student();
    const id = crypto.randomUUID();
    const up = await call<PushResult>(h, '/sync/push', s.token, { changes: [dismissal(id, s.isa)] });
    expect(up.status).toBe(200);
    expect(up.body.results[0]).toMatchObject({
      ok: true,
      row: { id, actionKey: `first:${s.isa}`, kind: 'email', personId: s.isa },
    });

    // another device of the student's pulls it
    const first = await call<PullResult>(h, '/sync/pull', s.token, { tables: ['action_dismissals'] });
    expect(first.status).toBe(200);
    expect(first.body.changes.action_dismissals).toEqual([
      expect.objectContaining({ id, actionKey: `first:${s.isa}`, kind: 'email', personId: s.isa }),
    ]);
    expect(first.body.changes.action_dismissals![0]).not.toHaveProperty('deletedAt');

    // Undo: the row is kept, marked, and pulled as gone
    const undo = await call<PushResult>(h, '/sync/push', s.token, {
      changes: [
        { table: 'action_dismissals', op: 'upsert', id, row: { deletedAt: '2026-12-01T12:00:05.000Z' } },
      ],
    });
    expect(undo.body.results[0]!.ok).toBe(true);
    const next = await call<PullResult>(h, '/sync/pull', s.token, {
      tables: ['action_dismissals'],
      cursor: first.body.cursor,
    });
    expect(next.body.deleted.action_dismissals).toEqual([id]);
    expect(next.body.changes.action_dismissals ?? []).toEqual([]);

    // the same action can be put away again, under a new row
    const again = crypto.randomUUID();
    const re = await call<PushResult>(h, '/sync/push', s.token, { changes: [dismissal(again, s.isa)] });
    expect(re.body.results[0]!.ok).toBe(true);
    const rows = await t.db.sql<{ id: string; live: boolean }>`
      select id, deleted_at is null as live from orbit.action_dismissals
       where user_id = ${s.userId}::uuid order by created_at`;
    expect(rows.map((r) => r.live)).toEqual([false, true]);
  });

  it('refuses unknown kinds and missing keys, and never reaches another student', async () => {
    const h = handler();
    const me = await student();
    const other = await student();
    const bad = await call<PushResult>(h, '/sync/push', me.token, {
      changes: [
        dismissal(crypto.randomUUID(), me.isa, { kind: 'send_now' }),
        { table: 'action_dismissals', op: 'upsert', id: crypto.randomUUID(), row: { kind: 'email' } },
      ],
    });
    expect(bad.body.results.map((r) => r.error?.code)).toEqual(['invalid', 'invalid']);

    // someone else's person is left off the row, not attached to it
    const theirs = await call<PushResult>(h, '/sync/push', me.token, {
      changes: [dismissal(crypto.randomUUID(), other.isa)],
    });
    expect(theirs.body.results[0]).toMatchObject({ ok: true, dropped: ['personId'] });
    expect(theirs.body.results[0]!.row!.personId ?? null).toBeNull();

    // another student's dismissal is neither changed nor pulled
    const id = crypto.randomUUID();
    await call<PushResult>(h, '/sync/push', other.token, { changes: [dismissal(id, other.isa)] });
    const steal = await call<PushResult>(h, '/sync/push', me.token, {
      changes: [
        { table: 'action_dismissals', op: 'upsert', id, row: { deletedAt: '2026-12-01T13:00:00.000Z' } },
      ],
    });
    expect(steal.body.results[0]).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const mine = await call<PullResult>(h, '/sync/pull', me.token, { tables: ['action_dismissals'] });
    expect((mine.body.changes.action_dismissals ?? []).map((r) => r.id)).not.toContain(id);
    const [kept] = await t.db.sql<{ deleted_at: Date | null }>`
      select deleted_at from orbit.action_dismissals where id = ${id}::uuid`;
    expect(kept!.deleted_at).toBeNull();
  });

  it('moves the student’s changed mark, and goes with the person', async () => {
    const h = handler();
    const s = await student();
    const before = await t.db.sql<{ changed_at: string }>`
      select changed_at::text from orbit.user_marks where user_id = ${s.userId}::uuid`;
    const id = crypto.randomUUID();
    await call<PushResult>(h, '/sync/push', s.token, { changes: [dismissal(id, s.isa)] });
    const after = await t.db.sql<{ changed_at: string }>`
      select changed_at::text from orbit.user_marks where user_id = ${s.userId}::uuid`;
    expect(after[0]!.changed_at).not.toBe(before[0]?.changed_at);
    await t.db.sql`delete from orbit.people where id = ${s.isa}::uuid`;
    expect(await t.db.sql`select 1 from orbit.action_dismissals where id = ${id}::uuid`).toHaveLength(0);
  });
});
