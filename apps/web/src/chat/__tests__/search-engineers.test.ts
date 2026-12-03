/**
 * CA-17: "engineers at figma" are the people who build. An Engineering Manager or an Analytics Engineer is another job,
 * listed only when the student asks for it, and a Product Designer is not a product manager (core: search-neighbours).
 */
import type { QuerySpec } from '@orbit/core/search';
import { describe, expect, it } from 'vitest';
import { withoutEngineeringNeighbours } from '../tools/search';

const engineers = (ask: string, role: Record<string, unknown> = { families: ['engineering'] }): QuerySpec =>
  ({
    ask,
    positions: [{ role, company: { names: ['Figma'] }, when: 'current' }],
  }) as QuerySpec;

const except = (spec: QuerySpec) => spec.positions?.[0]?.role?.exceptTitles;

describe('a plain ask for engineers', () => {
  it('rules out managers, directors, analytics, sales and solutions titles', () => {
    expect(except(withoutEngineeringNeighbours(engineers('engineers at figma')))).toEqual([
      'manager',
      'director',
      'analytics',
      'sales',
      'solutions',
    ]);
  });

  it('keeps a kind the student named', () => {
    expect(except(withoutEngineeringNeighbours(engineers('engineering managers at figma')))).toEqual([
      'director',
      'analytics',
      'sales',
      'solutions',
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
