/**
 * The text of Gmail messages Orbit stored without it (ingest/fillBodies.ts): POST /messages/fill for the threads a
 * page shows, the one-time sync.gmail.fill_bodies pass per user, and the job ingest queues for a networking thread
 * it could not read in full. Networking threads only; only messages with no text are written; Gmail reads counted.
 */
import { stripQuotedReply } from '@orbit/core/text/email';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../functions/_shared/db.ts';
import { gmailApi } from '../../functions/_shared/gmail.ts';
import { googleClient } from '../../functions/_shared/googleApi.ts';
import { FILL_BATCH, FILL_JOB } from '../../functions/_shared/ingest/fillBodies.ts';
import { ingestGmail } from '../../functions/_shared/ingest/gmail.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { memoryTake, type Take } from '../../functions/_shared/ratelimit.ts';
import { FILL_THREADS_PER_DAY, FILL_THREADS_PER_MINUTE } from '../../functions/orbit-api/routes/messages.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import { api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { FakeGoogle, type MailSpec, virtualTime } from '../helpers/fakeApis.ts';
import { clearQueues, connectedUser, drain, fakeTokens, jobRuns } from '../helpers/ingest.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await clearQueues(t);
});

const DAY = 86_400_000;
const isoAgo = (ms: number, from = Date.now()) => new Date(from - ms).toISOString();

const LONG = 'Hi Sam,\n\nThanks for the chat last week. Happy to intro you to Priya.\n\nBest,\nMaya';
const QUOTED = `${LONG}\n\nOn Mon, Oct 5, 2026 at 9:00 AM Sam Rivera <sam@example.com> wrote:\n> Could we talk?\n> Thanks`;

/** A thread stored as ingest leaves it: its messages with no text (unless given), networking or not. */
async function seedThread(
  db: Db,
  userId: string,
  o: {
    ext: string;
    networking?: boolean;
    lastAt?: string;
    messages: { id: string; body?: string | null; snippet?: string | null }[];
  },
): Promise<string> {
  const at = o.lastAt ?? isoAgo(2 * DAY);
  const [th] = await db.sql<{ id: string }>`
    insert into orbit.threads (user_id, provider, external_id, subject, first_at, last_at, message_count, is_networking)
    values (${userId}::uuid, 'gmail', ${o.ext}, 'Coffee chat', ${at}::timestamptz, ${at}::timestamptz,
            ${o.messages.length}::int, ${o.networking ?? true})
    returning id`;
  for (const m of o.messages)
    await db.sql`
      insert into orbit.messages (user_id, thread_id, provider, external_id, direction, from_addr, sent_at, subject,
                                  snippet, body_text)
      values (${userId}::uuid, ${th!.id}::uuid, 'gmail', ${m.id}, 'in', 'maya@example.com', ${at}::timestamptz,
              'Coffee chat', ${m.snippet ?? null}, ${m.body ?? null})`;
  return th!.id;
}

const mail = (id: string, threadId: string, body: string, o: Partial<MailSpec> = {}): MailSpec => ({
  id,
  threadId,
  from: 'Maya Chen <maya@example.com>',
  to: ['sam@example.com'],
  subject: 'Coffee chat',
  body,
  at: isoAgo(2 * DAY),
  ...o,
});

const bodyOf = (db: Db, userId: string, ext: string) =>
  db.sql<{ body_text: string | null; snippet: string | null; updated_at: string }>`
    select body_text, snippet, updated_at::text as updated_at from orbit.messages
     where user_id = ${userId}::uuid and external_id = ${ext}`.then((r) => r[0]);

const threadReads = (g: FakeGoogle) => g.calls.filter((c) => c.url.includes('/threads/'));

function route(google: FakeGoogle, take: Take = memoryTake()) {
  const net = fakeNet();
  const call = api(t, net, { take, agent: { env: {}, fetch: google.fetch, tokens: fakeTokens() } });
  return (token: string, threadIds: unknown) =>
    call<Record<string, unknown>>('/messages/fill', token, { threadIds });
}

describe('POST /messages/fill', () => {
  it('reads the thread once and fills only the messages with no text, as ingest would have stored them', async () => {
    const { userId, token } = await signedInUser(t);
    const google = new FakeGoogle(virtualTime(Date.now()));
    google.add(
      mail('fill-a1', 'gt-a', QUOTED),
      mail('fill-a2', 'gt-a', 'Something else entirely'),
      mail('fill-a3', 'gt-a', '<p>See you <b>Thursday</b> at noon.</p>', { html: true }),
    );
    const thread = await seedThread(t.db, userId, {
      ext: 'gt-a',
      messages: [
        { id: 'fill-a1' },
        { id: 'fill-a2', body: 'Kept as it was', snippet: 'kept' },
        { id: 'fill-a3' },
      ],
    });
    const before = await bodyOf(t.db, userId, 'fill-a1');
    await new Promise((r) => setTimeout(r, 5));
    const r = await route(google)(token, [thread]);
    expect(r.status).toBe(200);
    expect(r.body.filled).toBe(2);
    expect(threadReads(google)).toHaveLength(1);
    expect(threadReads(google)[0]!.url).toContain('format=full');

    const a1 = await bodyOf(t.db, userId, 'fill-a1');
    // the quoted reply is gone, as ingest strips it
    expect(a1!.body_text).toBe(stripQuotedReply(QUOTED));
    expect(a1!.body_text).not.toContain('Could we talk');
    expect(a1!.snippet).toBe(QUOTED.slice(0, 80));
    // updated_at moves, so the next /sync/pull brings the text down
    expect(a1!.updated_at > before!.updated_at).toBe(true);
    // a message that had its text keeps it
    expect(await bodyOf(t.db, userId, 'fill-a2')).toMatchObject({
      body_text: 'Kept as it was',
      snippet: 'kept',
    });
    // HTML is read as text
    expect((await bodyOf(t.db, userId, 'fill-a3'))!.body_text).toMatch(/See you\s+Thursday\s+at noon\./);

    // the filled messages come back as /sync/pull shapes them
    const msgs = r.body.messages as Record<string, unknown>[];
    expect(msgs).toHaveLength(2);
    expect(msgs.map((m) => m.externalMessageId).sort()).toEqual(['fill-a1', 'fill-a3']);
    expect(msgs[0]).toMatchObject({ threadId: thread, direction: 'inbound', bodyText: expect.any(String) });
    expect(msgs[0]).not.toHaveProperty('embedding');

    // asked again: nothing is missing, so Gmail is not read
    const again = await route(google)(token, [thread]);
    expect(again.body).toEqual({ filled: 0, messages: [] });
    expect(threadReads(google)).toHaveLength(1);
  });

  it('never reads a thread that is not a networking thread, or that is someone else’s', async () => {
    const me = await signedInUser(t);
    const other = await signedInUser(t);
    const google = new FakeGoogle(virtualTime(Date.now()));
    google.add(mail('fill-b1', 'gt-b', LONG), mail('fill-c1', 'gt-c', LONG));
    const personal = await seedThread(t.db, me.userId, {
      ext: 'gt-b',
      networking: false,
      messages: [{ id: 'fill-b1' }],
    });
    const theirs = await seedThread(t.db, other.userId, { ext: 'gt-c', messages: [{ id: 'fill-c1' }] });
    const r = await route(google)(me.token, [personal, theirs]);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ filled: 0, messages: [] });
    expect(threadReads(google)).toHaveLength(0);
    expect((await bodyOf(t.db, me.userId, 'fill-b1'))!.body_text).toBeNull();
    expect((await bodyOf(t.db, other.userId, 'fill-c1'))!.body_text).toBeNull();
  });

  it('counts each thread it reads against the student’s Gmail limits, and stops before reading when over', async () => {
    const { userId, token } = await signedInUser(t);
    const google = new FakeGoogle(virtualTime(Date.now()));
    google.add(mail('fill-d1', 'gt-d', LONG), mail('fill-e1', 'gt-e', LONG));
    const d = await seedThread(t.db, userId, { ext: 'gt-d', messages: [{ id: 'fill-d1' }] });
    const e = await seedThread(t.db, userId, { ext: 'gt-e', messages: [{ id: 'fill-e1' }] });
    const fillKeys: string[] = [];
    const inner = memoryTake();
    const counting: Take = async (bs) => {
      fillKeys.push(...bs.filter((b) => b.key.startsWith('fill:')).map((b) => b.key));
      return inner(bs);
    };
    expect((await route(google, counting)(token, [d, e])).body.filled).toBe(2);
    // one minute count and one day count per thread read, with the limits of the route
    expect(fillKeys.filter((k) => k.startsWith('fill:min:'))).toHaveLength(2);
    expect(fillKeys.filter((k) => k.startsWith('fill:day:'))).toHaveLength(2);
    expect(FILL_THREADS_PER_MINUTE * 40).toBeLessThanOrEqual(1200);
    expect(FILL_THREADS_PER_DAY).toBeGreaterThan(FILL_THREADS_PER_MINUTE);

    // over the minute's count: 429, and Gmail is not read
    const f = await seedThread(t.db, userId, { ext: 'gt-f', messages: [{ id: 'fill-f1' }] });
    google.add(mail('fill-f1', 'gt-f', LONG));
    const reads = threadReads(google).length;
    const full: Take = async (bs) => {
      const over = bs.find((b) => b.key.startsWith('fill:min:'));
      return over ? { allowed: false, over: over.key } : { allowed: true };
    };
    const r = await route(google, full)(token, [f]);
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ error: { code: 'rate_limited' } });
    expect(threadReads(google)).toHaveLength(reads);
    expect((await bodyOf(t.db, userId, 'fill-f1'))!.body_text).toBeNull();
  });

  it('says why when Google is not connected or wants a new sign-in, without reading anything', async () => {
    const google = new FakeGoogle(virtualTime(Date.now()));
    google.add(mail('fill-g1', 'gt-g', LONG));
    const call = route(google);

    const off = await signedInUser(t);
    const offThread = await seedThread(t.db, off.userId, { ext: 'gt-g', messages: [{ id: 'fill-g1' }] });
    await t.db
      .sql`delete from orbit.integration_accounts where user_id = ${off.userId}::uuid and provider = 'google'`;
    const r1 = await call(off.token, [offThread]);
    expect(r1.status).toBe(409);
    expect(r1.body).toMatchObject({ error: { code: 'not_connected' } });

    const noGmail = await signedInUser(t, {
      scopes: ['openid', 'https://www.googleapis.com/auth/calendar.readonly'],
    });
    const r2 = await call(noGmail.token, [offThread]);
    expect(r2.body).toMatchObject({ error: { code: 'not_connected' } });

    const stale = await signedInUser(t);
    await t.db.sql`
      update orbit.integration_accounts set status = 'needs_reauth' where user_id = ${stale.userId}::uuid and provider = 'google'`;
    const r3 = await call(stale.token, [offThread]);
    expect(r3.status).toBe(409);
    expect(r3.body).toMatchObject({ error: { code: 'needs_reauth' } });
    expect(threadReads(google)).toHaveLength(0);

    // Google refuses the token twice: the account is marked and the browser is told to sign in again
    const refused = await signedInUser(t);
    const th = await seedThread(t.db, refused.userId, { ext: 'gt-g', messages: [{ id: 'fill-g1' }] });
    google.unauthorized = true;
    const r4 = await call(refused.token, [th]);
    expect(r4.status).toBe(409);
    expect(r4.body).toMatchObject({ error: { code: 'needs_reauth' } });
    const [acct] = await t.db.sql<{ status: string }>`
      select status from orbit.integration_accounts where user_id = ${refused.userId}::uuid and provider = 'google'`;
    expect(acct!.status).toBe('needs_reauth');

    // signed out: no session, no answer
    const anon = await call('not-a-token', [th]);
    expect(anon.status).toBe(401);
  });

  it('takes at most ten thread ids, each an id', async () => {
    const { token } = await signedInUser(t);
    const call = route(new FakeGoogle(virtualTime(Date.now())));
    const ids = Array.from({ length: 11 }, () => crypto.randomUUID());
    expect((await call(token, ids)).status).toBe(400);
    expect((await call(token, ['nope'])).status).toBe(400);
    expect((await call(token, [])).status).toBe(400);
  });
});

describe('the sync.gmail.fill_bodies job', () => {
  function worker() {
    const time = virtualTime(Date.now());
    const google = new FakeGoogle(time, 'maya@example.com');
    const handlers = defaultHandlers({
      google: fakeTokens(),
      fetch: google.fetch,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
    });
    return { time, google, handlers };
  }

  const startPoll = (userId: string) =>
    t.db.sql`select orbit.enqueue('orbit_sync', ${{
      kind: 'sync.gmail.incremental',
      userId,
      payload: { reason: 'poll' },
      dedupeKey: `gmail-poll:${userId}:${Math.random()}`,
    }}::jsonb, 0)`;

  const bodyFill = async (userId: string) =>
    (
      await t.db.sql<{ s: { phase: string; filled: number; cursor?: unknown } | null }>`
        select sync_state -> 'gmail' -> 'bodyFill' as s from orbit.integration_accounts
         where user_id = ${userId}::uuid and provider = 'google'`
    )[0]!.s;

  it('once the backfill is done, fills the networking threads of the last 180 days in small batches, once', async () => {
    const env = worker();
    const u = await connectedUser(t.db);
    await t.db.sql`
      update orbit.integration_accounts
         set sync_state = ${{ gmail: { historyId: String(env.google.historyId), backfill: { phase: 'complete' } } }}::jsonb
       where user_id = ${u}::uuid and provider = 'google'`;
    // more threads than one batch, newest first; one Gmail no longer has
    const n = FILL_BATCH + 3;
    for (let i = 0; i < n; i++) {
      const ext = `bf-${i}`;
      if (i !== 5) env.google.add(mail(`bf-m${i}`, ext, `${LONG} (${i})`));
      await seedThread(t.db, u, { ext, lastAt: isoAgo((i + 1) * DAY), messages: [{ id: `bf-m${i}` }] });
    }
    // not read: a thread older than 180 days, and mail outside networking threads
    env.google.add(mail('bf-old', 'bf-old', LONG), mail('bf-personal', 'bf-personal', LONG));
    await seedThread(t.db, u, { ext: 'bf-old', lastAt: isoAgo(200 * DAY), messages: [{ id: 'bf-old' }] });
    await seedThread(t.db, u, { ext: 'bf-personal', networking: false, messages: [{ id: 'bf-personal' }] });

    await startPoll(u);
    await drain(t, env.handlers, env.time.now);
    const runs = (await jobRuns(t.db, u)).filter((r) => r.kind === FILL_JOB);
    expect(runs.map((r) => r.status)).toEqual(['ok', 'ok']);
    expect(await bodyFill(u)).toMatchObject({ phase: 'complete', filled: n - 1 });
    expect((await bodyOf(t.db, u, 'bf-m0'))!.body_text).toBe(`${LONG} (0)`);
    expect((await bodyOf(t.db, u, `bf-m${n - 1}`))!.body_text).toBe(`${LONG} (${n - 1})`);
    expect((await bodyOf(t.db, u, 'bf-m5'))!.body_text).toBeNull();
    expect((await bodyOf(t.db, u, 'bf-old'))!.body_text).toBeNull();
    expect((await bodyOf(t.db, u, 'bf-personal'))!.body_text).toBeNull();
    // each thread read once (the one Gmail lost too), never the old or personal one
    const reads = threadReads(env.google).map((c) =>
      decodeURIComponent(c.url.split('/threads/')[1]!.split('?')[0]!),
    );
    expect(reads).toHaveLength(n);
    expect(new Set(reads).size).toBe(n);
    expect(reads).not.toContain('bf-old');
    expect(reads).not.toContain('bf-personal');
    // within the pacer's 90 units a second
    const bySecond = new Map<number, number>();
    for (const c of env.google.calls)
      bySecond.set(Math.floor(c.at / 1000), (bySecond.get(Math.floor(c.at / 1000)) ?? 0) + c.units);
    expect(Math.max(...bySecond.values())).toBeLessThanOrEqual(90);

    // the next poll does not start it again
    const before = threadReads(env.google).length;
    await startPoll(u);
    await drain(t, env.handlers, env.time.now);
    expect((await jobRuns(t.db, u)).filter((r) => r.kind === FILL_JOB)).toHaveLength(2);
    expect(threadReads(env.google)).toHaveLength(before);
  });

  it('waits for the backfill, and is skipped for an account that needs a new sign-in', async () => {
    const env = worker();
    const u = await connectedUser(t.db);
    await t.db.sql`
      update orbit.integration_accounts
         set sync_state = ${{ gmail: { historyId: String(env.google.historyId), backfill: { phase: 'deep' } } }}::jsonb
       where user_id = ${u}::uuid and provider = 'google'`;
    await startPoll(u);
    await drain(t, env.handlers, env.time.now);
    expect((await jobRuns(t.db, u)).some((r) => r.kind === FILL_JOB)).toBe(false);

    await t.db.sql`
      update orbit.integration_accounts set status = 'needs_reauth' where user_id = ${u}::uuid and provider = 'google'`;
    await t.db
      .sql`select orbit.enqueue('orbit_sync', ${{ kind: FILL_JOB, userId: u, payload: {} }}::jsonb, 0)`;
    await drain(t, env.handlers, env.time.now);
    expect((await jobRuns(t.db, u)).filter((r) => r.kind === FILL_JOB)).toEqual([
      expect.objectContaining({ status: 'skipped' }),
    ]);
  });

  it('ingest queues it for a networking thread it could not read in full, and it fills that thread', async () => {
    const env = worker();
    const u = await connectedUser(t.db, { email: 'sam@example.com' });
    // already a networking thread; Gmail's full read of it fails once (404), its metadata reads do not
    const thread = await seedThread(t.db, u, { ext: 'ig-t', messages: [] });
    env.google.add(mail('ig-m1', 'ig-t', LONG, { at: isoAgo(DAY) }));
    let refused = 0;
    env.google.intercept = (c) => {
      if (!c.url.includes('/threads/ig-t') || refused) return undefined;
      refused++;
      return new Response(JSON.stringify({ error: { errors: [{ reason: 'notFound' }] } }), { status: 404 });
    };
    const client = googleClient({
      tokens: fakeTokens(),
      fetch: env.google.fetch,
      clock: env.time.clock,
      sleep: env.time.sleep,
      random: () => 0,
    });
    await ingestGmail(
      {
        db: t.db,
        queue: sqlQueue(t.db),
        api: gmailApi(client, u),
        userId: u,
        now: env.time.now(),
        jobKey: 'fill-test',
      },
      [{ id: 'ig-m1', threadId: 'ig-t' }],
    );
    // stored from its metadata: no text yet
    expect((await bodyOf(t.db, u, 'ig-m1'))!.body_text).toBeNull();
    const [queued] = await t.db.sql<{ message: { kind: string; payload: { threadIds: string[] } } }>`
      select message from pgmq.q_orbit_import where message ->> 'kind' = ${FILL_JOB}`;
    expect(queued!.message.payload.threadIds).toEqual([thread]);

    await drain(t, env.handlers, env.time.now);
    expect((await bodyOf(t.db, u, 'ig-m1'))!.body_text).toBe(LONG);
  });
});
