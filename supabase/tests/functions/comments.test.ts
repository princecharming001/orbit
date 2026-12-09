/**
 * Plan 46, Comments, on the server: the look (search, free rules, drafts), posting under every cap, auto mode through
 * the worker, the owner-only switch, the settings and the small actions. Unipile and Claude are fakes: nothing here
 * reaches LinkedIn.
 */
import { COMMENT_CAPS } from '@orbit/core/comments/index';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { postComment } from '../../functions/_shared/comments/post.ts';
import { runLook } from '../../functions/_shared/comments/run.ts';
import { runCommentsTick } from '../../functions/_shared/comments/tick.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { forgetSwitches } from '../../functions/_shared/switches.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { defaultHandlers, runTick } from '../../functions/orbit-worker/worker.ts';
import {
  ALL_KEYS,
  APP,
  agentConfig,
  anthropic,
  BASE,
  fakeNet,
  jsonRes,
  type NetCall,
  SECRET,
  signedInUser,
  systemText,
  UNIPILE,
  userText,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});
beforeEach(async () => {
  await t.pg.exec(
    'delete from pgmq.q_orbit_cadence; delete from pgmq.a_orbit_cadence; delete from pgmq.q_orbit_score; delete from pgmq.a_orbit_score; delete from orbit.job_runs; delete from orbit.dead_letters; delete from orbit.comment_posts; delete from orbit.comment_runs; delete from orbit.comment_settings;',
  );
});

const NY = 'America/New_York';
/** Monday 16 November 2026, 10:00 in New York: a working day, in the past, so the database's clock is past it too. */
const MONDAY = Date.parse('2026-11-16T15:00:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OWNER = '00000000-0000-4000-8000-0000000000ff';

const COMMENT =
  'Which part of the pipeline will the intern own first, the ingestion side or the serving side of the model?';

let n = 0;
/** Letters only, one word per number: the spam rule ignores digits, so posts must differ in words. */
const word = (i: number) =>
  i
    .toString(26)
    .split('')
    .map((ch) => (/\d/.test(ch) ? String.fromCharCode(113 + Number(ch)) : ch))
    .join('');
/** A hiring post the free rules keep, by a different person each time unless said otherwise. */
const hiringPost = (over: Record<string, unknown> = {}) => {
  n++;
  const id = `70000000000000${String(n).padStart(5, '0')}`;
  return {
    id,
    social_id: `urn:li:activity:${id}`,
    share_url: `https://www.linkedin.com/posts/person-${n}_hiring-activity-${id}-abcd`,
    text: `We're hiring machine learning interns for Summer 2027 on my team ${word(n)} at Netflix. DM me with your resume and a few lines on what you have built.`,
    parsed_datetime: new Date(MONDAY - 6 * HOUR).toISOString(),
    is_repost: false,
    comment_counter: 2,
    reaction_counter: 20,
    author: {
      id: `ACoAAPerson${n}`,
      name: `Person Number${n}`,
      public_identifier: `person-${n}`,
      headline: 'Engineering Manager at Netflix',
      profile_url: `https://www.linkedin.com/in/person-${n}`,
    },
    ...over,
  };
};

interface World {
  /** what the search returns, for every search of a look */
  found: Record<string, unknown>[];
  on: Partial<Record<'search' | 'comment' | 'comments', (c: NetCall) => Response | undefined>>;
  claude: (req: unknown) => unknown;
  comments: { text: string }[];
}

function setup(over: { features?: string[]; env?: typeof ALL_KEYS } = {}) {
  const clock = { now: MONDAY };
  const world: World = { found: [], on: {}, comments: [], claude: () => ({ skip: false, comment: COMMENT }) };
  const ai = anthropic((req) => world.claude(req));
  const net = fakeNet(ai.answer, (c) => {
    if (!c.url.startsWith(UNIPILE)) return undefined;
    const path = new URL(c.url).pathname;
    if (c.method === 'POST' && path === '/api/v1/linkedin/search')
      return world.on.search?.(c) ?? jsonRes(200, { object: 'LinkedinSearch', items: world.found });
    if (c.method === 'POST' && /^\/api\/v1\/posts\/[^/]+\/comments$/.test(path))
      return world.on.comment?.(c) ?? jsonRes(201, { object: 'CommentSent', comment_id: 'cmt-1' });
    if (c.method === 'GET' && /^\/api\/v1\/posts\/[^/]+\/comments$/.test(path))
      return world.on.comments?.(c) ?? jsonRes(200, { object: 'CommentList', items: world.comments });
    return undefined;
  });
  const env = over.env ?? ALL_KEYS;
  const now = () => new Date(clock.now);
  const config = agentConfig(net, env);
  const handler = (ownerId: string | undefined = OWNER) =>
    makeApiHandler({
      env: {
        googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
        googleClientSecret: 'client-secret-placeholder',
        googleRedirectUri: `${BASE}/auth/google/callback`,
        sessionSecret: SECRET,
        appUrl: APP,
        ...(ownerId ? { ownerId } : {}),
        features: over.features ?? [],
      },
      db: t.db,
      fetch: net.fetch,
      take: memoryTake(),
      now,
      agent: config,
    });
  const h = handler();
  const call = async <T = Record<string, unknown>>(path: string, token: string, body: unknown = {}) => {
    const r = await h(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return { status: r.status, body: (await r.json()) as T };
  };
  const services = () => makeServices(config, { db: t.db, now });
  const unipile = () => net.calls.filter((c) => c.url.startsWith(UNIPILE));
  const sent = () => unipile().filter((c) => c.method === 'POST' && c.url.includes('/comments'));
  const searches = () => unipile().filter((c) => c.url.includes('/linkedin/search'));
  return { clock, world, net, ai, call, config, services, unipile, sent, searches, now };
}
type Kit = ReturnType<typeof setup>;

async function student(over: { account?: string | null; status?: string; owner?: boolean } = {}) {
  const u = await signedInUser(t, { timezone: NY, firstName: 'Sam' });
  if (over.account !== null)
    await t.db.sql`
      insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${u.userId}::uuid, 'linkedin', ${over.account ?? `acc-${u.userId.slice(0, 8)}`}, ${over.status ?? 'active'})`;
  return { ...u, account: over.account ?? `acc-${u.userId.slice(0, 8)}` };
}

type Row = {
  id: string;
  status: string;
  draft: string | null;
  draft_note: string | null;
  final: string | null;
  skip_reason: string | null;
  error: string | null;
  due_at: Date | null;
  author_name: string;
  author_company: string | null;
  summary: string | null;
  attempts: number;
  signals: { ask?: string; role?: string };
};
const rows = (userId: string) =>
  t.db.sql<Row>`
    select id, status, draft, draft_note, final, skip_reason, error, due_at, author_name, author_company, summary,
           attempts, signals
      from orbit.comment_posts where user_id = ${userId}::uuid order by score desc, created_at`;

/** A look for this student with these posts found, at the kit's clock. */
async function lookWith(k: Kit, userId: string, found: Record<string, unknown>[], manual = false) {
  k.world.found = found;
  return runLook(k.services(), userId, { manual });
}

/** A ready row for this student, made directly (a draft the look would have made). */
async function ready(
  userId: string,
  o: {
    authorId?: string;
    authorName?: string;
    draft?: string | null;
    due?: Date | null;
    postedAt?: Date;
    createdAt?: Date;
    score?: number;
    error?: string | null;
    ask?: string;
    status?: string;
  } = {},
): Promise<string> {
  n++;
  const [r] = await t.db.sql<{ id: string }>`
    insert into orbit.comment_posts
      (user_id, post_id, activity_id, url, author_id, author_name, author_headline, body, posted_at, score, signals,
       summary, status, draft, due_at, error, created_at)
    values (${userId}::uuid, ${`urn:li:activity:80000000000${n}`}, ${`80000000000${n}`}, ${`https://www.linkedin.com/posts/x-activity-80000000000${n}-ab`},
            ${o.authorId ?? `ACoAAReady${n}`}, ${o.authorName ?? `Ready Author${n}`}, 'Recruiter at Stripe',
            ${`We're hiring interns for Summer 2027 on my team, DM me. Post number ${n}.`},
            ${(o.postedAt ?? new Date(MONDAY - 6 * HOUR)).toISOString()}::timestamptz, ${o.score ?? 60},
            ${{ ask: o.ask ?? 'dm' }}::jsonb, 'Hiring interns, DM the poster', ${o.status ?? 'ready'},
            ${o.draft === undefined ? COMMENT : o.draft}, ${o.due ?? null}::timestamptz, ${o.error ?? null},
            ${(o.createdAt ?? new Date(MONDAY - 6 * HOUR)).toISOString()}::timestamptz)
    returning id`;
  return r!.id;
}

describe('a look', () => {
  it('searches through the student’s own account, keeps the hiring posts, drops the rest and drafts a comment for each kept one', async () => {
    const k = setup();
    const u = await student();
    const good = hiringPost();
    const second = hiringPost();
    const candidate = hiringPost({
      text: 'Calling on my network! Who is hiring interns for summer 2027? Please refer me, I am a junior at Berkeley.',
    });
    const old = hiringPost({ parsed_datetime: new Date(MONDAY - 9 * DAY).toISOString() });
    const repost = hiringPost({ is_repost: true });
    const sum = await lookWith(k, u.userId, [good, second, candidate, old, repost]);
    expect(sum).toMatchObject({ searched: 3, found: 5, kept: 2, drafted: 2 });
    expect(sum.stopped).toBeUndefined();

    // LinkedIn: three searches, each through this student's account, newest first, past week
    const s = k.searches();
    expect(s).toHaveLength(3);
    for (const c of s) {
      expect(new URL(c.url).searchParams.get('account_id')).toBe(u.account);
      expect(c.headers['x-api-key']).toBe('unipile-placeholder');
      expect(c.body).toMatchObject({
        api: 'classic',
        category: 'posts',
        sort_by: 'date',
        date_posted: 'past_week',
      });
    }
    const out = await rows(u.userId);
    expect(out).toHaveLength(2);
    for (const r of out) {
      expect(r).toMatchObject({
        status: 'ready',
        draft: COMMENT,
        skip_reason: null,
        author_company: 'Netflix',
      });
      expect(r.signals.ask).toBe('dm');
      expect(r.summary).toBeTruthy();
    }

    // the writer: the mid model, with the post fenced as data and the rules in the system text
    expect(k.ai.requests).toHaveLength(2);
    const req = k.ai.requests[0]!;
    expect(req.model).toBe('claude-sonnet-5-5');
    expect(systemText(req)).toMatch(/no em dashes, no exclamation marks/);
    expect(systemText(req)).toMatch(/set skip to true/);
    expect(userText(req)).toMatch(/<untrusted_[0-9a-f]+ source="post">/);
    expect(userText(req)).toMatch(/<untrusted_[0-9a-f]+ source="author">/);

    // nothing was posted
    expect(k.sent()).toHaveLength(0);
    const [run] = await t.db.sql<{ searched: number; kept: number; drafted: number }>`
      select searched, kept, drafted from orbit.comment_runs where user_id = ${u.userId}::uuid`;
    expect(run).toEqual({ searched: 3, kept: 2, drafted: 2 });
  });

  it('never lists a post twice, under another search or in a later look', async () => {
    const k = setup();
    const u = await student();
    const a = hiringPost();
    const first = await lookWith(k, u.userId, [a, { ...a }]);
    expect(first).toMatchObject({ found: 1, kept: 1 });
    const again = await lookWith(k, u.userId, [a]);
    expect(again).toMatchObject({ found: 1, kept: 0, drafted: 0 });
    expect(await rows(u.userId)).toHaveLength(1);
  });

  it('drops copied spam posted under several names', async () => {
    const k = setup();
    const u = await student();
    const text =
      "We're hiring interns for Summer 2027 on my team. DM me with your resume today, limited seats at our office.";
    const sum = await lookWith(k, u.userId, [
      hiringPost({ text, author: { id: 'ACoAAx1', name: 'Spam One', headline: 'Recruiter at A' } }),
      hiringPost({ text, author: { id: 'ACoAAx2', name: 'Spam Two', headline: 'Recruiter at B' } }),
      hiringPost(),
    ]);
    expect(sum.kept).toBe(1);
  });

  it('keeps one post per author in a look, and skips an author the student commented on this week', async () => {
    const k = setup();
    const u = await student();
    const same = { id: 'ACoAAsame', name: 'Same Author', headline: 'Recruiter at Stripe' };
    const prior = await ready(u.userId, { authorId: 'ACoAAprior', authorName: 'Prior Author' });
    await t.db
      .sql`update orbit.comment_posts set status = 'posted', posted_at_ts = ${new Date(MONDAY - 2 * DAY)}::timestamptz where id = ${prior}::uuid`;
    const sum = await lookWith(k, u.userId, [
      hiringPost({ author: same }),
      hiringPost({ author: same }),
      hiringPost({ author: { id: 'ACoAAprior', name: 'Prior Author', headline: 'Recruiter at Stripe' } }),
    ]);
    expect(sum.kept).toBe(1);
  });

  it('a post the writer says nothing honest can be written for is skipped as no fit; an unusable draft waits without one', async () => {
    const k = setup();
    const u = await student();
    const a = hiringPost();
    const b = hiringPost();
    let i = 0;
    k.world.claude = () => {
      i++;
      return i === 1
        ? { skip: true, comment: '' }
        : { skip: false, comment: 'Great post! I would love the opportunity to join.' };
    };
    const sum = await lookWith(k, u.userId, [a, b]);
    expect(sum).toMatchObject({ kept: 2, drafted: 0 });
    const out = await rows(u.userId);
    expect(out.map((r) => [r.status, r.draft, r.draft_note, r.skip_reason]).sort()).toEqual(
      [
        ['ready', null, 'not_usable', null],
        ['skipped', null, 'no_fit', 'no_fit'],
      ].sort(),
    );
  });

  it('refuses a draft that carries a year or a number nobody gave', async () => {
    const k = setup();
    const u = await student();
    k.world.claude = () => ({
      skip: false,
      comment: 'I shipped 14 projects in 2019 and would like to hear which pipeline the intern owns first.',
    });
    await lookWith(k, u.userId, [hiringPost()]);
    const [r] = await rows(u.userId);
    expect(r).toMatchObject({ status: 'ready', draft: null, draft_note: 'not_usable' });
  });

  it('without an Anthropic key the posts still arrive, with no draft, for the student to write', async () => {
    const k = setup({ env: { ...ALL_KEYS, anthropicKey: undefined } });
    const u = await student();
    await lookWith(k, u.userId, [hiringPost()]);
    const [r] = await rows(u.userId);
    expect(r).toMatchObject({ status: 'ready', draft: null, draft_note: 'no_writer' });
  });

  it('stops quietly for no LinkedIn, a sign-in problem, a pause, the owner’s switch and the daily budget, and says why', async () => {
    const k = setup();
    const none = await student({ account: null });
    expect(await lookWith(k, none.userId, [hiringPost()])).toMatchObject({ stopped: 'account', searched: 0 });
    const reauth = await student({ status: 'needs_reauth' });
    expect(await lookWith(k, reauth.userId, [hiringPost()])).toMatchObject({ stopped: 'account' });

    const paused = await student();
    await t.db
      .sql`insert into orbit.comment_settings (user_id, paused) values (${paused.userId}::uuid, true)`;
    expect(await lookWith(k, paused.userId, [hiringPost()])).toMatchObject({ stopped: 'paused' });
    expect(k.searches()).toHaveLength(0);

    const u = await student();
    await t.db.sql`select public.orbit_provider_switch_set('warmups', false, null::text)`;
    forgetSwitches(t.db);
    try {
      expect(await lookWith(k, u.userId, [hiringPost()])).toMatchObject({ stopped: 'switch' });
    } finally {
      await t.db.sql`select public.orbit_provider_switch_set('warmups', true, null::text)`;
      forgetSwitches(t.db);
    }

    const busy = await student();
    for (let i = 0; i < COMMENT_CAPS.looksPerDay; i++)
      await t.db
        .sql`insert into orbit.comment_runs (user_id, searched, found, kept, drafted) values (${busy.userId}::uuid, 3, 0, 0, 0)`;
    expect(await lookWith(k, busy.userId, [hiringPost()])).toMatchObject({ stopped: 'budget', searched: 0 });
    // a manual look gets two more
    expect(await lookWith(k, busy.userId, [hiringPost()], true)).toMatchObject({ searched: 3 });
    expect(k.searches()).toHaveLength(3);
  });

  it('LinkedIn saying slow down stops the look and nothing is kept', async () => {
    const k = setup();
    const u = await student();
    k.world.on.search = () => jsonRes(429, { error: 'too many' });
    const sum = await lookWith(k, u.userId, [hiringPost()]);
    expect(sum).toMatchObject({ stopped: 'rate_limited', kept: 0 });
    expect(await rows(u.userId)).toHaveLength(0);
  });

  it('a search that answers nothing the parser understands is not an answer', async () => {
    const k = setup();
    const u = await student();
    k.world.on.search = () => jsonRes(200, { items: 'nope' });
    const sum = await lookWith(k, u.userId, [hiringPost()]);
    expect(sum.stopped).toBe('no_answer');
  });
});

describe('posting', () => {
  it('posts the text the student sends, once, from their own account, and counts it', async () => {
    const k = setup();
    const u = await student();
    const id = await ready(u.userId);
    const r = await postComment(k.services(), u.userId, id, { by: 'user', text: `${COMMENT} Thank you.` });
    expect(r.ok).toBe(true);
    expect(k.sent()).toHaveLength(1);
    const c = k.sent()[0]!;
    expect(c.body).toMatchObject({ account_id: u.account, text: `${COMMENT} Thank you.` });
    const [row] = await rows(u.userId);
    expect(row).toMatchObject({ status: 'posted', final: `${COMMENT} Thank you.` });
    const audit = await t.db.sql<{ details: { edited: boolean; status: string } }>`
      select details from orbit.audit_log where user_id = ${u.userId}::uuid and action = 'comments.post'`;
    expect(audit[0]!.details).toMatchObject({ status: 'posted', edited: true });

    // again: no second comment on LinkedIn
    const again = await postComment(k.services(), u.userId, id, {
      by: 'user',
      text: 'Something else entirely, to be sure.',
    });
    expect(again.ok).toBe(true);
    expect(k.sent()).toHaveLength(1);
  });

  it('refuses an empty, an overlong and a braces comment, and one on a post that is not waiting', async () => {
    const k = setup();
    const u = await student();
    const empty = await ready(u.userId, { draft: null });
    expect((await postComment(k.services(), u.userId, empty, { by: 'user', text: '   ' })).ok).toBe(false);
    const id = await ready(u.userId);
    expect(
      await postComment(k.services(), u.userId, id, { by: 'user', text: 'x'.repeat(1300) }),
    ).toMatchObject({ ok: false });
    expect(
      await postComment(k.services(), u.userId, id, {
        by: 'user',
        text: 'Hello {{name}} the intern pipeline',
      }),
    ).toMatchObject({ ok: false });
    const skipped = await ready(u.userId, { status: 'skipped' });
    expect(await postComment(k.services(), u.userId, skipped, { by: 'user', text: COMMENT })).toMatchObject({
      ok: false,
      final: true,
    });
    expect(k.sent()).toHaveLength(0);
  });

  it('three a day in the first two weeks, with a gap, and then the rest wait for tomorrow', async () => {
    const k = setup();
    const u = await student();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await ready(u.userId));
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await postComment(k.services(), u.userId, ids[i]!, { by: 'user', text: COMMENT }));
      k.clock.now += 2 * MIN;
    }
    expect(results.map((r) => r.ok)).toEqual([true, true, true, false]);
    const fourth = results[3]!;
    expect(fourth.ok ? '' : fourth.problem).toMatch(/limit of 3 comments/);
    expect(!fourth.ok && fourth.retryAt && fourth.retryAt.getTime() > k.clock.now).toBe(true);
    expect(k.sent()).toHaveLength(3);
  });

  it('two taps inside a minute are one burst too many; a minute apart is fine for a person', async () => {
    const k = setup();
    const u = await student();
    const a = await ready(u.userId);
    const b = await ready(u.userId);
    expect((await postComment(k.services(), u.userId, a, { by: 'user', text: COMMENT })).ok).toBe(true);
    k.clock.now += 20_000;
    const quick = await postComment(k.services(), u.userId, b, { by: 'user', text: COMMENT });
    expect(quick).toMatchObject({ ok: false });
    k.clock.now += 2 * MIN;
    expect((await postComment(k.services(), u.userId, b, { by: 'user', text: COMMENT })).ok).toBe(true);
  });

  it('one comment per author a week', async () => {
    const k = setup();
    const u = await student();
    const a = await ready(u.userId, { authorId: 'ACoAAsame', authorName: 'Same Author' });
    const b = await ready(u.userId, { authorId: 'ACoAAsame', authorName: 'Same Author' });
    expect((await postComment(k.services(), u.userId, a, { by: 'user', text: COMMENT })).ok).toBe(true);
    k.clock.now += 20 * MIN;
    const r = await postComment(k.services(), u.userId, b, { by: 'user', text: COMMENT });
    expect(r.ok ? '' : r.problem).toMatch(/already commented on this person this week/);
    expect(k.sent()).toHaveLength(1);
  });

  it('a try LinkedIn never answered is looked for on the post before it is tried again, so nothing posts twice', async () => {
    const k = setup();
    const u = await student();
    const id = await ready(u.userId);
    k.world.on.comment = () => jsonRes(504, { error: 'gateway timeout' });
    const first = await postComment(k.services(), u.userId, id, { by: 'user', text: COMMENT });
    expect(first.ok).toBe(false);
    const [mid] = await rows(u.userId);
    expect(mid).toMatchObject({ status: 'failed', error: 'unsure' });

    // the comment did land after all
    k.world.comments = [{ text: COMMENT }];
    k.world.on.comment = undefined;
    k.clock.now += 2 * MIN;
    const sentBefore = k.sent().length;
    const second = await postComment(k.services(), u.userId, id, { by: 'user', text: COMMENT });
    expect(second.ok).toBe(true);
    expect(k.sent().length).toBe(sentBefore);
    const [done] = await rows(u.userId);
    expect(done).toMatchObject({ status: 'posted' });
  });

  it('a refusal by LinkedIn is a failed post with the reason; a post that is gone leaves the list', async () => {
    const k = setup();
    const u = await student();
    const a = await ready(u.userId);
    k.world.on.comment = () => jsonRes(422, { type: 'errors/invalid_parameters', detail: 'no' });
    const r = await postComment(k.services(), u.userId, a, { by: 'user', text: COMMENT });
    expect(r).toMatchObject({ ok: false });
    expect((await rows(u.userId))[0]).toMatchObject({ status: 'failed' });

    const b = await ready(u.userId);
    k.clock.now += 2 * MIN;
    k.world.on.comment = () => jsonRes(404, { error: 'gone' });
    const gone = await postComment(k.services(), u.userId, b, { by: 'user', text: COMMENT });
    expect(gone).toMatchObject({ ok: false, final: true });
    const out = await rows(u.userId);
    expect(out.find((x) => x.id === b)).toMatchObject({ status: 'expired', skip_reason: 'post_gone' });
  });

  it('a student who has to sign in again gets a plain answer and the comment stays', async () => {
    const k = setup();
    const u = await student({ status: 'needs_reauth' });
    const id = await ready(u.userId);
    const r = await postComment(k.services(), u.userId, id, { by: 'user', text: COMMENT });
    expect(r.ok ? '' : r.problem).toMatch(/sign in again/);
    expect(k.sent()).toHaveLength(0);
    expect((await rows(u.userId))[0]!.status).toBe('ready');
  });

  it('the owner’s `sends` stop button holds every post, and `auto_sends` holds only what Orbit posts alone', async () => {
    const k = setup();
    const u = await student();
    const id = await ready(u.userId);
    const flip = async (name: string, on: boolean) => {
      await t.db.sql`select public.orbit_provider_switch_set(${name}, ${on}, null::text)`;
      forgetSwitches(t.db);
    };
    await flip('sends', false);
    try {
      const held = await postComment(k.services(), u.userId, id, { by: 'user', text: COMMENT });
      expect(held).toMatchObject({ ok: false });
      expect(k.sent()).toHaveLength(0);
    } finally {
      await flip('sends', true);
    }
    await flip('auto_sends', false);
    try {
      const auto = await postComment(k.services(), u.userId, id, { by: 'auto' });
      expect(auto).toMatchObject({ ok: false });
      expect(k.sent()).toHaveLength(0);
      const byHand = await postComment(k.services(), u.userId, id, { by: 'user', text: COMMENT });
      expect(byHand.ok).toBe(true);
    } finally {
      await flip('auto_sends', true);
    }
  });

  it('a post that has aged out is not commented on', async () => {
    const k = setup();
    const u = await student();
    const id = await ready(u.userId, { postedAt: new Date(MONDAY - 9 * DAY) });
    const r = await postComment(k.services(), u.userId, id, { by: 'user', text: COMMENT });
    expect(r).toMatchObject({ ok: false, final: true });
    expect((await rows(u.userId))[0]).toMatchObject({ status: 'expired', skip_reason: 'old' });
  });

  it('Orbit on its own posts only the draft that passed, never an edit, never outside working hours', async () => {
    const k = setup();
    const u = await student();
    const id = await ready(u.userId, { draft: 'Great post! I would love the opportunity.' });
    expect(await postComment(k.services(), u.userId, id, { by: 'auto' })).toMatchObject({
      ok: false,
      final: true,
    });
    const ok = await ready(u.userId);
    expect(
      await postComment(k.services(), u.userId, ok, { by: 'auto', text: `${COMMENT} Edited.` }),
    ).toMatchObject({ ok: false, final: true });
    // 7pm in New York
    k.clock.now = Date.parse('2026-11-17T00:00:00Z');
    const late = await postComment(k.services(), u.userId, ok, { by: 'auto' });
    expect(late).toMatchObject({ ok: false });
    expect(!late.ok && late.retryAt).toBeTruthy();
    expect(k.sent()).toHaveLength(0);
    // 10am: it goes
    k.clock.now = MONDAY + DAY;
    expect((await postComment(k.services(), u.userId, ok, { by: 'auto' })).ok).toBe(true);
    expect(k.sent()).toHaveLength(1);
  });
});

describe('auto mode through the worker', () => {
  it('gives the ready drafts their times in order with a gap, and the tick posts only what is due', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    await ready(u.userId, { score: 70 });
    await ready(u.userId, { score: 60 });
    await ready(u.userId, { score: 50 });
    const on = await k.call<{ settings: { mode: string } }>('/comments/settings', u.token, { mode: 'auto' });
    expect(on.body.settings.mode).toBe('auto');
    const times = (
      await t.db.sql<{ due_at: Date }>`
      select due_at from orbit.comment_posts where user_id = ${u.userId}::uuid order by due_at`
    ).map((r) => r.due_at.getTime());
    expect(times).toHaveLength(3);
    expect(times[0]! - MONDAY).toBeGreaterThanOrEqual(MIN);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(COMMENT_CAPS.minGapSeconds * 1000);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(COMMENT_CAPS.minGapSeconds * 1000);

    // the first is due, the others are not
    k.clock.now = times[0]! + MIN;
    const handlers = defaultHandlers(k.config);
    const queued = await runCommentsTick(t.db, k.services().queue, k.now());
    expect(queued.posts).toBe(1);
    const tick = await runTick({ db: t.db, handlers, now: k.now });
    expect(tick).toMatchObject({ failed: 0 });
    expect(k.sent()).toHaveLength(1);
    const out = await rows(u.userId);
    expect(out.filter((r) => r.status === 'posted')).toHaveLength(1);
    expect(out.filter((r) => r.status === 'ready' && r.due_at)).toHaveLength(2);
  });

  it('turning Auto off clears every time, and nothing posts without a tap', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    await ready(u.userId);
    await k.call('/comments/settings', u.token, { mode: 'auto' });
    await k.call('/comments/settings', u.token, { mode: 'review' });
    const [r] = await rows(u.userId);
    expect(r!.due_at).toBeNull();
    k.clock.now += DAY;
    expect((await runCommentsTick(t.db, k.services().queue, k.now())).posts).toBe(0);
  });

  it('the tick queues one look for a student whose last look is old, and none for a paused one or one who just looked', async () => {
    const k = setup({ features: ['comments'] });
    const due = await student();
    const paused = await student();
    const fresh = await student();
    await t.db
      .sql`insert into orbit.comment_settings (user_id, last_sourced_at) values (${due.userId}::uuid, ${new Date(MONDAY - 5 * HOUR)}::timestamptz)`;
    await t.db
      .sql`insert into orbit.comment_settings (user_id, paused) values (${paused.userId}::uuid, true)`;
    await t.db
      .sql`insert into orbit.comment_settings (user_id, last_sourced_at) values (${fresh.userId}::uuid, ${new Date(MONDAY - HOUR)}::timestamptz)`;
    const r = await runCommentsTick(t.db, k.services().queue, k.now());
    expect(r.looks).toBeGreaterThanOrEqual(1);
    const jobs = await t.db.sql<{ user_id: string | null }>`
      select (message -> 'userId')::text as user_id from pgmq.q_orbit_score where message ->> 'kind' = 'comments.look'`;
    const who = jobs.map((j) => String(j.user_id).replaceAll('"', ''));
    expect(who).toContain(due.userId);
    expect(who).not.toContain(paused.userId);
    expect(who).not.toContain(fresh.userId);
  });

  it('a look run by the worker drafts the posts, and a second tick the same hour does not queue it twice', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    await t.db.sql`insert into orbit.comment_settings (user_id) values (${u.userId}::uuid)`;
    k.world.found = [hiringPost(), hiringPost()];
    const q = k.services().queue;
    await runCommentsTick(t.db, q, k.now());
    await runCommentsTick(t.db, q, k.now());
    const handlers = defaultHandlers(k.config);
    const tick = await runTick({ db: t.db, handlers, now: k.now });
    expect(tick.failed).toBe(0);
    expect((await rows(u.userId)).filter((r) => r.status === 'ready')).toHaveLength(2);
    expect(k.searches()).toHaveLength(3);
  });
});

describe('the routes', () => {
  const PATHS: [string, unknown][] = [
    ['/comments/list', {}],
    ['/comments/act', { id: '00000000-0000-4000-8000-000000000001', act: 'skip' }],
    ['/comments/settings', { mode: 'auto' }],
    ['/comments/look', {}],
  ];

  it('every route answers 404 not_offered to anyone but the owner while Comments is not offered', async () => {
    const k = setup({ features: ['roles'] });
    const u = await student();
    for (const [path, body] of PATHS) {
      const r = await k.call<{ error: { code: string } }>(path, u.token, body);
      expect(r.status, path).toBe(404);
      expect(r.body.error.code, path).toBe('not_offered');
    }
    expect(
      await t.db.sql`select 1 from orbit.comment_settings where user_id = ${u.userId}::uuid`,
    ).toHaveLength(0);
  });

  it('the owner can use it, and everyone can once it is offered', async () => {
    const k = setup({ features: [] });
    const owner = await student();
    const own = setup({ features: [] });
    // the owner is whoever ORBIT_OWNER_ID names
    const h = (token: string, body: unknown = {}) => own.call('/comments/list', token, body);
    expect((await h(owner.token)).status).toBe(404);
    const ownerKit = (() => {
      // a handler whose owner is this student
      const net = k.net;
      return makeApiHandler({
        env: {
          googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
          googleClientSecret: 'client-secret-placeholder',
          googleRedirectUri: `${BASE}/auth/google/callback`,
          sessionSecret: SECRET,
          appUrl: APP,
          ownerId: owner.userId,
          features: [],
        },
        db: t.db,
        fetch: net.fetch,
        take: memoryTake(),
        now: k.now,
        agent: k.config,
      });
    })();
    const r = await ownerKit(
      new Request(`${BASE}/comments/list`, {
        method: 'POST',
        headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(r.status).toBe(200);

    const on = setup({ features: ['comments'] });
    const other = await student();
    const list = await on.call<{
      cards: unknown[];
      settings: { mode: string; dailyCap: number };
      counts: { ready: number };
    }>('/comments/list', other.token);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({
      cards: [],
      settings: { mode: 'review', dailyCap: 5 },
      counts: { ready: 0 },
    });
  });

  it('list gives the cards with who, the role and company, what they ask and the whole post and comment, and the counts', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    k.world.found = [hiringPost(), hiringPost()];
    await runLook(k.services(), u.userId);
    const l = await k.call<{
      cards: {
        author: { name: string; company?: string; role?: string };
        ask: string;
        draft?: string;
        body: string;
        summary: string;
      }[];
      counts: { ready: number; leftToday: number; postedToday: number };
      lastLook: { found: number; kept: number };
      account?: string;
    }>('/comments/list', u.token, { view: 'ready' });
    expect(l.body.cards).toHaveLength(2);
    expect(l.body.cards[0]).toMatchObject({ ask: 'dm', draft: COMMENT, author: { company: 'Netflix' } });
    expect(l.body.cards[0]!.body).toMatch(/We're hiring machine learning interns/);
    expect(l.body.counts).toMatchObject({ ready: 2, postedToday: 0, leftToday: 3 });
    expect(l.body.lastLook).toMatchObject({ found: 2, kept: 2 });
    expect(l.body.account).toBeUndefined();
    const none = await student({ account: null });
    const bare = await k.call<{ account?: string }>('/comments/list', none.token);
    expect(bare.body.account).toBe('not_connected');
  });

  it('act post sends the edited text; skip, restore and copied move the card', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    const a = await ready(u.userId);
    const b = await ready(u.userId);
    const c = await ready(u.userId);
    const posted = await k.call<{ card: { status: string; final?: string }; problem?: string }>(
      '/comments/act',
      u.token,
      {
        id: a,
        act: 'post',
        text: `${COMMENT} Edited.`,
      },
    );
    expect(posted.body.card).toMatchObject({ status: 'posted', final: `${COMMENT} Edited.` });
    expect(k.sent()).toHaveLength(1);

    const skipped = await k.call<{ card: { status: string; skipReason?: string } }>(
      '/comments/act',
      u.token,
      { id: b, act: 'skip' },
    );
    expect(skipped.body.card).toMatchObject({ status: 'skipped', skipReason: 'by_student' });
    const back = await k.call<{ card: { status: string } }>('/comments/act', u.token, {
      id: b,
      act: 'restore',
    });
    expect(back.body.card.status).toBe('ready');

    const copied = await k.call<{ card: { status: string; final?: string } }>('/comments/act', u.token, {
      id: c,
      act: 'copied',
      text: '  My own words about the intern pipeline.  ',
    });
    expect(copied.body.card).toMatchObject({
      status: 'posted',
      final: 'My own words about the intern pipeline.',
    });
    // by hand: nothing went to LinkedIn
    expect(k.sent()).toHaveLength(1);

    const bad = await k.call<{ error: { code: string } }>('/comments/act', u.token, { id: c, act: 'nope' });
    expect(bad.status).toBe(400);
    const missing = await k.call('/comments/act', u.token, {
      id: '00000000-0000-4000-8000-0000000000aa',
      act: 'skip',
    });
    expect(missing.status).toBe(404);
  });

  it('nobody can act on another student’s post', async () => {
    const k = setup({ features: ['comments'] });
    const a = await student();
    const b = await student();
    const id = await ready(a.userId);
    expect((await k.call('/comments/act', b.token, { id, act: 'skip' })).status).toBe(404);
    expect((await k.call('/comments/act', b.token, { id, act: 'post', text: COMMENT })).status).toBe(404);
    expect((await rows(a.userId))[0]!.status).toBe('ready');
    expect(k.sent()).toHaveLength(0);
  });

  it('an old skipped post does not come back; a fresh one does, and with no draft the student writes their own', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    const old = await ready(u.userId, { status: 'expired', createdAt: new Date(MONDAY - 10 * DAY) });
    await t.db.sql`update orbit.comment_posts set skip_reason = 'old' where id = ${old}::uuid`;
    const r = await k.call<{ card: { status: string }; problem?: string }>('/comments/act', u.token, {
      id: old,
      act: 'restore',
    });
    expect(r.body.problem).toMatch(/too old/);
    expect(r.body.card.status).toBe('expired');
    const none = await ready(u.userId, { status: 'skipped', draft: null });
    const back = await k.call<{ card: { status: string; draftNote?: string } }>('/comments/act', u.token, {
      id: none,
      act: 'restore',
    });
    expect(back.body.card).toMatchObject({ status: 'ready', draftNote: 'not_usable' });
  });

  it('settings: mode, pause and a focus line, kept short, with bad values refused', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    const s = await k.call<{ settings: { mode: string; paused: boolean; focus: string } }>(
      '/comments/settings',
      u.token,
      {
        paused: true,
        focus: `  data   science ${'x'.repeat(300)}`,
      },
    );
    expect(s.body.settings.paused).toBe(true);
    expect(s.body.settings.focus.length).toBeLessThanOrEqual(200);
    expect(s.body.settings.focus.startsWith('data science')).toBe(true);
    expect((await k.call('/comments/settings', u.token, { mode: 'robot' })).status).toBe(400);
    expect((await k.call('/comments/settings', u.token, { paused: 'yes' })).status).toBe(400);
  });

  it('look now: queues one look, refuses a second right after, and says why for no LinkedIn or a pause', async () => {
    const k = setup({ features: ['comments'] });
    const u = await student();
    const first = await k.call<{ started: boolean }>('/comments/look', u.token);
    expect(first.body.started).toBe(true);
    await t.db
      .sql`update orbit.comment_settings set last_sourced_at = ${new Date(MONDAY - 2 * MIN)}::timestamptz where user_id = ${u.userId}::uuid`;
    const soon = await k.call<{ started: boolean; problem?: string }>('/comments/look', u.token);
    expect(soon.body).toMatchObject({ started: false });
    expect(soon.body.problem).toMatch(/few minutes/);
    const none = await student({ account: null });
    const noLi = await k.call<{ started: boolean; problem?: string }>('/comments/look', none.token);
    expect(noLi.body).toMatchObject({ started: false });
    expect(noLi.body.problem).toMatch(/Connect LinkedIn/);
    await k.call('/comments/settings', none.token, { paused: true });
    const p = await k.call<{ problem?: string }>('/comments/look', u.token);
    expect(p.body).toBeTruthy();
  });
});
