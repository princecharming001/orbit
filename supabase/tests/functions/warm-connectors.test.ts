/**
 * The warm-connector pool on the server (core graph/connectors.ts, _shared/paths/connectors.ts): who may be asked for
 * an introduction is stored on orbit.people by every score run and by the connectors.build job, kept current as the
 * evidence changes (new messages, a label, the student's own jobs), and read, never worked out, by /paths/find and
 * sourcing's reach. Rows go straight into PGlite; no provider is called.
 */
import { CONNECTOR_RULE_VERSION } from '@orbit/core/graph/connectors';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bestReach, findPaths, loadGraph } from '../../functions/_shared/paths/find.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import {
  addPerson,
  addThread,
  addTie,
  agentConfig,
  DAY,
  fakeNet,
  type PersonSeed,
  signedInUser,
} from '../helpers/agents.ts';
import { clearQueues, drain, jobRuns } from '../helpers/ingest.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const NOW = new Date('2026-12-01T15:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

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

const handlers = defaultHandlers({});
const job = (kind: string, userId: string, payload: Record<string, unknown> = {}) =>
  t.db.sql`select orbit.enqueue('orbit_score', ${{ kind, userId, payload }}::jsonb, 0)`;
const run = () => drain(t, handlers, () => NOW);

async function pool(userId: string) {
  const rows = await t.db.sql<{ display_name: string; connector_reason: string | null }>`
    select display_name, connector_reason from orbit.people
     where user_id = ${userId}::uuid and not is_self order by display_name`;
  return Object.fromEntries(rows.map((r) => [r.display_name, r.connector_reason]));
}

async function selfId(userId: string) {
  const [r] = await t.db.sql<{ id: string }>`
    select id from orbit.people where user_id = ${userId}::uuid and is_self`;
  return r!.id;
}

async function job_(userId: string, personId: string, org: string, from: string, to: string | null) {
  await t.db.sql`
    insert into orbit.affiliations (user_id, person_id, org_raw, kind, title, start_date, end_date, is_current, source)
    values (${userId}::uuid, ${personId}::uuid, ${org}, 'employment', 'Engineer', ${from}::date, ${to}::date,
            ${to === null}, 'test')`;
}

/** The LinkedIn connection itself, as the LinkedIn sync stores it: a relation identity. */
async function connected(userId: string, personId: string, member: string) {
  await t.db.sql`
    insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source, created_at)
    values (${userId}::uuid, ${personId}::uuid, 'linkedin_member', ${member}, ${member}, 'linkedin_relation',
            ${ago(400)}::timestamptz)`;
}

/** A student and the people of every case on both sides of the line. */
async function network() {
  const { userId, token } = await signedInUser(t);
  const p = (name: string, extra: Partial<PersonSeed> = {}) =>
    addPerson(t, userId, { name, connector: null, ...extra });
  const dm = await p('Dana Messages');
  await addThread(
    t,
    userId,
    dm,
    [
      { direction: 'out', at: ago(30), body: 'Loved your talk on payments retries' },
      { direction: 'in', at: ago(29), body: 'Thanks, happy to chat more about it' },
      { direction: 'out', at: ago(29), body: 'Would Thursday work?' },
    ],
    { provider: 'linkedin' },
  );
  const email = await p('Eli Emails', { email: 'eli@example.org' });
  await addThread(t, userId, email, [
    { direction: 'out', at: ago(60), body: 'Hi Eli, could I ask about the role?' },
    { direction: 'in', at: ago(59), body: 'Of course. What would you like to know?' },
    { direction: 'out', at: ago(58), body: 'Mostly how the team works.' },
  ]);
  // a connection note and a "thanks for connecting": not a conversation
  const note = await p('Nora Note');
  await addThread(
    t,
    userId,
    note,
    [
      { direction: 'out', at: ago(20), body: 'Hi Nora, I would love to connect.' },
      { direction: 'in', at: ago(19), body: 'Thanks for connecting.' },
    ],
    { provider: 'linkedin' },
  );
  await connected(userId, note, 'ACoNora');
  // only ever pitched: three messages in, never answered
  const pitch = await p('Pat Pitch', { email: 'pat@sales.example' });
  await addThread(t, userId, pitch, [
    { direction: 'in', at: ago(40), body: 'Quick question about your hiring plans' },
    { direction: 'in', at: ago(30), body: 'Following up' },
    { direction: 'in', at: ago(20), body: 'Last try' },
  ]);
  // a LinkedIn connection with nothing else, however high a score the fixture gives them
  const conn = await p('Cora Connection', { score: 70, connector: null });
  await connected(userId, conn, 'ACoCora');
  // a coworker: the student interned at Stripe last summer while they were there
  const self = await selfId(userId);
  await job_(userId, self, 'Stripe', '2026-06-01', '2026-08-31');
  const cow = await p('Cal Coworker');
  await job_(userId, cow, 'Stripe, Inc.', '2024-02-01', null);
  // the same employer years apart: not a coworker
  const apart = await p('Abe Apart');
  await job_(userId, apart, 'Stripe', '2015-01-01', '2018-12-31');
  // a marketer set aside, who the student once answered
  const mkt = await p('Mo Marketer', { email: 'mo@growth.example' });
  await addThread(t, userId, mkt, [
    { direction: 'in', at: ago(15), body: 'Scale your pipeline 10x' },
    { direction: 'out', at: ago(14), body: 'Not interested, thanks' },
    { direction: 'in', at: ago(13), body: 'Just checking in' },
  ]);
  await t.db
    .sql`update orbit.people set hidden_at = now(), hidden_reason = 'marketer' where id = ${mkt}::uuid`;
  return { userId, token, dm, email, note, pitch, conn, cow, apart, mkt, self };
}

describe('the pool is stored when ties are scored', () => {
  it('score.person writes each person’s entry: conversations, coworkers in; connections, notes, pitches out', async () => {
    const n = await network();
    await job('score.person', n.userId, {
      personIds: [n.dm, n.email, n.note, n.pitch, n.conn, n.cow, n.apart, n.mkt],
    });
    await run();
    expect(await pool(n.userId)).toEqual({
      'Abe Apart': null,
      'Cal Coworker': 'coworker',
      'Cora Connection': null,
      'Dana Messages': 'dm',
      'Eli Emails': 'email',
      'Mo Marketer': null,
      'Nora Note': null,
      'Pat Pitch': null,
    });
    const [dana] = await t.db.sql<{ s: number; at: Date }>`
      select connector_strength as s, connector_at as at from orbit.people where id = ${n.dm}::uuid`;
    expect(Number(dana!.s)).toBeGreaterThan(0.7);
    expect(new Date(dana!.at).toISOString()).toBe(ago(29));
  });

  it('updates as the evidence changes: a reply turns a note into a conversation, a label of 5 makes a close tie', async () => {
    const n = await network();
    await job('connectors.build', n.userId, { personIds: [n.note, n.conn] });
    await run();
    expect((await pool(n.userId))['Nora Note']).toBeNull();
    // the LinkedIn sync brings Nora's next messages, and scores her
    await addThread(
      t,
      n.userId,
      n.note,
      [
        { direction: 'in', at: ago(5), body: 'Saw your project, want to grab coffee?' },
        { direction: 'out', at: ago(4), body: 'Yes please' },
      ],
      { provider: 'linkedin' },
    );
    await job('score.person', n.userId, { personIds: [n.note] });
    await run();
    expect((await pool(n.userId))['Nora Note']).toBe('dm');
    // the student says Cora is very close: the label is evidence
    await t.db.sql`insert into orbit.tie_labels (user_id, person_id, closeness)
      values (${n.userId}::uuid, ${n.conn}::uuid, 5)`;
    await job('connectors.build', n.userId, { personIds: [n.conn] });
    await run();
    expect((await pool(n.userId))['Cora Connection']).toBe('marked_close');
    // and the entry goes when the evidence goes
    await t.db.sql`delete from orbit.tie_labels where person_id = ${n.conn}::uuid`;
    await job('connectors.build', n.userId, { personIds: [n.conn] });
    await run();
    expect((await pool(n.userId))['Cora Connection']).toBeNull();
  });
});

describe('the full build (connectors.build)', () => {
  it('builds everyone a page a job and stamps the rule; the nightly run queues it when it is missing', async () => {
    const n = await network();
    // enough people for two pages
    await t.db.sql`
      insert into orbit.people (user_id, display_name, first_name, name_norm, sources)
      select ${n.userId}::uuid, 'Filler ' || g, 'Filler', 'filler ' || g, '{test}'::text[]
        from generate_series(1, 260) g`;
    await job('score.user', n.userId);
    await drain(t, handlers, () => NOW, { maxTicks: 400 });
    const runs = (await jobRuns(t.db, n.userId)).filter((r) => r.kind === 'connectors.build');
    expect(runs.length).toBeGreaterThanOrEqual(2);
    expect(runs.every((r) => r.status === 'ok')).toBe(true);
    const [u] = await t.db.sql<{ v: string }>`
      select settings ->> 'connectors_rule' as v from orbit.users where id = ${n.userId}::uuid`;
    expect(Number(u!.v)).toBe(CONNECTOR_RULE_VERSION);
    expect((await pool(n.userId))['Cal Coworker']).toBe('coworker');
    // built: the next night does not queue it again
    await clearQueues(t);
    await job('score.user', n.userId);
    await drain(t, handlers, () => NOW, { maxTicks: 400 });
    expect((await jobRuns(t.db, n.userId)).some((r) => r.kind === 'connectors.build')).toBe(false);
  }, 150_000);

  it('the student’s own jobs changing builds everyone again: a new coworker joins the pool', async () => {
    const n = await network();
    await job('connectors.build', n.userId, { full: true });
    await run();
    expect((await pool(n.userId))['Abe Apart']).toBeNull();
    // the student adds an old job at Stripe that overlaps Abe's years
    await t.db.sql`
      insert into orbit.affiliations (user_id, person_id, org_raw, kind, start_date, end_date, source, updated_at)
      values (${n.userId}::uuid, ${n.self}::uuid, 'Stripe', 'employment', '2017-06-01', '2017-08-31', 'test',
              now() + interval '1 minute')`;
    await clearQueues(t);
    await job('score.user', n.userId);
    await drain(t, handlers, () => NOW, { maxTicks: 400 });
    expect((await pool(n.userId))['Abe Apart']).toBe('coworker');
  }, 150_000);
});

describe('warm paths read the stored pool', () => {
  it('/paths/find routes only through a qualified connector; the graph carries the pool as read', async () => {
    const { userId } = await signedInUser(t);
    const target = await addPerson(t, userId, {
      name: 'Tara Target',
      title: 'Engineering Manager',
      score: 0,
    });
    // both know Tara well; the student only ever talks to Eve, Ari is a LinkedIn connection with a fixture score
    const eve = await addPerson(t, userId, { name: 'Eve Close', score: 55, connector: 'dm' });
    const ari = await addPerson(t, userId, { name: 'Ari Connection', score: 75, connector: null });
    await addTie(t, userId, eve, target, 'email_exchange', 0.8, 0.95, { threads: 3 });
    await addTie(t, userId, ari, target, 'email_exchange', 0.9, 0.95, { threads: 6 });
    const s = makeServices(agentConfig(fakeNet(), {}), { db: t.db, now: () => NOW });
    const got = await findPaths(s, userId, { target: { personId: target } });
    expect(got.paths.map((p) => p.firstHopId)).toEqual([eve]);
    const g = await loadGraph(t.db, userId, NOW);
    expect([...g.connectors]).toEqual([eve]);
    // sourcing's reach is the same: through Eve, not Ari
    const eveOnly = bestReach(g, target, undefined, NOW)!;
    g.connectors.add(ari);
    expect(bestReach(g, target, undefined, NOW)!).toBeGreaterThan(eveOnly);
    // a pool never built is queued once, and the routes still read what is stored
    const queued = await t.db.sql<{ n: number }>`
      select count(*)::int as n from pgmq.q_orbit_score where message ->> 'kind' = 'connectors.build'
        and message ->> 'userId' = ${userId}`;
    expect(queued[0]!.n).toBe(1);
  });

  it('with nobody in the pool there is no warm route, only the target themselves', async () => {
    const { userId } = await signedInUser(t);
    const target = await addPerson(t, userId, { name: 'Tom Target', score: 0 });
    const ari = await addPerson(t, userId, { name: 'Ari Connection', score: 75, connector: null });
    await addTie(t, userId, ari, target, 'email_exchange', 0.9, 0.95, { threads: 6 });
    const s = makeServices(agentConfig(fakeNet(), {}), { db: t.db, now: () => NOW });
    const got = await findPaths(s, userId, { target: { personId: target } });
    expect(got.paths).toEqual([]);
    expect(got.fallback).toBe('cold');
  });
});
