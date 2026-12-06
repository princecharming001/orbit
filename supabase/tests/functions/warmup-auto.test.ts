/**
 * The LinkedIn warm-up Orbit runs, on the server. One press starts it: the person's posts are read once, and that read
 * decides whether a warm-up is worth it. Someone active gets two days (a profile view and a like, then the connection
 * request); anyone else gets the profile view and the request the same day. Each step runs once at its time, through
 * the student's own LinkedIn account and no other, inside the daily caps and the spacing; every stop condition stops
 * it; the last step tells the student once. Unipile and Claude are fakes: nothing here reaches LinkedIn.
 *
 * Runs from before the request was the last step (a view, a like, a comment the student approved, and no request) are
 * still in the database and still run under their own rules; `begin` makes one, and the tests of those rules use it.
 */
import { DRAFT_AFTER_ACCEPT } from '@orbit/core/linkedin/afterAccept';
import { inWorkingHours, WARMUP_ACTIVITY, WARMUP_AUTO_CAPS, type WarmUpRun } from '@orbit/core/warmup/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeServices } from '../../functions/_shared/services.ts';
import { forgetSwitches, SWITCH_RECHECK_SEC } from '../../functions/_shared/switches.ts';
import { loadWarmupRun } from '../../functions/_shared/warmup/shape.ts';
import { finishIfOver, runWarmupStep, type StepOutcome } from '../../functions/_shared/warmup/warmup.ts';
import { defaultHandlers, runTick } from '../../functions/orbit-worker/worker.ts';
import {
  ALL_KEYS,
  addPerson,
  addThread,
  agentConfig,
  anthropic,
  api,
  fakeNet,
  jsonRes,
  type NetCall,
  signedInUser,
  systemText,
  UNIPILE,
  userText,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

// Orbit runs warm-ups itself again (AUTO_WARMUP_ENABLED in core, docs/pacing.md); the mock keeps these tests on
// whatever the switch says
vi.mock('@orbit/core/safety/pacing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core/safety/pacing')>()),
  AUTO_WARMUP_ENABLED: true,
}));

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await t.pg.exec(
    'delete from pgmq.q_orbit_cadence; delete from pgmq.a_orbit_cadence; delete from orbit.job_runs; delete from orbit.dead_letters;',
  );
  // other tests' warm-ups are over: the schedule's sweep reads every running one
  await t.pg.exec("delete from orbit.warmups where status = 'running'");
});

const NY = 'America/New_York';
/** Monday 16 November 2026, 10:00 in New York: a working day, in the past, so the database's clock is past it too. */
const MONDAY = Date.parse('2026-11-16T15:00:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const POST_ID = 'urn:li:activity:7332661864792854528';
const OLDER_POST_ID = 'urn:li:activity:7332661864792854000';
const POST_URL = 'https://www.linkedin.com/posts/priya-rao_onboarding-activity-7332661864792854528-hcGT';
const COMMENT = 'Did the week one rule hold once the team passed twenty people?';
const TOPIC = 'new analysts shipping in week one';

interface World {
  posts: Record<string, unknown>[];
  comments: { text: string }[];
  on: Partial<
    Record<
      'profile' | 'posts' | 'react' | 'comment' | 'comments' | 'invite',
      (c: NetCall) => Response | undefined
    >
  >;
  claude: (req: unknown) => unknown;
}

const post = (over: Record<string, unknown> = {}) => ({
  id: '7332661864792854528',
  social_id: POST_ID,
  share_url: POST_URL,
  text: 'New analysts should ship something real in their first week. We stopped doing onboarding decks and gave every new hire one small production change on day two.',
  date: '3d',
  parsed_datetime: new Date(MONDAY - 3 * DAY).toISOString(),
  is_repost: false,
  ...over,
});

function setup(over: { env?: typeof ALL_KEYS; linkedinTarget?: boolean } = {}) {
  const clock = { now: MONDAY };
  const world: World = {
    // two posts of their own in the last weeks: active on LinkedIn, so the two-day warm-up
    posts: [
      post(),
      post({
        id: '7332661864792854000',
        social_id: OLDER_POST_ID,
        date: '10d',
        parsed_datetime: new Date(MONDAY - 10 * DAY).toISOString(),
        text: 'We moved our weekly review to Thursdays and it changed how the team plans the week ahead.',
      }),
    ],
    comments: [],
    on: {},
    claude: () => ({ post: 1, topic: TOPIC, comment: COMMENT }),
  };
  const ai = anthropic((req) => world.claude(req));
  const net = fakeNet(ai.answer, (c) => {
    if (!c.url.startsWith(UNIPILE)) return undefined;
    const u = new URL(c.url);
    const path = u.pathname;
    if (c.method === 'GET' && /^\/api\/v1\/users\/[^/]+$/.test(path))
      return (
        world.on.profile?.(c) ??
        jsonRes(200, { provider: 'LINKEDIN', provider_id: 'ACoAAPriya', public_identifier: 'priya-rao' })
      );
    if (c.method === 'GET' && /^\/api\/v1\/users\/[^/]+\/posts$/.test(path))
      return world.on.posts?.(c) ?? jsonRes(200, { object: 'PostList', items: world.posts });
    if (c.method === 'POST' && path === '/api/v1/posts/reaction')
      return world.on.react?.(c) ?? jsonRes(201, { object: 'ReactionAdded' });
    if (c.method === 'POST' && /^\/api\/v1\/posts\/[^/]+\/comments$/.test(path))
      return world.on.comment?.(c) ?? jsonRes(201, { object: 'CommentSent', comment_id: 'cmt-1' });
    if (c.method === 'GET' && /^\/api\/v1\/posts\/[^/]+\/comments$/.test(path))
      return world.on.comments?.(c) ?? jsonRes(200, { object: 'CommentList', items: world.comments });
    if (c.method === 'POST' && path === '/api/v1/users/invite')
      return world.on.invite?.(c) ?? jsonRes(201, { object: 'UserInvitationSent', invitation_id: 'inv-1' });
    return undefined;
  });
  const env = {
    ...(over.env ?? ALL_KEYS),
    ...(over.linkedinTarget ? { linkedinTarget: { accountsPerDay: 3, gapSeconds: 1200 } } : {}),
  };
  const now = () => new Date(clock.now);
  const call = api(t, net, { env, now });
  // the database stamps rows with its own clock, which is past the test's: the pull reads by the real one
  const realTime = api(t, net, { env, pullLagMs: 0 });
  const pull = (token: string, cursor?: string) =>
    realTime<{ cursor: string; changes: { warmups?: Record<string, unknown>[] } }>('/sync/pull', token, {
      tables: ['warmups'],
      ...(cursor ? { cursor } : {}),
    });
  const config = agentConfig(net, env);
  const services = () => makeServices(config, { db: t.db, now });
  const unipile = () => net.calls.filter((c) => c.url.startsWith(UNIPILE));
  return { clock, world, net, ai, call, pull, config, services, unipile, now };
}

type Kit = ReturnType<typeof setup>;

async function student(
  over: { settings?: Record<string, unknown>; account?: string | null; status?: string } = {},
) {
  const u = await signedInUser(t, { settings: over.settings, timezone: NY, firstName: 'Sam' });
  if (over.account !== null)
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${u.userId}::uuid, 'linkedin', ${over.account ?? `acc-${u.userId.slice(0, 8)}`}, ${over.status ?? 'active'})`;
  return { ...u, account: over.account ?? `acc-${u.userId.slice(0, 8)}` };
}

let people = 0;
const priya = (userId: string, over: Partial<Parameters<typeof addPerson>[2]> = {}) => {
  people++;
  return addPerson(t, userId, {
    name: `Priya Rao${people}`,
    title: 'Head of Analytics',
    linkedinUrl: `https://www.linkedin.com/in/priya-rao-${people}/`,
    memberId: `ACoAAPriya${people}`,
    ...over,
  });
};

type Preview = {
  ok: boolean;
  reason?: string;
  preview?: {
    id: string;
    post: { url?: string; excerpt: string } | null;
    comment: string | null;
    steps: { id: string; kind: string; dueAt: string }[];
  };
};
type Started = { ok: boolean; reason?: string; run?: WarmUpRun };

/** `begin` with this: the comment Orbit drafted still waits for the student's OK. */
const WAITS = Symbol('the comment waits for the OK');

/**
 * A run from before Orbit sent the connection request, for one person: a profile view, a like two days later and, a
 * day after that, the comment the student approved (the drafted one unless another is given; null leaves it out), and
 * no request. Runs like it are still in the database and still run under their own rule (only the approved words are
 * ever posted), so the tests of that rule use them. Started the way a run starts today, then given the old steps.
 */
async function begin(
  k: Kit,
  token: string,
  personId: string,
  comment?: string | null | typeof WAITS,
): Promise<WarmUpRun> {
  const p = await k.call<Preview>('/warmups/preview', token, { personId });
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  const s = await k.call<Started>('/warmups/start', token, { warmupId: p.body.preview!.id });
  expect(s.body.ok, JSON.stringify(s.body)).toBe(true);
  const id = s.body.run!.id;
  const waits = comment === WAITS;
  const text = comment === undefined || comment === WAITS ? p.body.preview!.comment : comment;
  await t.db
    .sql`delete from orbit.warmup_steps where warmup_id = ${id}::uuid and kind in ('connect', 'message')`;
  if (!waits)
    await t.db.sql`
      update orbit.warmups set comment = ${text}, comment_approved_at = ${k.now()}::timestamptz
       where id = ${id}::uuid`;
  const [view] = await t.db.sql<{ user_id: string; due_at: Date }>`
    select user_id, due_at from orbit.warmup_steps where warmup_id = ${id}::uuid and kind = 'view_profile'`;
  const later = (days: number) => new Date(new Date(view!.due_at).getTime() + days * DAY + 30 * MIN);
  await t.db.sql`
    update orbit.warmup_steps set due_at = ${later(2)}::timestamptz
     where warmup_id = ${id}::uuid and kind = 'react_post'`;
  if (p.body.preview!.post && text !== null)
    await t.db.sql`
      insert into orbit.warmup_steps (user_id, warmup_id, seq, kind, due_at)
      values (${view!.user_id}::uuid, ${id}::uuid, 3, 'comment_post', ${later(3)}::timestamptz)`;
  return (await loadWarmupRun(t.db, view!.user_id, id))!;
}

/** The one press of Warm up, as the browser makes it: the run of today, which ends with the connection request. */
async function press(
  k: Kit,
  token: string,
  personId: string,
  words: { note?: string | null; followUp?: string | null; needsRequest?: boolean } = {},
): Promise<WarmUpRun> {
  const s = await k.call<Started>('/warmups/go', token, { personId, source: 'test', ...words });
  expect(s.body.ok, JSON.stringify(s.body)).toBe(true);
  return s.body.run!;
}

const steps = (warmupId: string) =>
  t.db.sql<{
    id: string;
    seq: number;
    kind: string;
    status: string;
    attempts: number;
    due_at: Date;
    ran_at: Date | null;
    note: string | null;
    result: { tries?: Record<string, unknown>[] };
  }>`select id, seq, kind, status, attempts, due_at, ran_at, note, result
       from orbit.warmup_steps where warmup_id = ${warmupId}::uuid order by seq`;
const runRow = async (id: string) =>
  (
    await t.db.sql<{
      status: string;
      stop_reason: string | null;
      comment: string | null;
      notified_at: Date | null;
      finished_at: Date | null;
    }>`select status, stop_reason, comment, notified_at, finished_at from orbit.warmups where id = ${id}::uuid`
  )[0]!;
const notices = (userId: string) =>
  t.db.sql<{ title: string; body: string | null; link: string | null }>`
    select title, body, link from orbit.notifications where user_id = ${userId}::uuid order by created_at`;

/** Move the clock to a step's time and run it. */
async function runAt(k: Kit, userId: string, step: { id: string; due_at: Date }): Promise<StepOutcome> {
  k.clock.now = Math.max(k.clock.now, new Date(step.due_at).getTime());
  return runWarmupStep(k.services(), userId, step.id);
}

/** Run every step of a run at its time, in order, and return what each one did. */
async function runAll(k: Kit, userId: string, warmupId: string): Promise<StepOutcome[]> {
  const out: StepOutcome[] = [];
  for (let guard = 0; guard < 12; guard++) {
    const [next] = (await steps(warmupId)).filter((s) => s.status === 'pending');
    if (!next) break;
    out.push(await runAt(k, userId, next));
  }
  return out;
}

const mutations = (calls: NetCall[]) => calls.filter((c) => c.method !== 'GET');

describe('the preview', () => {
  it('reads the profile quietly and the posts once, picks a post and drafts the comment with the light model', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId, { memberId: undefined });
    const r = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      ok: true,
      preview: {
        post: { url: POST_URL },
        comment: COMMENT,
      },
    });
    expect(r.body.preview!.post!.excerpt).toMatch(/^New analysts should ship something real/);
    // the plan of today: the view and the like on day 1, the request on day 2, and no comment step
    expect(r.body.preview!.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    // LinkedIn: one profile read that leaves no visit, then one read of their posts by LinkedIn's own id
    const calls = k.unipile();
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      `GET /api/v1/users/priya-rao-${people}`,
      'GET /api/v1/users/ACoAAPriya/posts',
    ]);
    expect(new URL(calls[0]!.url).searchParams.get('notify')).toBe('false');
    for (const c of calls) {
      expect(new URL(c.url).searchParams.get('account_id')).toBe(u.account);
      expect(c.headers['x-api-key']).toBe('unipile-placeholder');
    }
    // the writer: the light model, told to write no praise and nothing to ask for, with the posts fenced as data
    expect(k.ai.requests).toHaveLength(1);
    const req = k.ai.requests[0]!;
    expect(req.model).toBe('claude-haiku-5-5');
    expect(systemText(req)).toMatch(/no praise and no thanks/);
    expect(systemText(req)).toMatch(/asks for nothing/);
    expect(systemText(req)).toMatch(/no em dashes, no exclamation marks/);
    expect(userText(req)).toMatch(/<untrusted_[0-9a-f]+ source="post 1">/);
    expect(userText(req)).toContain('New analysts should ship something real');
    expect(userText(req)).toContain('<voice>');
    // kept as a preview: nothing scheduled, nothing sent to the browser yet
    const [row] = await t.db.sql<{
      status: string;
      linkedin_account: string;
      post_id: string;
      comment: string | null;
    }>`
      select status, linkedin_account, post_id, comment from orbit.warmups where person_id = ${p}::uuid`;
    expect(row).toEqual({ status: 'preview', linkedin_account: u.account, post_id: POST_ID, comment: null });
    expect(await t.db.sql`select 1 from orbit.warmup_steps where user_id = ${u.userId}::uuid`).toHaveLength(
      0,
    );
    expect((await k.pull(u.token)).body.changes.warmups ?? []).toEqual([]);
  });

  it('shows the same preview again without reading LinkedIn or writing again', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const a = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    const b = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect(b.body.preview!.id).toBe(a.body.preview!.id);
    expect(b.body.preview!.comment).toBe(COMMENT);
    // the member id was known, so the first preview made one call (their posts), and the second none
    expect(k.unipile()).toHaveLength(1);
    expect(k.ai.requests).toHaveLength(1);
    // an old preview is made again
    await t.db.sql`update orbit.warmups set created_at = ${new Date(MONDAY - 7 * HOUR)}::timestamptz
                    where id = ${a.body.preview!.id}::uuid`;
    const c = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect(c.body.preview!.id).not.toBe(a.body.preview!.id);
    expect(k.unipile()).toHaveLength(2);
    expect(await t.db.sql`select 1 from orbit.warmups where person_id = ${p}::uuid`).toHaveLength(1);
  });

  it('is the profile view and the request the same day when they have no recent post of their own', async () => {
    const k = setup();
    k.world.posts = [
      post({ social_id: 'urn:li:activity:1', is_repost: true }),
      post({ social_id: 'urn:li:activity:2', parsed_datetime: new Date(MONDAY - 90 * DAY).toISOString() }),
      post({
        social_id: 'urn:li:activity:3',
        text: 'Hiring.',
        parsed_datetime: new Date(MONDAY - 50 * DAY).toISOString(),
      }),
    ];
    const u = await student();
    const p = await priya(u.userId);
    const r = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect(r.body.preview).toMatchObject({ post: null, comment: null });
    expect(r.body.preview!.steps.map((s) => s.kind)).toEqual(['view_profile', 'connect']);
    expect(k.ai.requests).toHaveLength(0);
    // a comment an older browser sends with Start is ignored: Orbit posts no comment (this pinned a 400 while a
    // comment could be started; nothing can be posted now, so there is nothing to refuse)
    const s = await k.call<Started>('/warmups/start', u.token, {
      warmupId: r.body.preview!.id,
      comment: 'Hello there',
    });
    expect(s.body.ok, JSON.stringify(s.body)).toBe(true);
    expect(s.body.run!.steps.map((x) => x.kind)).toEqual(['view_profile', 'connect']);
    expect(s.body.run!.comment).toBeNull();
    expect(s.body.run!.post).toBeUndefined();
    expect(s.body.run!.activity).toBe('quiet');
  });

  it('offers no comment when the writer is missing, fails, or writes praise', async () => {
    const u = await student();
    const noKey = setup({ env: { ...ALL_KEYS, anthropicKey: undefined } });
    const a = await noKey.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) });
    expect(a.body.preview).toMatchObject({ comment: null, post: { url: POST_URL } });
    expect(a.body.preview!.steps).toHaveLength(3);

    const praise = setup();
    praise.world.claude = () => ({ post: 1, topic: TOPIC, comment: 'Great post, so inspiring!' });
    const b = await praise.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) });
    expect(b.body.preview!.comment).toBeNull();

    const dashes = setup();
    dashes.world.claude = () => ({
      post: 1,
      topic: 'About new analysts shipping in week one.',
      comment: '"Shipping on day two — did that survive the first outage?"',
    });
    const p = await priya(u.userId);
    const c = await dashes.call<Preview>('/warmups/preview', u.token, { personId: p });
    // tidied before the student sees it: no quotes around it, no dash
    expect(c.body.preview!.comment).toBe('Shipping on day two, did that survive the first outage?');
    const [row] = await t.db.sql<{ post_topic: string }>`
      select post_topic from orbit.warmups where person_id = ${p}::uuid`;
    expect(row!.post_topic).toBe('new analysts shipping in week one');
  });

  it('picks the post the writer chose among the candidates', async () => {
    const k = setup();
    k.world.posts = [
      post({
        social_id: 'urn:li:activity:10',
        text: `We are hiring three analysts in Austin this quarter. ${'x'.repeat(40)}`,
      }),
      post({ social_id: 'urn:li:activity:11', parsed_datetime: new Date(MONDAY - 9 * DAY).toISOString() }),
    ];
    k.world.claude = () => ({ post: 2, topic: TOPIC, comment: COMMENT });
    const u = await student();
    const p = await priya(u.userId);
    await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    const [row] = await t.db.sql<{
      post_id: string;
    }>`select post_id from orbit.warmups where person_id = ${p}::uuid`;
    expect(row!.post_id).toBe('urn:li:activity:11');
  });

  it('refuses, and calls nobody, when it must not run', async () => {
    const k = setup();
    const off = await student({ settings: { warmup_auto: false } });
    expect(
      (await k.call<Preview>('/warmups/preview', off.token, { personId: await priya(off.userId) })).body,
    ).toEqual({
      ok: false,
      reason: 'off',
    });
    const none = await student({ account: null });
    expect(
      (await k.call<Preview>('/warmups/preview', none.token, { personId: await priya(none.userId) })).body
        .reason,
    ).toBe('not_connected');
    for (const [status, reason] of [
      ['needs_reauth', 'sign_in'],
      ['parked', 'not_connected'],
      ['revoked', 'not_connected'],
      ['error', 'not_connected'],
      ['connecting', 'not_connected'],
    ] as const) {
      const u = await student({ status });
      const r = await k.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) });
      expect(r.body, status).toEqual({ ok: false, reason });
    }
    const u = await student();
    const dnc = await priya(u.userId, { doNotContact: true });
    expect((await k.call<Preview>('/warmups/preview', u.token, { personId: dnc })).body.reason).toBe(
      'blocked',
    );
    const noLinkedin = await addPerson(t, u.userId, { name: 'No Link' });
    expect((await k.call<Preview>('/warmups/preview', u.token, { personId: noLinkedin })).body.reason).toBe(
      'no_profile',
    );
    // someone else's person is not found at all
    const other = await student();
    const theirs = await priya(other.userId);
    expect((await k.call<Preview>('/warmups/preview', u.token, { personId: theirs })).body).toEqual({
      ok: false,
      reason: 'unknown_person',
    });
    expect(k.unipile()).toEqual([]);
    expect(k.ai.requests).toEqual([]);
    // no Unipile key on this server
    const bare = setup({ env: { ...ALL_KEYS, unipileKey: undefined } });
    expect(
      (await bare.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) })).body
        .reason,
    ).toBe('unconfigured');
    expect(bare.unipile()).toEqual([]);
  });

  it('makes at most 25 new plans a day for one student, and says to try later after that', async () => {
    const k = setup();
    const u = await student();
    // the day's reads are counted where every LinkedIn call is counted, by the database's own day
    await t.db
      .sql`select public.orbit_linkedin_calls_add(${u.account}, 'posts', 'warmup', ${WARMUP_AUTO_CAPS.previewsPerDay - 1}::int, 0, 0)`;
    const last = await k.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) });
    expect(last.body.ok).toBe(true);
    const calls = k.unipile().length;
    const over = await k.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) });
    expect(over.body).toEqual({ ok: false, reason: 'busy' });
    expect(k.unipile()).toHaveLength(calls);
    // another student is not held by it
    const other = await student();
    expect(
      (await k.call<Preview>('/warmups/preview', other.token, { personId: await priya(other.userId) })).body
        .ok,
    ).toBe(true);
  });

  it('says so when LinkedIn cannot be read, or the account needs a new sign-in', async () => {
    const k = setup();
    const u = await student();
    // LinkedIn saying slow down: try later. (This pinned the same answer for LinkedIn being down, a 503. A read that
    // fails that way no longer holds the warm-up up: they are treated as not active and the run carries on, see
    // "who gets a warm-up at all".)
    k.world.on.posts = () => jsonRes(429, { type: 'errors/too_many_requests' });
    expect(
      (await k.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) })).body,
    ).toEqual({
      ok: false,
      reason: 'busy',
    });
    k.world.on.posts = () => jsonRes(503, { type: 'errors/service_unavailable' });
    const down = await k.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) });
    expect(down.body.ok).toBe(true);
    expect(down.body.preview!.steps.map((x) => x.kind)).toEqual(['view_profile', 'connect']);
    k.world.on.posts = () => jsonRes(401, { type: 'errors/disconnected_account' });
    expect(
      (await k.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) })).body.reason,
    ).toBe('sign_in');
    // only the plan made while LinkedIn was down is kept
    expect(await t.db.sql`select 1 from orbit.warmups where user_id = ${u.userId}::uuid`).toHaveLength(1);
  });
});

describe('Start', () => {
  it('stores the plan and the words of the request exactly as they were sent', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    // the student's own punctuation, an accent and an emoji: kept as they are (only the ends are trimmed)
    const note = 'Hi Priya, I read your post on week one.  I am a student, très curious 🙂';
    const follow = 'Thanks for connecting, Priya.\nCould I ask you two questions about your first year?';
    const run = await press(k, u.token, p, { note: ` ${note} `, followUp: follow });
    expect(run.note).toBe(note);
    expect(run.followUp).toBe(follow);
    const [row] = await t.db.sql<{ status: string; note: string; follow_up: string; activity: string }>`
      select status, note, follow_up, activity from orbit.warmups where id = ${run.id}::uuid`;
    expect(row).toEqual({ status: 'running', note, follow_up: follow, activity: 'active' });
    expect(Buffer.from(row!.note, 'utf8').equals(Buffer.from(note, 'utf8'))).toBe(true);
    // the plan: the view today in a minute, the like later today, the request tomorrow, all in daytime hours
    const st = await steps(run.id);
    expect(st.map((s) => [s.seq, s.kind, s.status, s.attempts])).toEqual([
      [1, 'view_profile', 'pending', 0],
      [2, 'react_post', 'pending', 0],
      [3, 'connect', 'pending', 0],
    ]);
    expect(st.map((s) => new Date(s.due_at).toISOString().slice(0, 10))).toEqual([
      '2026-11-16',
      '2026-11-16',
      '2026-11-17',
    ]);
    expect(new Date(st[0]!.due_at).getTime()).toBeGreaterThanOrEqual(MONDAY + MIN);
    expect(new Date(st[0]!.due_at).getTime()).toBeLessThanOrEqual(MONDAY + 10 * MIN);
    expect(new Date(st[1]!.due_at).getTime() - new Date(st[0]!.due_at).getTime()).toBeGreaterThanOrEqual(
      WARMUP_AUTO_CAPS.likeAfterViewMinutes * MIN,
    );
    for (const s of st) expect(inWorkingHours(new Date(s.due_at), NY)).toBe(true);
    // what the browser gets: the run and its steps, and nothing of how it is carried out
    expect(run).toMatchObject({
      status: 'running',
      personId: p,
      post: { url: POST_URL, topic: TOPIC },
      startedAt: new Date(MONDAY).toISOString(),
      activity: 'active',
    });
    // no comment is scheduled, so no drafted comment waits for an OK
    expect(run.comment).toBeNull();
    expect(run.commentDraft).toBeUndefined();
    const pulled = (await k.pull(u.token)).body.changes.warmups!.find((w) => w.id === run.id)!;
    expect(pulled).toMatchObject({ id: run.id, status: 'running', personId: p, note, followUp: follow });
    expect((pulled.steps as unknown[]).length).toBe(3);
    for (const hidden of [
      'linkedinAccount',
      'targetMemberId',
      'postId',
      'commentDraft',
      'linkedin_account',
      'post_id',
      'needsRequest',
      'wordsAt',
    ])
      expect(pulled, hidden).not.toHaveProperty(hidden);
    // the press is on record as the student's, with what it approved, without the words
    const [audit] = await t.db.sql<{ actor: string; details: Record<string, unknown> }>`
      select actor, details from orbit.audit_log where user_id = ${u.userId}::uuid and action = 'warmup.start'`;
    expect(audit!.actor).toBe('user');
    expect(audit!.details).toMatchObject({
      source: 'test',
      steps: ['view_profile', 'react_post', 'connect'],
      request: true,
      activity: 'active',
      noteChars: note.length,
      followUpChars: follow.length,
    });
    // the press touched LinkedIn not at all (it read their posts, nothing more)
    expect(mutations(k.unipile())).toEqual([]);
  });

  it('leaves the comment out when the student says so', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId), null);
    expect(run.comment).toBeNull();
    expect(run.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post']);
    expect((await runRow(run.id)).comment).toBeNull();
  });

  // This pinned the checks on a comment sent with Start (empty, overlong, a tag marker). Start takes no comment any
  // more; what it takes is the request's note and the follow-up, and those are checked instead.
  it('refuses a note over 200 characters, an overlong follow-up, or words that are not text', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const pre = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    const id = pre.body.preview!.id;
    for (const words of [
      { note: 'x'.repeat(201) },
      { followUp: 'x'.repeat(2001) },
      { note: 42 },
      { followUp: ['a'] },
    ]) {
      const r = await k.call('/warmups/start', u.token, { warmupId: id, ...words });
      expect(r.status, JSON.stringify(words).slice(0, 30)).toBe(400);
      const go = await k.call('/warmups/go', u.token, { personId: p, ...words });
      expect(go.status, JSON.stringify(words).slice(0, 30)).toBe(400);
    }
    expect((await runRow(id)).status).toBe('preview');
    // exactly 200 characters is a note
    const ok = await k.call<Started>('/warmups/start', u.token, { warmupId: id, note: 'x'.repeat(200) });
    expect(ok.body.ok, JSON.stringify(ok.body)).toBe(true);
  });

  it('starts one warm-up per person, and a second Start answers with the same run', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const pre = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    const [a, b] = await Promise.all([
      k.call<Started>('/warmups/start', u.token, { warmupId: pre.body.preview!.id, comment: COMMENT }),
      k.call<Started>('/warmups/start', u.token, { warmupId: pre.body.preview!.id, comment: 'Another text' }),
    ]);
    const ok = [a, b].filter((r) => r.status === 200 && r.body.ok);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(
      await t.db.sql`select 1 from orbit.warmups where person_id = ${p}::uuid and status = 'running'`,
    ).toHaveLength(1);
    expect(await steps(pre.body.preview!.id)).toHaveLength(3);
    const again = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect(again.body).toMatchObject({ ok: false, reason: 'running', run: { id: pre.body.preview!.id } });
  });

  it('never lets the approved comment, its post or its account change after Start', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    await expect(
      t.db.sql`update orbit.warmups set comment = 'Other words' where id = ${run.id}::uuid`,
    ).rejects.toThrow(/cannot change after Start/);
    await expect(
      t.db.sql`update orbit.warmups set comment = null where id = ${run.id}::uuid`,
    ).rejects.toThrow(/cannot change after Start/);
    await expect(
      t.db.sql`update orbit.warmups set post_id = 'urn:li:activity:999' where id = ${run.id}::uuid`,
    ).rejects.toThrow(/cannot change after Start/);
    await expect(
      t.db.sql`update orbit.warmups set linkedin_account = 'someone-else' where id = ${run.id}::uuid`,
    ).rejects.toThrow(/cannot change after Start/);
    await expect(
      t.db.sql`update orbit.warmups set status = 'preview' where id = ${run.id}::uuid`,
    ).rejects.toThrow(/cannot go back/);
    expect((await runRow(run.id)).comment).toBe(COMMENT);
  });

  it('does not start with the setting off, LinkedIn not active, or another LinkedIn account than the one that read the post', async () => {
    const k = setup();
    const u = await student();
    const mk = async () => {
      const p = await priya(u.userId);
      const pre = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
      return pre.body.preview!.id;
    };
    const a = await mk();
    await t.db
      .sql`update orbit.users set settings = '{"warmup_auto": false}'::jsonb where id = ${u.userId}::uuid`;
    expect(
      (await k.call<Started>('/warmups/start', u.token, { warmupId: a, comment: COMMENT })).body,
    ).toEqual({
      ok: false,
      reason: 'off',
    });
    await t.db.sql`update orbit.users set settings = '{}'::jsonb where id = ${u.userId}::uuid`;
    await t.db
      .sql`update orbit.integration_accounts set status = 'needs_reauth' where user_id = ${u.userId}::uuid`;
    expect(
      (await k.call<Started>('/warmups/start', u.token, { warmupId: a, comment: COMMENT })).body.reason,
    ).toBe('sign_in');
    await t.db.sql`update orbit.integration_accounts set status = 'active', external_account_id = 'acc-new'
                    where user_id = ${u.userId}::uuid`;
    expect(
      (await k.call<Started>('/warmups/start', u.token, { warmupId: a, comment: COMMENT })).body.reason,
    ).toBe('not_connected');
    expect(await t.db.sql`select 1 from orbit.warmup_steps where user_id = ${u.userId}::uuid`).toHaveLength(
      0,
    );
    // another student cannot start it
    const other = await student();
    expect((await k.call('/warmups/start', other.token, { warmupId: a, comment: COMMENT })).status).toBe(404);
  });
});

describe('running the steps', () => {
  it('runs each step once at its time, through the student’s own account, and posts the approved text byte for byte', async () => {
    const k = setup();
    const u = await student();
    const bystander = await student();
    const p = await priya(u.userId);
    const approved = 'Day two in prod.  Did that hold at 20+ people?\nAsking as a student, très curious 🙂';
    const run = await begin(k, u.token, p, approved);
    const before = k.unipile().length;
    const st = await steps(run.id);

    // not before its time
    expect(await runWarmupStep(k.services(), u.userId, st[0]!.id)).toEqual({
      kind: 'nothing',
      why: 'not due yet',
    });
    // not by another student
    k.clock.now = MONDAY + 2 * MIN;
    expect((await runWarmupStep(k.services(), bystander.userId, st[0]!.id)).kind).toBe('nothing');
    expect(k.unipile()).toHaveLength(before);

    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }, { kind: 'done' }, { kind: 'done' }]);
    const made = k.unipile().slice(before);
    expect(made.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      `GET /api/v1/users/ACoAAPriya${people}`,
      'POST /api/v1/posts/reaction',
      `POST /api/v1/posts/${encodeURIComponent(POST_ID)}/comments`,
    ]);
    // the view is a visible one
    const view = new URL(made[0]!.url);
    expect(view.searchParams.get('notify')).toBe('true');
    expect(view.searchParams.get('account_id')).toBe(u.account);
    // the like: on the chosen post, from the student's account
    expect(made[1]!.body).toEqual({ account_id: u.account, post_id: POST_ID, reaction_type: 'like' });
    // the comment: the approved words and nothing else
    const sent = made[2]!.body as Record<string, string>;
    expect(Object.keys(sent).sort()).toEqual(['account_id', 'text']);
    expect(sent.account_id).toBe(u.account);
    expect(sent.text).toBe(approved);
    expect(Buffer.from(sent.text!, 'utf8').equals(Buffer.from(approved, 'utf8'))).toBe(true);
    // every call names the student's account, and none the bystander's
    for (const c of k.unipile()) {
      const id =
        new URL(c.url).searchParams.get('account_id') ?? (c.body as { account_id?: string }).account_id;
      expect(id).toBe(u.account);
      expect(JSON.stringify(c)).not.toContain(bystander.account);
    }
    // no message, no connection request, no other account, no webhook: ever
    for (const c of k.unipile())
      expect(new URL(c.url).pathname).not.toMatch(
        /\/chats|\/invite|\/accounts|\/webhooks|\/messages|\/hosted/,
      );
    // each step is recorded with when it ran and what happened
    const after = await steps(run.id);
    expect(after.map((s) => [s.status, s.attempts])).toEqual([
      ['done', 1],
      ['done', 1],
      ['done', 1],
    ]);
    for (const s of after) {
      expect(s.ran_at).not.toBeNull();
      expect(inWorkingHours(new Date(s.ran_at!), NY)).toBe(true);
      expect(s.result.tries).toHaveLength(1);
      expect(s.result.tries![0]).toMatchObject({ ok: true });
    }
    // on three different days
    expect(new Set(after.map((s) => new Date(s.ran_at!).toISOString().slice(0, 10))).size).toBe(3);
    // done, and running a step again does nothing
    expect((await runRow(run.id)).status).toBe('done');
    const n = k.unipile().length;
    for (const s of after) expect((await runWarmupStep(k.services(), u.userId, s.id)).kind).toBe('nothing');
    expect(k.unipile()).toHaveLength(n);
    // the day's counts
    const counted = await t.db.sql<{ kind: string; n: number }>`
      select kind, count(*)::int as n from orbit.warmup_actions where user_id = ${u.userId}::uuid group by 1 order by 1`;
    expect(counted).toEqual([
      { kind: 'comment_post', n: 1 },
      { kind: 'react_post', n: 1 },
      { kind: 'view_profile', n: 1 },
    ]);
    const daily = await t.db.sql<{ kind: string; made: number }>`
      select kind, made from orbit.linkedin_calls_daily where linkedin_account = ${u.account} and caller = 'warmup' order by 1`;
    expect(daily.map((d) => d.kind)).toEqual(['comment', 'posts', 'profile', 'reaction']);
  });

  it('takes a step once when two jobs run it at the same moment', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const [first] = await steps(run.id);
    k.clock.now = MONDAY + 2 * MIN;
    const before = k.unipile().length;
    const out = await Promise.all([1, 2, 3, 4].map(() => runWarmupStep(k.services(), u.userId, first!.id)));
    expect(out.filter((o) => o.kind === 'done')).toHaveLength(1);
    expect(out.filter((o) => o.kind === 'nothing')).toHaveLength(3);
    expect(k.unipile().length - before).toBe(1);
    expect((await steps(run.id))[0]).toMatchObject({ status: 'done', attempts: 1 });
  });

  it('the owner’s `warmups` stop button: no step acts while it is off, none is counted or lost, and the run carries on when it is on again', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const [first] = await steps(run.id);
    k.clock.now = MONDAY + 2 * MIN;
    const before = k.unipile().length;
    const flip = async (on: boolean) => {
      await t.db.sql`select public.orbit_provider_switch_set('warmups', ${on}, null::text)`;
      forgetSwitches(t.db);
    };
    await flip(false);
    try {
      const held = await runWarmupStep(k.services(), u.userId, first!.id);
      expect(held).toMatchObject({ kind: 'waiting', why: 'paused' });
      // nothing reached LinkedIn, no try was counted, and the step is looked at again in a few minutes
      expect(k.unipile()).toHaveLength(before);
      const [waiting] = await steps(run.id);
      expect(waiting).toMatchObject({ status: 'pending', attempts: 0 });
      expect(new Date(waiting!.due_at).getTime()).toBe(k.clock.now + SWITCH_RECHECK_SEC * 1000);
      expect((await runRow(run.id)).status).toBe('running');
      // still off at the next look: the same
      k.clock.now += SWITCH_RECHECK_SEC * 1000;
      expect((await runWarmupStep(k.services(), u.userId, first!.id)).kind).toBe('waiting');
      expect(k.unipile()).toHaveLength(before);
    } finally {
      await flip(true);
    }
    // on again: the whole run goes through, each step once
    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }, { kind: 'done' }, { kind: 'done' }]);
    expect(mutations(k.unipile().slice(before))).toHaveLength(2);
    expect((await steps(run.id)).map((s) => [s.status, s.attempts])).toEqual([
      ['done', 1],
      ['done', 1],
      ['done', 1],
    ]);
  });

  it('goes through the schedule and the worker: a job per due step, run once', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const handlers = defaultHandlers(k.config);
    k.clock.now = MONDAY + 2 * MIN;
    // the database's clock is past every step: only the view is given a time that has come in the test's clock
    const [{ n }] = (await t.db.sql<{ n: number }>`select orbit.enqueue_warmup_steps() as n`) as [
      { n: number },
    ];
    expect(n).toBe(3);
    // the same tick again queues nothing twice
    expect((await t.db.sql<{ n: number }>`select count(*)::int as n from pgmq.q_orbit_cadence`)[0]!.n).toBe(
      3,
    );
    await t.db.sql`select orbit.enqueue_warmup_steps()`;
    expect((await t.db.sql<{ n: number }>`select count(*)::int as n from pgmq.q_orbit_cadence`)[0]!.n).toBe(
      3,
    );
    const before = k.unipile().length;
    const tick = await runTick({ db: t.db, handlers, now: k.now });
    expect(tick).toMatchObject({ processed: 3, ok: 3, failed: 0 });
    // the view ran; the like and the comment were not due by the test's clock
    expect(k.unipile().length - before).toBe(1);
    expect((await steps(run.id)).map((s) => s.status)).toEqual(['done', 'pending', 'pending']);
    const jobs = await t.db.sql<{ kind: string; status: string }>`select kind, status from orbit.job_runs`;
    expect(jobs).toEqual([
      { kind: 'warmup.step', status: 'ok' },
      { kind: 'warmup.step', status: 'ok' },
      { kind: 'warmup.step', status: 'ok' },
    ]);
  });

  // This pinned "nothing at the weekend". A warm-up counts calendar days now (two of them, weekends included), so
  // only the night still waits.
  it('does nothing at night: the step moves to the next daytime window. Saturday is a day like any other', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const [first] = await steps(run.id);
    const before = k.unipile().length;
    // 23:00 on Monday in New York
    k.clock.now = Date.parse('2026-11-17T04:00:00Z');
    const night = await runWarmupStep(k.services(), u.userId, first!.id);
    expect(night).toMatchObject({ kind: 'waiting', why: 'hours' });
    const due = (await steps(run.id))[0]!.due_at;
    expect(new Date(due).toISOString().slice(0, 10)).toBe('2026-11-17');
    expect(inWorkingHours(new Date(due), NY)).toBe(true);
    expect(k.unipile()).toHaveLength(before);
    expect((await steps(run.id))[0]).toMatchObject({ status: 'pending', attempts: 0 });
    // Saturday noon: it runs
    await t.db
      .sql`update orbit.warmup_steps set due_at = ${new Date(MONDAY)}::timestamptz where id = ${first!.id}::uuid`;
    k.clock.now = Date.parse('2026-11-21T17:00:00Z');
    expect(await runWarmupStep(k.services(), u.userId, first!.id)).toEqual({ kind: 'done' });
    expect(k.unipile()).toHaveLength(before + 1);
  });
});

describe('the daily caps and the spacing', () => {
  /** `n` warm-ups for one student, every profile view due at the same moment. */
  async function many(k: Kit, n: number) {
    const u = await student();
    const firsts: { id: string; due_at: Date }[] = [];
    for (let i = 0; i < n; i++) {
      const run = await begin(k, u.token, await priya(u.userId), null);
      firsts.push((await steps(run.id))[0]!);
    }
    return { u, firsts };
  }

  it('lets one action through when many are due at once, and spaces the rest at least 90 seconds on', async () => {
    const k = setup();
    const { u, firsts } = await many(k, 6);
    k.clock.now = MONDAY + 5 * MIN;
    const before = k.unipile().length;
    const out = await Promise.all(firsts.map((s) => runWarmupStep(k.services(), u.userId, s.id)));
    expect(out.filter((o) => o.kind === 'done')).toHaveLength(1);
    const waiting = out.filter((o) => o.kind === 'waiting') as Extract<StepOutcome, { kind: 'waiting' }>[];
    expect(waiting).toHaveLength(5);
    for (const w of waiting) {
      expect(w.why).toBe('gap');
      expect(Date.parse(w.until) - k.clock.now).toBeGreaterThanOrEqual(WARMUP_AUTO_CAPS.minGapSeconds * 1000);
    }
    expect(k.unipile().length - before).toBe(1);
    expect(await t.db.sql`select 1 from orbit.warmup_actions where user_id = ${u.userId}::uuid`).toHaveLength(
      1,
    );
    // 89 seconds later still nothing; at 90 seconds the next one goes
    k.clock.now += 89_000;
    await t.db.sql`update orbit.warmup_steps set due_at = ${new Date(MONDAY)}::timestamptz
                    where user_id = ${u.userId}::uuid and status = 'pending'`;
    const [second] = await t.db.sql<{ id: string }>`
      select id from orbit.warmup_steps where user_id = ${u.userId}::uuid and seq = 1 and status = 'pending' limit 1`;
    const early = await Promise.all(firsts.map((s) => runWarmupStep(k.services(), u.userId, s.id)));
    expect(early.filter((o) => o.kind === 'done')).toHaveLength(0);
    await t.db.sql`update orbit.warmup_steps set due_at = ${new Date(MONDAY)}::timestamptz
                    where user_id = ${u.userId}::uuid and status = 'pending'`;
    k.clock.now += 1_000;
    expect((await runWarmupStep(k.services(), u.userId, second!.id)).kind).toBe('done');
    expect(k.unipile().length - before).toBe(2);
    // a step that was not allowed is not a failed try
    const attempts = await t.db.sql<{ attempts: number; status: string }>`
      select attempts, status from orbit.warmup_steps where user_id = ${u.userId}::uuid and seq = 1 and status = 'pending'`;
    for (const a of attempts) expect(a.attempts).toBe(0);
  });

  it('holds the day at 15 profile views: the sixteenth waits for the next working day', async () => {
    const k = setup();
    const cap = WARMUP_AUTO_CAPS.perDay.view_profile;
    const { u, firsts } = await many(k, cap + 1);
    const before = k.unipile().length;
    const out: StepOutcome[] = [];
    for (const s of firsts) {
      k.clock.now += 2 * MIN;
      out.push(await runWarmupStep(k.services(), u.userId, s.id));
    }
    expect(out.slice(0, cap).every((o) => o.kind === 'done')).toBe(true);
    const last = out[cap] as Extract<StepOutcome, { kind: 'waiting' }>;
    expect(last).toMatchObject({ kind: 'waiting', why: 'day_cap' });
    expect(last.until.slice(0, 10)).toBe('2026-11-17');
    expect(inWorkingHours(new Date(last.until), NY)).toBe(true);
    expect(k.unipile().length - before).toBe(cap);
    // the next working day it runs
    const [left] = await t.db.sql<{ id: string; due_at: Date }>`
      select id, due_at from orbit.warmup_steps where user_id = ${u.userId}::uuid and seq = 1 and status = 'pending'`;
    expect((await runAt(k, u.userId, left!)).kind).toBe('done');
  });

  it('counts likes and comments on their own, lower, counts', async () => {
    const u = await student();
    const dayStart = new Date('2026-11-16T05:00:00Z');
    for (const [kind, cap] of [
      ['react_post', WARMUP_AUTO_CAPS.perDay.react_post],
      ['comment_post', WARMUP_AUTO_CAPS.perDay.comment_post],
    ] as const) {
      const take = (person: string, at: number) =>
        t.db.sql<{ allowed: boolean; reason: string | null }>`
          select allowed, reason from orbit.warmup_take(
            ${u.userId}::uuid, ${person}::uuid, null, ${kind}, ${u.account}, ${dayStart}::timestamptz,
            ${cap}::int, 90, 1, ${new Date(at)}::timestamptz)`;
      const base = kind === 'react_post' ? MONDAY : MONDAY + 2 * HOUR;
      for (let i = 0; i < cap; i++) {
        const [r] = await take(crypto.randomUUID(), base + i * 2 * MIN);
        expect(r, `${kind} ${i}`).toEqual({ allowed: true, reason: null });
      }
      const [over] = await take(crypto.randomUUID(), base + cap * 2 * MIN);
      expect(over).toEqual({ allowed: false, reason: 'day_cap' });
    }
    // the next day starts at zero
    const [next] = await t.db.sql<{ allowed: boolean }>`
      select allowed from orbit.warmup_take(${u.userId}::uuid, ${crypto.randomUUID()}::uuid, null, 'comment_post',
        ${u.account}, ${new Date('2026-11-17T05:00:00Z')}::timestamptz, 4, 90, 1, ${new Date('2026-11-17T15:00:00Z')}::timestamptz)`;
    expect(next!.allowed).toBe(true);
    // and one student's count is not another's
    const other = await student();
    const [theirs] = await t.db.sql<{ allowed: boolean }>`
      select allowed from orbit.warmup_take(${other.userId}::uuid, ${crypto.randomUUID()}::uuid, null, 'comment_post',
        ${other.account}, ${dayStart}::timestamptz, 4, 90, 1, ${new Date(MONDAY + 3 * HOUR)}::timestamptz)`;
    expect(theirs!.allowed).toBe(true);
  });

  // This pinned one action per person per day. The view and the like now share day 1, so the limit is two.
  it('acts on one person twice a day at most: a third step due the same day waits for the next day', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const st = await steps(run.id);
    expect(WARMUP_AUTO_CAPS.perPersonPerDay).toBe(2);
    expect((await runAt(k, u.userId, st[0]!)).kind).toBe('done');
    // the like pulled forward to the same afternoon: it runs
    await t.db
      .sql`update orbit.warmup_steps set due_at = ${new Date(MONDAY + HOUR)}::timestamptz where id = ${st[1]!.id}::uuid`;
    k.clock.now = MONDAY + 2 * HOUR;
    expect((await runWarmupStep(k.services(), u.userId, st[1]!.id)).kind).toBe('done');
    // the comment pulled forward too: a third action on them today waits
    await t.db
      .sql`update orbit.warmup_steps set due_at = ${new Date(MONDAY + 3 * HOUR)}::timestamptz where id = ${st[2]!.id}::uuid`;
    k.clock.now = MONDAY + 4 * HOUR;
    const before = k.unipile().length;
    const out = await runWarmupStep(k.services(), u.userId, st[2]!.id);
    expect(out).toMatchObject({ kind: 'waiting', why: 'person_day' });
    expect((out as { until: string }).until.slice(0, 10)).toBe('2026-11-17');
    expect(k.unipile()).toHaveLength(before);
  });

  it('counts a warm-up view toward the day’s profile views across Orbit, and waits when they are used up', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    await t.db.sql`
      insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd, created_at)
      select ${u.userId}::uuid, 'unipile', 'profile_view', 1, 0, ${new Date(MONDAY)}::timestamptz from generate_series(1, 40)`;
    const [first] = await steps(run.id);
    const before = k.unipile().length;
    expect(await runAt(k, u.userId, first!)).toMatchObject({ kind: 'waiting', why: 'budget' });
    expect(k.unipile()).toHaveLength(before);
  });

  it('waits, uncounted, when other accounts looked the person up lately (the swarm limit)', async () => {
    const plain = setup();
    const k = setup({ linkedinTarget: true });
    const u = await student();
    const p = await priya(u.userId);
    const run = await begin(plain, u.token, p);
    const [first] = await steps(run.id);
    // another account read this person a moment ago
    await t.db
      .sql`select public.orbit_linkedin_target_take(${`acoaapriya${people}`}, 'someone-elses-account', 3, 1200)`;
    // a preview for them now says LinkedIn cannot be read, and reads nothing
    await t.db.sql`select orbit.warmup_stop(${run.id}::uuid, 'cancelled')`;
    expect((await k.call<Preview>('/warmups/preview', u.token, { personId: p })).body).toEqual({
      ok: false,
      reason: 'busy',
    });
    expect(k.unipile()).toEqual([]);
    await t.db
      .sql`update orbit.warmups set status = 'running', stop_reason = null, finished_at = null where id = ${run.id}::uuid`;
    await t.db
      .sql`update orbit.warmup_steps set status = 'pending', note = null where warmup_id = ${run.id}::uuid`;
    k.clock.now = MONDAY + 2 * MIN;
    const before = k.unipile().length;
    const out = await runWarmupStep(k.services(), u.userId, first!.id);
    expect(out).toMatchObject({ kind: 'waiting', why: 'busy' });
    expect(k.unipile()).toHaveLength(before);
    expect((await steps(run.id))[0]).toMatchObject({ status: 'pending', attempts: 0 });
    expect(await t.db.sql`select 1 from orbit.warmup_actions where user_id = ${u.userId}::uuid`).toHaveLength(
      0,
    );
  });
});

describe('a step that fails', () => {
  it('is tried once more later that day, then skipped with a note, and the run still finishes', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    let st = await steps(run.id);
    expect((await runAt(k, u.userId, st[0]!)).kind).toBe('done');
    k.world.on.react = () => jsonRes(500, { type: 'errors/provider_error' });
    const first = await runAt(k, u.userId, st[1]!);
    expect(first).toMatchObject({ kind: 'retry', error: 'unavailable' });
    st = await steps(run.id);
    expect(st[1]).toMatchObject({ status: 'pending', attempts: 1 });
    // later the same day, 45 minutes to two hours on, still in working hours
    const wait = new Date(st[1]!.due_at).getTime() - k.clock.now;
    expect(wait).toBeGreaterThanOrEqual(45 * MIN);
    expect(wait).toBeLessThanOrEqual(120 * MIN);
    expect(new Date(st[1]!.due_at).toISOString().slice(0, 10)).toBe('2026-11-18');
    expect(inWorkingHours(new Date(st[1]!.due_at), NY)).toBe(true);
    // not before then
    expect((await runWarmupStep(k.services(), u.userId, st[1]!.id)).kind).toBe('nothing');
    const second = await runAt(k, u.userId, st[1]!);
    expect(second).toEqual({ kind: 'skipped', note: 'failed' });
    st = await steps(run.id);
    expect(st[1]).toMatchObject({ status: 'skipped', attempts: 2, note: 'failed' });
    expect(st[1]!.result.tries).toHaveLength(2);
    expect(st[1]!.result.tries![0]).toMatchObject({ ok: false, error: 'unavailable', status: 500 });
    // exactly two tries reached LinkedIn
    expect(k.unipile().filter((c) => c.url.endsWith('/posts/reaction'))).toHaveLength(2);
    // the comment still goes, and the run is done
    expect((await runAt(k, u.userId, st[2]!)).kind).toBe('done');
    expect((await runRow(run.id)).status).toBe('done');
    expect(await notices(u.userId)).toHaveLength(1);
  });

  it('succeeds on the second try', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId), null);
    const st = await steps(run.id);
    let n = 0;
    k.world.on.profile = () => (n++ === 0 ? jsonRes(429, { type: 'errors/too_many_requests' }) : undefined);
    expect(await runAt(k, u.userId, st[0]!)).toMatchObject({ kind: 'retry', error: 'rate_limited' });
    const again = (await steps(run.id))[0]!;
    expect((await runAt(k, u.userId, again)).kind).toBe('done');
    expect((await steps(run.id))[0]).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('never posts a comment twice: a try with no answer is looked for on the post before it is tried again', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    let st = await steps(run.id);
    await runAt(k, u.userId, st[0]!);
    await runAt(k, u.userId, st[1]!);
    // the comment went through at LinkedIn but the answer was lost
    k.world.on.comment = () => {
      k.world.comments = [{ text: 'Someone else said this' }, { text: COMMENT }];
      return jsonRes(504, { type: 'errors/request_timeout' });
    };
    expect(await runAt(k, u.userId, st[2]!)).toMatchObject({ kind: 'retry', error: 'unavailable' });
    st = await steps(run.id);
    expect(st[2]!.result.tries![0]).toMatchObject({ ambiguous: true });
    const posts = () =>
      k.unipile().filter((c) => c.method === 'POST' && /\/comments$/.test(new URL(c.url).pathname));
    expect(posts()).toHaveLength(1);
    expect((await runAt(k, u.userId, st[2]!)).kind).toBe('done');
    // the second run read the post's comments, found the words there, and posted nothing
    expect(posts()).toHaveLength(1);
    const check = k.unipile().find((c) => c.method === 'GET' && /\/comments$/.test(new URL(c.url).pathname))!;
    expect(new URL(check.url).searchParams.get('account_id')).toBe(u.account);
    st = await steps(run.id);
    expect(st[2]).toMatchObject({ status: 'done', attempts: 2 });
    expect(st[2]!.result.tries![1]).toMatchObject({ ok: true, found: true });
  });

  it('posts on the second try when the first did not land, and skips it unconfirmed when it cannot tell', async () => {
    const landed = setup();
    const u = await student();
    const run = await begin(landed, u.token, await priya(u.userId));
    let st = await steps(run.id);
    await runAt(landed, u.userId, st[0]!);
    await runAt(landed, u.userId, st[1]!);
    let n = 0;
    landed.world.on.comment = () =>
      n++ === 0 ? jsonRes(503, { type: 'errors/service_unavailable' }) : undefined;
    await runAt(landed, u.userId, st[2]!);
    expect((await runAt(landed, u.userId, (await steps(run.id))[2]!)).kind).toBe('done');
    expect(n).toBe(2);

    const blind = setup();
    const u2 = await student();
    const run2 = await begin(blind, u2.token, await priya(u2.userId));
    st = await steps(run2.id);
    await runAt(blind, u2.userId, st[0]!);
    await runAt(blind, u2.userId, st[1]!);
    let tries = 0;
    blind.world.on.comment = () => {
      tries++;
      return jsonRes(504, { type: 'errors/request_timeout' });
    };
    blind.world.on.comments = () => jsonRes(503, { type: 'errors/service_unavailable' });
    await runAt(blind, u2.userId, st[2]!);
    expect(await runAt(blind, u2.userId, (await steps(run2.id))[2]!)).toEqual({
      kind: 'skipped',
      note: 'unconfirmed',
    });
    expect(tries).toBe(1);
    expect((await runRow(run2.id)).status).toBe('done');
  });

  it('skips the steps on a post that was deleted, and finishes', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const st = await steps(run.id);
    await runAt(k, u.userId, st[0]!);
    k.world.on.react = () => jsonRes(404, { type: 'errors/resource_not_found', title: 'Post not found' });
    expect(await runAt(k, u.userId, st[1]!)).toEqual({ kind: 'skipped', note: 'post_gone' });
    const after = await steps(run.id);
    expect(after.map((s) => [s.status, s.note])).toEqual([
      ['done', null],
      ['skipped', 'post_gone'],
      ['skipped', 'post_gone'],
    ]);
    // no comment was ever tried on it
    expect(k.unipile().filter((c) => /\/comments$/.test(new URL(c.url).pathname))).toEqual([]);
    expect((await runRow(run.id)).status).toBe('done');
    // an invalid post (422) reads the same way
    const k2 = setup();
    const run2 = await begin(k2, u.token, await priya(u.userId));
    const st2 = await steps(run2.id);
    await runAt(k2, u.userId, st2[0]!);
    await runAt(k2, u.userId, st2[1]!);
    k2.world.on.comment = () => jsonRes(422, { type: 'errors/invalid_post' });
    expect(await runAt(k2, u.userId, st2[2]!)).toEqual({ kind: 'skipped', note: 'post_gone' });
  });

  it('takes "already reacted" as done', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId), null);
    const st = await steps(run.id);
    await runAt(k, u.userId, st[0]!);
    k.world.on.react = () => jsonRes(422, { type: 'errors/action_already_performed' });
    expect((await runAt(k, u.userId, st[1]!)).kind).toBe('done');
    expect((await steps(run.id))[1]).toMatchObject({ status: 'done', note: 'already_reacted' });
  });

  it('stops the run when LinkedIn turns the account away', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const st = await steps(run.id);
    k.world.on.profile = () => jsonRes(401, { type: 'errors/disconnected_account' });
    expect(await runAt(k, u.userId, st[0]!)).toEqual({ kind: 'stopped', reason: 'linkedin_sign_in' });
    expect(await runRow(run.id)).toMatchObject({ status: 'stopped', stop_reason: 'linkedin_sign_in' });
    const n = k.unipile().length;
    for (const s of await steps(run.id)) {
      expect(s.status).toBe('skipped');
      k.clock.now += DAY;
      expect((await runWarmupStep(k.services(), u.userId, s.id)).kind).toBe('nothing');
    }
    expect(k.unipile()).toHaveLength(n);
    // a stopped run tells nobody it is done
    expect(await notices(u.userId)).toEqual([]);
  });

  it('closes a step whose worker died twice instead of trying a third time', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId), null);
    const [first] = await steps(run.id);
    await t.db.sql`
      update orbit.warmup_steps set status = 'running', attempts = 2, claimed_at = now() - interval '20 minutes'
       where id = ${first!.id}::uuid`;
    // the schedule puts it back in line, marked
    await t.db.sql`select orbit.enqueue_warmup_steps()`;
    expect((await steps(run.id))[0]).toMatchObject({
      status: 'pending',
      attempts: 2,
      result: { interrupted: true },
    });
    k.clock.now = MONDAY + 2 * MIN;
    const before = k.unipile().length;
    expect(await runWarmupStep(k.services(), u.userId, first!.id)).toEqual({
      kind: 'skipped',
      note: 'failed',
    });
    expect(k.unipile()).toHaveLength(before);
  });
});

describe('what stops a warm-up', () => {
  /** A run with its first step due, a change made to the world, and then the step run. */
  async function stoppedBy(
    change: (c: {
      k: Kit;
      userId: string;
      token: string;
      personId: string;
      run: WarmUpRun;
    }) => Promise<unknown>,
    viaSchedule = false,
  ) {
    const k = setup();
    const u = await student();
    const personId = await priya(u.userId);
    const run = await begin(k, u.token, personId);
    const [first] = await steps(run.id);
    k.clock.now = MONDAY + 2 * MIN;
    await change({ k, userId: u.userId, token: u.token, personId, run });
    const before = k.unipile().length;
    if (viaSchedule) await t.db.sql`select orbit.enqueue_warmup_steps()`;
    const out = await runWarmupStep(k.services(), u.userId, first!.id);
    expect(k.unipile(), 'no LinkedIn call after the stop').toHaveLength(before);
    expect(mutations(k.unipile())).toEqual([]);
    return { out, row: await runRow(run.id), steps: await steps(run.id), k, u, run };
  }

  it('the student’s Stop, at any time', async () => {
    const r = await stoppedBy(async ({ k, token, run }) => {
      const s = await k.call<{ stopped: boolean; run: WarmUpRun }>('/warmups/stop', token, {
        warmupId: run.id,
      });
      expect(s.body).toMatchObject({ stopped: true, run: { status: 'stopped', stopReason: 'cancelled' } });
      // Stop by person works too, and a second Stop is a no-op
      expect(
        (await k.call<{ stopped: boolean }>('/warmups/stop', token, { personId: run.personId })).body.stopped,
      ).toBe(false);
    });
    expect(r.out.kind).toBe('nothing');
    expect(r.row).toMatchObject({ status: 'stopped', stop_reason: 'cancelled' });
    expect(r.steps.map((s) => [s.status, s.note])).toEqual([
      ['skipped', 'stopped'],
      ['skipped', 'stopped'],
      ['skipped', 'stopped'],
    ]);
    // a new warm-up for the same person can be started afterwards
    await begin(r.k, r.u.token, r.run.personId);
    // and another student cannot stop it
    const other = await student();
    expect(
      (await r.k.call<{ stopped: boolean }>('/warmups/stop', other.token, { personId: r.run.personId })).body
        .stopped,
    ).toBe(false);
  });

  const cases: [string, string, Parameters<typeof stoppedBy>[0]][] = [
    [
      'the person replies',
      'replied',
      ({ userId, personId }) =>
        addThread(
          t,
          userId,
          personId,
          [
            {
              direction: 'in',
              at: new Date(MONDAY + MIN).toISOString(),
              body: 'Saw you looked at my profile. What are you working on?',
            },
          ],
          { provider: 'linkedin' },
        ),
    ],
    [
      'the student writes to them',
      'messaged',
      ({ userId, personId }) =>
        addThread(
          t,
          userId,
          personId,
          [{ direction: 'out', at: new Date(MONDAY + MIN).toISOString(), body: 'Hi Priya' }],
          {
            provider: 'linkedin',
          },
        ),
    ],
    [
      'a first message is approved to go',
      'messaged',
      ({ userId, personId }) => t.db.sql`
        insert into orbit.drafts (user_id, person_id, channel, kind, body, status, updated_at)
        values (${userId}::uuid, ${personId}::uuid, 'linkedin', 'outreach', 'Hi Priya', 'approved', ${new Date(MONDAY + MIN)}::timestamptz)`,
    ],
    [
      'they become a connection',
      'connected',
      ({ personId }) =>
        t.db.sql`update orbit.people set linkedin_connected_on = '2026-11-16' where id = ${personId}::uuid`,
    ],
    [
      'the student sends them a connection request from Orbit',
      'connect_sent',
      ({ userId, personId }) => t.db.sql`
        insert into orbit.linkedin_connects (user_id, target, person_id, status, sent_at)
        values (${userId}::uuid, 'in:priya', ${personId}::uuid, 'sent', now())`,
    ],
    [
      'a connection request that may have gone',
      'connect_sent',
      ({ userId, personId }) => t.db.sql`
        insert into orbit.linkedin_connects (user_id, target, person_id, status)
        values (${userId}::uuid, 'in:priya', ${personId}::uuid, 'unconfirmed')`,
    ],
    [
      'they are marked do not contact',
      'do_not_contact',
      ({ personId }) => t.db.sql`update orbit.people set do_not_contact = true where id = ${personId}::uuid`,
    ],
    [
      'they are hidden',
      'hidden',
      ({ personId }) => t.db.sql`update orbit.people set hidden_at = now() where id = ${personId}::uuid`,
    ],
    [
      'they are merged into someone else',
      'merged',
      async ({ userId, personId }) => {
        const keep = await addPerson(t, userId, { name: 'Priya R' });
        await t.db.sql`update orbit.people set merged_into = ${keep}::uuid where id = ${personId}::uuid`;
      },
    ],
    [
      'they are deleted',
      'person_gone',
      ({ personId }) => t.db.sql`update orbit.people set deleted_at = now() where id = ${personId}::uuid`,
    ],
    [
      'LinkedIn is disconnected',
      'linkedin_disconnected',
      ({ userId }) =>
        t.db.sql`update orbit.integration_accounts set status = 'revoked' where user_id = ${userId}::uuid`,
    ],
    [
      'the LinkedIn row is gone',
      'linkedin_disconnected',
      ({ userId }) => t.db.sql`delete from orbit.integration_accounts where user_id = ${userId}::uuid`,
    ],
    [
      'LinkedIn is parked',
      'linkedin_parked',
      ({ userId }) => t.db.sql`
        update orbit.integration_accounts set status = 'parked', external_account_id = null where user_id = ${userId}::uuid`,
    ],
    [
      'LinkedIn needs a new sign-in',
      'linkedin_sign_in',
      ({ userId }) =>
        t.db
          .sql`update orbit.integration_accounts set status = 'needs_reauth' where user_id = ${userId}::uuid`,
    ],
    [
      'another LinkedIn account was connected',
      'linkedin_changed',
      ({ userId }) => t.db.sql`
        update orbit.integration_accounts set external_account_id = 'acc-another' where user_id = ${userId}::uuid`,
    ],
    [
      'the browser’s pipeline says they replied',
      'replied',
      ({ userId, personId }) => t.db.sql`
        insert into orbit.chats (user_id, person_id, stage) values (${userId}::uuid, ${personId}::uuid, 'replied')`,
    ],
    [
      'the student moves the card back to To contact',
      'cancelled',
      ({ userId, personId }) => t.db.sql`
        insert into orbit.chats (user_id, person_id, stage) values (${userId}::uuid, ${personId}::uuid, 'identified')`,
    ],
    [
      'the student archives the card',
      'cancelled',
      ({ userId, personId }) => t.db.sql`
        insert into orbit.chats (user_id, person_id, stage, stage_entered_at, archived_at)
        values (${userId}::uuid, ${personId}::uuid, 'warming', ${new Date(MONDAY - DAY)}::timestamptz, now())`,
    ],
    [
      'the browser’s pipeline says a message went out',
      'messaged',
      ({ userId, personId }) => t.db.sql`
        insert into orbit.chats (user_id, person_id, stage) values (${userId}::uuid, ${personId}::uuid, 'outreach_sent')`,
    ],
  ];
  for (const [name, reason, change] of cases)
    it(`${name}: stopped (${reason}), and nothing more is done`, async () => {
      const r = await stoppedBy(change);
      expect(r.out).toEqual({ kind: 'stopped', reason });
      expect(r.row).toMatchObject({ status: 'stopped', stop_reason: reason });
      expect(r.steps.every((s) => s.status === 'skipped')).toBe(true);
      expect(await notices(r.u.userId)).toEqual([]);
      // the schedule alone stops it as well, before any step is due
      const viaTick = await stoppedBy(change, true);
      expect(viaTick.row).toMatchObject({ status: 'stopped', stop_reason: reason });
      expect(viaTick.out.kind).toBe('nothing');
    });

  it('a chat in the "warming" stage, an old card, a message or a connection request from before the start, or one still on its way, stops nothing', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const run = await begin(k, u.token, p);
    await t.db
      .sql`insert into orbit.chats (user_id, person_id, stage) values (${u.userId}::uuid, ${p}::uuid, 'warming')`;
    // an old card for the same person that went quiet last year, one that sat at To contact before the warm-up, and
    // a conversation from long ago
    await t.db.sql`
      insert into orbit.chats (user_id, person_id, stage, stage_entered_at)
      values (${u.userId}::uuid, ${p}::uuid, 'no_response', ${new Date(MONDAY - 200 * DAY)}::timestamptz),
             (${u.userId}::uuid, ${p}::uuid, 'identified', ${new Date(MONDAY - 2 * DAY)}::timestamptz),
             (${u.userId}::uuid, ${p}::uuid, 'replied', ${new Date(MONDAY - 300 * DAY)}::timestamptz)`;
    // a connection request sent before the warm-up, and one still on its way to LinkedIn
    await t.db.sql`
      insert into orbit.linkedin_connects (user_id, target, person_id, status, created_at, sent_at)
      values (${u.userId}::uuid, 'in:priya', ${p}::uuid, 'sent', ${new Date(MONDAY - 5 * DAY)}::timestamptz,
              ${new Date(MONDAY - 5 * DAY)}::timestamptz),
             (${u.userId}::uuid, 'id:ACoPriya', ${p}::uuid, 'sending', now(), null)`;
    await addThread(t, u.userId, p, [
      { direction: 'in', at: new Date(MONDAY - 30 * DAY).toISOString(), body: 'An old note' },
      { direction: 'out', at: new Date(MONDAY - 29 * DAY).toISOString(), body: 'An old answer' },
    ]);
    await t.db.sql`select orbit.enqueue_warmup_steps()`;
    expect((await runRow(run.id)).status).toBe('running');
    const [first] = await steps(run.id);
    expect((await runAt(k, u.userId, first!)).kind).toBe('done');
  });

  it('turning "Run warm-ups for me" off stops every warm-up at once', async () => {
    const k = setup();
    const u = await student();
    const a = await begin(k, u.token, await priya(u.userId));
    const b = await begin(k, u.token, await priya(u.userId));
    const r = await k.call('/settings/profile', u.token, { warmUpAuto: false });
    expect(r.status).toBe(200);
    for (const run of [a, b])
      expect(await runRow(run.id)).toMatchObject({ status: 'stopped', stop_reason: 'setting_off' });
    const [s] = await t.db.sql<{ settings: Record<string, unknown> }>`
      select settings from orbit.users where id = ${u.userId}::uuid`;
    expect(s!.settings.warmup_auto).toBe(false);
    // nothing runs for them, and nothing new starts
    k.clock.now = MONDAY + 3 * DAY;
    const before = k.unipile().length;
    for (const st of await steps(a.id))
      expect((await runWarmupStep(k.services(), u.userId, st.id)).kind).toBe('nothing');
    expect(
      (await k.call<Preview>('/warmups/preview', u.token, { personId: await priya(u.userId) })).body.reason,
    ).toBe('off');
    expect(k.unipile()).toHaveLength(before);
    // back on: the key is removed (on is the default) and a warm-up can start again
    await k.call('/settings/profile', u.token, { warmUpAuto: true });
    const [s2] = await t.db.sql<{ settings: Record<string, unknown> }>`
      select settings from orbit.users where id = ${u.userId}::uuid`;
    expect(s2!.settings).not.toHaveProperty('warmup_auto');
    await begin(k, u.token, await priya(u.userId));
  });

  it('an account in a passing error waits instead of stopping', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId));
    const [first] = await steps(run.id);
    await t.db.sql`update orbit.integration_accounts set status = 'error' where user_id = ${u.userId}::uuid`;
    k.clock.now = MONDAY + 2 * MIN;
    const before = k.unipile().length;
    expect(await runWarmupStep(k.services(), u.userId, first!.id)).toMatchObject({
      kind: 'waiting',
      why: 'account',
    });
    expect(k.unipile()).toHaveLength(before);
    expect((await runRow(run.id)).status).toBe('running');
  });
});

describe('done', () => {
  it('tells the student once, with a link to the person, however often the end is reached', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const run = await begin(k, u.token, p);
    await runAll(k, u.userId, run.id);
    const row = await runRow(run.id);
    expect(row).toMatchObject({ status: 'done', stop_reason: null });
    expect(row.notified_at).not.toBeNull();
    expect(row.finished_at).not.toBeNull();
    // reaching the end again (a late job, a second worker) writes nothing more
    await Promise.all([1, 2, 3].map(() => finishIfOver(k.services(), u.userId, run.id, k.now())));
    expect(await notices(u.userId)).toEqual([
      {
        title: `Orbit finished the warm-up for Priya`,
        // a run from before the request was its last step: the request is the student's to send
        body: 'Your connection request is ready to send.',
        link: `/people/${p}`,
      },
    ]);
    for (const n of await notices(u.userId)) expect(`${n.title} ${n.body}`).not.toMatch(/[—!]/);
    // the browser gets the finished run
    const pulled = (await k.pull(u.token)).body.changes.warmups!.find((w) => w.id === run.id)!;
    expect(pulled).toMatchObject({ status: 'done' });
    expect((pulled.steps as { status: string }[]).map((s) => s.status)).toEqual(['done', 'done', 'done']);
    expect(pulled.finishedAt).toBeTruthy();
    // "the student saw it" is kept once
    const told = await k.call<{ ok: boolean }>('/warmups/told', u.token, { warmupId: run.id });
    expect(told.body.ok).toBe(true);
    expect((await k.call<{ ok: boolean }>('/warmups/told', u.token, { warmupId: run.id })).body.ok).toBe(
      false,
    );
    // a run of that kind never wrote a draft or sent anything (the run of today sends its request: see "the run
    // ends with the connection request" below)
    expect(await t.db.sql`select 1 from orbit.drafts where user_id = ${u.userId}::uuid`).toHaveLength(0);
    expect(k.unipile().filter((c) => c.url.endsWith('/users/invite'))).toHaveLength(0);
  });

  it('says so when no step could run', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId), null);
    k.world.on.profile = () => jsonRes(500, {});
    k.world.on.react = () => jsonRes(500, {});
    const out = await runAll(k, u.userId, run.id);
    expect(out.map((o) => o.kind)).toEqual(['retry', 'skipped', 'retry', 'skipped']);
    expect((await runRow(run.id)).status).toBe('done');
    expect(await notices(u.userId)).toEqual([
      expect.objectContaining({ title: 'Orbit could not run the warm-up for Priya' }),
    ]);
  });

  it('each step that runs moves the run, so the browser hears of it', async () => {
    const k = setup();
    const u = await student();
    const mark = async () =>
      (
        await t.db.sql<{ at: string }>`
        select changed_at::text as at from orbit.user_marks where user_id = ${u.userId}::uuid`
      )[0]?.at;
    const p = await priya(u.userId);
    const m0 = await mark();
    // The preview row itself is not sent to the browser. (This pinned that the "something changed" mark does not
    // move for a preview. It moves now, because the read of their posts writes how active they are onto the person,
    // which every surface reads: the browser should hear of that.)
    await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect((await k.pull(u.token)).body.changes.warmups ?? []).toEqual([]);
    const mPreview = await mark();
    const run = await begin(k, u.token, p);
    const m1 = await mark();
    expect(m1).not.toBe(mPreview);
    const first = await k.pull(u.token);
    expect(first.body.changes.warmups).toHaveLength(1);
    // nothing changed: nothing comes down again
    expect((await k.pull(u.token, first.body.cursor)).body.changes.warmups ?? []).toEqual([]);
    const [st] = await steps(run.id);
    await runAt(k, u.userId, st!);
    // the mark the browser polls moved, so it pulls now rather than at the next timer
    expect(await mark()).not.toBe(m1);
    const next = await k.pull(u.token, first.body.cursor);
    expect(next.body.changes.warmups).toHaveLength(1);
    expect((next.body.changes.warmups![0]!.steps as { status: string }[]).map((s) => s.status)).toEqual([
      'done',
      'pending',
      'pending',
    ]);
  });
});

// ---- the one click ---------------------------------------------------------------------------------------------------

type Go = Started & { already?: boolean };
type CommentOk = { ok: boolean; reason?: string; run?: WarmUpRun };
const p0 = () => '00000000-0000-4000-8000-000000000000';

describe('the one click (/warmups/go)', () => {
  // This pinned "the comment waits for the OK" on a new run. A new run has no comment step: one press starts
  // everything, the request included, and nothing waits for the student.
  it('makes the plan and starts it in one call, the request included: nothing waits for the student', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const r = await k.call<Go>('/warmups/go', u.token, { personId: p, source: 'manual', note: 'Hi Priya' });
    expect(r.status).toBe(200);
    expect(r.body.ok, JSON.stringify(r.body)).toBe(true);
    expect(r.body.already).toBeUndefined();
    const run = r.body.run!;
    expect(run.status).toBe('running');
    expect(run.personId).toBe(p);
    expect(run.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(run.steps.every((s) => s.status === 'pending')).toBe(true);
    expect(run.note).toBe('Hi Priya');
    expect(run.followUp).toBeNull();
    // no comment, and no drafted one waiting
    expect(run.comment).toBeNull();
    expect(run.commentDraft).toBeUndefined();
    // no preview row is left for a browser to hold
    expect(
      await t.db.sql`select 1 from orbit.warmups where person_id = ${p}::uuid and status = 'preview'`,
    ).toHaveLength(0);
    // LinkedIn was read (the posts), and nothing was done on it by the click
    expect(mutations(k.unipile())).toEqual([]);
    const [audit] = await t.db.sql<{ details: Record<string, unknown> }>`
      select details from orbit.audit_log where target_id = ${run.id} and action = 'warmup.start'`;
    expect(audit!.details).toMatchObject({ source: 'manual', request: true, noteChars: 8, followUpChars: 0 });
    const pulled = (await k.pull(u.token)).body.changes.warmups!.find((w) => w.id === run.id)!;
    expect(pulled).toMatchObject({ comment: null, note: 'Hi Priya', followUp: null, activity: 'active' });
    expect(pulled).not.toHaveProperty('commentDraft');
  });

  it('pressed twice, or twice at once, answers with the run already under way', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const [a, b] = await Promise.all([
      k.call<Go>('/warmups/go', u.token, { personId: p }),
      k.call<Go>('/warmups/go', u.token, { personId: p }),
    ]);
    expect(a.body.ok, JSON.stringify(a.body)).toBe(true);
    expect(b.body.ok, JSON.stringify(b.body)).toBe(true);
    expect(a.body.run!.id).toBe(b.body.run!.id);
    const again = await k.call<Go>('/warmups/go', u.token, { personId: p });
    expect(again.body).toMatchObject({ ok: true, already: true, run: { id: a.body.run!.id } });
    expect(
      await t.db.sql`select 1 from orbit.warmups where person_id = ${p}::uuid and status = 'running'`,
    ).toHaveLength(1);
    expect(await steps(a.body.run!.id)).toHaveLength(3);
  });

  it('reuses a fresh preview without reading LinkedIn again', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const pre = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    const reads = k.unipile().length;
    const r = await k.call<Go>('/warmups/go', u.token, { personId: p });
    expect(r.body.run!.id).toBe(pre.body.preview!.id);
    expect(k.unipile()).toHaveLength(reads);
    expect(k.ai.requests).toHaveLength(1);
  });

  it('refuses in plain reasons, and starts nothing, when it must not run', async () => {
    const k = setup();
    const go = async (token: string, personId: string) =>
      (await k.call<Go>('/warmups/go', token, { personId })).body;
    const off = await student({ settings: { warmup_auto: false } });
    expect(await go(off.token, await priya(off.userId))).toEqual({ ok: false, reason: 'off' });
    const none = await student({ account: null });
    expect(await go(none.token, await priya(none.userId))).toEqual({ ok: false, reason: 'not_connected' });
    const reauth = await student({ status: 'needs_reauth' });
    expect(await go(reauth.token, await priya(reauth.userId))).toEqual({ ok: false, reason: 'sign_in' });
    const u = await student();
    expect(await go(u.token, await priya(u.userId, { doNotContact: true }))).toEqual({
      ok: false,
      reason: 'blocked',
    });
    expect(await go(u.token, await addPerson(t, u.userId, { name: 'No Link' }))).toEqual({
      ok: false,
      reason: 'no_profile',
    });
    const other = await student();
    expect(await go(u.token, await priya(other.userId))).toEqual({ ok: false, reason: 'unknown_person' });
    expect(k.unipile()).toEqual([]);
    // LinkedIn saying slow down starts nothing (a 503 used to as well; it now runs as "not active", tested below)
    k.world.on.posts = () => jsonRes(429, { type: 'errors/too_many_requests' });
    expect(await go(u.token, await priya(u.userId))).toEqual({ ok: false, reason: 'busy' });
    const bare = setup({ env: { ...ALL_KEYS, unipileKey: undefined } });
    expect((await bare.call<Go>('/warmups/go', u.token, { personId: await priya(u.userId) })).body).toEqual({
      ok: false,
      reason: 'unconfigured',
    });
    expect(await t.db.sql`select 1 from orbit.warmup_steps where user_id = ${u.userId}::uuid`).toHaveLength(
      0,
    );
    // a malformed call is a 400, never a run
    expect((await k.call('/warmups/go', u.token, {})).status).toBe(400);
    expect((await k.call('/warmups/go', u.token, { personId: p0(), source: 'Not a word!' })).status).toBe(
      400,
    );
  });
});

describe('a second preview never breaks the first', () => {
  it('preview, preview again, Start with the first id: it starts', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const a = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    const b = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect(b.body.ok).toBe(true);
    const s = await k.call<Started>('/warmups/start', u.token, {
      warmupId: a.body.preview!.id,
      comment: COMMENT,
    });
    expect(s.status).toBe(200);
    expect(s.body.ok, JSON.stringify(s.body)).toBe(true);
    // the comment an older browser sends is ignored: the run ends with the request
    expect(s.body.run!.comment).toBeNull();
    expect(s.body.run!.steps.at(-1)!.kind).toBe('connect');
  });

  it('a preview that finishes after a second one keeps the second one’s row, and Start with it works', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    // the first preview's read of LinkedIn is slow: a second one (another tab, the sheet opened again) starts and
    // finishes meanwhile. The first used to delete the row the second had returned, and Start with it was a 404.
    let release!: () => void;
    const gate = new Promise<void>((ok) => {
      release = ok;
    });
    let reads = 0;
    k.world.on.posts = (() => {
      reads++;
      return reads === 1
        ? gate.then(() => jsonRes(200, { object: 'PostList', items: k.world.posts }))
        : undefined;
    }) as unknown as World['on']['posts'];
    const slow = k.call<Preview>('/warmups/preview', u.token, { personId: p });
    while (reads < 1) await new Promise((r) => setTimeout(r, 5));
    const second = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    release();
    const first = await slow;
    // both callers hold the same plan, and it is there
    expect(first.body.preview!.id).toBe(second.body.preview!.id);
    const held = second.body.preview!.id;
    expect(await t.db.sql`select 1 from orbit.warmups where id = ${held}::uuid`).toHaveLength(1);
    const s = await k.call<Started>('/warmups/start', u.token, { warmupId: held, comment: COMMENT });
    expect(s.status).toBe(200);
    expect(s.body.ok, JSON.stringify(s.body)).toBe(true);
  });

  it('two previews at the same moment leave both ids startable, and one run', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const [a, b] = await Promise.all([
      k.call<Preview>('/warmups/preview', u.token, { personId: p }),
      k.call<Preview>('/warmups/preview', u.token, { personId: p }),
    ]);
    const first = await k.call<Started>('/warmups/start', u.token, { warmupId: a.body.preview!.id });
    expect(first.body.ok, JSON.stringify(first.body)).toBe(true);
    const second = await k.call<Started>('/warmups/start', u.token, {
      warmupId: b.body.preview!.id,
      personId: p,
    });
    expect(second.status).toBe(200);
    // the same preview (pressed twice), or another one for a person whose run is under way: never a 404
    expect(second.body.run!.id).toBe(first.body.run!.id);
    expect(
      await t.db.sql`select 1 from orbit.warmups where person_id = ${p}::uuid and status = 'running'`,
    ).toHaveLength(1);
  });

  it('a Start whose preview is gone makes the plan again for the person instead of failing', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const a = await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    // too old: the next preview replaces it
    await t.db.sql`update orbit.warmups set created_at = ${new Date(MONDAY - 7 * HOUR)}::timestamptz
                    where id = ${a.body.preview!.id}::uuid`;
    await k.call<Preview>('/warmups/preview', u.token, { personId: p });
    expect(await t.db.sql`select 1 from orbit.warmups where id = ${a.body.preview!.id}::uuid`).toHaveLength(
      0,
    );
    const s = await k.call<Started>('/warmups/start', u.token, {
      warmupId: a.body.preview!.id,
      personId: p,
      comment: COMMENT,
    });
    expect(s.status).toBe(200);
    expect(s.body.ok, JSON.stringify(s.body)).toBe(true);
    // a comment sent for a plan that is gone is not carried over, and none waits: a run has no comment step
    expect(s.body.run!.comment).toBeNull();
    expect(s.body.run!.commentDraft).toBeUndefined();
    // without the person, the plan cannot be made again, and the answer says so in words
    const gone = await k.call<{ error: { message: string } }>('/warmups/start', u.token, {
      warmupId: p0(),
      comment: COMMENT,
    });
    expect(gone.status).toBe(404);
    expect(gone.body.error.message).toBe('That warm-up plan is gone. Start it again.');
  });
});

// A run started today has no comment step. Runs from before, whose drafted comment still waits for the student's OK,
// keep every rule below until they are over.
describe('the comment waits for the OK (a run from before the request was its last step)', () => {
  it('stores the exact words the student approved, and posts them byte for byte', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const run = await begin(k, u.token, p, WAITS);
    const mine = 'Day two in prod.  Did that hold at 20+ people?\nAsking as a student, très curious 🙂';
    // refused words: plain words back, nothing stored
    for (const bad of ['', '   ', 'x'.repeat(WARMUP_AUTO_CAPS.commentMaxChars + 1), 'Hi {{0}}, nice']) {
      const r = await k.call<{ error: { message: string } }>('/warmups/comment', u.token, {
        warmupId: run.id,
        comment: bad,
      });
      expect(r.status).toBe(400);
      expect(r.body.error.message).toMatch(/^[A-Z].*\.$/);
    }
    expect((await k.call('/warmups/comment', u.token, { warmupId: run.id, comment: 42 })).status).toBe(400);
    expect((await runRow(run.id)).comment).toBeNull();
    const ok = await k.call<CommentOk>('/warmups/comment', u.token, { warmupId: run.id, comment: mine });
    expect(ok.body.ok, JSON.stringify(ok.body)).toBe(true);
    expect(ok.body.run!.comment).toBe(mine);
    expect(ok.body.run!.commentApprovedAt).toBeTruthy();
    // the same OK again is fine; other words never replace approved ones, by the route or by hand
    expect(
      (await k.call<CommentOk>('/warmups/comment', u.token, { warmupId: run.id, comment: mine })).body.ok,
    ).toBe(true);
    expect(
      (await k.call<CommentOk>('/warmups/comment', u.token, { warmupId: run.id, comment: 'Other words' }))
        .body,
    ).toMatchObject({ ok: false, reason: 'decided' });
    await expect(
      t.db.sql`update orbit.warmups set comment = 'Other words' where id = ${run.id}::uuid`,
    ).rejects.toThrow(/cannot change after Start/);
    await expect(
      t.db.sql`update orbit.warmups set comment = null where id = ${run.id}::uuid`,
    ).rejects.toThrow(/cannot change after Start/);
    // another student cannot approve it
    const other = await student();
    expect(
      (await k.call<CommentOk>('/warmups/comment', other.token, { warmupId: run.id, comment: 'Mine' })).body,
    ).toEqual({ ok: false, reason: 'gone' });
    const before = k.unipile().length;
    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }, { kind: 'done' }, { kind: 'done' }]);
    const posted = k
      .unipile()
      .slice(before)
      .filter((c) => /\/comments$/.test(new URL(c.url).pathname));
    expect(posted).toHaveLength(1);
    expect((posted[0]!.body as { text: string }).text).toBe(mine);
    const [audit] = await t.db.sql<{ details: Record<string, unknown> }>`
      select details from orbit.audit_log where target_id = ${run.id} and action = 'warmup.comment'`;
    expect(audit!.details).toMatchObject({ commentApproved: true, commentEdited: true });
  });

  it('a comment step that comes due with no OK is skipped quietly; the view and the like still happen', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const run = await begin(k, u.token, p, WAITS);
    const before = k.unipile().length;
    expect(await runAll(k, u.userId, run.id)).toEqual([
      { kind: 'done' },
      { kind: 'done' },
      { kind: 'skipped', note: 'not_approved' },
    ]);
    const made = k.unipile().slice(before);
    expect(made.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      `GET /api/v1/users/ACoAAPriya${people}`,
      'POST /api/v1/posts/reaction',
    ]);
    // nothing was posted, and the run finished as a warm-up that ran
    expect(
      await t.db
        .sql`select 1 from orbit.warmup_actions where kind = 'comment_post' and user_id = ${u.userId}::uuid`,
    ).toHaveLength(0);
    expect((await runRow(run.id)).status).toBe('done');
    expect(await notices(u.userId)).toEqual([
      expect.objectContaining({ title: 'Orbit finished the warm-up for Priya' }),
    ]);
    // after its time, an OK is too late, and says so
    expect(
      (await k.call<CommentOk>('/warmups/comment', u.token, { warmupId: run.id, comment: COMMENT })).body,
    ).toMatchObject({ ok: false, reason: 'too_late' });
  });

  it('Skip closes the comment step at once; an OK after it is too late', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId), WAITS);
    const r = await k.call<CommentOk>('/warmups/comment', u.token, { warmupId: run.id, comment: null });
    expect(r.body.ok).toBe(true);
    expect(r.body.run!.steps.find((s) => s.kind === 'comment_post')).toMatchObject({
      status: 'skipped',
      note: 'left_out',
    });
    expect(r.body.run!.comment).toBeNull();
    expect(
      (await k.call<CommentOk>('/warmups/comment', u.token, { warmupId: run.id, comment: COMMENT })).body,
    ).toMatchObject({ ok: false, reason: 'too_late' });
    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }, { kind: 'done' }]);
    expect(k.unipile().filter((c) => /\/comments$/.test(new URL(c.url).pathname))).toHaveLength(0);
  });

  it('an OK given once the comment step is due is too late', async () => {
    const k = setup();
    const u = await student();
    const run = await begin(k, u.token, await priya(u.userId), WAITS);
    const comment = (await steps(run.id)).find((s) => s.kind === 'comment_post')!;
    k.clock.now = new Date(comment.due_at).getTime() + MIN;
    expect(
      (await k.call<CommentOk>('/warmups/comment', u.token, { warmupId: run.id, comment: COMMENT })).body,
    ).toMatchObject({ ok: false, reason: 'too_late' });
    expect((await runRow(run.id)).comment).toBeNull();
  });
});

// ---- the run of today: it ends with the connection request -----------------------------------------------------------

const NOTE =
  'Hi Priya, I read your post on shipping in week one. I am a student at NYU and would like to connect.';
const FOLLOW =
  'Thanks for connecting, Priya. Would you have 15 minutes in the next couple of weeks to tell me about your work?';
const invites = (k: Kit) => k.unipile().filter((c) => c.url.endsWith('/api/v1/users/invite'));
const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
const markers = (userId: string) =>
  t.db.sql<{ status: string; invitation_id: string | null; person_id: string | null }>`
    select status, invitation_id, person_id from orbit.linkedin_connects where user_id = ${userId}::uuid`;
const followUps = (userId: string) =>
  t.db.sql<{ id: string; body: string; status: string; error: string | null; channel: string; kind: string }>`
    select id, body, status, error, channel, kind from orbit.drafts where user_id = ${userId}::uuid`;
const audits = (userId: string, action: string) =>
  t.db.sql<{ actor: string; details: Record<string, unknown> }>`
    select actor, details from orbit.audit_log where user_id = ${userId}::uuid and action = ${action}
     order by created_at`;

/** One press, then the steps before the last one run: the request (or the message) is next. */
async function atLastStep(
  k: Kit,
  u: { userId: string; token: string },
  personId: string,
  words: Parameters<typeof press>[3] = { note: NOTE, followUp: FOLLOW },
) {
  const run = await press(k, u.token, personId, words);
  const st = await steps(run.id);
  for (const s of st.slice(0, -1)) expect((await runAt(k, u.userId, s)).kind, s.kind).toBe('done');
  const last = (await steps(run.id)).at(-1)!;
  k.clock.now = Math.max(k.clock.now, new Date(last.due_at).getTime());
  return { run, last };
}

describe('the run ends with the connection request', () => {
  it('one press: the view and the like on day 1, the request on day 2 with the note, the follow-up kept for the accept', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    await t.db.sql`insert into orbit.chats (user_id, person_id, stage, stage_entered_at)
           values (${u.userId}::uuid, ${p}::uuid, 'identified', ${new Date(MONDAY - 2 * DAY)}::timestamptz)`;
    const run = await press(k, u.token, p, { note: NOTE, followUp: FOLLOW });
    expect(run.steps.map((s) => [s.kind, day(s.dueAt)])).toEqual([
      ['view_profile', '2026-11-16'],
      ['react_post', '2026-11-16'],
      ['connect', '2026-11-17'],
    ]);
    // the press itself sends nothing
    expect(mutations(k.unipile())).toEqual([]);
    const before = k.unipile().length;
    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }, { kind: 'done' }, { kind: 'done' }]);
    expect(
      k
        .unipile()
        .slice(before)
        .map((c) => `${c.method} ${new URL(c.url).pathname}`),
    ).toEqual([
      `GET /api/v1/users/ACoAAPriya${people}`,
      'POST /api/v1/posts/reaction',
      'POST /api/v1/users/invite',
    ]);
    // the request: from the student's own account, to them, with the note they saw
    expect(invites(k)[0]!.body).toEqual({
      account_id: u.account,
      provider_id: `ACoAAPriya${people}`,
      message: NOTE,
    });
    expect(await markers(u.userId)).toEqual([{ status: 'sent', invitation_id: 'inv-1', person_id: p }]);
    // on record as the row every request cap counts, marked as the warm-up's
    const [sent] = await audits(u.userId, 'linkedin.invite');
    expect(sent).toMatchObject({ actor: 'system', details: { via: 'warmup', warmupId: run.id, note: true } });
    // the follow-up: the student's draft, waiting for the accept, approved for these exact words by their press
    const drafts = await followUps(u.userId);
    expect(drafts).toEqual([
      expect.objectContaining({
        body: FOLLOW,
        status: 'draft',
        error: DRAFT_AFTER_ACCEPT,
        channel: 'linkedin',
        kind: 'outreach',
      }),
    ]);
    for (const action of ['draft.approve', 'draft.confirm']) {
      const [a] = await audits(u.userId, action);
      expect(a, action).toMatchObject({
        actor: 'user',
        details: { after_accept: true, via: 'warmup', warmupId: run.id },
      });
    }
    // nothing else was sent: no message, no comment
    expect(mutations(k.unipile())).toHaveLength(2);
    // the card: a request is out, so it leaves To contact
    const [chat] = await t.db.sql<{ stage: string; data: { connectionRequestedAt?: string } }>`
      select stage, data from orbit.chats where person_id = ${p}::uuid`;
    expect(chat!.stage).toBe('warming');
    expect(chat!.data.connectionRequestedAt).toBeTruthy();
    // done, and the student is told once
    expect(await runRow(run.id)).toMatchObject({ status: 'done', stop_reason: null });
    expect(await notices(u.userId)).toEqual([
      {
        title: 'Orbit sent Priya your connection request',
        body: 'Your follow-up goes a few minutes after they accept.',
        link: `/people/${p}`,
      },
    ]);
    // the step is never run twice
    const [, , last] = await steps(run.id);
    k.clock.now += DAY;
    expect((await runWarmupStep(k.services(), u.userId, last!.id)).kind).toBe('nothing');
    expect(invites(k)).toHaveLength(1);
    // a request counts toward the day's requests from warm-ups
    expect(
      await t.db
        .sql`select 1 from orbit.warmup_actions where user_id = ${u.userId}::uuid and kind = 'connect'`,
    ).toHaveLength(1);
  });

  it('with no follow-up written, none is kept, and the notice does not promise one', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const { run, last } = await atLastStep(k, u, p, { note: NOTE, followUp: null });
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect(await followUps(u.userId)).toEqual([]);
    expect((await notices(u.userId))[0]).toMatchObject({
      title: 'Orbit sent Priya your connection request',
      body: 'It went from your LinkedIn.',
    });
    expect(run.followUp).toBeNull();
  });

  it('a note LinkedIn will not take goes once more with no note, and the plan says so', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    k.world.on.invite = (c) =>
      (c.body as { message?: string }).message
        ? jsonRes(422, { type: 'errors/cannot_resend_yet', detail: 'limit reached' })
        : undefined;
    const { run, last } = await atLastStep(k, u, p);
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect(invites(k).map((c) => (c.body as { message?: string }).message)).toEqual([NOTE, undefined]);
    expect((await steps(run.id)).at(-1)).toMatchObject({ status: 'done', note: 'sent_no_note' });
    expect(await markers(u.userId)).toEqual([{ status: 'sent', invitation_id: 'inv-1', person_id: p }]);
    // the follow-up still waits for the accept
    expect((await followUps(u.userId)).map((d) => d.body)).toEqual([FOLLOW]);
    // with no follow-up written, the note's words are what waits for the accept
    const v = await student();
    const q = await priya(v.userId);
    const second = await atLastStep(k, v, q, { note: NOTE, followUp: null });
    expect(await runWarmupStep(k.services(), v.userId, second.last.id)).toEqual({ kind: 'done' });
    expect((await followUps(v.userId)).map((d) => d.body)).toEqual([NOTE]);
  });

  it('LinkedIn limiting the account: the run stops with one plain reason, and nothing else goes', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    // refused with a note and refused again without one: it is a limit on the account
    k.world.on.invite = () => jsonRes(422, { type: 'errors/cannot_resend_yet', detail: 'limit reached' });
    const { run, last } = await atLastStep(k, u, p);
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({
      kind: 'stopped',
      reason: 'linkedin_restricted',
    });
    expect(invites(k)).toHaveLength(2);
    expect(await runRow(run.id)).toMatchObject({ status: 'stopped', stop_reason: 'linkedin_restricted' });
    // no marker is left (a later try by hand is open), no follow-up is kept, and nobody is told it is done
    expect(await markers(u.userId)).toEqual([]);
    expect(await followUps(u.userId)).toEqual([]);
    expect(await notices(u.userId)).toEqual([]);
    k.clock.now += DAY;
    expect((await runWarmupStep(k.services(), u.userId, last.id)).kind).toBe('nothing');
    expect(invites(k)).toHaveLength(2);
    // a 403 (restricted account) and a 429 (too many requests) stop it the same way
    for (const [status, body] of [
      [403, { type: 'errors/account_restricted' }],
      [429, { type: 'errors/too_many_requests' }],
    ] as const) {
      const v = await student();
      const k2 = setup();
      k2.world.on.invite = () => jsonRes(status, body);
      const r = await atLastStep(k2, v, await priya(v.userId), { note: null, followUp: FOLLOW });
      expect(await runWarmupStep(k2.services(), v.userId, r.last.id), String(status)).toEqual({
        kind: 'stopped',
        reason: 'linkedin_restricted',
      });
      expect(await followUps(v.userId)).toEqual([]);
    }
  });

  it('LinkedIn turning the account away at the request stops the run for a new sign-in', async () => {
    const k = setup();
    const u = await student();
    k.world.on.invite = () => jsonRes(401, { type: 'errors/disconnected_account' });
    const { run, last } = await atLastStep(k, u, await priya(u.userId));
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({
      kind: 'stopped',
      reason: 'linkedin_sign_in',
    });
    expect(await runRow(run.id)).toMatchObject({ status: 'stopped', stop_reason: 'linkedin_sign_in' });
    expect(await markers(u.userId)).toEqual([]);
    expect(await followUps(u.userId)).toEqual([]);
  });

  it('a request that may have gone is never sent again', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    k.world.on.invite = () => jsonRes(503, {});
    const { run, last } = await atLastStep(k, u, p);
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect((await steps(run.id)).at(-1)).toMatchObject({ status: 'done', note: 'request_unconfirmed' });
    expect(await markers(u.userId)).toEqual([{ status: 'unconfirmed', invitation_id: null, person_id: p }]);
    expect((await notices(u.userId))[0]).toMatchObject({
      title: 'Check your request to Priya on LinkedIn',
      body: 'LinkedIn did not confirm it. Orbit did not send it twice.',
    });
    // a second warm-up for them later finds the marker and sends nothing
    k.world.on.invite = undefined;
    k.clock.now += 3 * DAY;
    const again = await atLastStep(k, u, p);
    expect(await runWarmupStep(k.services(), u.userId, again.last.id)).toEqual({ kind: 'done' });
    expect(invites(k)).toHaveLength(1);
  });

  it('never a second request while one is waiting: nothing is sent, and the follow-up is kept', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    // sent before the warm-up started (from LinkedIn itself, or from Orbit days ago)
    await t.db.sql`
      insert into orbit.linkedin_connects (user_id, target, person_id, status, created_at, sent_at)
      values (${u.userId}::uuid, 'in:someone', ${p}::uuid, 'sent', ${new Date(MONDAY - 5 * DAY)}::timestamptz,
              ${new Date(MONDAY - 5 * DAY)}::timestamptz)`;
    const { run, last } = await atLastStep(k, u, p);
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect(invites(k)).toHaveLength(0);
    expect((await steps(run.id)).at(-1)).toMatchObject({ status: 'done', note: 'already_requested' });
    expect((await followUps(u.userId)).map((d) => d.body)).toEqual([FOLLOW]);
    expect((await notices(u.userId))[0]).toMatchObject({
      body: 'A connection request to them was already waiting.',
    });
    // not counted as a request of today's
    expect(
      await t.db
        .sql`select 1 from orbit.warmup_actions where user_id = ${u.userId}::uuid and kind = 'connect'`,
    ).toHaveLength(0);
    // LinkedIn itself saying a request is waiting reads the same
    const v = await student();
    const q = await priya(v.userId);
    k.world.on.invite = () => jsonRes(422, { type: 'errors/already_invited_recently' });
    const second = await atLastStep(k, v, q);
    expect(await runWarmupStep(k.services(), v.userId, second.last.id)).toEqual({ kind: 'done' });
    expect((await steps(second.run.id)).at(-1)).toMatchObject({ note: 'already_requested' });
    // and a request sent some other way since the press stops the run before its own
    const w = await student();
    const r = await priya(w.userId);
    k.world.on.invite = undefined;
    const third = await atLastStep(k, w, r);
    await t.db.sql`
      insert into orbit.linkedin_connects (user_id, target, person_id, status, created_at, sent_at)
      values (${w.userId}::uuid, 'in:someone', ${r}::uuid, 'sent', now(), now())`;
    const n = invites(k).length;
    expect(await runWarmupStep(k.services(), w.userId, third.last.id)).toMatchObject({ kind: 'stopped' });
    expect(invites(k)).toHaveLength(n);
  });

  it('do not contact, hidden or a cold pitch since the press: no request goes', async () => {
    for (const [reason, change] of [
      [
        'do_not_contact',
        (p: string) => t.db.sql`update orbit.people set do_not_contact = true where id = ${p}::uuid`,
      ],
      ['hidden', (p: string) => t.db.sql`update orbit.people set hidden_at = now() where id = ${p}::uuid`],
      [
        'cold_pitch',
        (p: string) => t.db.sql`
          update orbit.people set cold_pitch = '{"verdict":"pitch","by":"orbit","at":"2026-11-16T15:00:00Z"}'::jsonb
           where id = ${p}::uuid`,
      ],
    ] as const) {
      const k = setup();
      const u = await student();
      const p = await priya(u.userId);
      const { run, last } = await atLastStep(k, u, p);
      await change(p);
      expect(await runWarmupStep(k.services(), u.userId, last.id), reason).toEqual({
        kind: 'stopped',
        reason,
      });
      expect(invites(k), reason).toHaveLength(0);
      expect(await runRow(run.id)).toMatchObject({ status: 'stopped', stop_reason: reason });
      expect(await followUps(u.userId)).toEqual([]);
    }
    // and none of them can be warmed up in the first place
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    await t.db.sql`
      update orbit.people set cold_pitch = '{"verdict":"pitch","by":"orbit","at":"2026-11-16T15:00:00Z"}'::jsonb
       where id = ${p}::uuid`;
    expect((await k.call<Go>('/warmups/go', u.token, { personId: p })).body).toEqual({
      ok: false,
      reason: 'blocked',
    });
  });

  it('the owner’s stop buttons for sends hold the request, and it goes when they are on again', async () => {
    const k = setup();
    const u = await student();
    const { last } = await atLastStep(k, u, await priya(u.userId));
    for (const name of ['sends', 'auto_sends']) {
      const flip = async (on: boolean) => {
        await t.db.sql`select public.orbit_provider_switch_set(${name}, ${on}, null::text)`;
        forgetSwitches(t.db);
      };
      await flip(false);
      try {
        const held = await runWarmupStep(k.services(), u.userId, last.id);
        expect(held, name).toMatchObject({ kind: 'waiting', why: 'sends_paused' });
        expect(invites(k)).toHaveLength(0);
        k.clock.now += SWITCH_RECHECK_SEC * 1000;
      } finally {
        await flip(true);
      }
    }
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect(invites(k)).toHaveLength(1);
  });

  it('waits for daytime, and goes on a Saturday', async () => {
    const k = setup();
    const u = await student();
    const { last } = await atLastStep(k, u, await priya(u.userId));
    // 22:00 in New York
    k.clock.now = Date.parse('2026-11-18T03:00:00Z');
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toMatchObject({
      kind: 'waiting',
      why: 'hours',
    });
    expect(invites(k)).toHaveLength(0);
    // Saturday noon
    await t.db
      .sql`update orbit.warmup_steps set due_at = ${new Date(MONDAY)}::timestamptz where id = ${last.id}::uuid`;
    k.clock.now = Date.parse('2026-11-21T17:00:00Z');
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect(invites(k)).toHaveLength(1);
  });

  it('someone they can already message gets no request: the run ends with their message, and sends nothing', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const run = await press(k, u.token, p, { note: NOTE, followUp: FOLLOW, needsRequest: false });
    expect(run.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post', 'message']);
    // no request, so no note and no follow-up after an accept
    expect(run.note).toBeNull();
    expect(run.followUp).toBeNull();
    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }, { kind: 'done' }, { kind: 'done' }]);
    expect(invites(k)).toHaveLength(0);
    expect(mutations(k.unipile())).toHaveLength(1);
    expect(await followUps(u.userId)).toEqual([]);
    expect((await steps(run.id)).at(-1)).toMatchObject({ status: 'done', note: 'message_ready' });
    expect(await notices(u.userId)).toEqual([
      expect.objectContaining({ title: 'Your message to Priya is ready' }),
    ]);
    // a connection needs no request, whatever the browser said
    const v = await student();
    const q = await priya(v.userId);
    await t.db.sql`update orbit.people set linkedin_connected_on = '2026-01-05' where id = ${q}::uuid`;
    const theirs = await press(k, v.token, q, { note: NOTE, needsRequest: true });
    expect(theirs.steps.at(-1)!.kind).toBe('message');
  });

  it('no LinkedIn connected: nothing starts, and the reason says to connect it', async () => {
    const k = setup();
    const u = await student({ account: null });
    const p = await priya(u.userId);
    const r = await k.call<Go>('/warmups/go', u.token, { personId: p, note: NOTE });
    expect(r.body).toEqual({ ok: false, reason: 'not_connected' });
    expect(await t.db.sql`select 1 from orbit.warmups where user_id = ${u.userId}::uuid`).toHaveLength(0);
    expect(k.unipile()).toHaveLength(0);
  });
});

describe('the limits on requests', () => {
  /** `n` requests warm-ups already sent for the student, at these times. */
  async function sentAlready(userId: string, account: string, times: number[]) {
    for (const at of times)
      await t.db.sql`
        insert into orbit.warmup_actions (user_id, person_id, step_id, kind, account, at)
        values (${userId}::uuid, ${crypto.randomUUID()}::uuid, null, 'connect', ${account}, ${new Date(at)}::timestamptz)`;
  }

  it('keeps every limit in one place', () => {
    expect(WARMUP_AUTO_CAPS.perDay.connect).toBe(10);
    expect(WARMUP_AUTO_CAPS.connectsPerWeek).toBe(60);
  });

  it('holds a day at 10 requests from warm-ups: the next one moves to tomorrow, and says so', async () => {
    const k = setup();
    const u = await student();
    const { run, last } = await atLastStep(k, u, await priya(u.userId));
    const due = new Date(last.due_at).getTime();
    await sentAlready(
      u.userId,
      u.account,
      Array.from({ length: WARMUP_AUTO_CAPS.perDay.connect }, (_, i) => due - (i + 2) * 3 * MIN),
    );
    const out = await runWarmupStep(k.services(), u.userId, last.id);
    expect(out).toMatchObject({ kind: 'waiting', why: 'day_cap' });
    expect(day((out as { until: string }).until)).toBe('2026-11-18');
    expect(inWorkingHours(new Date((out as { until: string }).until), NY)).toBe(true);
    expect(invites(k)).toHaveLength(0);
    const moved = (await steps(run.id)).at(-1)!;
    expect(moved).toMatchObject({ status: 'pending', attempts: 0, note: 'moved_limit' });
    // the browser sees the new day and why
    const pulled = await loadWarmupRun(t.db, u.userId, run.id);
    expect(pulled!.steps.at(-1)).toMatchObject({ note: 'moved_limit' });
    expect(day(pulled!.steps.at(-1)!.dueAt)).toBe('2026-11-18');
    // the next day it goes
    expect(await runAt(k, u.userId, moved)).toEqual({ kind: 'done' });
    expect(invites(k)).toHaveLength(1);
  });

  it('holds a week at 60 requests from warm-ups', async () => {
    const k = setup();
    const u = await student();
    const { run, last } = await atLastStep(k, u, await priya(u.userId));
    const due = new Date(last.due_at).getTime();
    // ten a day over the six days before
    await sentAlready(
      u.userId,
      u.account,
      Array.from({ length: WARMUP_AUTO_CAPS.connectsPerWeek }, (_, i) => due - (1 + (i % 6)) * DAY + i * MIN),
    );
    const out = await runWarmupStep(k.services(), u.userId, last.id);
    expect(out).toMatchObject({ kind: 'waiting', why: 'week_cap' });
    expect(invites(k)).toHaveLength(0);
    expect((await steps(run.id)).at(-1)).toMatchObject({
      status: 'pending',
      attempts: 0,
      note: 'moved_limit',
    });
  });

  it('counts requests the student sent by hand too (15 a day over all of Orbit)', async () => {
    const k = setup();
    const u = await student();
    const { run, last } = await atLastStep(k, u, await priya(u.userId));
    for (let i = 0; i < 15; i++)
      await t.db.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details, created_at)
        values (${u.userId}::uuid, 'user', 'linkedin.invite', 'people', ${crypto.randomUUID()}, '{}'::jsonb,
                ${new Date(k.clock.now - (i + 1) * 10 * MIN)}::timestamptz)`;
    const out = await runWarmupStep(k.services(), u.userId, last.id);
    expect(out).toMatchObject({ kind: 'waiting', why: 'linkedin_invite_daily_cap' });
    expect(invites(k)).toHaveLength(0);
    expect(await markers(u.userId)).toEqual([]);
    expect((await steps(run.id)).at(-1)).toMatchObject({
      status: 'pending',
      attempts: 0,
      note: 'moved_limit',
    });
    // and it is not counted as a request of the day
    expect(
      await t.db
        .sql`select 1 from orbit.warmup_actions where user_id = ${u.userId}::uuid and kind = 'connect'`,
    ).toHaveLength(0);
  });

  it('spaces a request from the action before it', async () => {
    const k = setup();
    const u = await student();
    const a = await atLastStep(k, u, await priya(u.userId));
    const b = await atLastStep(k, u, await priya(u.userId));
    const now = Math.max(new Date(a.last.due_at).getTime(), new Date(b.last.due_at).getTime());
    k.clock.now = now;
    expect(await runWarmupStep(k.services(), u.userId, a.last.id)).toEqual({ kind: 'done' });
    k.clock.now = now + 30_000;
    const out = await runWarmupStep(k.services(), u.userId, b.last.id);
    expect(out).toMatchObject({ kind: 'waiting', why: 'gap' });
    expect(new Date((out as { until: string }).until).getTime()).toBeGreaterThanOrEqual(
      now + WARMUP_AUTO_CAPS.minGapSeconds * 1000,
    );
    expect(invites(k)).toHaveLength(1);
  });
});

describe('the words of the request (/warmups/words)', () => {
  type Words = { ok: boolean; reason?: string; run?: WarmUpRun };

  it('a change before the request goes is what goes, approved by the save', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const { run, last } = await atLastStep(k, u, p);
    const note = 'Hi Priya, a shorter note.';
    const follow = 'Thanks, Priya. One question about your team.';
    const r = await k.call<Words>('/warmups/words', u.token, { warmupId: run.id, note, followUp: follow });
    expect(r.body.ok, JSON.stringify(r.body)).toBe(true);
    expect(r.body.run).toMatchObject({ note, followUp: follow });
    const [saved] = await audits(u.userId, 'warmup.words');
    expect(saved).toMatchObject({
      actor: 'user',
      details: { noteChars: note.length, followUpChars: follow.length },
    });
    // one field alone leaves the other as it is; by the person works too
    const one = await k.call<Words>('/warmups/words', u.token, { personId: p, note: `${note} Thanks.` });
    expect(one.body.run).toMatchObject({ note: `${note} Thanks.`, followUp: follow });
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect((invites(k)[0]!.body as { message: string }).message).toBe(`${note} Thanks.`);
    expect((await followUps(u.userId)).map((d) => d.body)).toEqual([follow]);
  });

  it('refuses a note over 200 characters, clears with null, and is too late once the request went', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const { run, last } = await atLastStep(k, u, p);
    expect(
      (await k.call<Words>('/warmups/words', u.token, { warmupId: run.id, note: 'x'.repeat(201) })).body,
    ).toMatchObject({ ok: false, reason: 'too_long', run: { note: NOTE } });
    expect((await k.call('/warmups/words', u.token, { warmupId: run.id, note: 7 })).status).toBe(400);
    expect((await k.call('/warmups/words', u.token, {})).status).toBe(400);
    // another student cannot touch it
    const other = await student();
    expect(
      (await k.call<Words>('/warmups/words', other.token, { warmupId: run.id, note: 'Mine' })).body,
    ).toEqual({ ok: false, reason: 'gone' });
    // no follow-up at all
    const cleared = await k.call<Words>('/warmups/words', u.token, { warmupId: run.id, followUp: null });
    expect(cleared.body.run).toMatchObject({ note: NOTE, followUp: null });
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toEqual({ kind: 'done' });
    expect(await followUps(u.userId)).toEqual([]);
    expect(
      (await k.call<Words>('/warmups/words', u.token, { warmupId: run.id, note: 'Too late' })).body,
    ).toMatchObject({ ok: false, reason: 'too_late' });
  });
});

describe('"Send request now" (/warmups/now)', () => {
  type Now = { ok: boolean; reason?: string; run?: WarmUpRun };

  it('leaves out the steps before the request, and the request is due at once, through every check', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const run = await press(k, u.token, p, { note: NOTE, followUp: FOLLOW });
    k.clock.now = MONDAY + 20 * MIN;
    const r = await k.call<Now>('/warmups/now', u.token, { warmupId: run.id });
    expect(r.body.ok, JSON.stringify(r.body)).toBe(true);
    expect(r.body.run!.steps.map((s) => [s.kind, s.status, s.note])).toEqual([
      ['view_profile', 'skipped', 'sent_sooner'],
      ['react_post', 'skipped', 'sent_sooner'],
      ['connect', 'pending', undefined],
    ]);
    expect(new Date(r.body.run!.steps[2]!.dueAt).getTime()).toBe(k.clock.now);
    // nothing was sent by the press itself: the schedule runs the step
    expect(invites(k)).toHaveLength(0);
    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }]);
    expect((invites(k)[0]!.body as { message: string }).message).toBe(NOTE);
    expect((await followUps(u.userId)).map((d) => d.body)).toEqual([FOLLOW]);
    // once it went there is nothing to bring forward; someone else's run is not there
    expect((await k.call<Now>('/warmups/now', u.token, { warmupId: run.id })).body).toMatchObject({
      ok: false,
      reason: 'too_late',
    });
    const other = await student();
    expect((await k.call<Now>('/warmups/now', other.token, { warmupId: run.id })).body).toEqual({
      ok: false,
      reason: 'gone',
    });
    expect((await k.call('/warmups/now', u.token, {})).status).toBe(400);
  });

  it('pressed at night, the request still waits for the morning', async () => {
    const k = setup();
    const u = await student();
    const run = await press(k, u.token, await priya(u.userId), { note: NOTE });
    k.clock.now = Date.parse('2026-11-17T03:00:00Z');
    await k.call<Now>('/warmups/now', u.token, { personId: run.personId });
    const last = (await steps(run.id)).at(-1)!;
    expect(await runWarmupStep(k.services(), u.userId, last.id)).toMatchObject({
      kind: 'waiting',
      why: 'hours',
    });
    expect(invites(k)).toHaveLength(0);
  });
});

// ---- is a warm-up worth it: only for someone active on LinkedIn ------------------------------------------------------

describe('who gets a warm-up at all', () => {
  const activityOf = async (personId: string) =>
    (
      await t.db.sql<{ a: { verdict: string; at: string; posts: number; newestAt?: string } | null }>`
        select linkedin_activity as a from orbit.people where id = ${personId}::uuid`
    )[0]!.a;
  const postReads = (k: Kit) => k.unipile().filter((c) => /\/posts$/.test(new URL(c.url).pathname));

  it('active (two posts of their own lately): the two days, and the verdict is kept on the person', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    const run = await press(k, u.token, p, { note: NOTE });
    expect(run.activity).toBe('active');
    expect(run.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(await activityOf(p)).toMatchObject({
      verdict: 'active',
      posts: 2,
      at: new Date(MONDAY).toISOString(),
      newestAt: new Date(MONDAY - 3 * DAY).toISOString(),
    });
    // one read of their posts decided it and picked the post: no second LinkedIn call
    expect(postReads(k)).toHaveLength(1);
  });

  it('not active: one profile view, then the request the same day, 30 to 90 minutes later, and no like', async () => {
    const k = setup();
    // one post in the last month is not frequent
    k.world.posts = [post()];
    const u = await student();
    const p = await priya(u.userId);
    const run = await press(k, u.token, p, { note: NOTE, followUp: FOLLOW });
    expect(run.activity).toBe('quiet');
    expect(run.post).toBeUndefined();
    expect(run.steps.map((s) => [s.kind, day(s.dueAt)])).toEqual([
      ['view_profile', '2026-11-16'],
      ['connect', '2026-11-16'],
    ]);
    const gap = (Date.parse(run.steps[1]!.dueAt) - Date.parse(run.steps[0]!.dueAt)) / MIN;
    expect(gap).toBeGreaterThanOrEqual(WARMUP_ACTIVITY.requestAfterViewMinutes.min);
    expect(gap).toBeLessThanOrEqual(WARMUP_ACTIVITY.requestAfterViewMinutes.max);
    expect(await activityOf(p)).toMatchObject({ verdict: 'quiet', posts: 1 });
    // nothing is written for a post nobody will like
    expect(k.ai.requests).toHaveLength(0);
    const before = k.unipile().length;
    expect(await runAll(k, u.userId, run.id)).toEqual([{ kind: 'done' }, { kind: 'done' }]);
    expect(
      k
        .unipile()
        .slice(before)
        .map((c) => `${c.method} ${new URL(c.url).pathname}`),
    ).toEqual([`GET /api/v1/users/ACoAAPriya${people}`, 'POST /api/v1/users/invite']);
    expect((invites(k)[0]!.body as { message: string }).message).toBe(NOTE);
    // the follow-up after the accept is unchanged
    expect((await followUps(u.userId)).map((d) => d.body)).toEqual([FOLLOW]);
    const [audit] = await audits(u.userId, 'warmup.start');
    expect(audit!.details).toMatchObject({ activity: 'quiet', steps: ['view_profile', 'connect'] });
  });

  it('bare reposts and old posts do not count; a repost with their own words does', async () => {
    const quiet = setup();
    quiet.world.posts = [
      post({
        social_id: 'urn:li:activity:11',
        is_repost: true,
        repost_content: { text: 'Someone else wrote this.' },
        text: '',
      }),
      post({
        social_id: 'urn:li:activity:12',
        is_repost: true,
        parsed_datetime: new Date(MONDAY - 5 * DAY).toISOString(),
      }),
      post({ social_id: 'urn:li:activity:13', parsed_datetime: new Date(MONDAY - 40 * DAY).toISOString() }),
      post({ social_id: 'urn:li:activity:14', parsed_datetime: new Date(MONDAY - 2 * DAY).toISOString() }),
    ];
    const u = await student();
    expect((await press(quiet, u.token, await priya(u.userId))).activity).toBe('quiet');
    const active = setup();
    active.world.posts = [
      post({
        social_id: 'urn:li:activity:21',
        is_repost: true,
        text: 'My take: this is the part most teams skip, and it costs them the first month.',
        repost_content: { text: 'Someone else wrote this.' },
      }),
      post({ social_id: 'urn:li:activity:22', parsed_datetime: new Date(MONDAY - 12 * DAY).toISOString() }),
    ];
    const v = await student();
    expect((await press(active, v.token, await priya(v.userId))).activity).toBe('active');
    // no posts at all
    const none = setup();
    none.world.posts = [];
    const w = await student();
    const run = await press(none, w.token, await priya(w.userId));
    expect(run.activity).toBe('quiet');
    expect(run.steps.map((s) => s.kind)).toEqual(['view_profile', 'connect']);
  });

  it('a read that fails (a private profile, LinkedIn down) is treated as not active, and the run says so', async () => {
    for (const status of [404, 500]) {
      const k = setup();
      k.world.on.posts = () => jsonRes(status, { type: 'errors/whatever' });
      const u = await student();
      const p = await priya(u.userId);
      const run = await press(k, u.token, p, { note: NOTE });
      expect(run.activity, String(status)).toBe('unknown');
      expect(run.steps.map((s) => [s.kind, day(s.dueAt)])).toEqual([
        ['view_profile', '2026-11-16'],
        ['connect', '2026-11-16'],
      ]);
      // nothing is kept on the person: the next press reads again
      expect(await activityOf(p)).toBeNull();
    }
    // the account needing a sign-in, or LinkedIn saying slow down, still starts nothing
    for (const [status, reason] of [
      [401, 'sign_in'],
      [429, 'busy'],
    ] as const) {
      const k = setup();
      k.world.on.posts = () => jsonRes(status, { type: 'errors/whatever' });
      const u = await student();
      const p = await priya(u.userId);
      expect((await k.call<Go>('/warmups/go', u.token, { personId: p })).body, String(status)).toEqual({
        ok: false,
        reason,
      });
      expect(await t.db.sql`select 1 from orbit.warmups where person_id = ${p}::uuid`).toHaveLength(0);
    }
  });

  it('a verdict of not active is believed for 14 days without reading LinkedIn again, then checked again', async () => {
    const k = setup();
    k.world.posts = [post()];
    const u = await student();
    const p = await priya(u.userId);
    const first = await press(k, u.token, p);
    expect(first.activity).toBe('quiet');
    expect(postReads(k)).toHaveLength(1);
    await k.call('/warmups/stop', u.token, { warmupId: first.id });
    // ten days later: the same verdict, and no read
    k.clock.now = MONDAY + 10 * DAY;
    const second = await press(k, u.token, p);
    expect(second.id).not.toBe(first.id);
    expect(second.activity).toBe('quiet');
    expect(second.steps.map((s) => s.kind)).toEqual(['view_profile', 'connect']);
    expect(postReads(k)).toHaveLength(1);
    expect(k.unipile()).toHaveLength(1);
    await k.call('/warmups/stop', u.token, { warmupId: second.id });
    // after 14 days their posts are read again, and they have been posting since
    k.clock.now = MONDAY + (WARMUP_ACTIVITY.reuseDays + 1) * DAY;
    k.world.posts = [
      post({ parsed_datetime: new Date(k.clock.now - 2 * DAY).toISOString() }),
      post({ social_id: OLDER_POST_ID, parsed_datetime: new Date(k.clock.now - 6 * DAY).toISOString() }),
    ];
    const third = await press(k, u.token, p);
    expect(postReads(k)).toHaveLength(2);
    expect(third.activity).toBe('active');
    expect(third.steps.map((s) => s.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(await activityOf(p)).toMatchObject({ verdict: 'active', at: new Date(k.clock.now).toISOString() });
  });

  it('the person carries the verdict to the browser', async () => {
    const k = setup();
    const u = await student();
    const p = await priya(u.userId);
    await press(k, u.token, p);
    const realTime = api(t, k.net, { env: ALL_KEYS, pullLagMs: 0 });
    const pulled = await realTime<{ changes: { people?: { id: string; linkedinActivity?: unknown }[] } }>(
      '/sync/pull',
      u.token,
      { tables: ['people'] },
    );
    expect(pulled.body.changes.people!.find((x) => x.id === p)!.linkedinActivity).toMatchObject({
      verdict: 'active',
      posts: 2,
    });
  });
});
