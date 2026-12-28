/** POST /admin/overview and /admin/feedback/done: the owner's dashboard, and ticking a "/fb" note off. */
import type { AdminOverview, AppFeedbackList } from '@orbit/core/server/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import { BASE, SECRET, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
let owner: Awaited<ReturnType<typeof signedInUser>>;
let alex: Awaited<ReturnType<typeof signedInUser>>;
const today = new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  t = await freshDb();
  owner = await signedInUser(t);
  alex = await signedInUser(t);
});
afterAll(async () => {
  await t.pg.close();
});

async function call(token: string, route: string, body?: unknown) {
  const h = makeApiHandler({
    env: { sessionSecret: SECRET, ownerId: owner.userId } as never,
    db: t.db,
    take: memoryTake(),
  });
  const r = await h(
    new Request(`${BASE}${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  return { status: r.status, body: await r.json() };
}

describe('POST /admin/overview', () => {
  it('adds up spend, use and sign-ups by day, and can leave the owner out', async () => {
    const { sql } = t.db;
    await sql`insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd) values
      (${owner.userId}::uuid, 'anthropic', 'compose', 1, 1), (${alex.userId}::uuid, 'exa', 'search', 1, 0.5)`;
    // outside a 7-day period, inside the one before it
    await sql`insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd, created_at)
      values (${alex.userId}::uuid, 'exa', 'search', 1, 4, now() - interval '9 days')`;
    await sql`insert into public.orbit_proxy_spend (subject, usd, requests) values
      (${`global:${today}`}, 3, 9), (${`user:${owner.userId}:${today}`}, 2, 6), (${`user:${alex.userId}:${today}`}, 1, 3)`;
    await sql`insert into orbit.audit_log (user_id, actor, action) values
      (${owner.userId}::uuid, 'user', 'sync.update'), (${alex.userId}::uuid, 'user', 'sync.update'),
      (${alex.userId}::uuid, 'system', 'people.merge')`;
    await sql`insert into orbit.job_runs (queue, kind, status, error) values
      ('q', 'sync.calendar', 'error', 'never finished'), ('q', 'sync.calendar', 'ok', null)`;

    const all = (await call(owner.token, '/admin/overview', { days: 7 })).body as AdminOverview;
    expect(all.daily).toHaveLength(14);
    expect(all.daily.at(-1)).toMatchObject({ day: today, usd: 4.5, active: 2, signups: 2 });
    expect(all.daily.reduce((n, d) => n + d.usd, 0)).toBeCloseTo(8.5);
    expect(all.active).toEqual({ now: 2, before: 0 });
    expect(all.spend.reduce((n, s) => n + s.usd, 0)).toBeCloseTo(4.5);
    expect(all.spend.find((s) => s.operation === 'chat')).toMatchObject({ usd: 3, calls: 9 });
    expect(all.funnel).toEqual({
      signedUp: 2,
      connected: expect.any(Number),
      sent: 0,
      replied: 0,
      paying: 0,
    });
    expect(all.students.find((s) => s.id === alex.userId)?.usd).toBeCloseTo(1.5);
    expect(all.jobs).toEqual({
      runs: 2,
      failing: [{ kind: 'sync.calendar', errors: 1, last: 'never finished' }],
    });

    const others = (await call(owner.token, '/admin/overview', { days: 7, others: true }))
      .body as AdminOverview;
    expect(others.daily.at(-1)).toMatchObject({ usd: 1.5, active: 1, signups: 1 });
    expect(others.students.map((s) => s.id)).toEqual([alex.userId]);
  });

  it('counts what a member on a plan brings in a month, and stops once it is refunded', async () => {
    await t.db.sql`insert into orbit.membership_plans (id, months, cents, pay_url, payment_link)
      values ('half', 6, 15000, 'https://pay.example', 'plink_half')
      on conflict (id) do update set months = 6, cents = 15000`;
    await t.db
      .sql`insert into orbit.memberships (user_id, status, plan) values (${alex.userId}::uuid, 'paid', 'half')
      on conflict (user_id) do update set status = 'paid', plan = 'half'`;
    const read = async () => (await call(owner.token, '/admin/overview', { days: 30 })).body as AdminOverview;
    expect(await read()).toMatchObject({ monthlyCents: 2500, funnel: { paying: 1 } });
    await t.db.sql`update orbit.memberships set revoked_at = now(), revoked_reason = 'refunded'
      where user_id = ${alex.userId}::uuid`;
    expect(await read()).toMatchObject({ monthlyCents: 0, funnel: { paying: 0 } });
    // back in, for the tests after this one: someone who is not a member is stopped before any route
    await t.db.sql`update orbit.memberships set revoked_at = null, revoked_reason = null
      where user_id = ${alex.userId}::uuid`;
  });

  it('is the owner’s alone, and takes 7, 30 or 90 days', async () => {
    expect((await call(alex.token, '/admin/overview', { days: 7 })).status).toBe(404);
    expect((await call(owner.token, '/admin/overview', { days: 8 })).status).toBe(400);
  });
});

describe('POST /admin/feedback/done', () => {
  it('ticks a note off and opens it again, for the owner alone', async () => {
    const id = crypto.randomUUID();
    await call(alex.token, '/feedback', { id, text: 'the map is slow' });
    const row = async () =>
      ((await call(owner.token, '/admin/feedback')).body as AppFeedbackList).rows.find((r) => r.id === id);
    const open = async () =>
      ((await call(owner.token, '/admin/overview', { days: 7 })).body as AdminOverview).openFeedback;
    expect((await call(alex.token, '/admin/feedback/done', { id, done: true })).status).toBe(404);
    expect((await row())?.doneAt).toBeUndefined();
    expect(await open()).toBe(1);
    expect((await call(owner.token, '/admin/feedback/done', { id, done: true })).status).toBe(200);
    expect((await row())?.doneAt).toBeTruthy();
    expect(await open()).toBe(0);
    await call(owner.token, '/admin/feedback/done', { id, done: false });
    expect((await row())?.doneAt).toBeUndefined();
    expect(
      (await call(owner.token, '/admin/feedback/done', { id: crypto.randomUUID(), done: true })).status,
    ).toBe(404);
  });
});
