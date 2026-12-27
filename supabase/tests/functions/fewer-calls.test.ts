/**
 * Plan 56: one request answers what the app asks as it opens (POST /open), what changed comes with the status that says
 * so, and opening Orbit counts as being seen.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession, refreshSession } from '../../functions/_shared/session.ts';
import { makeApiHandler, OPEN_READS } from '../../functions/orbit-api/api.ts';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

const SECRET = 'fewer-calls-secret-placeholder-0123456789';
let t: TestDb;
beforeAll(async () => {
  t = await freshDb(undefined, { members: false });
});
afterAll(async () => {
  await t.pg.close();
});

const api = () =>
  makeApiHandler({
    env: { sessionSecret: SECRET, liveUrl: 'https://ref.supabase.co', liveKey: 'public-key' },
    db: t.db,
    take: memoryTake(),
    pullLagMs: 0,
  });
type Answers = Record<string, { status: number; body: Record<string, unknown> }>;
const call = async (token: string | undefined, path: string, body: unknown = {}, method = 'POST') => {
  const res = await api()(
    new Request(`https://ref.supabase.co/functions/v1/orbit-api${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const student = async (member = true) => {
  const userId = await makeUser(t.db);
  if (member)
    await t.db.sql`insert into orbit.memberships (user_id, status) values (${userId}::uuid, 'paid')`;
  const s = await createSession(t.db, { secret: SECRET }, userId);
  return { userId, token: s.accessToken, refreshToken: s.refreshToken };
};
const all = Object.fromEntries(OPEN_READS.map((r) => [r, {}]));
const addPerson = (userId: string, name: string) =>
  t.db.sql`insert into orbit.people (user_id, display_name, name_norm)
           values (${userId}::uuid, ${name}, ${name.toLowerCase()})`;

describe('POST /open', () => {
  it('gives each read the answer it gives by itself', async () => {
    const { token } = await student();
    const { status, body } = await call(token, '/open', { asks: all });
    expect(status).toBe(200);
    const answers = body.answers as Answers;
    expect(Object.keys(answers).sort()).toEqual([...OPEN_READS].sort());
    for (const r of OPEN_READS) {
      const own = await call(token, r, {}, r === '/auth/me' ? 'GET' : 'POST').then((o) =>
        o.status === 405 ? call(token, r, {}, 'GET') : o,
      );
      expect([r, answers[r]!.status, answers[r]!.body]).toEqual([r, own.status, own.body]);
    }
  });

  it('a paid read stays closed to someone without a membership, and the free ones answer', async () => {
    const { token } = await student(false);
    const { body } = await call(token, '/open', { asks: all });
    const answers = body.answers as Answers;
    expect(answers['/auth/me']!.status).toBe(200);
    expect(answers['/sync/status']!.status).toBe(200);
    for (const r of OPEN_READS) {
      const own = await call(token, r, {}, r === '/auth/me' ? 'GET' : 'POST').then((o) =>
        o.status === 405 ? call(token, r, {}, 'GET') : o,
      );
      expect([r, answers[r]!.status]).toEqual([r, own.status]);
    }
    expect(answers['/notify/status']!.status).toBe(402);
  });

  it('answers only the plain reads, for someone signed in', async () => {
    const { token } = await student();
    const { body } = await call(token, '/open', {
      asks: { '/auth/me': {}, '/account/delete': {}, '/sync/push': { changes: [] }, constructor: {} },
    });
    expect(Object.keys(body.answers as Answers)).toEqual(['/auth/me']);
    expect((await call(undefined, '/open', { asks: all })).status).toBe(401);
    expect((await call(token, '/open', {})).status).toBe(400);
  });
});

describe('what changed, with the status', () => {
  it('comes along when the mark moved, is the page a pull gives, and is left out when nothing did', async () => {
    const { userId, token } = await student();
    await addPerson(userId, 'Ada Example');
    const first = await call(token, '/sync/pull', { limit: 500 });
    const cursor = first.body.cursor as string;
    const mark = ((await call(token, '/sync/status')).body.marks as { changed: string }).changed;
    // nothing since: no page
    const same = await call(token, '/sync/status', {
      pull: { cursor, limit: 500, key: `m:${mark}`, tag: '1' },
    });
    expect(same.body.pull).toBeUndefined();
    // the first pull has no cursor: the status never waits for it
    expect((await call(token, '/sync/status', { pull: { limit: 500, tag: '1' } })).body.pull).toBeUndefined();
    await addPerson(userId, 'Bea Example');
    const moved = await call(token, '/sync/status', {
      pull: { cursor, limit: 500, key: `m:${mark}`, tag: '2' },
    });
    const page = moved.body.pull as { tag: string; changes: { people: { displayName: string }[] } };
    expect(page.tag).toBe('2');
    expect(page.changes.people.map((p) => p.displayName)).toContain('Bea Example');
    const own = await call(token, '/sync/pull', { cursor, limit: 500 });
    expect(page.changes).toEqual(own.body.changes);
  });

  it('a cursor nobody can read leaves the page out and the status whole', async () => {
    const { userId, token } = await student();
    await addPerson(userId, 'Cam Example');
    const r = await call(token, '/sync/status', { pull: { cursor: '%%%', limit: 'x', tag: '1' } });
    expect(r.status).toBe(200);
    expect(r.body.marks).toBeTruthy();
  });
});

describe('opening Orbit is being seen', () => {
  const seen = async (id: string) =>
    (await t.db.sql<{ at: Date }>`select last_seen_at as at from orbit.users where id = ${id}::uuid`)[0]!.at;
  it('a refresh says the student was here, at most every ten minutes, and a refused one does not', async () => {
    const { userId, refreshToken } = await student();
    await t.db
      .sql`update orbit.users set last_seen_at = now() - interval '32 days' where id = ${userId}::uuid`;
    const old = new Date(await seen(userId)).getTime();
    expect(await refreshSession(t.db, { secret: SECRET }, 'not-a-token')).toBeNull();
    expect(new Date(await seen(userId)).getTime()).toBe(old);
    const a = await refreshSession(t.db, { secret: SECRET }, refreshToken);
    const now = new Date(await seen(userId)).getTime();
    expect(Date.now() - now).toBeLessThan(60_000);
    await refreshSession(t.db, { secret: SECRET }, a!.refreshToken);
    expect(new Date(await seen(userId)).getTime()).toBe(now);
  });
});
