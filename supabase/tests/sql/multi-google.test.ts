/**
 * Several Google accounts for one Orbit account (20261227_orbit_multi_google.sql): the rows, the unique indexes, the
 * backfill of rows that exist today, and the two crons that queue Google work per account.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freshDb, makeUser, migrationFiles, migrationSql, type TestDb } from '../helpers/pglite.ts';

const MIGRATION = '20261227_orbit_multi_google.sql';
const MAIL = 'https://www.googleapis.com/auth/gmail.readonly';
const CAL = 'https://www.googleapis.com/auth/calendar.readonly';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const queued = async () =>
  t.db.query<{
    message: { kind: string; userId: string; dedupeKey: string; payload: Record<string, unknown> };
  }>('select message from pgmq.q_orbit_sync order by msg_id');

describe('the integration_accounts rules', () => {
  it('lets one student connect several Google accounts, one of them primary', async () => {
    const u = await makeUser(t.db);
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${u}::uuid, 'google', 'a@example.com', 'sub-a', true),
             (${u}::uuid, 'google', 'b@example.com', 'sub-b', false),
             (${u}::uuid, 'google', 'c@example.com', 'sub-c', false)`;
    const rows = await t.db.sql<{ email: string; is_primary: boolean }>`
      select email, is_primary from orbit.integration_accounts where user_id = ${u}::uuid order by email`;
    expect(rows.map((r) => [r.email, r.is_primary])).toEqual([
      ['a@example.com', true],
      ['b@example.com', false],
      ['c@example.com', false],
    ]);
  });

  it('refuses a second primary, and the same Google account twice for one student', async () => {
    const u = await makeUser(t.db);
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${u}::uuid, 'google', 'a@example.com', 'sub-a', true)`;
    await expect(
      t.db
        .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
        values (${u}::uuid, 'google', 'b@example.com', 'sub-b', true)`,
    ).rejects.toThrow(/duplicate key|unique/i);
    await expect(
      t.db
        .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
        values (${u}::uuid, 'google', 'a2@example.com', 'sub-a', false)`,
    ).rejects.toThrow(/duplicate key|unique/i);
    // another student may connect the same Google account (the sign-in flow refuses it; the table does not)
    const other = await makeUser(t.db);
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${other}::uuid, 'google', 'a@example.com', 'sub-a', true)`;
  });

  it('keeps one row a provider for every provider that is not Google', async () => {
    const u = await makeUser(t.db);
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id)
      values (${u}::uuid, 'linkedin', 'li-1')`;
    await expect(
      t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id)
        values (${u}::uuid, 'linkedin', 'li-2')`,
    ).rejects.toThrow(/duplicate key|unique/i);
    // a Google account next to it is no conflict
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, is_primary)
      values (${u}::uuid, 'google', 'sub-1', true)`;
  });

  it('non-Google upserts must name the partial index: the predicate is what lets the old conflict target work', async () => {
    const u = await makeUser(t.db);
    const upsert = (status: string) => t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, status)
      values (${u}::uuid, 'linkedin', ${status})
      on conflict (user_id, provider) where provider <> 'google' do update set status = excluded.status`;
    await upsert('connecting');
    await upsert('active');
    const rows = await t.db.sql<{ status: string }>`
      select status from orbit.integration_accounts where user_id = ${u}::uuid and provider = 'linkedin'`;
    expect(rows).toEqual([{ status: 'active' }]);
    // without it Postgres finds no index to infer (what an old edge function would hit, which is why the functions
    // deploy right after the migration)
    await expect(
      t.db.sql`insert into orbit.integration_accounts (user_id, provider, status)
        values (${u}::uuid, 'linkedin', 'x')
        on conflict (user_id, provider) do update set status = excluded.status`,
    ).rejects.toThrow(/no unique or exclusion constraint/i);
  });

  it('marks the first Google row of a student primary, with the sign-in account id, when the writer knows nothing of accounts', async () => {
    const u = await makeUser(t.db);
    const [user] = await t.db.sql<{
      google_sub: string;
    }>`select google_sub from orbit.users where id = ${u}::uuid`;
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, email, status)
      values (${u}::uuid, 'google', 'first@example.com', 'active')`;
    const [row] = await t.db.sql<{ is_primary: boolean; external_account_id: string }>`
      select is_primary, external_account_id from orbit.integration_accounts where user_id = ${u}::uuid`;
    expect(row).toEqual({ is_primary: true, external_account_id: user!.google_sub });
  });

  it('a disconnected account leaves its threads, messages and events behind with no account', async () => {
    const u = await makeUser(t.db);
    const [acct] = await t.db.sql<{ id: string }>`
      insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
      values (${u}::uuid, 'google', 'b@example.com', 'sub-b', false) returning id`;
    const [th] = await t.db.sql<{ id: string }>`
      insert into orbit.threads (user_id, provider, external_id, account_id)
      values (${u}::uuid, 'gmail', 'th-1', ${acct!.id}::uuid) returning id`;
    await t.db
      .sql`insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at, account_id)
      values (${u}::uuid, ${th!.id}::uuid, 'gmail', 'm-1', 'in', now(), ${acct!.id}::uuid)`;
    await t.db.sql`delete from orbit.integration_accounts where id = ${acct!.id}::uuid`;
    const [thread] = await t.db.sql<{
      account_id: string | null;
    }>`select account_id from orbit.threads where id = ${th!.id}::uuid`;
    const [message] = await t.db.sql<{ account_id: string | null }>`
      select account_id from orbit.messages where thread_id = ${th!.id}::uuid`;
    expect(thread!.account_id).toBeNull();
    expect(message!.account_id).toBeNull();
  });
});

describe('applying the migration to a database that has rows', () => {
  it('makes every existing Google row the primary one, with the sign-in id, and leaves the rest alone', async () => {
    const before = migrationFiles().filter((f) => f < MIGRATION);
    const old = await freshDb(before);
    try {
      const mk = async (n: number) =>
        (
          await old.db.sql<{ id: string }>`
            insert into orbit.users (google_sub, email, full_name) values (${`old-sub-${n}`}, ${`old${n}@example.com`}, 'Old')
            returning id`
        )[0]!.id;
      const a = await mk(1);
      const b = await mk(2);
      const c = await mk(3);
      await old.db.sql`
        insert into orbit.integration_accounts (user_id, provider, email, scopes, status)
        values (${a}::uuid, 'google', 'old1@example.com', ${[MAIL]}::text[], 'active'),
               (${b}::uuid, 'google', 'old2@example.com', ${[MAIL]}::text[], 'needs_reauth'),
               (${b}::uuid, 'linkedin', null, '{}'::text[], 'active'),
               (${c}::uuid, 'google', 'old3@example.com', ${[MAIL]}::text[], 'active')`;
      // a row that already carries an id keeps it
      await old.db
        .sql`update orbit.integration_accounts set external_account_id = 'kept-id' where user_id = ${c}::uuid`;
      const [th] = await old.db.sql<{ id: string }>`
        insert into orbit.threads (user_id, provider, external_id) values (${a}::uuid, 'gmail', 'old-thread') returning id`;

      await old.pg.exec(migrationSql(MIGRATION));

      const rows = await old.db.sql<{
        email: string | null;
        provider: string;
        is_primary: boolean;
        ext: string | null;
      }>`
        select email, provider, is_primary, external_account_id as ext from orbit.integration_accounts
         order by user_id, provider`;
      const google = rows.filter((r) => r.provider === 'google');
      expect(google.map((r) => r.is_primary)).toEqual([true, true, true]);
      expect(google.map((r) => r.ext).sort()).toEqual(['kept-id', 'old-sub-1', 'old-sub-2']);
      expect(rows.filter((r) => r.provider === 'linkedin').map((r) => r.is_primary)).toEqual([false]);
      // the old rows' threads have no account (null: the primary, or not known)
      const [thread] = await old.db.sql<{
        account_id: string | null;
      }>`select account_id from orbit.threads where id = ${th!.id}::uuid`;
      expect(thread!.account_id).toBeNull();
      // and a second account can now be added next to the first
      await old.db
        .sql`insert into orbit.integration_accounts (user_id, provider, email, external_account_id, is_primary)
        values (${a}::uuid, 'google', 'second@example.com', 'sub-second', false)`;
      // applying it again changes nothing and fails nothing
      await old.pg.exec(migrationSql(MIGRATION));
      const after = await old.db.sql<{ email: string; is_primary: boolean }>`
        select email, is_primary from orbit.integration_accounts where user_id = ${a}::uuid order by email`;
      expect(after.map((r) => [r.email, r.is_primary])).toEqual([
        ['old1@example.com', true],
        ['second@example.com', false],
      ]);
    } finally {
      await old.pg.close();
    }
  });
});

describe('the crons queue Google work per account', () => {
  beforeEach(async () => {
    await t.pg.exec(
      'delete from pgmq.q_orbit_sync; delete from pgmq.q_orbit_score; delete from orbit.job_runs;',
    );
  });

  async function twoAccounts(scopes = [MAIL, CAL]) {
    const u = await makeUser(t.db);
    await t.db.sql`update orbit.users set last_seen_at = now() where id = ${u}::uuid`;
    const rows = await t.db.sql<{ id: string; is_primary: boolean }>`
      insert into orbit.integration_accounts (user_id, provider, email, external_account_id, scopes, is_primary,
                                              last_synced_at)
      values (${u}::uuid, 'google', 'a@example.com', 'sub-a', ${scopes}::text[], true, now() - interval '1 hour'),
             (${u}::uuid, 'google', 'b@example.com', 'sub-b', ${scopes}::text[], false, now() - interval '1 hour')
      returning id, is_primary`;
    return { u, primary: rows.find((r) => r.is_primary)!.id, other: rows.find((r) => !r.is_primary)!.id };
  }

  it('the 10-minute cron polls each account: its id in the payload and in the key, so one is never dropped as the other', async () => {
    const { u, primary, other } = await twoAccounts();
    await t.db.sql`select orbit.enqueue_incremental_syncs()`;
    const mine = (await queued()).map((r) => r.message).filter((m) => m.userId === u);
    const mail = mine.filter((m) => m.kind === 'sync.gmail.incremental');
    const cal = mine.filter((m) => m.kind === 'sync.calendar');
    expect(mail.map((m) => m.payload.accountId).sort()).toEqual([primary, other].sort());
    expect(cal.map((m) => m.payload.accountId).sort()).toEqual([primary, other].sort());
    expect(new Set(mine.map((m) => m.dedupeKey)).size).toBe(4);
    for (const m of mine) expect(m.dedupeKey).toContain(m.payload.accountId as string);
    // a second run in the same slot adds nothing
    const [again] = await t.db.sql<{ n: number }>`select orbit.enqueue_incremental_syncs() as n`;
    expect(again!.n).toBe(0);
  });

  it('skips an account that is not active, and one that is pushed to', async () => {
    const { u, other } = await twoAccounts();
    await t.db.sql`update orbit.integration_accounts set status = 'needs_reauth' where id = ${other}::uuid`;
    await t.db.sql`select orbit.enqueue_incremental_syncs()`;
    const mine = (await queued()).map((r) => r.message).filter((m) => m.userId === u);
    expect(mine.map((m) => m.payload.accountId)).not.toContain(other);
    expect(mine).toHaveLength(2);
  });

  it('nightly: one score job for the student, a Gmail renewal and a calendar sync for each account', async () => {
    const { u, primary, other } = await twoAccounts();
    await t.db.sql`select orbit.enqueue_nightly()`;
    const sync = (await queued()).map((r) => r.message).filter((m) => m.userId === u);
    const score = (
      await t.db.query<{ message: { kind: string; userId: string } }>(
        'select message from pgmq.q_orbit_score',
      )
    )
      .map((r) => r.message)
      .filter((m) => m.userId === u);
    expect(score.map((m) => m.kind)).toEqual(['score.user']);
    const renew = sync.filter((m) => m.kind === 'sync.gmail.incremental');
    expect(renew.map((m) => m.payload.accountId).sort()).toEqual([primary, other].sort());
    expect(renew.every((m) => m.payload.renewWatch === true)).toBe(true);
    expect(
      sync
        .filter((m) => m.kind === 'sync.calendar')
        .map((m) => m.payload.accountId)
        .sort(),
    ).toEqual([primary, other].sort());
    expect(new Set(sync.map((m) => m.dedupeKey)).size).toBe(sync.length);
    const [again] = await t.db.sql<{ n: number }>`select orbit.enqueue_nightly() as n`;
    expect(again!.n).toBe(0);
  });
});
