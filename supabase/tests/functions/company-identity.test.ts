/**
 * One company under three spellings. The student's 82-strength contact is a co-founder of Clean ("Clean" now, "Clean •
 * YC F26" on an older job); the person they asked about is the other co-founder, whose company reads "tryclean.ai (YC
 * F26) & (JSV S26)". Those were three organizations, so the two founders never met in the graph and the route through
 * the contact was missing. Invented names throughout.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settleSameCompanies, undoOrgMerge } from '../../functions/_shared/ingest/orgs.ts';
import { upsertOrganization } from '../../functions/_shared/ingest/people.ts';
import { refreshTies } from '../../functions/_shared/ingest/ties.ts';
import { sqlQueue } from '../../functions/_shared/queue.ts';
import { defaultHandlers } from '../../functions/orbit-worker/worker.ts';
import { addPerson, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const now = new Date('2026-12-04T12:00:00Z');

type Found = {
  paths: { firstHopId: string; reasonText: string; nodes: string[]; p: number }[];
  fallback?: string;
};

async function org(userId: string, name: string, nameNorm: string, domains: string[] = []): Promise<string> {
  const [r] = await t.db.sql<{ id: string }>`
    insert into orbit.organizations (user_id, name, name_norm, domains)
    values (${userId}::uuid, ${name}, ${nameNorm}, ${domains}::text[]) returning id`;
  return r!.id;
}

async function job(
  userId: string,
  personId: string,
  orgId: string,
  orgRaw: string,
  title: string,
  current: boolean,
) {
  const [r] = await t.db.sql<{ id: string }>`
    insert into orbit.affiliations (user_id, person_id, org_id, org_raw, kind, title, is_current, source)
    values (${userId}::uuid, ${personId}::uuid, ${orgId}::uuid, ${orgRaw}, 'employment', ${title}, ${current}, 'test')
    returning id`;
  return r!.id;
}

const orgOf = async (personId: string) =>
  (
    await t.db.sql<{ org_id: string | null }>`select org_id from orbit.people where id = ${personId}::uuid`
  )[0]!.org_id;
const audits = async (userId: string, action: string) =>
  t.db.sql<{ id: string; target_id: string; details: Record<string, unknown> }>`
    select id::text, target_id, details from orbit.audit_log
     where user_id = ${userId}::uuid and action = ${action} order by id`;

/** The owner's case, as the database had it (old name_norm values included). */
async function cleanFounders() {
  const { userId, token } = await signedInUser(t, { firstName: 'Noor' });
  const clean = await org(userId, 'Clean', 'clean');
  const cleanYc = await org(userId, 'Clean • YC F26', 'clean yc f26');
  const tryclean = await org(userId, 'tryclean.ai (YC F26)', 'tryclean ai');
  const arlo = await addPerson(t, userId, {
    name: 'Arlo Pemberton',
    title: 'Co-founder & CEO',
    org: 'Clean',
    score: 82,
  });
  const juno = await addPerson(t, userId, {
    name: 'Juno Castellane',
    title: 'Co-Founder',
    org: 'tryclean.ai (YC F26) & (JSV S26)',
    score: 11,
  });
  // someone else the student knows, at no shared company: a route through them must not come first
  const bea = await addPerson(t, userId, {
    name: 'Bea Holloway',
    title: 'Analyst',
    org: 'Northwind',
    score: 45,
  });
  await t.db.sql`update orbit.people set org_id = ${clean}::uuid where id = ${arlo}::uuid`;
  await t.db.sql`update orbit.people set org_id = ${tryclean}::uuid where id = ${juno}::uuid`;
  const arloNow = await job(userId, arlo, clean, 'Clean', 'Co-founder & CEO', true);
  const arloThen = await job(userId, arlo, cleanYc, 'Clean • YC F26', 'Co-founder', false);
  const junoNow = await job(userId, juno, tryclean, 'tryclean.ai (YC F26) & (JSV S26)', 'Co-Founder', true);
  return { userId, token, clean, cleanYc, tryclean, arlo, juno, bea, arloNow, arloThen, junoNow };
}

describe('the co-founders of Clean', () => {
  it('the ties meet them under one company, as co-founders, strong enough to route', async () => {
    const f = await cleanFounders();
    await refreshTies(t.db, f.userId, now);
    const ties = await t.db.sql<{ kind: string; confidence: number; evidence: Record<string, unknown> }>`
      select kind, confidence, evidence from orbit.ties
       where user_id = ${f.userId}::uuid
         and least(a_person_id, b_person_id) = least(${f.arlo}::uuid, ${f.juno}::uuid)
         and greatest(a_person_id, b_person_id) = greatest(${f.arlo}::uuid, ${f.juno}::uuid)`;
    const work = ties.filter((x) => x.kind === 'same_current_company' || x.kind === 'co_tenure');
    // one relation for the one company, not one for each spelling
    expect(work.map((x) => x.kind)).toEqual(['same_current_company']);
    expect(work[0]!.evidence).toMatchObject({ orgName: 'Clean', cofounders: true });
    expect(work[0]!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('asking for warm intros to Juno lists Arlo first, with his 82 and the company named once', async () => {
    const f = await cleanFounders();
    await refreshTies(t.db, f.userId, now);
    const call = api(t, fakeNet(), { env: {} });
    const r = await call<Found>('/paths/find', f.token, { target: { personId: f.juno } });
    expect(r.status).toBe(200);
    const first = r.body.paths[0]!;
    expect(first.firstHopId).toBe(f.arlo);
    expect(first.reasonText).toMatch(/^Arlo \(\w+ · 82\) co-founded Clean with Juno\./);
    expect(first.reasonText.match(/Clean/g)).toHaveLength(1);
    expect(first.reasonText).not.toMatch(/tryclean|YC|—|!/);
  });

  it('a company search for Clean finds Juno under her site name, before and after the rows are folded', async () => {
    const f = await cleanFounders();
    await refreshTies(t.db, f.userId, now);
    const call = api(t, fakeNet(), { env: {} });
    const before = await call<Found>('/paths/find', f.token, { target: { company: 'Clean' } });
    expect(before.status).toBe(200);
    expect(before.body.paths.some((p) => p.nodes.includes(f.juno))).toBe(true);
    await settleSameCompanies(t.db, f.userId);
    const after = await call<Found>('/paths/find', f.token, { target: { company: 'Clean' } });
    expect(after.body.paths.some((p) => p.nodes.includes(f.juno))).toBe(true);
  });
});

describe('settleSameCompanies: one organization row per company', () => {
  it('points people, jobs and cards at the plainest row, writes an undoable audit row per fold, and runs twice safely', async () => {
    const f = await cleanFounders();
    const [card] = await t.db.sql<{ id: string }>`
      insert into orbit.chats (user_id, person_id, org_id, stage) values (${f.userId}::uuid, ${f.juno}::uuid,
        ${f.tryclean}::uuid, 'researching') returning id`;
    const r = await settleSameCompanies(t.db, f.userId);
    expect(r).toMatchObject({ groups: 1, merged: 2, rekeyed: 0 });
    expect(new Set(r.people)).toEqual(new Set([f.arlo, f.juno]));
    expect(await orgOf(f.juno)).toBe(f.clean);
    expect(await orgOf(f.arlo)).toBe(f.clean);
    const affs = await t.db.sql<{ id: string; org_id: string }>`
      select id, org_id from orbit.affiliations where user_id = ${f.userId}::uuid`;
    expect(affs.every((a) => a.org_id === f.clean)).toBe(true);
    const [c] = await t.db.sql<{
      org_id: string;
    }>`select org_id from orbit.chats where id = ${card!.id}::uuid`;
    expect(c!.org_id).toBe(f.clean);
    // the other rows are kept
    const rows = await t.db.sql<{ id: string; name_norm: string }>`
      select id, name_norm from orbit.organizations where user_id = ${f.userId}::uuid order by name_norm`;
    expect(rows.map((x) => x.name_norm)).toEqual(['clean', 'clean yc f26', 'tryclean ai']);
    const merges = await audits(f.userId, 'organizations.merge');
    expect(merges).toHaveLength(2);
    const fromTry = merges.find((m) => m.details.from === f.tryclean)!;
    expect(fromTry.target_id).toBe(f.clean);
    expect(fromTry.details).toMatchObject({
      key: 'clean',
      to: f.clean,
      people: [f.juno],
      affiliations: [f.junoNow],
      chats: [card!.id],
      fromNameNorm: 'tryclean ai',
    });
    const fromYc = merges.find((m) => m.details.from === f.cleanYc)!;
    expect(fromYc.details).toMatchObject({ people: [], affiliations: [f.arloThen] });

    // a second run moves nothing and writes nothing
    const again = await settleSameCompanies(t.db, f.userId);
    expect(again).toMatchObject({ groups: 0, merged: 0, rekeyed: 0, people: [] });
    expect(await audits(f.userId, 'organizations.merge')).toHaveLength(2);

    // undo puts the fold from the site name back
    expect(await undoOrgMerge(t.db, f.userId, fromTry.id)).toBe(3);
    expect(await orgOf(f.juno)).toBe(f.tryclean);
    const [c2] = await t.db.sql<{
      org_id: string;
    }>`select org_id from orbit.chats where id = ${card!.id}::uuid`;
    expect(c2!.org_id).toBe(f.tryclean);
    // an audit row that is not a fold of this student's is no undo
    expect(await undoOrgMerge(t.db, f.userId, '999999')).toBeNull();
  });

  it('new ingests land on the kept row: every spelling, the site name, and a site the row lists', async () => {
    const f = await cleanFounders();
    await settleSameCompanies(t.db, f.userId);
    expect(await upsertOrganization(t.db, f.userId, 'Clean • YC F26')).toBe(f.clean);
    expect(await upsertOrganization(t.db, f.userId, 'Clean (YC W24)')).toBe(f.clean);
    expect(await upsertOrganization(t.db, f.userId, 'tryclean.ai (YC F26) & (JSV S26)')).toBe(f.clean);
    expect(await upsertOrganization(t.db, f.userId, 'clean.so')).toBe(f.clean);
    await t.db
      .sql`update orbit.organizations set domains = ${['cleanhq.com']}::text[] where id = ${f.clean}::uuid`;
    expect(await upsertOrganization(t.db, f.userId, 'cleanhq.com')).toBe(f.clean);
    // a different company stays a different row
    const energy = await upsertOrganization(t.db, f.userId, 'Clean Energy Partners');
    expect(energy).not.toBe(f.clean);
    const google = await upsertOrganization(t.db, f.userId, 'google.com');
    const [g] = await t.db.sql<{ name_norm: string }>`
      select name_norm from orbit.organizations where id = ${google}::uuid`;
    expect(g!.name_norm).toBe('google');
  });

  it('a lone row named with its batch takes the plain key, so the next "Acme" finds it; placeholders are left alone', async () => {
    const { userId } = await signedInUser(t, { firstName: 'Ines' });
    const acme = await org(userId, 'Acme • YC W24', 'acme yc w24');
    const stealth = await org(userId, 'Stealth', 'stealth');
    const stealthYc = await org(userId, 'Stealth • YC S25', 'stealth yc s25');
    const p = await addPerson(t, userId, { name: 'Theo Marchetti', org: 'Stealth • YC S25' });
    await t.db.sql`update orbit.people set org_id = ${stealthYc}::uuid where id = ${p}::uuid`;
    const r = await settleSameCompanies(t.db, userId);
    expect(r).toMatchObject({ groups: 0, merged: 0, rekeyed: 1 });
    expect(await orgOf(p)).toBe(stealthYc);
    const [a] = await t.db.sql<{
      name_norm: string;
    }>`select name_norm from orbit.organizations where id = ${acme}::uuid`;
    expect(a!.name_norm).toBe('acme');
    expect(await audits(userId, 'organizations.rekey')).toHaveLength(1);
    expect(await upsertOrganization(t.db, userId, 'Acme')).toBe(acme);
    expect(await settleSameCompanies(t.db, userId)).toMatchObject({ merged: 0, rekeyed: 0 });
    expect(await audits(userId, 'organizations.rekey')).toHaveLength(1);
    // "Stealth" is what people write when they name no company: its rows are never folded
    const [s] = await t.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.people where org_id = ${stealth}::uuid`;
    expect(s!.n).toBe(0);
  });

  it('the orgs.settle job folds the rows, then queues the pool build and the ties again', async () => {
    const f = await cleanFounders();
    const handlers = defaultHandlers({});
    const ctx = { db: t.db, queue: { ...sqlQueue(t.db), setVt: async () => undefined }, now: () => now };
    await handlers['orgs.settle']!(
      { queue: 'orbit_score', msgId: 7, readCt: 1, kind: 'orgs.settle', userId: f.userId, payload: {} },
      ctx,
    );
    expect(await orgOf(f.juno)).toBe(f.clean);
    const queued = await t.db.sql<{ kind: string }>`
      select message ->> 'kind' as kind from pgmq.q_orbit_score where message ->> 'userId' = ${f.userId}
       order by msg_id`;
    expect(queued.map((q) => q.kind).sort()).toEqual(['connectors.build', 'score.user']);
  });
});
