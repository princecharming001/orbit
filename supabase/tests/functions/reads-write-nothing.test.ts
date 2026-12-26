import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addPerson, apiHandler, BASE, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';
import { recording, writes } from '../helpers/statements.ts';

/**
 * A page that only reads should cost the database only reads. Each route here is one a page asks when it opens, and
 * none of them may insert, update, delete, sweep or queue anything: housekeeping belongs to the nightly jobs
 * (orbit.expire_friend_asks, orbit.retention_purge), not to whoever happens to look.
 *
 * Reads that write on purpose are not in the list, each for its own reason:
 *   /scores/explain   notes that the student asked about this person (orbit.profile_requests feeds the profile reader)
 *   /paths/find       queues the hop evidence of a target the student opened, at most once a day
 *   /friends/link     makes the student's invite link the first time, then gives the same one back
 *   /sync/status      keeps the student's row counts (orbit.user_marks)
 */

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

describe('the statement check', () => {
  it('tells a write from a read', () => {
    expect(writes('select id from orbit.people where user_id = $1')).toBe(false);
    expect(writes('  update orbit.people set strength = 1')).toBe(true);
    expect(writes('insert into orbit.audit_log (action) values ($1)')).toBe(true);
    expect(writes('with gone as (select 1) delete from orbit.drafts')).toBe(true);
    expect(writes('select orbit.expire_friend_asks()')).toBe(true);
    expect(writes('select orbit.enqueue($1, $2::jsonb, $3::int) as id')).toBe(true);
    expect(writes('select updated_at, deleted_at from orbit.people')).toBe(false);
  });
});

describe('pages that only read', () => {
  it('ask the database nothing that writes', async () => {
    const u = await signedInUser(t, { firstName: 'Maya' });
    const person = await addPerson(t, u.userId, {
      name: 'Dan Lee',
      org: 'Stripe',
      email: 'dan@stripe.com',
      score: 60,
    });
    const seen = recording(t);
    const handler = apiHandler(seen.t, fakeNet(), { env: {} });
    const reads: [string, unknown][] = [
      ['/friends', {}],
      ['/friends/asks', {}],
      ['/friends/preview', {}],
      ['/friends/suggest', {}],
      ['/friends/search', { q: 'dan' }],
      ['/friends/routes', { target: { company: 'Stripe' } }],
      ['/friends/groups', {}],
      ['/friends/bounties/mine', {}],
      ['/goals/list', {}],
      ['/cadence/due', {}],
      ['/calendar/slots', {}],
      ['/inbox/list', {}],
      ['/replies/list', {}],
      ['/people/history', { personId: person }],
      ['/profile/history', {}],
      ['/people/merged', {}],
      ['/research/get', { personId: person }],
      ['/memory/list', {}],
      ['/memory/search', { query: 'dan' }],
      ['/companies/facts', { companies: ['Stripe'] }],
      ['/search/facets', {}],
      ['/search/profiles', { personIds: [person] }],
      ['/linkedin/status', {}],
      ['/linkedin/reader', {}],
      ['/zoom/status', {}],
      ['/meet/status', {}],
      ['/membership', {}],
      ['/social/asks', {}],
      ['/source/active', {}],
      ['/voice', {}],
      ['/warmups/preview', { personId: person }],
    ];
    const wrote: Record<string, string[]> = {};
    for (const [path, body] of reads) {
      seen.texts.length = 0;
      const r = await handler(
        new Request(`${BASE}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      await r.text();
      expect([path, r.status]).toEqual([path, 200]);
      expect(seen.texts.length).toBeGreaterThan(0);
      const w = seen.written();
      if (w.length) wrote[path] = w.map((x) => x.replace(/\s+/g, ' ').trim().slice(0, 100));
    }
    expect(wrote).toEqual({});
  });
});
