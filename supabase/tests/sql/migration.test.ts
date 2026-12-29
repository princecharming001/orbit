import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDb, makeUser, migrationSql, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const QUEUES = [
  'orbit_send',
  'orbit_classify',
  'orbit_sync',
  'orbit_cadence',
  'orbit_import',
  'orbit_extension',
  'orbit_score',
  'orbit_enrich',
];

describe('orbit core migration', () => {
  it('applies cleanly and creates every table of §11.3 with RLS on', async () => {
    const tables = await t.db.sql<{ table_name: string; rls: boolean }>`
      select c.relname as table_name, c.relrowsecurity as rls
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'orbit' and c.relkind = 'r' order by 1`;
    const names = tables.map((r) => r.table_name);
    for (const name of [
      'users',
      'sessions',
      'oauth_states',
      'login_codes',
      'extension_codes',
      'extension_tokens',
      'extension_people',
      'integration_accounts',
      'organizations',
      'people',
      'person_identities',
      'affiliations',
      'merge_suggestions',
      'do_not_merge',
      'goals',
      'threads',
      'messages',
      'calendar_events',
      'ties',
      'tie_scores',
      'tie_labels',
      'chats',
      'stage_events',
      'drafts',
      'notes',
      'facts',
      'dossiers',
      'research_cache',
      'recommendations',
      'intro_requests',
      'memories',
      'usage_ledger',
      'job_runs',
      'dead_letters',
      'audit_log',
      'webhook_events',
      // plan 29 Part A
      'friend_invites',
      'friendships',
      'friend_share_settings',
      'friend_shares',
      'friend_intro_asks',
      // school groups
      'group_members',
      'group_threads',
      'group_posts',
      'group_post_votes',
      'group_post_reports',
      'group_bounties',
      'group_bounty_offers',
      'group_bounty_claims',
      'group_bounty_messages',
      'group_bounty_reports',
      'bounty_chats',
      'reputation_events',
      // Orbit inside other assistants
      'connected_apps',
    ])
      expect(names).toContain(name);
    expect(tables.every((r) => r.rls)).toBe(true);
    const policies = await t.db.sql`select 1 from pg_policies where schemaname = 'orbit'`;
    expect(policies).toHaveLength(0);
  });

  it('plan 29 §B3: drafts carry review_until, auto_rung and a checked outcome', async () => {
    const cols = await t.db.sql<{ column_name: string; data_type: string }>`
      select column_name, data_type from information_schema.columns
       where table_schema = 'orbit' and table_name = 'drafts'
         and column_name in ('review_until', 'auto_rung', 'outcome') order by 1`;
    expect(cols).toEqual([
      { column_name: 'auto_rung', data_type: 'text' },
      { column_name: 'outcome', data_type: 'text' },
      { column_name: 'review_until', data_type: 'timestamp with time zone' },
    ]);
    const userId = await makeUser(t.db);
    const [p] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm) values (${userId}::uuid, 'Out Come', 'out come') returning id`;
    await expect(
      t.db.sql`insert into orbit.drafts (user_id, person_id, channel, kind, body, outcome)
               values (${userId}::uuid, ${p!.id}::uuid, 'gmail', 'bump', 'x', 'ghosted')`,
    ).rejects.toThrow();
    await t.db.sql`insert into orbit.drafts (user_id, person_id, channel, kind, body, outcome)
                   values (${userId}::uuid, ${p!.id}::uuid, 'gmail', 'bump', 'x', 'replied')`;
  });

  it('is re-runnable', async () => {
    await t.pg.exec(migrationSql('20261014_orbit_core.sql'));
    await t.pg.exec(migrationSql('20261014_orbit_cron.sql'));
    const jobs = await t.db.sql<{ jobname: string }>`select jobname from cron.job order by jobname`;
    expect(jobs.map((j) => j.jobname)).toEqual([
      'orbit-cadence',
      // plan 35 C2: the Message Batches poll, every five minutes while a request waits, 20261118_orbit_usage_tokens.sql
      'orbit-claude-batch',
      // 'orbit-comments' is gone: Comments is switched off, 20270222_orbit_comments_off.sql
      // plan 32 §6.1: nightly YC company facts, scheduled by 20261108_orbit_network_search.sql
      'orbit-company-facts-nightly',
      // Orbit inside other assistants: expired sign-ins and old logs, nightly, scheduled by 20270210_orbit_connect.sql
      'orbit-connect-clean',
      // plan 34 E2: the morning cost digest, scheduled by 20261115_orbit_housekeeping.sql
      'orbit-cost-digest',
      // the emails Orbit writes itself, hourly, scheduled by 20270228_orbit_emails.sql
      'orbit-emails',
      // "Bring your friends", hourly while someone is in their first week, scheduled by 20270225_orbit_friends_email.sql
      'orbit-friends-email',
      // plan 29 §A4: the nightly projection refresh, scheduled by 20261101_orbit_friends.sql
      'orbit-friends-nightly',
      'orbit-health',
      'orbit-incremental',
      // plan 35 E5: parking idle LinkedIn links, scheduled by 20261122_orbit_unipile_park.sql
      'orbit-linkedin-park',
      // plan 35 B4: the weekly shared-company logo sweep, scheduled by 20261121_orbit_user_marks.sql
      // plan 37 follow-up: every company in each student's network, scheduled by 20261124_orbit_logos_user.sql
      'orbit-logos-users',
      'orbit-logos-weekly',
      'orbit-nightly',
      // plan 40: "Orbit is ready", every two minutes while someone is waiting, scheduled by 20261128_orbit_user_notify.sql
      'orbit-notify-ready',
      // plan 29 §B2.5: the hourly outcome roll, scheduled by 20261101_orbit_autopilot_phase3.sql
      'orbit-outcomes',
      'orbit-retention',
      // plan 44: Roles, the ten-minute tick (boards, discovery, SimplifyJobs lists, nightly top-up), 20261211_orbit_roles.sql
      'orbit-roles',
      // plan 32 §6.4: the LinkedIn connections census, every three hours, same migration
      'orbit-search-census',
      // plan 33: profile reading, every two hours, scheduled by 20261109_orbit_profile_reading.sql
      'orbit-search-reading',
      // plan 35 E1: the Unipile account reconciler, same migration
      'orbit-unipile-reconcile',
      // plan 29 §B2.4b: the nightly voice distillation, scheduled by 20261102_orbit_voice.sql
      'orbit-voice',
      // the writing style, learned with no button pressed, for the students with something new to learn from:
      // 20270130_orbit_voice_auto.sql
      'orbit-voice-card',
      // the automated LinkedIn warm-up: steps whose time has come, every five minutes, 20261212_orbit_warmup_auto.sql
      'orbit-warmup',
      'orbit-worker-tick',
      // plan 43 §5: X's DM reads and its 30-day expiry, hourly, scheduled by 20261203_orbit_x.sql
      'orbit-x',
    ]);
  });

  it('creates the queues', async () => {
    const rows = await t.db.sql<{ queue_name: string }>`select queue_name from pgmq.meta order by 1`;
    expect(rows.map((r) => r.queue_name).sort()).toEqual([...QUEUES].sort());
  });

  it('gives every table with updated_at the touch trigger and a (user_id, updated_at) index', async () => {
    const withUpdated = await t.db.sql<{ table_name: string }>`
      select c.table_name from information_schema.columns c
      join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name
      where c.table_schema = 'orbit' and c.column_name = 'updated_at' and b.table_type = 'BASE TABLE'`;
    const triggers = await t.db.sql<{ tbl: string }>`
      select c.relname as tbl from pg_trigger g join pg_class c on c.oid = g.tgrelid
      join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'orbit' and g.tgname = 'touch_updated_at'`;
    expect(new Set(triggers.map((r) => r.tbl))).toEqual(new Set(withUpdated.map((r) => r.table_name)));
    const idx = await t.db.sql<{
      indexname: string;
    }>`select indexname from pg_indexes where schemaname = 'orbit'`;
    for (const { table_name } of withUpdated)
      if (table_name !== 'users') expect(idx.map((i) => i.indexname)).toContain(`${table_name}_sync_idx`);
  });

  it('touches updated_at on update', async () => {
    const userId = await makeUser(t.db);
    await t.db.sql`update orbit.users set updated_at = now() - interval '1 day' where id = ${userId}::uuid`;
    // the trigger wins over an explicit value
    const [before] = await t.db.sql<{
      updated_at: Date;
    }>`select updated_at from orbit.users where id = ${userId}::uuid`;
    expect(Date.now() - before!.updated_at.getTime()).toBeLessThan(60_000);
  });

  it('declares every function security definer with an empty search_path, executable by service_role only', async () => {
    const fns = await t.db.sql<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      acl: string | null;
    }>`
      select p.proname, p.prosecdef, p.proconfig, p.proacl::text as acl
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'orbit'`;
    expect(fns.length).toBeGreaterThan(10);
    for (const f of fns) {
      expect(f.prosecdef, f.proname).toBe(true);
      expect(f.proconfig, f.proname).toContain('search_path=""');
      expect(f.acl ?? '', f.proname).toContain('service_role=X');
      expect(f.acl ?? '', f.proname).not.toMatch(/(^|[{,])=X/);
      expect(f.acl ?? '', f.proname).not.toContain('anon=');
    }
  });

  it('keeps anon and authenticated out of the schema', async () => {
    const rows = await t.db.sql<{ anon: boolean; auth: boolean; svc: boolean }>`
      select has_schema_privilege('anon', 'orbit', 'usage') as anon,
             has_schema_privilege('authenticated', 'orbit', 'usage') as auth,
             has_schema_privilege('service_role', 'orbit', 'usage') as svc`;
    expect(rows[0]).toEqual({ anon: false, auth: false, svc: true });
  });

  it('stores 384-dimension embeddings', async () => {
    const userId = await makeUser(t.db);
    const vec = `[${Array.from({ length: 384 }, () => 0.01).join(',')}]`;
    await t.db.sql`insert into orbit.memories (user_id, kind, text, embedding, source)
      values (${userId}::uuid, 'preference', 'Prefers email', ${vec}::vector, 'test')`;
    const rows = await t.db.sql`select 1 from orbit.memories where user_id = ${userId}::uuid`;
    expect(rows).toHaveLength(1);
  });
});

describe('vault helpers', () => {
  it('puts, updates by name, reads and deletes', async () => {
    const [{ id }] = (await t.db.sql<{ id: string }>`select orbit.vault_put('test:a', 'one') as id`) as [
      { id: string },
    ];
    const [{ id: id2 }] = (await t.db.sql<{ id: string }>`select orbit.vault_put('test:a', 'two') as id`) as [
      { id: string },
    ];
    expect(id2).toBe(id);
    const [got] = await t.db.sql<{ v: string }>`select orbit.vault_get(${id}::uuid) as v`;
    expect(got!.v).toBe('two');
    await t.db.sql`select orbit.vault_delete(${id}::uuid)`;
    const [gone] = await t.db.sql<{ v: string | null }>`select orbit.vault_get(${id}::uuid) as v`;
    expect(gone!.v).toBeNull();
  });
});

describe('cron schedules', () => {
  it('schedules the §9.1 entries', async () => {
    const jobs = await t.db.sql<{ jobname: string; schedule: string; command: string }>`
      select jobname, schedule, command from cron.job`;
    const by = Object.fromEntries(jobs.map((j) => [j.jobname, j]));
    expect(by['orbit-worker-tick']!.schedule).toBe('* * * * *');
    expect(by['orbit-incremental']).toMatchObject({
      schedule: '*/10 * * * *',
      command: 'select orbit.enqueue_incremental_syncs()',
    });
    expect(by['orbit-cadence']).toMatchObject({
      schedule: '7 * * * *',
      command: 'select orbit.enqueue_cadence()',
    });
    expect(by['orbit-nightly']).toMatchObject({
      schedule: '13 7 * * *',
      command: 'select orbit.enqueue_nightly()',
    });
    expect(by['orbit-retention']).toMatchObject({
      schedule: '23 8 * * *',
      command: 'select orbit.retention_purge()',
    });
    expect(by['orbit-health']!.schedule).toBe('*/15 * * * *');
  });

  it('the worker tick posts to orbit-worker with the cron secret from Vault, and does nothing until both are set', async () => {
    // the secrets migration generated both; take them away to see the tick stay idle
    await t.db.sql`delete from vault.secrets where name in ('orbit_functions_url', 'orbit_cron_secret')`;
    const [none] = await t.db.sql<{ id: number | null }>`select orbit.cron_call_worker() as id`;
    expect(none!.id).toBeNull();
    await t.db
      .sql`select vault.create_secret('https://ref.supabase.co/functions/v1/', 'orbit_functions_url')`;
    await t.db.sql`select vault.create_secret('cron-secret-placeholder', 'orbit_cron_secret')`;
    const [{ id }] = (await t.db.sql<{ id: number }>`select orbit.cron_call_worker() as id`) as [
      { id: number },
    ];
    const [req] = await t.db.sql<{ url: string; headers: Record<string, string> }>`
      select url, headers from net.http_request_queue where id = ${id}`;
    expect(req!.url).toBe('https://ref.supabase.co/functions/v1/orbit-worker');
    expect(req!.headers['x-orbit-cron']).toBe('cron-secret-placeholder');
  });
});
