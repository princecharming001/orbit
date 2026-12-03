import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { api, fakeNet } from '../helpers/agents.ts';
import { countingDb, POOL_5X5000, type Pool, seedPool } from '../helpers/friendPool.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

/**
 * The pooled network at size: one student with five friends, about 5,000 people each. What each Friends read costs
 * in statements and in rows brought out of the database, so a read that goes back to loading every friend's whole
 * projection fails here. Before these reads were narrowed in the database (this same pool, PGlite):
 *
 *   /friends             35 statements, 25,026 rows    (now about 10 and 40)
 *   /friends/preview      3 statements,  5,005 rows, a 1.1 MB answer   (now a page, or the count alone)
 *   /friends/shares       4 statements,  5,005 rows for a page of 50
 *   /paths/find, person  25 statements, 30,512 rows    (every friend's projection, every person and identity)
 *   /paths/find, company 23 statements, 35,528 rows    (the same, beside the student's own graph)
 */

let t: TestDb;
let pool: Pool;
let counted: ReturnType<typeof countingDb>;
let call: ReturnType<typeof api>;

beforeAll(async () => {
  t = await freshDb();
  pool = await seedPool(t, POOL_5X5000);
  counted = countingDb(t.db);
  call = api({ ...t, db: counted.db }, fakeNet(), { env: {} });
}, 240_000);
afterAll(async () => {
  await t.pg.close();
});

async function measured<T>(label: string, fn: () => Promise<T>) {
  counted.reset();
  const t0 = performance.now();
  const value = await fn();
  const ms = Math.round(performance.now() - t0);
  const out = { value, ms, queries: counted.stats.queries, rows: counted.stats.rows };
  console.log(`[friends-pool] ${label}: ${ms} ms, ${out.queries} statements, ${out.rows} rows`);
  return out;
}

describe('a pool of five friends with about 5,000 people each', () => {
  it('builds each projection', async () => {
    for (const f of pool.friends) {
      const r = await measured('refresh one projection', () =>
        refreshFriendShares(counted.db, f.userId, new Date()),
      );
      expect(r.value).toBeGreaterThan(4000);
    }
    await refreshFriendShares(t.db, pool.viewer.userId, new Date());
  }, 240_000);

  it('GET /friends', async () => {
    const r = await measured('/friends', () =>
      call<{ friends: { shares: number }[] }>('/friends', pool.viewer.token, {}),
    );
    expect(r.value.status).toBe(200);
    expect(r.value.body.friends).toHaveLength(5);
    for (const f of r.value.body.friends) expect(f.shares).toBeGreaterThan(4000);
    // a fixed handful of statements however many friends, and the counts counted where the rows are
    expect(r.queries).toBeLessThanOrEqual(14);
    expect(r.rows).toBeLessThan(200);
  }, 120_000);

  it('GET /friends costs the same with one friend as with five', async () => {
    const all = await measured('/friends, five friends', () => call('/friends', pool.viewer.token, {}));
    const one = await measured('/friends, as a friend with one', () =>
      call('/friends', pool.friends[0]!.token, {}),
    );
    expect(all.queries).toBe(one.queries);
  }, 120_000);

  it('/friends/preview', async () => {
    const r = await measured('/friends/preview', () =>
      call<{ total: number; shares: unknown[] }>('/friends/preview', pool.viewer.token, {}),
    );
    expect(r.value.status).toBe(200);
    expect(r.value.body.total).toBeGreaterThan(4000);
    console.log(`[friends-pool] /friends/preview payload: ${JSON.stringify(r.value.body).length} bytes`);
    // a page, never the whole projection
    expect(r.value.body.shares.length).toBeLessThanOrEqual(200);
    expect(r.rows).toBeLessThan(250);
    // what the Friends page asks for on every visit: the mode and the count alone
    const count = await measured('/friends/preview, the count alone', () =>
      call<{ total: number; shares: unknown[] }>('/friends/preview', pool.viewer.token, { limit: 0 }),
    );
    expect(count.value.body.total).toBe(r.value.body.total);
    expect(count.value.body.shares).toEqual([]);
    expect(count.rows).toBeLessThan(10);
    expect(JSON.stringify(count.value.body).length).toBeLessThan(200);
  }, 120_000);

  it('/friends/shares', async () => {
    const r = await measured('/friends/shares', () =>
      call<{ total: number; shares: unknown[] }>('/friends/shares', pool.viewer.token, {
        friendUserId: pool.friends[0]!.userId,
      }),
    );
    expect(r.value.status).toBe(200);
    expect(r.value.body.shares).toHaveLength(50);
    expect(r.rows).toBeLessThan(80);
    // a search runs over all of them in the database
    const q = await measured('/friends/shares, a search', () =>
      call<{ total: number; shares: { displayName: string }[] }>('/friends/shares', pool.viewer.token, {
        friendUserId: pool.friends[0]!.userId,
        q: 'company 7',
      }),
    );
    expect(q.value.body.total).toBeGreaterThan(0);
    expect(q.rows).toBeLessThan(80);
  }, 120_000);

  it('/paths/find to a person two friends share', async () => {
    // someone the student barely knows whom two friends are close to
    const [target] = await t.db.sql<{ id: string }>`
      select p.id from orbit.people p
        join (select linkedin_slug from orbit.friend_shares where closeness = 3
               group by linkedin_slug having count(*) >= 2) s on s.linkedin_slug = p.linkedin_slug
        join orbit.tie_scores ts on ts.person_id = p.id and ts.score < 30
       where p.user_id = ${pool.viewer.userId}::uuid
       order by p.linkedin_slug limit 1`;
    expect(target).toBeDefined();
    const r = await measured('/paths/find person', () =>
      call<{ paths: { firstHopId: string }[]; sources: string[] }>('/paths/find', pool.viewer.token, {
        target: { personId: target!.id },
      }),
    );
    expect(r.value.status).toBe(200);
    expect(r.value.body.sources).toContain('friends');
    expect(r.value.body.paths.some((p) => p.firstHopId.startsWith('friend:'))).toBe(true);
    // the target's neighbourhood and the few rows that are this person: no projection, no people table
    expect(r.rows).toBeLessThan(400);
    // the friends' routes alone: the projections' rows for this one person, nothing else
    const only = await measured('/friends/routes person', () =>
      call<{ paths: { firstHopId: string; p: number }[]; friends: number }>(
        '/friends/routes',
        pool.viewer.token,
        { target: { personId: target!.id } },
      ),
    );
    expect(only.value.status).toBe(200);
    expect(only.value.body.friends).toBe(5);
    expect(only.value.body.paths.length).toBeGreaterThanOrEqual(2);
    expect(only.queries).toBeLessThanOrEqual(12);
    expect(only.rows).toBeLessThan(60);
    // the same routes, the same chances, as the whole route search gives
    const whole = new Map(
      r.value.body.paths.filter((p) => p.firstHopId.startsWith('friend:')).map((p) => [p.firstHopId, p]),
    );
    for (const [hop, p] of whole)
      expect(only.value.body.paths.find((x) => x.firstHopId === hop)?.p).toBeCloseTo(
        (p as unknown as { p: number }).p,
      );
  }, 120_000);

  it('/paths/find to a company', async () => {
    const r = await measured('/paths/find company', () =>
      call<{ paths: { firstHopId: string }[]; sources: string[] }>('/paths/find', pool.viewer.token, {
        target: { company: 'Company 7' },
      }),
    );
    expect(r.value.status).toBe(200);
    expect(r.value.body.paths.some((p) => p.firstHopId.startsWith('friend:'))).toBe(true);
    // the student's own graph is read whole here (PageRank over it picks the people); the friends' rows are not
    expect(r.rows).toBeLessThan(7000);
    const only = await measured('/friends/routes company', () =>
      call<{ paths: { nodes: string[] }[]; friends: number }>('/friends/routes', pool.viewer.token, {
        target: { company: 'Company 7' },
      }),
    );
    expect(only.value.status).toBe(200);
    expect(only.value.body.paths.length).toBeGreaterThan(5);
    expect(only.queries).toBeLessThanOrEqual(12);
    expect(only.rows).toBeLessThan(400);
    // one row a person, whoever shares them
    const reached = only.value.body.paths.map((p) => p.nodes[2]!);
    const perFriend = only.value.body.paths.map((p) => `${p.nodes[1]}>${p.nodes[2]}`);
    expect(new Set(perFriend).size).toBe(perFriend.length);
    expect(new Set(reached).size).toBeLessThanOrEqual(40);
  }, 120_000);

  it('a student with no friend who shares pays one statement for routes through friends', async () => {
    const lonely = pool.friends[0]!;
    // this friend's only friend is the viewer; with the viewer sharing nothing there is no pool to read
    await t.db.sql`
      update orbit.friend_share_settings set mode = 'none'
       where owner_user_id = ${pool.viewer.userId}::uuid and friendship_id = ${lonely.friendshipId}::uuid`;
    const r = await measured('/friends/routes, nobody shares', () =>
      call<{ paths: unknown[]; friends: number }>('/friends/routes', lonely.token, {
        target: { company: 'Company 7' },
      }),
    );
    expect(r.value.body).toEqual({ paths: [], friends: 0 });
    // the session, the sources in use, and the one read that finds no friend
    expect(r.rows).toBeLessThan(10);
  }, 120_000);
});
