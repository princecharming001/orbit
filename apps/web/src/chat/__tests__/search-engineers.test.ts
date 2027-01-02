/**
 * CA-17: "engineers at figma" are the people who build. An Engineering Manager or an Analytics Engineer is another job,
 * listed only when the student asks for it, and a Product Designer is not a product manager (core: search-neighbours).
 */
import {
  buildFactsIndex,
  buildPersonDoc,
  lintSpec,
  type QuerySpec,
  runSpec,
  type SearchContext,
} from '@orbit/core/search';
import { describe, expect, it } from 'vitest';
import { searchNetwork, withoutEngineeringNeighbours } from '../tools/search';

const engineers = (ask: string, role: Record<string, unknown> = { families: ['engineering'] }): QuerySpec =>
  ({
    ask,
    positions: [{ role, company: { names: ['Figma'] }, when: 'current' }],
  }) as QuerySpec;

const except = (spec: QuerySpec) => spec.positions?.[0]?.role?.exceptTitles;

const CTX: SearchContext = {
  facts: buildFactsIndex([]),
  rel: () => undefined,
  channels: {
    email: { connected: false },
    meeting: { connected: false },
    text: { connected: false },
    linkedin: { connected: true },
  },
  mySchools: [],
  now: Date.UTC(2026, 11, 1),
  noJudge: true,
};

const LEADS = [
  'vice president',
  'head of',
  'chief engineer',
  'chief engineering',
  'chief software',
  'chief architect',
];

describe('a plain ask for engineers', () => {
  it('whoever runs engineering is not one of them, and a founding engineer who is the CTO is', () => {
    const fits = (title: string, ask = 'software engineers', families = ['software engineers']) => {
      const spec = lintSpec(
        withoutEngineeringNeighbours({ ask, positions: [{ role: { families } }] } as unknown as QuerySpec),
      ).spec;
      const doc = buildPersonDoc({ id: 'p', displayName: 'Ines Calder', tags: [], currentTitle: title }, [], {
        isSchool: () => undefined,
      });
      const r = runSpec(spec, [doc], CTX);
      return r.counts.strong + r.counts.likely === 1;
    };
    for (const t of [
      'VP of Engineering',
      'SVP, Engineering',
      'Vice President of Engineering',
      'Head of Engineering',
      'Chief Engineer',
      'Engineering Manager',
    ])
      expect([t, fits(t)]).toEqual([t, false]);
    for (const t of ['VP, Engineering', 'Sales Engineer', 'Solutions Engineer'])
      expect([t, fits(t)]).toEqual([t, false]);
    for (const t of [
      'Software Engineer',
      'Founding Engineer & CTO',
      // the team after the job is not another job
      'Software Engineer, Analytics',
      'Software Engineer, Sales Platform',
      'Engineer, Head of Platform',
    ])
      expect([t, fits(t)]).toEqual([t, true]);
    expect(fits('VP of Engineering', 'VPs of engineering', ['VPs of engineering'])).toBe(true);
    expect(fits('Head of Engineering', 'heads of engineering', ['heads of engineering'])).toBe(true);
    expect(fits('Engineering Manager', 'engineering managers', ['engineering managers'])).toBe(true);
  });

  it('rules out managers, directors, analytics, sales and solutions titles', () => {
    expect(except(withoutEngineeringNeighbours(engineers('engineers at figma')))).toEqual([
      'manager',
      'director',
      'analytics',
      'sales',
      'solutions',
      ...LEADS,
    ]);
  });

  it('keeps a kind the student named', () => {
    expect(except(withoutEngineeringNeighbours(engineers('engineering managers at figma')))).toEqual([
      'director',
      'analytics',
      'sales',
      'solutions',
      ...LEADS,
    ]);
    expect(except(withoutEngineeringNeighbours(engineers('analytics engineers at figma')))).not.toContain(
      'analytics',
    );
  });

  it('leaves a narrower ask alone: a level, a title, another kind of work, a negated position', () => {
    const level = engineers('senior engineers at figma', {
      families: ['engineering'],
      seniority: ['senior'],
    });
    expect(withoutEngineeringNeighbours(level)).toEqual(level);
    const title = engineers('staff engineers at figma', {
      families: ['engineering'],
      titles: ['staff engineer'],
    });
    expect(withoutEngineeringNeighbours(title)).toEqual(title);
    const both = engineers('product engineers', { families: ['engineering', 'product'] });
    expect(withoutEngineeringNeighbours(both)).toEqual(both);
    const other = engineers('designers at figma', { families: ['design'] });
    expect(withoutEngineeringNeighbours(other)).toEqual(other);
  });

  it('is applied once: a spec that already says what to leave out is not changed', () => {
    const said = engineers('engineers', { families: ['engineering'], exceptTitles: ['intern'] });
    expect(withoutEngineeringNeighbours(said)).toEqual(said);
  });
});

it('the tool says how to send a list of jobs, in as few words as it can', () => {
  const { roles } = (searchNetwork.input as unknown as { shape: Record<string, { description?: string }> })
    .shape;
  expect(roles?.description).toBe('Jobs or fields as said, one each ("founders and engineers" = 2). OR.');
});
