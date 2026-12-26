/**
 * The landing page's live search: POST /peek, with no session. What has to hold: nobody's people are in it until they
 * say so, no answer carries a name or says which student knows someone, and a page of answers comes back fast.
 */
import { readPeek } from '@orbit/core/search/peek';
import type { PeekResponse } from '@orbit/core/server/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { peek, peekTsquery, refreshPeekPeople } from '../../functions/_shared/friends/peek.ts';
import { hasActiveFriend, refreshFriendShares } from '../../functions/_shared/friends/shares.ts';
import { makeLogger } from '../../functions/_shared/http.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { suppressionKeys } from '../../functions/_shared/research/suppress.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { PEEK_PER_MINUTE } from '../../functions/orbit-api/routes/peek.ts';
import { signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const APP = 'https://tryorbit.today';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';
const NOW = new Date();

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

function api() {
  const handler = makeApiHandler({
    env: { sessionSecret: SECRET, appUrl: APP },
    db: t.db,
    take: memoryTake(() => NOW.getTime()),
    now: () => NOW,
    log: makeLogger('salt', () => undefined),
  });
  const call = (path: string, body: unknown, init: { origin?: string; token?: string; ip?: string } = {}) =>
    handler(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: init.origin ?? APP,
          'cf-connecting-ip': init.ip ?? '203.0.113.7',
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  return { call, ask: async (q: string) => (await (await call('/peek', { q })).json()) as PeekResponse };
}

type Who = {
  name: string;
  title: string;
  company: string;
  slug?: string;
  email?: string;
  sources?: string[];
};
async function knows(userId: string, people: Who[]) {
  for (const p of people) {
    const slug = p.slug ?? p.name.toLowerCase().replace(/\s+/g, '-');
    await t.db.sql`
      insert into orbit.people (user_id, display_name, first_name, name_norm, title, org_raw, linkedin_slug,
                                primary_email, sources)
      values (${userId}::uuid, ${p.name}, ${p.name.split(' ')[0]!}, ${p.name.toLowerCase()}, ${p.title}, ${p.company},
              ${slug}, ${p.email ?? null}, ${p.sources ?? ['linkedin']}::text[])`;
  }
}
const letIn = (userId: string, on: boolean) => t.db.sql`
  update orbit.users set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('public_search', ${on}::boolean)
   where id = ${userId}::uuid`;

let a: { userId: string; token: string };
let b: { userId: string; token: string };
beforeEach(async () => {
  await t.db.sql`update orbit.users set settings = settings - 'public_search'`;
  await t.db.sql`delete from orbit.peek_people`;
  await t.db.sql`delete from public.orbit_research_suppressions`;
  a = await signedInUser(t);
  b = await signedInUser(t);
  await knows(a.userId, [
    { name: 'Quilla Marsh', title: 'Partner', company: 'Ribbit Capital' },
    { name: 'Dov Tamm', title: 'Software Engineer at Stripe', company: 'Stripe', email: 'dov@mail.test' },
    { name: 'Ives Corr', title: 'Product Designer', company: 'Figma' },
    // read off a mail header: never shared with anyone
    { name: 'Orla Finch', title: 'Partner', company: 'Sequoia Capital', sources: ['gmail'] },
    // the company is their own name
    { name: 'Petra Vance', title: 'Photographer', company: 'Petra Vance Studio' },
  ]);
  await knows(b.userId, [
    { name: 'Quilla Marsh', title: 'Partner', company: 'Ribbit Capital' },
    { name: 'Sunny Rao', title: 'Investment Banking Analyst', company: 'Goldman Sachs' },
  ]);
});
const build = async (...ids: string[]) => {
  for (const id of ids) await refreshFriendShares(t.db, id, NOW);
};

describe('POST /peek', () => {
  it('has nobody in it until a student turns it on, and says so', async () => {
    await build(a.userId, b.userId);
    expect(await api().ask('investors in fintech')).toEqual({
      on: false,
      exact: true,
      total: 0,
      more: false,
      people: [],
    });
    expect(await hasActiveFriend(t.db, a.userId)).toBe(false);
    await letIn(a.userId, true);
    // worth building now, though the student has no friend on Orbit
    expect(await hasActiveFriend(t.db, a.userId)).toBe(true);
  });

  it('answers with a job, a company and the ways in, one row for one human', async () => {
    await letIn(a.userId, true);
    await letIn(b.userId, true);
    await build(a.userId, b.userId);
    const r = await api().ask('investors in fintech');
    expect(r).toEqual({
      on: true,
      exact: true,
      total: 1,
      more: false,
      people: [{ title: 'Partner', company: 'Ribbit Capital', domain: null, ways: 2 }],
    });
    // half typed, and by company
    expect((await api().ask('engineers at stri')).people.map((p) => [p.title, p.company])).toEqual([
      ['Software Engineer', 'Stripe'],
    ]);
    // nobody fits all of it: the nearest, and said to be only near
    const near = await api().ask('designers at goldman sachs');
    expect(near.exact).toBe(false);
    expect(near.people.map((p) => p.company)).toEqual(['Goldman Sachs']);
  });

  it('never says a name, nor who knows them, and a name finds nobody', async () => {
    await letIn(a.userId, true);
    await letIn(b.userId, true);
    await build(a.userId, b.userId);
    const { call, ask } = api();
    let all = '';
    for (const q of ['partner', 'engineer', 'designer', 'banking', 'photographer', 'stripe', 'fintech'])
      all += await (await call('/peek', { q })).text();
    expect(all).not.toMatch(/Quilla|Marsh|Dov|Tamm|Ives|Corr|Sunny|Rao|Petra|Vance|Orla|Finch|mail\.test/i);
    expect(all).not.toContain(a.userId);
    expect(all).not.toContain(b.userId);
    for (const q of ['Quilla Marsh', 'dov', 'Petra Vance', 'dov@mail.test'])
      expect((await ask(q)).people, q).toEqual([]);
    // nothing in the table itself names anyone
    const rows = JSON.stringify(
      await t.db.sql`select who, title, company, company_domain, tags::text as tags from orbit.peek_people`,
    );
    expect(rows).not.toMatch(/quilla|marsh|tamm|vance|mail\.test/i);
    // someone known only from Gmail is not in it
    expect((await ask('sequoia')).people).toEqual([]);
  });

  it('turning it off, hiding someone, and asking to be left out each work at once', async () => {
    await letIn(a.userId, true);
    await letIn(b.userId, true);
    await build(a.userId, b.userId);
    const { ask, call } = api();
    expect((await ask('stripe')).total).toBe(1);
    await t.db
      .sql`update orbit.people set private = true where user_id = ${a.userId}::uuid and display_name = 'Dov Tamm'`;
    expect((await ask('stripe')).total).toBe(0);

    const [key] = await suppressionKeys({ slug: 'quilla-marsh' });
    await t.db.sql`insert into public.orbit_research_suppressions (key) values (${key!})`;
    expect((await ask('ribbit')).total).toBe(0);
    // and the next build does not bring them back
    await build(a.userId, b.userId);
    expect((await ask('ribbit')).total).toBe(0);

    expect((await ask('goldman')).total).toBe(1);
    const off = await call('/settings/profile', { publicSearch: false }, { token: b.token });
    expect(off.status).toBe(200);
    expect((await ask('goldman')).total).toBe(0);
    await build(b.userId);
    expect((await ask('goldman')).total).toBe(0);
  });

  it('the switch is the student’s: on queues the build, anything but true or false is refused', async () => {
    const { call } = api();
    expect((await call('/settings/profile', { publicSearch: 'yes' }, { token: a.token })).status).toBe(400);
    expect((await call('/settings/profile', { publicSearch: true }, { token: a.token })).status).toBe(200);
    const [u] = await t.db.sql<{ v: boolean }>`
      select (settings -> 'public_search')::boolean as v from orbit.users where id = ${a.userId}::uuid`;
    expect(u!.v).toBe(true);
    const [q] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_orbit_score
       where message ->> 'kind' = 'friend_shares_refresh' and message ->> 'userId' = ${a.userId}`;
    expect(q!.n).toBe(1);
  });

  it('takes any text without breaking, refuses other sites and too much asking', async () => {
    await letIn(a.userId, true);
    await build(a.userId);
    const { call } = api();
    for (const q of [
      `'; drop table orbit.users; --`,
      `a:* | !b & (c)`,
      '\\',
      "o'brien \\'",
      '🙂',
      ' '.repeat(50),
    ])
      expect((await call('/peek', { q }, { ip: '198.51.100.1' })).status, q).toBe(200);
    expect((await call('/peek', { q: 'x'.repeat(201) })).status).toBe(400);
    expect((await call('/peek', {})).status).toBe(400);
    expect((await call('/peek', { q: 'stripe' }, { origin: 'https://evil.test' })).status).toBe(403);
    let last = 200;
    for (let i = 0; i < PEEK_PER_MINUTE + 1; i++)
      last = (await call('/peek', { q: 'stripe' }, { ip: '198.51.100.9' })).status;
    expect(last).toBe(429);
  });

  it('answers from 10,000 people in well under a tenth of a second', async () => {
    const ids: string[] = [];
    for (let u = 0; u < 4; u++) {
      const { userId } = await signedInUser(t);
      ids.push(userId);
      await letIn(userId, true);
      await t.db.query(
        `insert into orbit.people (user_id, display_name, name_norm, title, org_raw, linkedin_slug, sources)
         select $1::uuid, 'Human ' || h, 'human ' || h,
                (array['Software Engineer','Product Manager','Partner','Analyst','Recruiter','Product Designer'])[1 + h % 6],
                (array['Stripe','Ribbit Capital','Figma','Goldman Sachs','Acme Labs','Datadog','Notion'])[1 + h % 7],
                'human-' || h, array['linkedin']::text[]
           from generate_series($2::int, $2::int + 2499) h`,
        [userId, u * 1000],
      );
    }
    const built = performance.now();
    await build(...ids);
    const buildMs = performance.now() - built;
    await t.db.sql`analyze orbit.peek_people`;
    const took: number[] = [];
    for (const q of [
      'investors in fintech',
      'software engineers',
      'product managers at stripe',
      'designers at mars',
      'go',
    ])
      for (let i = 0; i < 3; i++) {
        const at = performance.now();
        const r = await peek(t.db, q);
        took.push(performance.now() - at);
        expect(r.on).toBe(true);
      }
    took.sort((x, y) => x - y);
    console.log(
      `peek over 10,000: middle ${took[7]!.toFixed(0)} ms, slowest ${took[14]!.toFixed(0)} ms; four builds ${buildMs.toFixed(0)} ms`,
    );
    expect(took[7]).toBeLessThan(100);
    // a build with nothing new writes nothing
    const [before] = await t.db.sql<{
      x: string;
    }>`select max(xmin::text::bigint)::text as x from orbit.peek_people`;
    await refreshPeekPeople(t.db, ids[0]!);
    const [after] = await t.db.sql<{
      x: string;
    }>`select max(xmin::text::bigint)::text as x from orbit.peek_people`;
    expect(after!.x).toBe(before!.x);
  });

  it('every tag is quoted before it reaches the database', () => {
    const g = readPeek("o'brien at y combinator").groups.map(peekTsquery).join(' ');
    expect(g).toContain("'o:y combinator'");
    expect(peekTsquery(["w:a'b\\", 'w:go*'])).toBe("'w:a''b' | 'w:go':*");
  });
});
