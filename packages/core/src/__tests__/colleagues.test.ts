import { describe, expect, it } from 'vitest';
import { closeReason } from '../graph/closeTo';
import { describePairHop, inferEdges } from '../graph/edges';
import { type RoutePerson, rankWarmPaths } from '../graph/route';
import { combineTies, inferTies, isRoutable, tiesToEdges } from '../graph/ties';
import { foundingPair, isFounderTitle } from '../graph/titles';
import type { Affiliation, Organization, Person } from '../types';

/**
 * One startup written three ways by its own founders (the owner's report, with invented names): the colleague tie
 * between its two founders must form, be strong enough to route, and read plainly.
 */
const NOW = new Date('2026-12-04T12:00:00Z');

const person = (id: string, name: string, extra: Partial<Person> = {}): Person => {
  const [first, ...rest] = name.split(' ');
  return {
    id,
    userId: 'u',
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.3,
    interactionCount: 0,
    sources: ['linkedin_csv'],
    isHuman: true,
    tags: [],
    createdAt: '',
    updatedAt: '',
    ...extra,
  };
};

const org = (id: string, name: string, extra: Partial<Organization> = {}): Organization => ({
  id,
  name,
  nameNormalized: name.toLowerCase(),
  domains: [],
  ...extra,
});

const job = (
  id: string,
  personId: string,
  orgRef: Organization | undefined,
  raw: string,
  extra: Partial<Affiliation> = {},
): Affiliation => ({
  id,
  userId: 'u',
  personId,
  kind: 'employment',
  organizationId: orgRef?.id,
  nameRaw: raw,
  isCurrent: true,
  source: 'linkedin_profile',
  ...extra,
});

// three organisation rows for one company, with the keys the old normalisation stored
const clean = org('o-clean', 'Clean', { nameNormalized: 'clean' });
const cleanYc = org('o-clean-yc', 'Clean • YC F26', { nameNormalized: 'clean yc f26' });
const tryclean = org('o-tryclean', 'tryclean.ai (YC F26) & (JSV S26)', { nameNormalized: 'tryclean ai' });
const orgs = new Map([clean, cleanYc, tryclean].map((o) => [o.id, o]));

const arlo = person('p-arlo', 'Arlo Pemberton', {
  currentTitle: 'Co-founder & CEO',
  currentOrganizationId: clean.id,
  currentOrganizationRaw: 'Clean',
  strength: 0.82,
});
const juno = person('p-juno', 'Juno Castellane', {
  currentTitle: 'Co-Founder',
  currentOrganizationId: tryclean.id,
  currentOrganizationRaw: 'tryclean.ai (YC F26)',
  strength: 0.11,
});
const jobs: Affiliation[] = [
  job('a1', arlo.id, clean, 'Clean', { title: 'Co-founder & CEO' }),
  job('a2', arlo.id, cleanYc, 'Clean • YC F26', { title: 'Co-founder', isCurrent: false }),
  job('a3', juno.id, tryclean, 'tryclean.ai (YC F26)', { title: 'Co-Founder' }),
];

const ties = (people: Person[], affiliations: Affiliation[], organizations = orgs) =>
  inferTies({ userId: 'u', people, affiliations, organizations, threads: [], events: [], now: NOW });

describe('founders of one company written three ways', () => {
  it('form one strong, routable colleague tie, named after the plainest name', () => {
    const t = ties([arlo, juno], jobs);
    const pair = t.filter((x) => [x.aId, x.bId].sort().join() === [arlo.id, juno.id].sort().join());
    // one relation for the pair: the company is never named twice
    expect(pair.map((x) => x.kind)).toEqual(['same_current_company']);
    expect(pair[0]!.evidence).toMatchObject({
      orgName: 'Clean',
      cofounders: true,
      text: 'Co-founders at Clean',
    });
    expect(pair[0]!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(pair[0]!.weight).toBeGreaterThanOrEqual(0.85);
    const combined = combineTies(t, NOW).get([arlo.id, juno.id].sort().join('|'))!;
    expect(isRoutable(combined)).toBe(true);
  });

  it('routes the student to the target through the strong founder first, saying why plainly', () => {
    const pairs = combineTies(ties([arlo, juno], jobs), NOW);
    const rp = (p: Person, score: number): RoutePerson => ({ id: p.id, name: p.firstName, score });
    const r = rankWarmPaths({
      targetId: juno.id,
      target: { name: 'Juno', title: 'Co-Founder' },
      people: new Map([
        [arlo.id, rp(arlo, 82)],
        [juno.id, rp(juno, 11)],
      ]),
      pairs,
      connectors: new Set([arlo.id]),
      now: NOW,
    });
    expect(r.paths[0]!.firstHopId).toBe(arlo.id);
    expect(r.paths[0]!.reasonText).toMatch(/^Arlo \(\w+ · 82\) co-founded Clean with Juno\./);
    expect(r.paths[0]!.reasonText.match(/Clean/g)).toHaveLength(1);
    expect(r.paths[0]!.reasonText).not.toMatch(/tryclean|YC|—|!/);
  });

  it('reads the same in the hop sentence and the close-to reason', () => {
    const edges = inferEdges({
      userId: 'u',
      people: [arlo, juno],
      affiliations: jobs,
      organizations: orgs,
      threads: [],
      events: [],
      now: NOW,
    });
    expect(describePairHop(arlo, juno, edges)).toBe('Arlo and Juno co-founded Clean');
    const tie = ties([arlo, juno], jobs)[0]!;
    expect(closeReason(arlo.id, tie, 'Juno')).toBe('Co-founded Clean with Juno');
    expect(tiesToEdges([tie], NOW)[0]!.evidence).toMatchObject({ cofounders: true });
  });

  it('a founder beside the CEO runs the company with them', () => {
    const ceo = person('p-ceo', 'Mira Okonkwo', { currentTitle: 'CEO', currentOrganizationRaw: 'Clean' });
    const t = ties([arlo, ceo], [job('a1', arlo.id, clean, 'Clean', { title: 'Co-founder' })]);
    expect(t[0]!.evidence).toMatchObject({ leaders: true, text: 'Run Clean together' });
    expect(t[0]!.confidence).toBe(0.8);
    expect(closeReason(arlo.id, t[0], 'Mira')).toBe('Runs Clean with Mira');
  });

  it('a company only in the headline still makes them colleagues', () => {
    const quiet = person('p-quiet', 'Sol Varga', {
      headline: 'Co-founder at Clean | Building cleaner kitchens',
    });
    const t = ties([arlo, quiet], [job('a1', arlo.id, clean, 'Clean', { title: 'Co-founder & CEO' })]);
    expect(t.map((x) => x.kind)).toEqual(['same_current_company']);
    expect(t[0]!.evidence).toMatchObject({ cofounders: true, orgName: 'Clean' });
    // a past role in the headline is not where they are now
    const former = person('p-former', 'Ines Halloway', { headline: 'Former Co-founder at Clean' });
    expect(ties([arlo, former], [job('a1', arlo.id, clean, 'Clean', { title: 'Co-founder' })])).toEqual([]);
  });

  it('a person row naming one company and a stale job row naming another counts the person row', () => {
    const moved = person('p-moved', 'Pia Lindqvist', {
      currentTitle: 'Co-founder',
      currentOrganizationRaw: 'clean.so',
    });
    const t = ties(
      [arlo, moved],
      [
        job('a1', arlo.id, clean, 'Clean', { title: 'Co-founder & CEO' }),
        job('m1', moved.id, undefined, 'Old Bank Corp', { title: 'Analyst' }),
      ],
    );
    expect(t.find((x) => x.kind === 'same_current_company')?.evidence).toMatchObject({ orgName: 'Clean' });
  });

  it('keeps two different companies with similar names apart', () => {
    const other = person('p-other', 'Rhea Calder', {
      currentTitle: 'Co-founder',
      currentOrganizationRaw: 'Clean Energy Partners',
    });
    expect(ties([arlo, other], [job('a1', arlo.id, clean, 'Clean', { title: 'Co-founder' })])).toEqual([]);
    const spark = person('p-spark', 'Theo Marsh', {
      currentTitle: 'Founder',
      currentOrganizationRaw: 'CleanSpark',
    });
    expect(ties([arlo, spark], [job('a1', arlo.id, clean, 'Clean', { title: 'Co-founder' })])).toEqual([]);
  });

  it('a try-prefixed site joins no one when the student has no company of the rest of its name', () => {
    const a = person('p-a', 'Lena Brook', {
      currentTitle: 'Co-founder',
      currentOrganizationRaw: 'tryclean.ai',
    });
    const b = person('p-b', 'Omar Vale', { currentTitle: 'Co-founder', currentOrganizationRaw: 'Cleanly' });
    expect(ties([a, b], [], new Map())).toEqual([]);
  });

  it('placeholders never join founders', () => {
    const a = person('p-a', 'Lena Brook', {
      currentTitle: 'Founder',
      currentOrganizationRaw: 'Stealth • YC F26',
    });
    const b = person('p-b', 'Omar Vale', {
      currentTitle: 'Co-founder',
      currentOrganizationRaw: 'Stealth Startup',
    });
    expect(ties([a, b], [], new Map())).toEqual([]);
  });
});

describe('colleagues by company size', () => {
  const at = (id: string, name: string, company: string, title?: string) =>
    person(id, name, { currentOrganizationRaw: company, currentTitle: title });

  it('two people at a big employer stay a weak, unroutable tie, founder titles or not', () => {
    const t = ties(
      [at('g1', 'Ada Ruiz', 'Google', 'Software Engineer'), at('g2', 'Bo Lund', 'Google', 'Analyst')],
      [],
    );
    expect(t[0]!.confidence).toBeLessThan(0.2);
    expect(isRoutable(combineTies(t, NOW).values().next().value!)).toBe(false);
    const f = ties(
      [at('g1', 'Ada Ruiz', 'Google', 'Founder'), at('g2', 'Bo Lund', 'Google', 'Co-founder')],
      [],
    );
    expect(f[0]!.evidence.cofounders).toBeUndefined();
    expect(isRoutable(combineTies(f, NOW).values().next().value!)).toBe(false);
  });

  it('a tiny company of unknown size counts more than a big one, and still does not route alone', () => {
    const tiny = ties([at('t1', 'Ada Ruiz', 'Plume Robotics'), at('t2', 'Bo Lund', 'Plume Robotics')], []);
    expect(tiny[0]!.evidence.tiny).toBe(true);
    expect(tiny[0]!.confidence).toBe(0.45);
    const big = ties([at('g1', 'Ada Ruiz', 'Google'), at('g2', 'Bo Lund', 'Google')], []);
    expect(tiny[0]!.weight * tiny[0]!.confidence).toBeGreaterThan(big[0]!.weight * big[0]!.confidence);
    expect(isRoutable(combineTies(tiny, NOW).values().next().value!)).toBe(false);
  });

  it('a company with more of the student’s people, or an institution, is not tiny', () => {
    const many = ['a', 'b', 'c', 'd'].map((x, i) => at(`m${i}`, `${x.toUpperCase()}x Yo`, 'Plume Robotics'));
    expect(ties(many, [])[0]!.evidence.tiny).toBeUndefined();
    const uni = ties(
      [at('u1', 'Ada Ruiz', 'University of Somewhere'), at('u2', 'Bo Lund', 'University of Somewhere')],
      [],
    );
    expect(uni[0]!.evidence.tiny).toBeUndefined();
  });

  it('founders at a small known company keep the founder tie', () => {
    const small = new Map([['o-s', org('o-s', 'Plume', { sizeBucket: '11-50' })]]);
    const a = person('s1', 'Ada Ruiz', {
      currentOrganizationId: 'o-s',
      currentOrganizationRaw: 'Plume',
      currentTitle: 'Founder',
    });
    const b = person('s2', 'Bo Lund', {
      currentOrganizationId: 'o-s',
      currentOrganizationRaw: 'Plume',
      currentTitle: 'CTO',
    });
    expect(ties([a, b], [], small)[0]).toMatchObject({ confidence: 0.8, evidence: { leaders: true } });
  });
});

describe('founder titles', () => {
  it('reads founders and the ones who run a company, not founding engineers', () => {
    expect(isFounderTitle('Co-founder & CEO')).toBe(true);
    expect(isFounderTitle('Cofounder')).toBe(true);
    expect(isFounderTitle('Co Founder')).toBe(true);
    expect(isFounderTitle('Founder')).toBe(true);
    expect(isFounderTitle('Founding Engineer')).toBe(false);
    expect(isFounderTitle('Founder in Residence')).toBe(false);
    expect(isFounderTitle('Former Founder')).toBe(false);
    expect(foundingPair('Co-founder & CEO', 'Co-Founder')).toBe('cofounders');
    expect(foundingPair('Founder', 'CTO')).toBe('leaders');
    expect(foundingPair('Chief Technology Officer', 'Co-founder')).toBe('leaders');
    expect(foundingPair('Software Engineer', 'Co-founder')).toBeUndefined();
    expect(foundingPair('CEO', 'CTO')).toBeUndefined();
  });
});
