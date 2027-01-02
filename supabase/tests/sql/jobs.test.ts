import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freshDb, makeUser, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const queued = async (queue: string) =>
  t.db.query<{ message: { kind: string; userId: string; dedupeKey?: string } }>(
    `select message from pgmq.q_${queue} order by msg_id`,
  );

describe('orbit.enqueue', () => {
  beforeEach(async () => {
    await t.pg.exec('delete from pgmq.q_orbit_sync; delete from orbit.job_runs;');
  });

  it('sends a message and drops a duplicate key while it is queued', async () => {
    const msg = { kind: 'noop', userId: null, payload: {}, dedupeKey: 'k1' };
    const [a] = await t.db.sql<{
      id: number | null;
    }>`select orbit.enqueue('orbit_sync', ${msg}::jsonb) as id`;
    const [b] = await t.db.sql<{
      id: number | null;
    }>`select orbit.enqueue('orbit_sync', ${msg}::jsonb) as id`;
    expect(a!.id).toBeGreaterThan(0);
    expect(b!.id).toBeNull();
    expect(await queued('orbit_sync')).toHaveLength(1);
  });

  it('drops a key that ran successfully in the last 24 hours, and accepts it after', async () => {
    await t.db.sql`insert into orbit.job_runs (queue, kind, dedupe_key, status, finished_at)
      values ('orbit_sync', 'noop', 'k2', 'ok', now() - interval '1 hour')`;
    const msg = { kind: 'noop', userId: null, payload: {}, dedupeKey: 'k2' };
    const [a] = await t.db.sql<{
      id: number | null;
    }>`select orbit.enqueue('orbit_sync', ${msg}::jsonb) as id`;
    expect(a!.id).toBeNull();
    await t.db
      .sql`update orbit.job_runs set finished_at = now() - interval '25 hours' where dedupe_key = 'k2'`;
    const [b] = await t.db.sql<{
      id: number | null;
    }>`select orbit.enqueue('orbit_sync', ${msg}::jsonb) as id`;
    expect(b!.id).toBeGreaterThan(0);
  });

  it('always sends a message without a key, and rejects unknown queues and kind-less messages', async () => {
    const msg = { kind: 'noop', userId: null, payload: {} };
    await t.db.sql`select orbit.enqueue('orbit_sync', ${msg}::jsonb)`;
    await t.db.sql`select orbit.enqueue('orbit_sync', ${msg}::jsonb)`;
    expect(await queued('orbit_sync')).toHaveLength(2);
    await expect(t.db.sql`select orbit.enqueue('nope', ${msg}::jsonb)`).rejects.toThrow(/unknown queue/);
    await expect(t.db.sql`select orbit.enqueue('orbit_sync', ${{ payload: {} }}::jsonb)`).rejects.toThrow(
      /kind/,
    );
  });
});

describe('orbit.enqueue_cadence (§9.4 test 1)', () => {
  it('enqueues exactly one message per active user per hour', async () => {
    await t.pg.exec('delete from pgmq.q_orbit_cadence;');
    const a = await makeUser(t.db);
    const b = await makeUser(t.db);
    const gone = await makeUser(t.db);
    // plan 34 D1: only students seen in the last 14 days (or with open work) are walked every hour
    const idle = await makeUser(t.db);
    await t.db
      .sql`update orbit.users set last_seen_at = now() where id in (${a}::uuid, ${b}::uuid, ${gone}::uuid)`;
    await t.db.sql`update orbit.users set last_seen_at = now() - interval '30 days' where id = ${idle}::uuid`;
    await t.db.sql`update orbit.users set deleted_at = now() where id = ${gone}::uuid`;
    const [first] = await t.db.sql<{ n: number }>`select orbit.enqueue_cadence() as n`;
    const [second] = await t.db.sql<{ n: number }>`select orbit.enqueue_cadence() as n`;
    const msgs = (await queued('orbit_cadence')).map((r) => r.message);
    const mine = msgs.filter((m) => [a, b, gone, idle].includes(m.userId));
    expect(mine.map((m) => m.userId).sort()).toEqual([a, b].sort());
    expect(second!.n).toBe(0);
    expect(first!.n).toBe(msgs.length);
    const hour = new Date().toISOString().slice(0, 13).replace('T', '-');
    for (const m of mine) {
      expect(m.kind).toBe('cadence.user');
      expect(m.dedupeKey).toBe(`cadence:${m.userId}:${hour}`);
    }
  });
});

describe('orbit.enqueue_incremental_syncs and enqueue_nightly', () => {
  it('polls Gmail for accounts not synced in 10 minutes and the calendar once a slot, by granted scope', async () => {
    await t.pg.exec('delete from pgmq.q_orbit_sync;');
    const fresh = await makeUser(t.db);
    const stale = await makeUser(t.db);
    const mailOnly = await makeUser(t.db);
    // plan 35 B5: only students Orbit follows (seen lately, or with something going out) are polled
    await t.db.sql`update orbit.users set last_seen_at = now()
      where id in (${fresh}::uuid, ${stale}::uuid, ${mailOnly}::uuid)`;
    const scopes = [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/calendar.readonly',
    ];
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, scopes, last_synced_at)
      values (${fresh}::uuid, 'google', ${scopes}::text[], now()),
             (${stale}::uuid, 'google', ${scopes}::text[], now() - interval '1 hour'),
             (${mailOnly}::uuid, 'google', ${scopes.slice(0, 1)}::text[], null)`;
    await t.db.sql`select orbit.enqueue_incremental_syncs()`;
    const msgs = (await queued('orbit_sync')).map((r) => `${r.message.kind}:${r.message.userId}`).sort();
    // the calendar no longer waits on the shared last_synced_at (a Gmail sync stamps it too): its slot key limits it
    expect(msgs).toEqual(
      [
        `sync.calendar:${fresh}`,
        `sync.calendar:${stale}`,
        `sync.gmail.incremental:${mailOnly}`,
        `sync.gmail.incremental:${stale}`,
      ].sort(),
    );
    const [again] = await t.db.sql<{ n: number }>`select orbit.enqueue_incremental_syncs() as n`;
    expect(again!.n).toBe(0);
  });

  it('polls connected LinkedIn accounts of recently seen students not synced since the hour began', async () => {
    await t.pg.exec('delete from pgmq.q_orbit_sync;');
    const stale = await makeUser(t.db);
    const fresh = await makeUser(t.db);
    const idle = await makeUser(t.db);
    const unlinked = await makeUser(t.db);
    await t.db.sql`update orbit.users set last_seen_at = now()
      where id in (${stale}::uuid, ${fresh}::uuid, ${unlinked}::uuid)`;
    await t.db.sql`update orbit.users set last_seen_at = now() - interval '30 days' where id = ${idle}::uuid`;
    await t.db
      .sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, last_synced_at)
      values (${stale}::uuid, 'linkedin', 'acc-stale', now() - interval '2 hours'),
             (${fresh}::uuid, 'linkedin', 'acc-fresh', now()),
             (${idle}::uuid, 'linkedin', 'acc-idle', null),
             (${unlinked}::uuid, 'linkedin', null, null)`;
    await t.db.sql`select orbit.enqueue_incremental_syncs()`;
    const msgs = (await queued('orbit_sync')).map((r) => r.message);
    const li = msgs.filter((m) => m.kind === 'sync.linkedin');
    expect(li.map((m) => m.userId)).toEqual([stale]);
    expect(li[0]!.dedupeKey).toMatch(new RegExp(`^linkedin-poll:${stale}:`));
    expect((li[0] as unknown as { payload: { mode: string } }).payload.mode).toBe('sync');
    const [again] = await t.db.sql<{ n: number }>`select orbit.enqueue_incremental_syncs() as n`;
    expect(again!.n).toBe(0);
  });

  it('nightly queues a score for every user and renewals for connected ones, once a day', async () => {
    await t.pg.exec('delete from pgmq.q_orbit_score; delete from pgmq.q_orbit_sync;');
    const u = await makeUser(t.db);
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, scopes)
      values (${u}::uuid, 'google', ${['https://www.googleapis.com/auth/gmail.readonly']}::text[])`;
    await t.db.sql`select orbit.enqueue_nightly()`;
    const [again] = await t.db.sql<{ n: number }>`select orbit.enqueue_nightly() as n`;
    expect(again!.n).toBe(0);
    const score = (await queued('orbit_score')).filter((r) => r.message.userId === u);
    const sync = (await queued('orbit_sync')).filter((r) => r.message.userId === u);
    expect(score.map((r) => r.message.kind)).toEqual(['score.user']);
    expect(sync.map((r) => r.message.kind)).toEqual(['sync.gmail.incremental']);
  });
});

describe('orbit.retention_purge (§10.4 test 3)', () => {
  it('nulls bodies older than the user setting and deletes expired dossiers and cache rows', async () => {
    const six = await makeUser(t.db, { settings: { body_retention_months: 6 } });
    const dflt = await makeUser(t.db);
    const thread = async (u: string) =>
      (
        await t.db.sql<{ id: string }>`insert into orbit.threads (user_id, provider, external_id)
        values (${u}::uuid, 'gmail', ${`t-${u}`}) returning id`
      )[0]!.id;
    const msg = (u: string, th: string, id: string, months: number) =>
      t.db
        .sql`insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at, body_text)
        values (${u}::uuid, ${th}::uuid, 'gmail', ${id}, 'in', now() - make_interval(months => ${months}), 'hello')`;
    const t6 = await thread(six);
    const td = await thread(dflt);
    await msg(six, t6, 'six-old', 7);
    await msg(six, t6, 'six-new', 5);
    await msg(dflt, td, 'd-mid', 7);
    await msg(dflt, td, 'd-old', 25);

    const person = (
      await t.db.sql<{ id: string }>`insert into orbit.people (user_id, display_name, name_norm)
        values (${dflt}::uuid, 'Priya', 'priya') returning id`
    )[0]!.id;
    const person2 = (
      await t.db.sql<{ id: string }>`insert into orbit.people (user_id, display_name, name_norm)
        values (${dflt}::uuid, 'Sam', 'sam') returning id`
    )[0]!.id;
    await t.db.sql`insert into orbit.dossiers (user_id, person_id, status, expires_at)
      values (${dflt}::uuid, ${person}::uuid, 'ready', now() - interval '1 day'),
             (${dflt}::uuid, ${person2}::uuid, 'ready', now() + interval '30 days')`;
    await t.db.sql`insert into orbit.research_cache (user_id, key, provider, response, expires_at)
      values (${dflt}::uuid, 'old', 'exa', '{}', now() - interval '1 hour'),
             (${dflt}::uuid, 'new', 'exa', '{}', now() + interval '6 days')`;
    await t.db.sql`insert into orbit.job_runs (queue, kind, status, started_at)
      values ('orbit_sync', 'noop', 'ok', now() - interval '31 days'), ('orbit_sync', 'noop', 'ok', now())`;
    await t.db.sql`insert into orbit.dead_letters (queue, message, created_at)
      values ('orbit_sync', '{}', now() - interval '91 days')`;

    const [res] = await t.db.sql<{ r: Record<string, number> }>`select orbit.retention_purge() as r`;
    expect(res!.r).toMatchObject({ message_bodies: 2, dossiers: 1, research_cache: 1, dead_letters: 1 });
    const bodies = await t.db.sql<{ external_id: string; body_text: string | null }>`
      select external_id, body_text from orbit.messages where user_id in (${six}::uuid, ${dflt}::uuid) order by 1`;
    expect(Object.fromEntries(bodies.map((b) => [b.external_id, b.body_text]))).toEqual({
      'd-mid': 'hello',
      'd-old': null,
      'six-new': 'hello',
      'six-old': null,
    });
    const dossiers = await t.db.sql`select 1 from orbit.dossiers where user_id = ${dflt}::uuid`;
    expect(dossiers).toHaveLength(1);
    const cache = await t.db.sql<{
      key: string;
    }>`select key from orbit.research_cache where user_id = ${dflt}::uuid`;
    expect(cache.map((c) => c.key)).toEqual(['new']);
    const runs = await t.db.sql`select 1 from orbit.job_runs where started_at < now() - interval '30 days'`;
    expect(runs).toHaveLength(0);
  });

  it('hard-deletes accounts marked deleted more than 24 hours ago', async () => {
    const u = await makeUser(t.db);
    await t.db.sql`update orbit.users set deleted_at = now() - interval '2 days' where id = ${u}::uuid`;
    await t.db.sql`select orbit.retention_purge()`;
    expect(await t.db.sql`select 1 from orbit.users where id = ${u}::uuid`).toHaveLength(0);
  });
});

describe('orbit.delete_user (§10.4 test 4)', () => {
  it('leaves zero rows for the user in every orbit table with a user_id column, and removes their secrets and jobs', async () => {
    const u = await makeUser(t.db);
    const other = await makeUser(t.db);
    const db = t.db;
    const [{ sid }] = (await db.sql<{
      sid: string;
    }>`select orbit.vault_put(${`google_refresh:${u}`}, 'token') as sid`) as [{ sid: string }];
    await db.sql`insert into orbit.integration_accounts (user_id, provider, token_secret_id)
      values (${u}::uuid, 'google', ${sid}::uuid)`;
    const p1 = (
      await db.sql<{ id: string }>`insert into orbit.people (user_id, display_name, name_norm, is_self)
      values (${u}::uuid, 'Me', 'me', true) returning id`
    )[0]!.id;
    const p2 = (
      await db.sql<{ id: string }>`insert into orbit.people (user_id, display_name, name_norm)
      values (${u}::uuid, 'Ann', 'ann') returning id`
    )[0]!.id;
    const [a, b] = [p1, p2].sort();
    const org = (
      await db.sql<{ id: string }>`insert into orbit.organizations (user_id, name, name_norm)
      values (${u}::uuid, 'Stripe', 'stripe') returning id`
    )[0]!.id;
    const goal = (
      await db.sql<{ id: string }>`insert into orbit.goals (user_id, kind, title)
      values (${u}::uuid, 'recruiting', 'PM') returning id`
    )[0]!.id;
    const th = (
      await db.sql<{ id: string }>`insert into orbit.threads (user_id, provider, external_id)
      values (${u}::uuid, 'gmail', 'x') returning id`
    )[0]!.id;
    const chat = (
      await db.sql<{ id: string }>`insert into orbit.chats (user_id, person_id, stage)
      values (${u}::uuid, ${p2}::uuid, 'identified') returning id`
    )[0]!.id;
    await t.pg.exec(`
      insert into orbit.sessions (user_id, refresh_hash, expires_at) values ('${u}', 'h-${u}', now() + interval '1 day');
      insert into orbit.oauth_states (state, code_verifier, redirect_to, user_id, scopes, expires_at)
        values ('s-${u}', 'v', 'r', '${u}', '{}', now());
      insert into orbit.login_codes (code_hash, user_id, expires_at) values ('c-${u}', '${u}', now());
      insert into orbit.extension_codes (code_hash, user_id, expires_at) values ('x-${u}', '${u}', now());
      insert into orbit.extension_tokens (user_id, token_hash, version) values ('${u}', 't-${u}', '1.0.0');
      insert into orbit.extension_people (user_id, person_id) values ('${u}', '${p2}');
      insert into orbit.person_identities (user_id, person_id, kind, value_norm, source)
        values ('${u}', '${p1}', 'email', 'me-${u}@x.com', 'google');
      insert into orbit.affiliations (user_id, person_id, org_id, kind, source) values ('${u}', '${p2}', '${org}', 'employment', 't');
      insert into orbit.merge_suggestions (user_id, person_a, person_b, score, features) values ('${u}', '${a}', '${b}', 0.7, '{}');
      insert into orbit.do_not_merge (user_id, person_a, person_b) values ('${u}', '${a}', '${b}');
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, sent_at)
        values ('${u}', '${th}', 'gmail', 'm', 'in', now());
      insert into orbit.calendar_events (user_id, external_id, start_at) values ('${u}', 'e', now());
      insert into orbit.ties (user_id, a_person_id, b_person_id, kind, weight, confidence)
        values ('${u}', '${a}', '${b}', 'email_cc', 0.5, 0.8);
      insert into orbit.blocked_pairs (user_id, a_person_id, b_person_id) values ('${u}', '${a}', '${b}');
      insert into orbit.tie_scores (user_id, person_id, score, band, features, contributions, model_version)
        values ('${u}', '${p2}', 50, 'Warm', '{}', '{}', 'tie-v1');
      insert into orbit.tie_labels (user_id, person_id, closeness) values ('${u}', '${p2}', 4);
      insert into orbit.stage_events (user_id, chat_id, to_stage, status, actor) values ('${u}', '${chat}', 'identified', 'applied', 'user');
      insert into orbit.drafts (user_id, person_id, channel, kind, body) values ('${u}', '${p2}', 'gmail', 'first_touch', 'hi');
      insert into orbit.notes (user_id, source, occurred_at, raw_text) values ('${u}', 'chat', now(), 'n');
      insert into orbit.uploads (user_id, kind, text) values ('${u}', 'resume', 'r');
      insert into orbit.user_notify (user_id, phone_e164, phone_country, sms_on) values ('${u}', '+14155550123', 'US', true);
      insert into orbit.user_files (user_id, kind, name, mime_type, size, bytes) values ('${u}', 'resume', 'Resume.pdf', 'application/pdf', 4, '\\x25504446');
      insert into orbit.facts (user_id, person_id, type, text) values ('${u}', '${p2}', 'role', 'PM');
      insert into orbit.dossiers (user_id, person_id, status) values ('${u}', '${p2}', 'ready');
      insert into orbit.research_cache (user_id, key, provider, response, expires_at) values ('${u}', 'k', 'exa', '{}', now());
      insert into orbit.recommendations (user_id, goal_id, candidate, source, rank, batch_id)
        values ('${u}', '${goal}', '{}', 'exa', 0.5, gen_random_uuid());
      insert into orbit.intro_requests (user_id, path, path_score, rank) values ('${u}', '[]', 0.3, 1);
      insert into orbit.memories (user_id, kind, text, source) values ('${u}', 'preference', 't', 'chat');
      insert into orbit.suggestions (user_id, kind, reason_text, dedupe_key, expires_at) values ('${u}', 'needs_you', 'q', 'k', now());
      insert into orbit.notifications (user_id, kind, title) values ('${u}', 'system', 't');
      insert into orbit.draft_edits (user_id, kind, before, after, distance) values ('${u}', 'bump', 'a b', 'a', 1);
      insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd) values ('${u}', 'anthropic', 'x', 1, 0.01);
      insert into orbit.job_runs (queue, user_id, kind, status) values ('orbit_sync', '${u}', 'noop', 'ok');
      insert into orbit.audit_log (user_id, actor, action) values ('${u}', 'user', 'x');
      insert into orbit.emails_sent (user_id, day, lane, kind) values ('${u}', '2027-01-01', 'idea', 'first');
      insert into orbit.seen_hours (user_id, hour) values ('${u}', now());
      insert into orbit.facet_assertions (user_id, person_id, kind, value, positive, source) values ('${u}', '${p2}', 'place', 'Austin', true, 'census');
      insert into orbit.search_census (user_id, seen) values ('${u}', 10);
      insert into orbit.search_census_schools (user_id, school, seen) values ('${u}', 'Stanford University', 3);
      insert into orbit.search_labels (user_id, person_id, ask_hash, ask, verdict) values ('${u}', '${p2}', 'h', 'a', 'yes');
      insert into orbit.profile_reads (user_id, person_id, about) values ('${u}', '${p2}', 'About');
      insert into orbit.profile_requests (user_id, person_id) values ('${u}', '${p2}');
      insert into orbit.claude_batch_requests (user_id, task, model, request, params, handler) values ('${u}', 'compose', 'm', '{}', '{}', 'compose.cadence');
      insert into orbit.facet_scans (user_id, kind, value, complete) values ('${u}', 'company', 'Stripe', true);
      insert into orbit.source_states (user_id, source, state) values ('${u}', 'instagram', 'on');
      insert into orbit.social_links (user_id, platform, account_id, person_id, via) values ('${u}', 'instagram', 'ig_ann', '${p2}', 'proof');
      insert into orbit.social_match_asks (user_id, platform, account_id, person_id, score) values ('${u}', 'instagram', 'ig_ann2', '${p2}', 0.7);
      insert into orbit.social_not_same (user_id, platform, account_id, person_id) values ('${u}', 'instagram', 'ig_ann3', '${p2}');
      insert into orbit.social_lookups (user_id, platform, target_person_id, target_account_id) values ('${u}', 'instagram', '${p2}', 'ig_ann');
      insert into orbit.text_days (user_id, person_id, day, in_count, out_count) values ('${u}', '${p2}', '2026-11-01', 1, 1);
      insert into orbit.dead_letters (queue, message) values ('orbit_sync', '{"kind":"x","userId":"${u}"}');
      insert into orbit.role_profiles (user_id, profile, evidence_hash, wants_hash) values ('${u}', '{}', 'e', 'w');
      insert into orbit.role_searches (id, user_id, evidence_hash, wants_hash) values ('00000000-0000-4000-8000-0000000000a1', '${u}', 'e', 'w');
      insert into orbit_private.jobs (id, source, external_id, company_key, company_name, title, title_key, url)
        values ('00000000-0000-4000-8000-0000000000a2', 'greenhouse', 'del-1', 'acme', 'Acme', 'Analyst', 'analyst', 'https://example.com/j/1');
      insert into orbit.role_matches (user_id, job_id, search_id, evidence_hash) values ('${u}', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a1', 'e');
      insert into orbit.role_watches (user_id, company_key, company_name) values ('${u}', 'acme', 'Acme');
      insert into orbit.role_source_reads (user_id, source, query_key) values ('${u}', 'linkedin', 'q');
      insert into orbit.warmups (id, user_id, person_id, status, comment) values ('00000000-0000-4000-8000-0000000000b1', '${u}', '${p2}', 'running', 'Did that hold once the team grew?');
      insert into orbit.warmup_steps (user_id, warmup_id, seq, kind, due_at) values ('${u}', '00000000-0000-4000-8000-0000000000b1', 1, 'view_profile', now());
      insert into orbit.warmup_actions (user_id, person_id, kind, account) values ('${u}', '${p2}', 'view_profile', 'acc-li');
      insert into orbit.comment_settings (user_id) values ('${u}');
      insert into orbit.memberships (user_id, status) values ('${u}', 'code') on conflict (user_id) do update set status = 'code';
      insert into orbit.comment_posts (user_id, post_id, author_name, body, score, status) values ('${u}', 'urn:li:activity:1', 'A Person', 'We are hiring interns', 50, 'ready');
      insert into orbit.comment_runs (user_id, searched, found, kept, drafted) values ('${u}', 3, 2, 1, 1);
      insert into orbit.linkedin_connects (user_id, target, person_id, status) values ('${u}', 'in:ann', '${p2}', 'sent');
      insert into orbit.action_dismissals (user_id, person_id, action_key, kind) values ('${u}', '${p2}', 'first:${p2}', 'email');
      insert into orbit.chat_feedback (user_id, conversation_id, turn_id, rating, context)
        values ('${u}', 'conv_1', 'toolu_1', -1, '{"question":"who do I know at Stripe"}');
      insert into orbit.feedback (id, user_id, text) values ('00000000-0000-4000-8000-0000000000fb', '${u}', 'love the map');
      insert into orbit.feedback_shots (feedback_id, user_id, place, mime_type, w, h, bytes)
        values ('00000000-0000-4000-8000-0000000000fb', '${u}', 1, 'image/png', 1, 1, '\\x89');
      insert into orbit.group_members (group_slug, user_id, status, verified_by, joined_at)
        values ('berkeley', '${u}', 'member', 'email', now());
      insert into orbit.profile_marks (user_id, mark_key, kind, tier) values ('${u}', 'heard_back', 'earned', 1);
      insert into orbit.connected_apps (id, user_id, grant_id, client_id, client_name, redirect_uri)
        values ('00000000-0000-4000-8000-0000000000f1', '${u}', 'g1', 'c1', 'Claude', 'https://claude.ai/api/mcp/auth_callback');
      insert into orbit_private.connect_oauth (model, id_hash, user_id, grant_id, payload)
        values ('Grant', 'h1', '${u}', 'g1', '{"accountId":"${u}"}');
      insert into orbit_private.connect_requests (uid, client_id, client_name, redirect_uri, expires_at, user_id, decision)
        values ('r1', 'c1', 'Claude', 'https://claude.ai/api/mcp/auth_callback', now(), '${u}', 'allowed');
      insert into orbit_private.connect_sends (user_id, app_id, code_hash, items, expires_at)
        values ('${u}', '00000000-0000-4000-8000-0000000000f1', 'h2', '[]', now());
      insert into orbit_private.connect_calls (user_id, app_id, tool, ms, ok)
        values ('${u}', '00000000-0000-4000-8000-0000000000f1', 'get_today', 12, true);
      insert into orbit.action_items (user_id, person_id, text) values ('${u}', '${p2}', 'Send the deck');
      insert into orbit.target_companies (user_id, name_raw) values ('${u}', 'Stripe');
      insert into orbit.target_plans (user_id, target_company_id) values ('${u}', gen_random_uuid());
      insert into orbit.send_batches (user_id, person_ids) values ('${u}', array['${p2}']::uuid[]);
      insert into orbit.briefs (user_id, kind, brief_date) values ('${u}', 'daily', '2026-12-20');
      insert into orbit.chat_conversations (id, user_id) values ('00000000-0000-4000-8000-0000000000e1', '${u}');
      insert into orbit.chat_messages (user_id, conversation_id, seq, role, content)
        values ('${u}', '00000000-0000-4000-8000-0000000000e1', 1, 'user', '"who do I know at Stripe"');
      insert into orbit.chat_actions (user_id, conversation_id, action_id, tool_name, status)
        values ('${u}', '00000000-0000-4000-8000-0000000000e1', 'toolu_1', 'search_people', 'done');
      insert into orbit.group_threads (id, group_slug, user_id, track, company, company_key, title)
        values ('00000000-0000-4000-8000-0000000000d1', 'berkeley', '${u}', 'banking', 'Goldman Sachs', 'goldman sachs', 'Goldman Sachs 2027');
      insert into orbit.group_posts (id, thread_id, group_slug, user_id, body)
        values ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000d1', 'berkeley', '${u}', 'Superday was two rounds');
      insert into orbit.group_post_votes (post_id, user_id) values ('00000000-0000-4000-8000-0000000000d2', '${u}');
      insert into orbit.group_post_reports (post_id, user_id, reason) values ('00000000-0000-4000-8000-0000000000d2', '${u}', 'spam');
      insert into orbit.group_bounties (id, group_slug, user_id, ask, reward, expires_at)
        values ('00000000-0000-4000-8000-0000000000d3', 'berkeley', '${u}', 'An intro to someone at Stripe', 20, now() + interval '7 days');
      insert into orbit.group_bounty_offers (bounty_id, user_id, note) values ('00000000-0000-4000-8000-0000000000d3', '${u}', 'I know a PM there');
      insert into orbit.reputation_events (user_id, group_slug, delta, kind, ref)
        values ('${u}', 'berkeley', 2, 'post_helpful', '00000000-0000-4000-8000-0000000000d2');
    `);
    // what is kept outside the tables with a user_id column (launch audit item 11): the chat's spend and usage under
    // `user:<uuid>`, the sign-in link of the student's own Unipile account, the friend tables, the launch switches,
    // and another student's audit row that names them
    const [lo, hi] = [u, other].sort();
    await t.pg.exec(`
      insert into public.orbit_proxy_spend (subject, usd, requests) values
        ('user:${u}', 1.5, 9), ('user:${u}:2026-11-29', 0.5, 3), ('user:${u}:m:2026-11', 1.5, 9),
        ('user:${other}', 2, 4), ('user:${other}:2026-11-29', 2, 4), ('global:2026-11-29', 2.5, 7);
      insert into orbit_private.claude_usage (subject, call, model, usd) values
        ('user:${u}:2026-11-29', 'chat', 'claude-opus-5-5', 0.5), ('user:${other}:2026-11-29', 'chat', 'claude-opus-5-5', 2);
      insert into orbit.integration_accounts (user_id, provider, external_account_id, status) values
        ('${u}', 'linkedin', 'unipile-li-mine', 'active'), ('${u}', 'instagram', 'unipile-ig-mine', 'active'),
        ('${other}', 'linkedin', 'unipile-li-theirs', 'active');
      insert into public.orbit_unipile_links (ref, account_id) values
        ('orbit_ref_mine', 'unipile-li-mine'), ('orbit_ref_mine_ig', 'unipile-ig-mine'),
        ('orbit_ref_theirs', 'unipile-li-theirs');
      insert into orbit.friend_invites (from_user_id, code, expires_at) values ('${u}', 'code-${u}', now() + interval '1 day');
      insert into orbit.friendships (id, a, b, status, requested_by, ended_by)
        values ('00000000-0000-4000-8000-0000000000c1', '${lo}', '${hi}', 'active', '${u}', '${u}');
      insert into orbit.friend_share_settings (friendship_id, owner_user_id) values
        ('00000000-0000-4000-8000-0000000000c1', '${u}'), ('00000000-0000-4000-8000-0000000000c1', '${other}');
      insert into orbit_private.source_launch (source, offered, changed_by, changed_at) values ('instagram', false, '${u}', now())
        on conflict (source) do update set changed_by = excluded.changed_by;
      insert into orbit_private.feature_launch (feature, offered, changed_by, changed_at) values ('roles', false, '${u}', now())
        on conflict (feature) do update set changed_by = excluded.changed_by;
      insert into orbit.audit_log (user_id, actor, action, target_id, details)
        values ('${other}', 'user', 'friend.accept', '${u}', '{"friend":"${u}"}');
      insert into orbit.people (id, user_id, display_name, name_norm) values ('00000000-0000-4000-8000-0000000000c2', '${other}', 'Cy', 'cy');
      insert into orbit.drafts (user_id, person_id, channel, kind, body, via) values
        ('${other}', '00000000-0000-4000-8000-0000000000c2', 'gmail', 'forward_intro', 'hi',
         '{"friendAskId":"ask-1","askerUserId":"${u}"}');
      insert into orbit.group_bounties (id, group_slug, user_id, ask, reward, expires_at)
        values ('00000000-0000-4000-8000-0000000000d4', 'berkeley', '${other}', 'An intro to someone at Figma', 20, now() + interval '7 days');
      insert into orbit.group_bounty_claims (id, bounty_id, group_slug, asker_user_id, user_id, note)
        values ('00000000-0000-4000-8000-0000000000d5', '00000000-0000-4000-8000-0000000000d4', 'berkeley', '${other}', '${u}', 'I know one');
      insert into orbit.group_bounty_messages (claim_id, user_id, body) values
        ('00000000-0000-4000-8000-0000000000d5', '${u}', 'I know one'), ('00000000-0000-4000-8000-0000000000d5', '${other}', 'Thank you');
      insert into orbit.group_bounty_reports (bounty_id, user_id, reason) values ('00000000-0000-4000-8000-0000000000d4', '${u}', 'spam');
      insert into orbit.composio_calls (user_id, day, calls) values ('${u}', current_date, 3);
      insert into orbit.bounty_chats (user_id, claim_id, bounty_id, group_slug, role, other_user_id, other_name, ask, last_text, unread) values
        ('${u}', '00000000-0000-4000-8000-0000000000d5', '00000000-0000-4000-8000-0000000000d4', 'berkeley', 'helper', '${other}', 'Cy', 'An intro', 'Thank you', 1),
        ('${other}', '00000000-0000-4000-8000-0000000000d5', '00000000-0000-4000-8000-0000000000d4', 'berkeley', 'asker', '${u}', 'Ann', 'An intro', 'I know one', 1);
      insert into orbit.suggestions (user_id, kind, reason_text, dedupe_key, payload, expires_at) values
        ('${other}', 'friend_ask', 'ask them', 'friend_ask:${u}:p1', '{"friendUserId":"${u}"}', now()),
        ('${other}', 'needs_you', 'q', 'k-other', '{}', now());
    `);
    await db.sql`select orbit.enqueue('orbit_sync', ${{ kind: 'noop', userId: u, payload: {} }}::jsonb)`;
    await db.sql`select orbit.enqueue('orbit_sync', ${{ kind: 'noop', userId: other, payload: {} }}::jsonb)`;
    await db.sql`insert into orbit.job_runs (queue, user_id, kind, status) values ('orbit_sync', ${other}::uuid, 'noop', 'ok')`;

    const tables = await db.sql<{ table_name: string }>`
      select c.table_name from information_schema.columns c
      join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name
      where c.table_schema = 'orbit' and c.column_name = 'user_id' and b.table_type = 'BASE TABLE'`;
    // every table with a user_id column holds at least one row for the user before the delete
    for (const { table_name } of tables) {
      const rows = await db.query(`select 1 from orbit.${table_name} where user_id = $1`, [u]);
      expect(rows.length, table_name).toBeGreaterThan(0);
    }

    await db.sql`select orbit.delete_user(${u}::uuid)`;

    for (const { table_name } of tables) {
      const rows = await db.query(`select 1 from orbit.${table_name} where user_id = $1`, [u]);
      expect(rows, table_name).toHaveLength(0);
    }
    expect(await db.sql`select 1 from orbit.users where id = ${u}::uuid`).toHaveLength(0);
    expect(await db.sql`select 1 from vault.secrets where id = ${sid}::uuid`).toHaveLength(0);
    expect(await db.sql`select 1 from orbit.dead_letters where message->>'userId' = ${u}`).toHaveLength(0);
    const jobs = await db.sql<{ uid: string }>`select message->>'userId' as uid from pgmq.q_orbit_sync`;
    expect(jobs.map((j) => j.uid)).not.toContain(u);
    expect(jobs.map((j) => j.uid)).toContain(other);
    expect(await db.sql`select 1 from orbit.job_runs where user_id = ${other}::uuid`).toHaveLength(1);
    expect(await db.sql`select 1 from orbit.users where id = ${other}::uuid`).toHaveLength(1);

    // the sweep (launch audit item 11): no row of any table in Orbit's schemas, the queues or the vault still names
    // the user, in any column of any type, whatever the column is called
    const everyTable = await db.sql<{ table_schema: string; table_name: string }>`
      select table_schema, table_name from information_schema.tables
       where table_schema in ('orbit', 'orbit_private', 'public', 'pgmq', 'vault') and table_type = 'BASE TABLE'
       order by 1, 2`;
    expect(everyTable.length).toBeGreaterThan(100);
    const mentions = async (id: string) => {
      const found: string[] = [];
      for (const { table_schema, table_name } of everyTable) {
        const [r] = await db.query<{ n: number }>(
          `select count(*)::int as n from "${table_schema}"."${table_name}" t where to_jsonb(t)::text like $1`,
          [`%${id}%`],
        );
        if (r!.n > 0) found.push(`${table_schema}.${table_name}`);
      }
      return found;
    };
    expect(await mentions(u)).toEqual([]);
    // the sweep does see: the other student is still named where they should be
    const kept = await mentions(other);
    for (const name of [
      'orbit.users',
      'orbit.job_runs',
      'orbit.integration_accounts',
      'orbit_private.claude_usage',
      'public.orbit_proxy_spend',
      'pgmq.q_orbit_sync',
    ])
      expect(kept).toContain(name);
    // what was the other student's alone is untouched: their spend, their usage, their Unipile sign-in link
    expect(
      await db.sql`select subject from public.orbit_proxy_spend where subject not like ${`user:${other}%`} order by 1`,
    ).toEqual([{ subject: 'global:2026-11-29' }]);
    expect(
      await db.sql`select subject from public.orbit_proxy_spend where subject like ${`user:${other}%`}`,
    ).toHaveLength(2);
    expect(await db.sql`select ref from public.orbit_unipile_links order by 1`).toEqual([
      { ref: 'orbit_ref_theirs' },
    ]);
    // the other student's own audit row stays, without the deleted student's id
    expect(
      await db.sql`select target_id, details from orbit.audit_log where user_id = ${other}::uuid and action = 'friend.accept'`,
    ).toEqual([{ target_id: null, details: { friend: 'deleted-user' } }]);
    expect(await db.sql`select via from orbit.drafts where user_id = ${other}::uuid`).toEqual([
      { via: { friendAskId: 'ask-1', askerUserId: 'deleted-user' } },
    ]);
    expect(await db.sql`select kind from orbit.suggestions where user_id = ${other}::uuid`).toEqual([
      { kind: 'needs_you' },
    ]);
  });

  it("plan 43: takes the student's own Instagram account out of the shared graph and keeps it out", async () => {
    const db = t.db;
    const u = await makeUser(db);
    const other = await makeUser(db);
    await db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, social_account_id, status)
      values (${u}::uuid, 'instagram', 'unipile-ig-1', 'ig-me', 'active')`;
    await db.sql`insert into orbit.social_accounts (platform, account_id, username, kind)
      values ('instagram', 'ig-me', 'me.myself', 'person'), ('instagram', 'ig-friend', 'friend', 'person')`;
    await db.sql`insert into orbit.social_follows (platform, follower_id, followed_id, owner_user_id)
      values ('instagram', 'ig-me', 'ig-friend', ${u}::uuid),
             ('instagram', 'ig-friend', 'ig-me', null),
             ('instagram', 'ig-friend', 'ig-x', ${other}::uuid)`;
    await db.sql`insert into orbit.social_list_reads (platform, account_id, list, read_by, ended)
      values ('instagram', 'ig-me', 'followers', ${other}::uuid, true),
             ('instagram', 'ig-friend', 'following', ${u}::uuid, true)`;

    await db.sql`select orbit.delete_user(${u}::uuid)`;

    expect(await db.sql`select 1 from orbit.social_accounts where account_id = 'ig-me'`).toHaveLength(0);
    expect(
      await db.sql`select 1 from orbit.social_follows where follower_id = 'ig-me' or followed_id = 'ig-me'`,
    ).toHaveLength(0);
    expect(await db.sql`select 1 from orbit.social_list_reads where account_id = 'ig-me'`).toHaveLength(0);
    // someone else's account and lists stay; the deleted student is no longer named as a reader
    expect(await db.sql`select 1 from orbit.social_accounts where account_id = 'ig-friend'`).toHaveLength(1);
    expect(
      await db.sql`select 1 from orbit.social_follows where owner_user_id = ${other}::uuid`,
    ).toHaveLength(1);
    const [read] = await db.sql<{ read_by: string | null }>`
      select read_by from orbit.social_list_reads where account_id = 'ig-friend'`;
    expect(read!.read_by).toBeNull();
    // and is suppressed, so a later read by another student does not store it again
    expect(await db.sql`select reason from orbit.social_suppressed where account_id = 'ig-me'`).toEqual([
      { reason: 'deleted_user' },
    ]);
  });
});

describe('orbit.health (§16)', () => {
  it('returns dead letters in 24 h, depth and oldest age per queue, needs_reauth users and stuck backfills', async () => {
    const u = await makeUser(t.db);
    const v = await makeUser(t.db);
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, status, sync_state)
      values (${u}::uuid, 'google', 'needs_reauth', '{}'),
             (${v}::uuid, 'google', 'active', ${{ gmail: { backfill: { phase: 'deep', done: 10, total: 100 } } }}::jsonb)`;
    // back-date past the touch trigger
    await t.pg.exec(`set session_replication_role = replica;
      update orbit.integration_accounts set updated_at = now() - interval '2 hours' where user_id = '${v}';
      set session_replication_role = origin;`);
    await t.db.sql`insert into orbit.dead_letters (queue, message) values ('orbit_send', '{}')`;
    const [{ h }] = (await t.db.sql<{ h: Record<string, unknown> }>`select orbit.health() as h`) as [
      { h: Record<string, unknown> },
    ];
    expect(Object.keys(h).sort()).toEqual(
      [
        'dead_letters_24h',
        'generated_at',
        'job_errors_24h',
        'needs_reauth',
        'orphaned_runs',
        'queues',
        'scores_oldest_hours',
        'stuck_backfills',
        // plan 35 E1, E5 (20261122_orbit_unipile_park.sql)
        'unipile_orphans',
        'unipile_reconciled_at',
        'linkedin_parked',
      ].sort(),
    );
    expect(h.dead_letters_24h).toBeGreaterThanOrEqual(1);
    expect(h.needs_reauth).toBeGreaterThanOrEqual(1);
    expect(h.stuck_backfills).toBeGreaterThanOrEqual(1);
    const queues = h.queues as { queue: string; depth: number; visible: number; oldest_age_sec: number }[];
    expect(queues.map((q) => q.queue)).toEqual([
      'orbit_send',
      'orbit_classify',
      'orbit_sync',
      'orbit_cadence',
      'orbit_import',
      'orbit_extension',
      'orbit_score',
      'orbit_enrich',
    ]);
    for (const q of queues) {
      expect(typeof q.depth).toBe('number');
      expect(typeof q.oldest_age_sec).toBe('number');
    }
  });

  it('health_snapshot writes the snapshot to the audit log as system', async () => {
    await t.db.sql`select orbit.health_snapshot()`;
    const rows = await t.db.sql<{ actor: string; details: { queues: unknown[] } }>`
      select actor, details from orbit.audit_log where action = 'health.snapshot'`;
    expect(rows.at(-1)!.actor).toBe('system');
    expect(rows.at(-1)!.details.queues).toHaveLength(8);
  });

  it('the dashboard views answer', async () => {
    const u = await makeUser(t.db);
    await t.db.sql`insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd)
      values (${u}::uuid, 'anthropic', 'compose', 1000, 0.25), (${u}::uuid, 'anthropic', 'compose', 1000, 0.5)`;
    const costs = await t.db.sql<{ provider: string; cost_usd: string }>`
      select provider, cost_usd::text from orbit.v_costs where provider = 'anthropic'`;
    expect(Number(costs[0]!.cost_usd)).toBeGreaterThanOrEqual(0.75);
    const p = (
      await t.db.sql<{ id: string }>`insert into orbit.people (user_id, display_name, name_norm)
      values (${u}::uuid, 'Ann', 'ann') returning id`
    )[0]!.id;
    await t.db
      .sql`insert into orbit.drafts (user_id, person_id, channel, kind, body, status, sent_at, replied_at, reply_class, variant)
      values (${u}::uuid, ${p}::uuid, 'gmail', 'first_touch', 'hi', 'sent', now() - interval '3 days', now(), 'interested', 'A'),
             (${u}::uuid, ${p}::uuid, 'gmail', 'first_touch', 'hi', 'sent', now() - interval '3 days', null, null, 'A')`;
    const rates = await t.db.sql<{ sent: number; replied: number; replied_positive: number }>`
      select sent::int, replied::int, replied_positive::int from orbit.v_reply_rates where variant = 'A'`;
    expect(rates[0]).toEqual({ sent: 2, replied: 1, replied_positive: 1 });
    const depth = await t.db.sql`select * from orbit.v_queue_depth`;
    expect(depth).toHaveLength(8);
  });
});
