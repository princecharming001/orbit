/**
 * One company under three spellings, in this browser (local mode, and the copy an account pulls): the student's
 * 82-strength contact co-founded Clean ("Clean", once "Clean • YC F26"); the person asked about is the other
 * co-founder, at "tryclean.ai (YC F26) & (JSV S26)". The Map's reach panel, its wedges, its company panel and the
 * chat's routes card must all see one company, and route through the contact first. Invented names throughout.
 */
import { type Affiliation, type Organization, orbitLayout, type Person, type User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Packed } from '../chat/tools/_shared';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from './account';
import {
  rankReachTargets,
  reachCompany,
  reachPerson,
  recomputeEdges,
  resetReachGraphForTests,
  userTieWeight,
} from './graph';
import { upsertOrganization } from './people';

const NOW = new Date('2026-12-04T15:00:00Z');
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let user: User;
beforeEach(async () => {
  await wipeDatabase();
  resetReachGraphForTests();
  user = await createLocalUser({ fullName: 'Noor Haddad', firstName: 'Noor', lastName: 'Haddad' });
  await seed();
});

const ORGS: Organization[] = [
  { id: 'o-clean', name: 'Clean', nameNormalized: 'clean', domains: [] },
  { id: 'o-clean-yc', name: 'Clean • YC F26', nameNormalized: 'clean yc f26', domains: [] },
  { id: 'o-try', name: 'tryclean.ai (YC F26)', nameNormalized: 'tryclean ai', domains: [] },
  { id: 'o-north', name: 'Northwind', nameNormalized: 'northwind', domains: [] },
];

const person = (id: string, name: string, extra: Partial<Person>): Person => ({
  id,
  userId: user.id,
  displayName: name,
  firstName: name.split(' ')[0]!,
  lastName: name.split(' ')[1]!,
  nameNormalized: name.toLowerCase(),
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['linkedin_csv'],
  isHuman: true,
  tags: [],
  createdAt: ago(400),
  updatedAt: ago(1),
  ...extra,
});

const job = (
  id: string,
  personId: string,
  orgId: string,
  nameRaw: string,
  current: boolean,
): Affiliation => ({
  id,
  userId: user.id,
  personId,
  kind: 'employment',
  organizationId: orgId,
  nameRaw,
  isCurrent: current,
  source: 'linkedin_csv',
});

async function seed() {
  await db.organizations.bulkAdd(ORGS);
  await db.people.bulkAdd([
    person('arlo', 'Arlo Pemberton', {
      currentOrganizationId: 'o-clean',
      currentOrganizationRaw: 'Clean',
      currentTitle: 'Co-founder & CEO',
      strength: 0.82,
      connectorReason: 'email',
      connectorStrength: 0.82,
    }),
    person('juno', 'Juno Castellane', {
      currentOrganizationId: 'o-try',
      currentOrganizationRaw: 'tryclean.ai (YC F26) & (JSV S26)',
      currentTitle: 'Co-Founder',
      strength: 0.11,
      school: 'Northfield University',
    }),
    // someone else the student knows, who only went to Juno's school: a weaker way in
    person('bea', 'Bea Holloway', {
      currentOrganizationId: 'o-north',
      currentOrganizationRaw: 'Northwind',
      currentTitle: 'Analyst',
      strength: 0.45,
      connectorReason: 'email',
      connectorStrength: 0.45,
      school: 'Northfield University',
    }),
  ]);
  await db.affiliations.bulkAdd([
    job('a1', 'arlo', 'o-clean', 'Clean', true),
    job('a2', 'arlo', 'o-clean-yc', 'Clean • YC F26', false),
    job('a3', 'juno', 'o-try', 'tryclean.ai (YC F26) & (JSV S26)', true),
    job('a4', 'bea', 'o-north', 'Northwind', true),
  ]);
  await recomputeEdges(user.id);
}

describe('the co-founders of Clean, in the browser', () => {
  it('one tie for the one company: co-founders, named Clean', async () => {
    const edges = await db.edges.where('userId').equals(user.id).toArray();
    const pair = edges.filter(
      (e) => [e.personAId, e.personBId].sort().join() === 'arlo,juno' && /company|tenure/.test(e.type),
    );
    expect(pair.map((e) => e.type)).toEqual(['same_current_company']);
    expect(pair[0]!.evidence).toMatchObject({ orgName: 'Clean', cofounders: true });
  });

  it("the Map's reach panel lists Arlo first, at 82, as Juno's co-founder", async () => {
    const paths = await reachPerson(user.id, 'juno', 3, { external: false });
    const first = paths[0]!;
    expect(first.hops.map((h) => h.toId)).toEqual(['arlo', 'juno']);
    // the number the route card shows for the first person is the student's tie to them
    expect(Math.round(userTieWeight((await db.people.get('arlo'))!) * 100)).toBe(82);
    expect(first.hops[1]!.text).toBe('Arlo co-founded Clean with Juno');
    // the weaker way in, through a school, comes after
    expect(paths.findIndex((p) => p.hops[0]!.toId === 'bea')).not.toBe(0);
  });

  it("the chat's routes card says the same", async () => {
    const { execute } = await import('../chat/registry');
    const { makeCtx } = await import('../chat/__tests__/helpers');
    const env = await execute('find_routes', { personId: 'juno' }, makeCtx(user));
    const ui = (env.data as Packed<{ routes: { firstHopId?: string }[] }>).ui;
    expect(ui.routes[0]!.firstHopId).toBe('arlo');
    const words = JSON.stringify(ui.routes[0]);
    expect(words).toContain('Arlo co-founded Clean with Juno');
    expect(words).not.toMatch(/tryclean|YC F26|—|!/);
    expect(env.summary).toMatch(/route/);
  });

  it('the Map draws one wedge for Clean, and its company panel lists both founders', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const layout = orbitLayout(people, new Map(ORGS.map((o) => [o.id, o])));
    const clean = layout.groups.filter((g) => /clean/i.test(g.label));
    expect(clean.map((g) => [g.label, g.count])).toEqual([['Clean', 2]]);
    const reach = await reachCompany(user.id, 'Clean');
    expect([...reach.direct, ...reach.saved].map((d) => d.person.id).sort()).toEqual(['arlo', 'juno']);
  });

  it('the Reach box offers Clean once, with both founders counted', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const cands = rankReachTargets('clean', people, ORGS).filter((c) => c.kind === 'company');
    expect(cands.map((c) => [c.label, c.sub])).toEqual([['Clean', '2 people in your network']]);
  });

  it("a new spelling of Clean files onto the student's Clean", async () => {
    expect((await upsertOrganization('Clean • YC F26'))?.id).toBe('o-clean');
    expect((await upsertOrganization('tryclean.ai'))?.id).toBe('o-try');
    // a different company is its own
    expect((await upsertOrganization('Clean Energy Partners'))?.id).not.toMatch(/^o-/);
  });
});
