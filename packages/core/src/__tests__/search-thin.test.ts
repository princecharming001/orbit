import { describe, expect, it } from 'vitest';
import { lintSpec } from '../search/lint';
import { type RelaxOptions, relaxSteps, shouldRelax, THIN } from '../search/relax';
import type { RunResult } from '../search/run';
import type { QuerySpec } from '../search/spec';

/** Widening a thin answer: the place is the last thing let go, and never the only thing. */

const FURTHER = { goFurther: true };
const labels = (spec: Omit<QuerySpec, 'ask'>, opts: RelaxOptions | undefined = FURTHER) =>
  relaxSteps({ ask: 't', ...spec }, opts).map((s) => s.label);
const anyCity = (spec: Omit<QuerySpec, 'ask'>) =>
  relaxSteps({ ask: 't', ...spec }, FURTHER).find((s) => s.label === 'any city')?.spec;
const engineer = { role: { families: ['engineering' as const] } };

describe('any city', () => {
  it('a thin answer is fewer than five people', () => {
    expect(THIN).toBe(5);
  });

  it('comes last, after every other widening', () => {
    expect(
      labels({
        positions: [
          {
            role: { titles: ['platform engineer'], families: ['engineering'], seniority: ['senior'] },
            company: { names: ['Pellworth'] },
          },
        ],
        schools: [{ names: ['Stanford'], gradFrom: 2027, gradTo: 2027 }],
        places: [{ names: ['Denver'] }],
        relationship: { talkedWithinDays: 30 },
      }),
    ).toEqual([
      'class year ±1',
      'time window ×3',
      'one level up or down',
      'past jobs too',
      'any title in the same field',
      'any city',
    ]);
  });

  it('drops the place, keeps everything else, and leaves the ask it was given alone', () => {
    const spec: QuerySpec = {
      ask: 'engineers in Denver',
      positions: [engineer],
      places: [{ names: ['Denver'] }],
    };
    const before = structuredClone(spec);
    expect(anyCity(spec)).toEqual({ ask: 'engineers in Denver', positions: [engineer] });
    expect(spec).toEqual(before);
  });

  it('holds on to a company or a school too', () => {
    const places = [{ names: ['Denver'] }];
    expect(anyCity({ positions: [{ company: { names: ['Pellworth'] } }], places })).toBeDefined();
    expect(anyCity({ schools: [{ names: ['Stanford'] }], places })).toBeDefined();
  });

  it('a topic that only ranked beside the place filters again once the place is gone', () => {
    const { spec } = lintSpec({
      ask: 'climate people in Denver',
      keywords: { terms: ['climate'] },
      places: [{ names: ['Denver'] }],
    });
    expect(spec.keywords!.need).toBe('nice');
    expect(anyCity(spec)).toMatchObject({ keywords: { terms: ['climate'], need: 'must' } });
    expect(anyCity(spec)!.places).toBeUndefined();
    // beside a job the topic still only ranks
    expect(anyCity({ ...spec, positions: [engineer] })!.keywords!.need).toBe('nice');
  });

  it('is not offered when it would leave everyone in', () => {
    const places = [{ names: ['Denver'] }];
    expect(anyCity({ places })).toBeUndefined();
    expect(anyCity({ places, criteria: [{ text: 'works on climate' }] })).toBeUndefined();
    expect(anyCity({ places, positions: [{ ...engineer, need: 'nice' }] })).toBeUndefined();
    expect(anyCity({ places, schools: [{ names: ['Stanford'], negate: true }] })).toBeUndefined();
    expect(anyCity({ places, keywords: { terms: ['crypto'], negate: true } })).toBeUndefined();
  });

  it('is not offered when no place keeps anyone out, and keeps a "not in"', () => {
    expect(anyCity({ positions: [engineer] })).toBeUndefined();
    expect(anyCity({ positions: [engineer], places: [{ names: ['Denver'], need: 'nice' }] })).toBeUndefined();
    expect(anyCity({ positions: [engineer], places: [{ names: ['Denver'], negate: true }] })).toBeUndefined();
    expect(
      anyCity({
        positions: [engineer],
        places: [{ names: ['Denver'] }, { names: ['Boulder'], negate: true }],
      })!.places,
    ).toEqual([{ names: ['Boulder'], negate: true }]);
  });
});

describe('when an answer is widened', () => {
  const result = (c: Partial<RunResult['counts']>) =>
    ({
      counts: { strong: 0, likely: 0, uncheckedListed: 0, uncheckedSilent: 0, no: 0, total: 9, ...c },
    }) as RunResult;

  it('nobody fits, whoever is listed with a must-have unknown', () => {
    expect(shouldRelax(result({ no: 9 }), FURTHER)).toBe(true);
    expect(shouldRelax(result({ no: 8, uncheckedListed: 1 }), FURTHER)).toBe(true);
  });

  it('never when someone fits, or when nobody was ruled out', () => {
    for (const opts of [undefined, FURTHER]) {
      expect(shouldRelax(result({ no: 8, strong: 1 }), opts)).toBe(false);
      expect(shouldRelax(result({ no: 8, likely: 1 }), opts)).toBe(false);
      expect(shouldRelax(result({ uncheckedListed: 9 }), opts)).toBe(false);
    }
  });
});

describe('a caller that does not ask for it gets what it always had', () => {
  it('no city let go of, no field read from a title, and nobody listed as possible is passed over', () => {
    const inDenver = lintSpec({
      ask: 't',
      positions: [{ role: { families: ['data scientists' as never] } }],
      places: [{ names: ['Denver'] }],
    }).spec;
    expect(labels(inDenver, {})).toEqual([]);
    expect(relaxSteps(inDenver)).toEqual([]);
    const counts = { strong: 0, likely: 0, uncheckedListed: 1, uncheckedSilent: 0, no: 8, total: 9 };
    expect(shouldRelax({ counts } as RunResult)).toBe(false);
    expect(shouldRelax({ counts: { ...counts, uncheckedListed: 0 } } as RunResult)).toBe(true);
  });
});

describe('the same field, for a list of jobs', () => {
  const field = (titles: string[], more: object = {}, opts: RelaxOptions = FURTHER) =>
    relaxSteps({ ask: 't', positions: [{ role: { titles, ...more } }] }, opts).find(
      (s) => s.label === 'any title in the same field',
    )?.spec.positions?.[0]?.role;

  it('is skipped when a job in it has no field Orbit knows', () => {
    expect(field(['chief of staff', 'analyst'])).toBeUndefined();
    expect(field(['data scientist', 'zookeeper'])).toBeUndefined();
    expect(field(['zookeeper'], { families: ['engineering'], broad: true })).toBeUndefined();
  });

  it('a rank is no field: a chief of staff never widens to every executive', () => {
    expect(field(['chief of staff'])).toEqual({ families: ['operations'] });
    expect(field(['VP of engineering'])).toEqual({ families: ['engineering'] });
  });

  it('otherwise it is the fields of all of them', () => {
    expect(field(['data scientist', 'lawyer'])).toEqual({ families: ['data_ml', 'legal'] });
    expect(field(['data scientist'], { families: ['engineering'], broad: true })).toEqual({
      families: ['engineering', 'data_ml'],
      broad: true,
    });
    // beside a title, a kind of work says where it belongs
    expect(field(['zookeeper'], { families: ['healthcare'] })).toEqual({ families: ['healthcare'] });
  });

  it('every other caller keeps what it had', () => {
    expect(field(['chief of staff', 'analyst'], { families: ['operations'] }, {})).toEqual({
      families: ['operations'],
    });
    expect(field(['data scientist', 'lawyer'], {}, {})).toBeUndefined();
  });
});

describe('a job in words widens to its kind of work before the city goes', () => {
  const said = (role: string) =>
    lintSpec({
      ask: `${role} in Denver`,
      positions: [{ role: { families: [role as never] } }],
      places: [{ names: ['Denver'] }],
    }).spec;

  it('one job within a field', () => {
    const spec = said('data scientists');
    expect(spec.positions![0]!.role!.families ?? []).toEqual([]);
    const steps = relaxSteps(spec, FURTHER);
    expect(steps.map((s) => s.label)).toEqual(['any title in the same field', 'any city']);
    expect(steps[0]!.spec.positions![0]!.role).toEqual({ families: ['data_ml'] });
    expect(steps[0]!.spec.places).toEqual([{ names: ['Denver'] }]);
    // the city alone is let go of in the last step: the job stays as it was said
    expect(steps[1]!.spec.positions![0]!.role!.titles).toEqual(['data scientist']);
  });

  it('a whole kind of work has no wider title, and a job no field is known for has none either', () => {
    expect(relaxSteps(said('recruiters'), FURTHER).map((s) => s.label)).toEqual(['any city']);
    expect(relaxSteps(said('zookeepers'), FURTHER).map((s) => s.label)).toEqual(['any city']);
  });

  it('a job left out is never widened to its whole field', () => {
    const spec: QuerySpec = {
      ask: 't',
      positions: [
        { role: { families: ['product'] } },
        { role: { titles: ['data scientist'] }, negate: true },
      ],
    };
    expect(relaxSteps(spec, FURTHER)).toEqual([]);
  });
});
