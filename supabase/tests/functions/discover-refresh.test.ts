/**
 * POST /discover/refresh (orbit-api routes/discover.ts): Discover's Refresh for an Orbit account. People found before
 * and never shown come first, then LinkedIn searches for the student's goals; everyone found is kept as an
 * orbit.recommendations row; nobody shown in the last 14 days, named in `exclude`, or already in Orbit is sent; and the
 * day's search allowances hold. Unipile is a fake fetch: nothing leaves the test.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { createSession } from '../../functions/_shared/session.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { upsertGoogleUser } from '../../functions/orbit-api/auth.ts';
import {
  DISCOVER_SEARCHES_PER_DAY,
  type DiscoverRefreshResponse,
  MAX_SEARCHES_PER_REFRESH,
  PER_QUERY_PER_REFRESH,
} from '../../functions/orbit-api/routes/discover.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const APP = 'https://princecharming001.github.io/orbit';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

async function signedIn() {
  const sub = `s-${Math.random()}`;
  const userId = (await upsertGoogleUser(t.db, {
    sub,
    email: `${sub}@example.com`,
    name: 'Test User',
    scopes: [],
    refreshToken: 'refresh-placeholder',
  }))!;
  const tokens = await createSession(t.db, { secret: SECRET }, userId);
  return { userId, token: tokens.accessToken };
}

const linked = (userId: string) =>
  t.db.sql`
    insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
    values (${userId}::uuid, 'linkedin', ${`acc-${userId.slice(0, 8)}`}, 'active')`;

type Fake = { id: string; name: string; headline?: string };

/**
 * A fake Unipile people search: ten a page from `pool`, the next page by cursor; every call is kept. With `byCompany`
 * a search at a company answers from that company's people.
 */
function unipile(all: Fake[], byCompany?: Record<string, Fake[]>) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let status = 200;
  const fetch: typeof globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    const url = String(u);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ url, body });
    if (status !== 200) return new Response('{}', { status });
    const company = (body.advanced_keywords as { company?: string } | undefined)?.company;
    const pool = (company && byCompany?.[company]) || all;
    const from = Number(/cursor=p(\d+)/.exec(url)?.[1] ?? 0);
    const page = pool.slice(from, from + 10);
    return new Response(
      JSON.stringify({
        items: page.map((p) => ({
          id: p.id,
          name: p.name,
          headline: p.headline ?? 'Software Engineer at Stripe',
          public_profile_url: `https://www.linkedin.com/in/${p.id.toLowerCase()}`,
          network_distance: 'DISTANCE_2',
          shared_connections_count: 3,
        })),
        cursor: from + 10 < pool.length ? `p${from + 10}` : null,
      }),
      { status: 200 },
    );
  }) as typeof globalThis.fetch;
  return { fetch, calls, fail: (s: number) => (status = s) };
}

const people = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `ACo${from + i}`, name: `Person ${from + i}` }));

function api(fetch: typeof globalThis.fetch, now = () => new Date('2026-11-20T15:00:00.000Z')) {
  return makeApiHandler({
    env: { sessionSecret: SECRET, appUrl: APP, unipileKey: 'k', unipileBase: 'https://api.unipile.test' },
    db: t.db,
    take: memoryTake(),
    fetch,
    now,
  });
}

const QUERIES = [
  { key: 'q-stripe', title: 'Software Engineer', company: 'Stripe', why: 'Software Engineer at Stripe' },
  { key: 'q-alumni', company: 'Stripe', school: 'University of Michigan', why: 'Michigan alumni at Stripe' },
  { key: 'q-ny', title: 'Software Engineer', location: 'New York', why: 'Software Engineers in New York' },
];

async function refresh(
  handler: ReturnType<typeof api>,
  token: string,
  body: Record<string, unknown>,
): Promise<DiscoverRefreshResponse> {
  const res = await handler(
    new Request(`${BASE}/discover/refresh`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as DiscoverRefreshResponse;
}

const ok = (r: DiscoverRefreshResponse) => {
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r;
};

describe('/discover/refresh', () => {
  it('says so when LinkedIn is not connected, and searches nothing', async () => {
    const { token } = await signedIn();
    const u = unipile(people(20));
    expect(await refresh(api(u.fetch), token, { queries: QUERIES, exclude: [] })).toEqual({
      ok: false,
      reason: 'not_connected',
    });
    expect(u.calls).toHaveLength(0);
  });

  it('searches for the goals, keeps everyone found, and a second Refresh gets the rest without searching again', async () => {
    const { userId, token } = await signedIn();
    await linked(userId);
    const u = unipile(people(10));
    const h = api(u.fetch);
    const first = ok(await refresh(h, token, { queries: QUERIES, exclude: [], want: 4 }));
    // three is a company's share of a refresh; with nobody else found (the search in New York brings the same
    // people), the fourth fills the ask
    expect(first.people.map((p) => p.memberId)).toEqual(['ACo0', 'ACo1', 'ACo2', 'ACo3']);
    expect(first.people[0]).toMatchObject({
      name: 'Person 0',
      headline: 'Software Engineer at Stripe',
      distance: 2,
      mutualCount: 3,
      queryKey: 'q-stripe',
      why: 'Software Engineer at Stripe',
    });
    // the second search at Stripe is not spent (Stripe gave its share); the one in New York looks for a mix
    expect(first.searches).toBe(2);
    expect(first.progress).toEqual({ 'q-stripe': { done: true }, 'q-ny': { done: true } });
    // the student's own search, people they do not know yet, with LinkedIn's own fields for the goal
    expect(u.calls[0]!.url).toContain('/api/v1/linkedin/search?account_id=');
    expect(u.calls[0]!.body).toMatchObject({
      api: 'classic',
      category: 'people',
      advanced_keywords: { title: 'Software Engineer', company: 'Stripe' },
      network_distance: [2, 3],
    });
    // everyone the page held is saved on the server, the four sent marked shown
    const rows = await t.db.sql<{ external_id: string; shown: string | null; person_id: string | null }>`
      select external_id, candidate->>'shownAt' as shown, person_id from orbit.recommendations
       where user_id = ${userId}::uuid and source = 'discover' order by external_id`;
    expect(rows).toHaveLength(10);
    expect(rows.filter((r) => r.shown)).toHaveLength(4);
    expect(rows.every((r) => r.person_id === null)).toBe(true);
    // the next Refresh, with every search run out: six more from what was found, none of the four, and no search
    const second = ok(await refresh(h, token, { queries: [], exclude: [], want: 6 }));
    expect(second.people.map((p) => p.memberId)).toEqual(['ACo4', 'ACo5', 'ACo6', 'ACo7', 'ACo8', 'ACo9']);
    expect(second.searches).toBe(0);
    expect(u.calls).toHaveLength(2);
    // then nobody is left: the searches run (to their end) and nobody comes back
    const third = ok(await refresh(h, token, { queries: QUERIES.slice(1), exclude: [], want: 6 }));
    expect(third.people).toEqual([]);
    expect(third.searches).toBe(2);
    expect(Object.values(third.progress).every((p) => p.done)).toBe(true);
    // shown more than two weeks ago, they may come back
    await t.db.sql`
      update orbit.recommendations set candidate = candidate || '{"shownAt": "2026-11-05T15:00:00.000Z"}'::jsonb
       where user_id = ${userId}::uuid and source = 'discover'`;
    const back = ok(await refresh(h, token, { queries: [], exclude: ['ACo0'], want: 3 }));
    expect(back.people.map((p) => p.memberId)).toEqual(['ACo1', 'ACo2', 'ACo3']);
  });

  it('a refresh is a mix: three from a company at most, the rest kept for the next one, which needs no search', async () => {
    const { userId, token } = await signedIn();
    await linked(userId);
    const at = (co: string, from: number) =>
      people(10, from).map((p) => ({ ...p, headline: `Software Engineer at ${co}` }));
    const u = unipile([], { Stripe: at('Stripe', 0), Ramp: at('Ramp', 100), Figma: at('Figma', 200) });
    const h = api(u.fetch);
    const queries = [
      {
        key: 'title=&company=stripe&school=um&location=&keywords=',
        company: 'Stripe',
        school: 'UM',
        why: 'a',
      },
      {
        key: 'title=swe&company=stripe&school=&location=&keywords=',
        company: 'Stripe',
        title: 'SWE',
        why: 'b',
      },
      { key: 'title=&company=ramp&school=um&location=&keywords=', company: 'Ramp', school: 'UM', why: 'c' },
      { key: 'title=&company=figma&school=um&location=&keywords=', company: 'Figma', school: 'UM', why: 'd' },
    ];
    const companies = (r: Extract<DiscoverRefreshResponse, { ok: true }>) =>
      r.people.map((p) => /at (\w+)$/.exec(p.headline ?? '')?.[1]);
    const first = ok(await refresh(h, token, { queries, exclude: [], want: 8 }));
    // one search answers with ten at Stripe: three go back, and Ramp and Figma are searched for the rest
    expect(companies(first)).toEqual([
      'Stripe',
      'Stripe',
      'Stripe',
      'Ramp',
      'Ramp',
      'Ramp',
      'Figma',
      'Figma',
    ]);
    // the second search at Stripe was not spent
    expect(first.searches).toBe(3);
    const [kept] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.recommendations where user_id = ${userId}::uuid and source = 'discover'`;
    expect(kept!.n).toBe(30);
    // the next refresh is a mix from who was found, with no search
    const second = ok(await refresh(h, token, { queries, exclude: [], want: 8 }));
    expect(second.searches).toBe(0);
    const n = (co: string) => companies(second).filter((c) => c === co).length;
    expect([n('Stripe'), n('Ramp'), n('Figma')].every((x) => x >= 2 && x <= PER_QUERY_PER_REFRESH)).toBe(
      true,
    );
    expect(second.people.some((p) => first.people.some((f) => f.memberId === p.memberId))).toBe(false);
    expect(u.calls).toHaveLength(3);
  });

  it('the searches a refresh needs run side by side, and never past what is left of the day', async () => {
    const names = ['Stripe', 'Ramp', 'Figma', 'Notion', 'Linear'];
    const queries = names.map((company) => ({
      key: `company=${company.toLowerCase()}`,
      company,
      why: company,
    }));
    const u = unipile([], Object.fromEntries(names.map((c, i) => [c, people(10, i * 100)])));
    let open = 0;
    let most = 0;
    const slow: typeof globalThis.fetch = async (url, init) => {
      open++;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 30));
      open--;
      return u.fetch(url, init);
    };
    const a = await signedIn();
    await linked(a.userId);
    const mix = ok(await refresh(api(slow), a.token, { queries, exclude: [], want: 12 }));
    expect(most).toBe(4);
    expect(mix.searches).toBe(4);
    expect(mix.people).toHaveLength(12);
    // one search left of the day: one is made, however many the refresh could use
    const b = await signedIn();
    await linked(b.userId);
    await t.db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, created_at)
      select ${b.userId}::uuid, 'user', 'linkedin.search', 'discover', '2026-11-20T10:00:00Z'::timestamptz
        from generate_series(1, 14)`;
    u.calls.length = 0;
    const last = ok(await refresh(api(u.fetch), b.token, { queries, exclude: [], want: 12 }));
    expect(u.calls).toHaveLength(1);
    expect(last).toMatchObject({ searches: 1, left: 0, stopped: 'budget' });
  });

  it('never sends anyone in exclude or already in Orbit (the network and the pipeline)', async () => {
    const { userId, token } = await signedIn();
    await linked(userId);
    // ACo1 is in the student's network; ACo2 is on their pipeline, known by profile link only
    await t.db.sql`
      insert into orbit.people (user_id, display_name, name_norm, linkedin_member_id)
      values (${userId}::uuid, 'Person 1', 'person 1', 'ACo1')`;
    const [p2] = await t.db.sql<{ id: string }>`
      insert into orbit.people (user_id, display_name, name_norm, linkedin_slug)
      values (${userId}::uuid, 'Person 2', 'person 2', 'aco2') returning id`;
    await t.db.sql`
      insert into orbit.chats (user_id, person_id, stage) values (${userId}::uuid, ${p2!.id}::uuid, 'identified')`;
    const u = unipile(people(6));
    const r = ok(await refresh(api(u.fetch), token, { queries: QUERIES, exclude: ['ACo3'], want: 10 }));
    expect(r.people.map((p) => p.memberId)).toEqual(['ACo0', 'ACo4', 'ACo5']);
    const saved = await t.db.sql<{ external_id: string }>`
      select external_id from orbit.recommendations where user_id = ${userId}::uuid and source = 'discover'`;
    expect(saved.map((s) => s.external_id).sort()).toEqual(['ACo0', 'ACo4', 'ACo5']);
  });

  it("holds Discover's day: at most four searches a Refresh, fifteen a day, inside every search's eighty", async () => {
    const { userId, token } = await signedIn();
    await linked(userId);
    // each search finds nobody new (everyone is excluded), so a Refresh runs every search it may
    const u = unipile(people(3));
    const h = api(u.fetch);
    const many = Array.from({ length: 8 }, (_, i) => ({ key: `q${i}`, keywords: `engineer ${i}` }));
    const exclude = ['ACo0', 'ACo1', 'ACo2'];
    const first = ok(await refresh(h, token, { queries: many, exclude }));
    expect(first.searches).toBe(MAX_SEARCHES_PER_REFRESH);
    expect(first.left).toBe(DISCOVER_SEARCHES_PER_DAY - MAX_SEARCHES_PER_REFRESH);
    let total = first.searches;
    // 4 + 4 + 4 + 3: the last Refresh stops at the day's fifteenth
    for (let i = 0; i < 3; i++) total += ok(await refresh(h, token, { queries: many, exclude })).searches;
    expect(total).toBe(DISCOVER_SEARCHES_PER_DAY);
    expect(u.calls).toHaveLength(DISCOVER_SEARCHES_PER_DAY);
    expect(await refresh(h, token, { queries: many, exclude })).toEqual({ ok: false, reason: 'budget' });
    expect(u.calls).toHaveLength(DISCOVER_SEARCHES_PER_DAY);
    // the searches every typed name shares: a day of them used elsewhere leaves Discover none
    const other = await signedIn();
    await linked(other.userId);
    await t.db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, created_at)
      select ${other.userId}::uuid, 'user', 'linkedin.search', 'people', '2026-11-20T14:00:00.000Z'::timestamptz
        from generate_series(1, 80)`;
    expect(await refresh(h, other.token, { queries: many, exclude })).toEqual({ ok: false, reason: 'limit' });
    expect(u.calls).toHaveLength(DISCOVER_SEARCHES_PER_DAY);
  });

  it('a search that fails: what was found before still comes, and the reason is given', async () => {
    const { userId, token } = await signedIn();
    await linked(userId);
    const u = unipile(people(12));
    const h = api(u.fetch);
    ok(await refresh(h, token, { queries: QUERIES.slice(0, 1), exclude: [], want: 2 }));
    u.fail(403);
    const r = ok(await refresh(h, token, { queries: QUERIES.slice(1), exclude: [], want: 20 }));
    expect(r.people.map((p) => p.memberId)).toEqual([
      'ACo2',
      'ACo3',
      'ACo4',
      'ACo5',
      'ACo6',
      'ACo7',
      'ACo8',
      'ACo9',
    ]);
    expect(r.stopped).toBe('error');
    // nothing left and the search still failing: said plainly
    const none = await refresh(h, token, { queries: QUERIES.slice(1), exclude: [], want: 20 });
    expect(none).toMatchObject({ ok: true, people: [], stopped: 'error' });
  });

  it('refuses a malformed ask', async () => {
    const { token } = await signedIn();
    const h = api(unipile([]).fetch);
    const bad = async (body: unknown) =>
      (
        await h(
          new Request(`${BASE}/discover/refresh`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        )
      ).status;
    expect(await bad({ queries: [{ key: 'x' }] })).toBe(400);
    expect(await bad({ queries: 'Stripe' })).toBe(400);
    expect(await bad({ queries: [], exclude: [1, 2] })).toBe(400);
  });
});
