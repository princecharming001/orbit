import type { Organization, Person, User } from '@orbit/core';
import { addEdge, MEDIUM_TIE, makeGraph } from '@orbit/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { loadDemo } from './demo';
import {
  buildReachGraph,
  isColdDirect,
  isUnambiguous,
  LINKEDIN_ONLY_WEIGHT,
  MAP_MAX_HOPS,
  rankReachTargets,
  reachCompany,
  reachGraphFrom,
  reachPerson,
  reachPersonIn,
  resetReachGraphForTests,
  targetCompanyMatcher,
} from './graph';
import { ingestEmails, type RawEmail } from './ingest';
import { addPersonByHand } from './people';

const NOW = new Date('2026-06-01T12:00:00Z');

const person = (id: string, extra: Partial<Person> = {}): Person => ({
  id,
  userId: 'u',
  displayName: id,
  firstName: id,
  lastName: 'X',
  nameNormalized: id,
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: '',
  updatedAt: '',
  ...extra,
});
const org = (id: string, name: string, nameNormalized: string): Organization =>
  ({ id, name, nameNormalized, domains: [] }) as unknown as Organization;

describe('map "Target companies" filter (GRL-18)', () => {
  const orgs = new Map([['o1', org('o1', 'Stripe', 'stripe')]]);
  it('matches by organization id or by normalised name on both sides', () => {
    const isTarget = targetCompanyMatcher([{ nameRaw: 'Stripe' }], orgs);
    expect(isTarget({ currentOrganizationId: 'o1' })).toBe(true);
    expect(isTarget({ currentOrganizationRaw: 'Stripe, Inc.' })).toBe(true);
    expect(isTarget({ currentOrganizationRaw: 'STRIPE' })).toBe(true);
    expect(isTarget({ currentOrganizationRaw: 'Stripe Partners Fund' })).toBe(false);
    expect(isTarget({ currentOrganizationRaw: 'Figma' })).toBe(false);
    expect(isTarget({})).toBe(false);
  });
  it('matches a target saved with an organization id whatever its spelling', () => {
    const isTarget = targetCompanyMatcher([{ organizationId: 'o1', nameRaw: 'stripe inc' }], orgs);
    expect(isTarget({ currentOrganizationId: 'o1' })).toBe(true);
    expect(isTarget({ currentOrganizationRaw: 'Stripe' })).toBe(true);
    // an id that points to a missing org falls back to the raw name
    expect(isTarget({ currentOrganizationId: 'gone', currentOrganizationRaw: 'Stripe, Inc.' })).toBe(true);
  });
});

describe('reach search ranking (GRL-14)', () => {
  const orgs = [
    org('o1', 'Stripe', 'stripe'),
    org('o2', 'Goldman Sachs', 'goldman sachs'),
    org('o3', 'Google', 'google'),
  ];
  const people = [
    person('a', { displayName: 'Priya Patel', currentOrganizationId: 'o3' }),
    person('b', { displayName: 'Daniel Kim', currentOrganizationId: 'o1' }),
    person('c', { displayName: 'Mei Chen', currentOrganizationId: 'o3' }),
  ];
  it('normalises company names', () => {
    for (const q of ['stripe inc', 'Stripe, Inc.', 'STRIPE']) {
      const c = rankReachTargets(q, people, orgs);
      expect(c[0]).toMatchObject({ kind: 'company', id: 'o1' });
      expect(isUnambiguous(c)).toBe(true);
    }
  });
  it('asks when a prefix matches several companies, bigger presence first', () => {
    const c = rankReachTargets('go', people, orgs);
    expect(c.map((x) => x.label)).toEqual(['Google', 'Goldman Sachs']);
    expect(isUnambiguous(c)).toBe(false);
  });
  it('finds companies people list even without an organization record', () => {
    const extra = [
      person('d', { displayName: 'Ana Ruiz', currentOrganizationRaw: 'Acme Robotics, Inc.' }),
      person('e', { displayName: 'Bo Li', currentOrganizationRaw: 'Acme Robotics' }),
    ];
    const c = rankReachTargets('acme robotics', [...people, ...extra], orgs);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: 'company', sub: '2 people in your network' });
  });
  it('an exact person name wins outright', () => {
    const c = rankReachTargets('daniel kim', people, orgs);
    expect(c[0]).toMatchObject({ kind: 'person', id: 'b' });
    expect(isUnambiguous(c)).toBe(true);
  });
});

describe('student tie on the reach graph (GRL-08)', () => {
  it('a recent LinkedIn-only connection is never weaker than an old one, and the text is truthful', () => {
    const recent = person('r', {
      firstName: 'Ana',
      strength: 0.041,
      interactionCount: 1,
      linkedinConnectedOn: '2026-01-02',
      strengthBreakdown: { raw: 0.06, recency: 0.1, counts: { linkedin_connected: 1 } },
    });
    const old = person('o', { firstName: 'Bo', strength: 0, linkedinConnectedOn: '2019-04-01' });
    const { g } = reachGraphFrom([recent, old], [], NOW);
    const wr = g.adj.get('user')!.get('r')!;
    const wo = g.adj.get('user')!.get('o')!;
    expect(wr.weight).toBeGreaterThanOrEqual(wo.weight);
    expect(wr.weight).toBe(LINKEDIN_ONLY_WEIGHT);
    expect(wr.text).toBe("You're connected with Ana on LinkedIn (since Jan 2026)");
    expect(wr.text).not.toMatch(/interaction/);
  });
});

describe('with the demo network', () => {
  let user: User;
  beforeAll(async () => {
    user = await loadDemo({ reset: true });
  }, 60_000);

  it('no one is a medium or strong tie without ever replying or meeting (GRL-01)', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const twoWay = ['meeting', 'email_in', 'linkedin_in', 'manual_log', 'intro_observed'] as const;
    for (const p of people) {
      const counts = p.strengthBreakdown?.counts ?? {};
      // the medium tier starts at a Warm tie score (40) since plan 16 §3.3
      if (!twoWay.some((k) => (counts[k] ?? 0) > 0)) expect(p.strength).toBeLessThan(MEDIUM_TIE);
    }
  });

  it('mailing-list threads add no touchpoints, small threads add one CC touchpoint per thread (GRL-02)', async () => {
    const domain = 'club.example.edu';
    const members = Array.from(
      { length: 11 },
      (_, i) => `Member${String.fromCharCode(65 + i)} Lastname <m${i}@${domain}>`,
    );
    const big: RawEmail[] = Array.from({ length: 12 }, (_, i) => ({
      externalMessageId: `list-${i}`,
      externalThreadId: 'list-thread',
      from: members[0]!,
      to: [user.email, ...members.slice(1, 6)],
      cc: members.slice(6),
      subject: 'Club meeting this week',
      sentAt: new Date(Date.now() - (i + 1) * 86_400_000).toISOString(),
      bodyText: `Hi all, meeting number ${i} is on Thursday in the usual room.`,
      headers: {},
    }));
    const small: RawEmail[] = Array.from({ length: 6 }, (_, i) => ({
      externalMessageId: `small-${i}`,
      externalThreadId: 'small-thread',
      from: 'Jordan Blake <jordan@smallco.example.com>',
      to: [user.email],
      cc: ['Riley Stone <riley@smallco.example.com>'],
      subject: 'Project notes',
      sentAt: new Date(Date.now() - (i + 1) * 86_400_000).toISOString(),
      bodyText: `Notes for part ${i} of the project.`,
      headers: {},
    }));
    await ingestEmails(user, [...big, ...small], { useLlm: false });
    const all = await db.people.where('userId').equals(user.id).toArray();
    const listPeople = all.filter((p) => p.emails.some((e) => e.endsWith(`@${domain}`)));
    expect(listPeople.length).toBeGreaterThan(8);
    for (const p of listPeople) {
      expect(await db.touchpoints.where('personId').equals(p.id).count()).toBe(0);
      expect(p.strength).toBeLessThan(0.3);
    }
    const riley = all.find((p) => p.emails.includes('riley@smallco.example.com'))!;
    const tps = await db.touchpoints.where('personId').equals(riley.id).toArray();
    expect(tps.filter((t) => t.kind === 'email_cc').length).toBe(1);
  });

  it('company reach: normalised lookup, alumni inside the list, former employees within five years (GRL-14, GRL-15)', async () => {
    const c = await reachCompany(user.id, 'Stripe, Inc.');
    expect(c.org?.name).toBe('Stripe');
    expect(c.direct.length).toBeGreaterThan(0);
    const directIds = new Set(c.direct.map((d) => d.person.id));
    for (const a of c.alumni) expect(directIds.has(a.person.id)).toBe(true);
    for (const f of c.former) {
      expect(directIds.has(f.person.id)).toBe(false);
      if (f.endedAt) expect(Date.now() - new Date(f.endedAt).getTime()).toBeLessThan(5.1 * 365 * 86_400_000);
    }
    for (let i = 1; i < c.direct.length; i++)
      expect(c.direct[i - 1]!.strength).toBeGreaterThanOrEqual(c.direct[i]!.strength);
  });

  it('someone at the company saved from a LinkedIn search is listed as saved to contact, not as someone you know, and routes to them still go through people you know', async () => {
    const added = await addPersonByHand(
      user.id,
      {
        name: 'Dario Testperson',
        company: 'Stripe',
        title: 'Engineer',
        linkedinUrl: 'https://www.linkedin.com/in/dario-testperson',
        source: 'linkedin_search',
      },
      user.school,
    );
    expect(added?.person.sources).toEqual(['linkedin_search']);
    const c = await reachCompany(user.id, 'Stripe');
    expect(c.saved.map((s) => s.person.id)).toContain(added!.person.id);
    expect(c.direct.map((d) => d.person.id)).not.toContain(added!.person.id);
    expect(c.alumni.map((d) => d.person.id)).not.toContain(added!.person.id);
    await db.people.delete(added!.person.id);
  });

  it('a company’s routes through people you know are the routes Reach shows from Orbit’s records, hop for hop', async () => {
    let checked = 0;
    for (const name of ['Stripe', 'Google', 'Figma', 'Linear', 'Vercel']) {
      const c = await reachCompany(user.id, name);
      // the three strongest, and every one of them behind "Show all", strongest first
      expect(c.twoHop).toEqual(c.twoHopAll.slice(0, 3));
      const scores = c.twoHopAll.map((t) => t.path.score);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
      for (const t of c.twoHopAll) {
        // Reach for one person also asks LinkedIn for their mutuals, which a company's list does not do per person
        const first = (await reachPerson(user.id, t.target.id, 3, { external: false }))[0]!;
        expect(t.path.hops.map((h) => h.toId)).toEqual(first.hops.map((h) => h.toId));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('a company opened on the Map shares the graph the Map already built, and finds the same people (MP-18)', async () => {
    resetReachGraphForTests();
    await buildReachGraph(user.id);
    // the edges: the people themselves come from memory either way
    const read = vi.spyOn(db.edges, 'where');
    try {
      const shared = await reachCompany(user.id, 'Stripe');
      // no second read of the network: the graph came from the one the Map built
      expect(read).not.toHaveBeenCalled();
      // a time of the caller's own still builds for that time
      await reachCompany(user.id, 'Stripe', new Date());
      expect(read).toHaveBeenCalled();
      const own = await reachCompany(user.id, 'Stripe', new Date());
      const ids = (c: typeof shared) => ({
        direct: c.direct.map((d) => d.person.id),
        saved: c.saved.map((d) => d.person.id),
        twoHop: c.twoHopAll.map((t) => [t.target.id, t.path.score]),
      });
      expect(ids(shared)).toEqual(ids(own));
    } finally {
      read.mockRestore();
    }
  });

  it('builds the reach graph once, shares it, and builds again after a write', async () => {
    const shape = (r: Awaited<ReturnType<typeof buildReachGraph>>) => ({
      adj: [...r.g.adj].map(([k, m]) => [k, [...m]]),
      people: [...r.people.keys()],
      edges: r.edges.map((e) => e.id),
    });
    resetReachGraphForTests();
    const a = buildReachGraph(user.id, NOW);
    const b = buildReachGraph(user.id, NOW);
    expect(b).toBe(a);
    const cached = await a;
    expect(await buildReachGraph(user.id, NOW)).toBe(cached);
    // the same as a graph built from scratch
    resetReachGraphForTests();
    const fresh = await buildReachGraph(user.id, NOW);
    expect(fresh).not.toBe(cached);
    expect(shape(fresh)).toEqual(shape(cached));
    // a write to a table it reads builds it again, the same as from scratch
    const p = [...fresh.people.values()].find((x) => x.isHuman && !x.hiddenAt && x.strength > 0.2)!;
    await db.people.update(p.id, { strength: 0.01 });
    const after = await buildReachGraph(user.id, NOW);
    expect(after).not.toBe(fresh);
    expect(after.people.get(p.id)!.strength).toBe(0.01);
    resetReachGraphForTests();
    const rebuilt = await buildReachGraph(user.id, NOW);
    expect(shape(rebuilt)).toEqual(shape(after));
    // a write to a table it does not read keeps it
    await db.kv.put({ key: 'graph-test', value: 1 });
    expect(await buildReachGraph(user.id, NOW)).toBe(rebuilt);
    await db.people.update(p.id, { strength: p.strength });
  });

  it('every multi-hop route explains each hop with both names (GRL-11)', async () => {
    const { people } = await buildReachGraph(user.id);
    const weak = [...people.values()].filter((p) => p.strength < 0.05).slice(0, 40);
    let checked = 0;
    for (const t of weak) {
      const paths = await reachPerson(user.id, t.id);
      for (const p of paths) {
        for (const h of p.hops) {
          expect(h.text).not.toMatch(/[–—!_]/);
          if (h.fromId === 'user') continue;
          const a = people.get(h.fromId)!;
          const b = people.get(h.toId)!;
          expect(h.text).toContain(a.firstName);
          expect(h.text).toContain(b.firstName);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('reach to someone already on the map', () => {
  // the student knows Ines and Rhea well; Ines worked with Felix; Rhea worked with Yuki, who worked with Felix
  const graph = (felix: number) => {
    const g = makeGraph();
    addEdge(g, 'user', 'ines', 0.7, 'strength', 'You and Ines talk often', true);
    addEdge(g, 'user', 'rhea', 0.6, 'strength', 'You and Rhea talk often', true);
    addEdge(g, 'user', 'felix', felix, 'strength', "You're connected with Felix on LinkedIn", true);
    for (const [a, b] of [
      ['ines', 'felix'],
      ['rhea', 'yuki'],
      ['yuki', 'felix'],
    ] as const) {
      addEdge(g, a, b, 0.95, 'co_tenure', `${a} and ${b} worked together`, true);
      addEdge(g, b, a, 0.95, 'co_tenure', `${b} and ${a} worked together`, true);
    }
    return g;
  };

  it('offers a cold tie as the last route, after the warmer routes, so the panel can say why', () => {
    const paths = reachPersonIn(graph(0.12), 'felix');
    expect(paths.length).toBeGreaterThan(1);
    expect(paths[0]!.hops.length).toBeGreaterThan(1);
    const last = paths.at(-1)!;
    expect(last.hops.map((h) => h.toId)).toEqual(['felix']);
    expect(isColdDirect(last)).toBe(true);
    expect(paths.filter((p) => p.hops.length === 1)).toHaveLength(1);
  });

  it('on the Map, never goes through two people: Rhea only knows someone who knows Felix', () => {
    const g = graph(0.12);
    expect(
      reachPersonIn(g, 'felix', 10, [], { maxHops: MAP_MAX_HOPS }).map((p) => p.hops[0]!.toId),
    ).not.toContain('rhea');
    expect(
      reachPersonIn(g, 'felix', 10, [], { maxHops: MAP_MAX_HOPS }).every(
        (p) => p.hops.length <= MAP_MAX_HOPS,
      ),
    ).toBe(true);
    // elsewhere that longer route is still offered
    expect(reachPersonIn(g, 'felix', 10).some((p) => p.hops.length > MAP_MAX_HOPS)).toBe(true);
    // Yuki is one person away, so Rhea is asked about them
    expect(reachPersonIn(g, 'yuki').map((p) => p.hops.map((h) => h.toId))).toContainEqual(['rhea', 'yuki']);
  });

  it('writes straight to someone the student knows well, before any route through others', () => {
    const paths = reachPersonIn(graph(0.45), 'felix');
    expect(paths[0]!.hops.map((h) => h.toId)).toEqual(['felix']);
    expect(isColdDirect(paths[0]!)).toBe(false);
  });

  it('offers no direct route to someone the student has no tie to', () => {
    const g = graph(0.12);
    g.adj.get('user')!.delete('felix');
    const paths = reachPersonIn(g, 'felix');
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p.hops.length > 1)).toBe(true);
  });
});
