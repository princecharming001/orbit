/**
 * A fresh in-process Postgres (PGlite + pgvector) with Orbit's migrations applied over the stub schemas in
 * ../stubs.sql. PGlite has no pgmq, pg_cron or pg_net extension, so those `create extension` lines are removed before
 * a migration runs; everything else in the migrations runs as written.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { type Db, pgliteDb } from '../../functions/_shared/db.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, '../../migrations');
const STUBS = readFileSync(join(here, '../stubs.sql'), 'utf8');

export function migrationSql(file: string): string {
  return readFileSync(join(MIGRATIONS_DIR, file), 'utf8').replace(
    /create extension if not exists (pgmq|pg_cron|pg_net)\b[^;]*;/gi,
    '',
  );
}

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export interface TestDb {
  pg: PGlite;
  db: Db;
}

/**
 * Test-only: every user made after the migrations is a member (as every live account is, grandfathered), so a test of
 * a paid route need not buy one first. A test about membership deletes the row (stripe-membership.test.ts). The
 * trigger's function lives in its own schema, outside the checks on orbit's functions (sql/migration.test.ts).
 */
const MEMBERS_BY_DEFAULT = `
do $$ begin
  if to_regclass('orbit.memberships') is not null then
    create schema if not exists orbit_test;
    create or replace function orbit_test.member_by_default() returns trigger language plpgsql as $f$
    begin
      insert into orbit.memberships (user_id, status) values (new.id, 'grandfathered') on conflict (user_id) do nothing;
      return new;
    end $f$;
    create trigger test_member_by_default after insert on orbit.users
      for each row execute function orbit_test.member_by_default();
  end if;
end $$;`;

/**
 * `close()` that waits for what is still running. A refused request answers before the reads it started early are back
 * (functions/_shared/behind.ts `started`), and PGlite closed under a query can spin in its WASM for ever, which no test
 * timeout stops. A read may start another when it lands, so it is over once nothing has run for a whole turn.
 */
function closeWhenIdle(pg: PGlite): void {
  const running = new Set<Promise<unknown>>();
  const track = <A extends unknown[], R>(run: (...a: A) => Promise<R>) => {
    return (...a: A): Promise<R> => {
      const p = run(...a);
      running.add(p);
      const over = () => running.delete(p);
      p.then(over, over);
      return p;
    };
  };
  pg.query = track(pg.query.bind(pg)) as typeof pg.query;
  pg.exec = track(pg.exec.bind(pg)) as typeof pg.exec;
  pg.transaction = track(pg.transaction.bind(pg)) as typeof pg.transaction;
  const close = pg.close.bind(pg);
  const turn = () => new Promise((r) => setTimeout(r, 0));
  pg.close = async () => {
    for (await turn(); running.size; await turn()) await Promise.allSettled(running);
    await close();
  };
}

/** Stubs + every migration in order (or only those named), with new users members unless `members` is false. */
export async function freshDb(
  files: string[] = migrationFiles(),
  opts: { members?: boolean } = {},
): Promise<TestDb> {
  const pg = await PGlite.create({ extensions: { vector } });
  await pg.exec(STUBS);
  for (const f of files) await pg.exec(migrationSql(f));
  if (opts.members !== false) await pg.exec(MEMBERS_BY_DEFAULT);
  closeWhenIdle(pg);
  return { pg, db: pgliteDb(pg) };
}

let n = 0;
/** A user row with a unique sub and email. */
export async function makeUser(db: Db, over: { email?: string; settings?: object } = {}): Promise<string> {
  n++;
  const rows = await db.sql<{ id: string }>`
    insert into orbit.users (google_sub, email, full_name, settings)
    values (${`sub-${n}-${Math.random()}`}, ${over.email ?? `user${n}.${Date.now()}@example.com`}, ${`User ${n}`},
            ${over.settings ?? {}}::jsonb)
    returning id`;
  return rows[0]!.id;
}
