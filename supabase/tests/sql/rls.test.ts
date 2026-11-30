/**
 * Row level security is on for every table Orbit owns (launch audit, P2): every base table in the `orbit` and
 * `orbit_private` schemas and every `public` table (all of them are Orbit's: the proxy counters, the spend totals
 * and the Unipile sign-in links). None has a policy: the browser never reads a table directly, only the service role
 * and security definer functions do, so a table without row level security would be the one place the anon key could
 * reach if a grant ever slipped. A new table added without `enable row level security` fails here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const tables = () =>
  t.db.sql<{ schema: string; name: string; rls: boolean }>`
    select n.nspname as schema, c.relname as name, c.relrowsecurity as rls
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('orbit', 'orbit_private', 'public') and c.relkind in ('r', 'p')
     order by 1, 2`;

describe('row level security', () => {
  it('is enabled on every table in orbit, orbit_private and public', async () => {
    const all = await tables();
    // the check looks at real tables in all three schemas
    for (const schema of ['orbit', 'orbit_private', 'public'])
      expect(all.filter((r) => r.schema === schema).length, schema).toBeGreaterThan(0);
    // 99 tables when this was written; the number only grows
    expect(all.length).toBeGreaterThanOrEqual(99);
    expect(all.filter((r) => !r.rls).map((r) => `${r.schema}.${r.name}`)).toEqual([]);
  });

  it('covers the table that was missed: orbit_private.claude_usage', async () => {
    const all = await tables();
    expect(all.find((r) => r.schema === 'orbit_private' && r.name === 'claude_usage')).toMatchObject({
      rls: true,
    });
    // still written by the service role's function, as before
    await t.db.sql`
      select public.orbit_claude_usage_add('user:rls-test:2026-11-30', 'chat', 'claude-opus-5-5', 1, 0, 0, 1, 0, 1, 0.01)`;
    expect(
      await t.db.sql`
        select usd::float8 as usd from orbit_private.claude_usage where subject = 'user:rls-test:2026-11-30'`,
    ).toEqual([{ usd: 0.01 }]);
  });

  it('has no policy anywhere, and neither anon nor authenticated holds a grant on any table', async () => {
    const policies = await t.db.sql`
      select schemaname, tablename from pg_policies where schemaname in ('orbit', 'orbit_private', 'public')`;
    expect(policies).toEqual([]);
    const grants = await t.db.sql<{ grantee: string; table_schema: string; table_name: string }>`
      select distinct grantee, table_schema, table_name from information_schema.role_table_grants
       where table_schema in ('orbit', 'orbit_private', 'public') and grantee in ('anon', 'authenticated', 'PUBLIC')
       order by 1, 2, 3`;
    expect(grants).toEqual([]);
  });
});
