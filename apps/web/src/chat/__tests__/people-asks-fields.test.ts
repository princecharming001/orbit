/**
 * "people in consulting", "people in venture capital": a field of work after "in" is a field, never a place called
 * Consulting. A place after "in" is still a place (CH-06).
 */
import { describe, expect, it } from 'vitest';
import { compileSearch } from '../agent/searchCompile';

describe('a field of work after "in" is a field, never a place', () => {
  it.each(['consulting', 'venture capital', 'tech', 'law', 'banking', 'finance'])(
    'people in %s searches by that word',
    (field) => {
      const spec = compileSearch(`show me people in ${field}`)!;
      expect(spec.places).toBeUndefined();
      expect(spec.keywords?.terms).toEqual([field]);
    },
  );

  it('a place after "in" is still a place', () => {
    expect(compileSearch('show me people in Austin')?.places).toEqual([{ names: ['Austin'] }]);
    expect(compileSearch('people in san francisco')?.places).toEqual([{ names: ['San Francisco'] }]);
  });

  it('people in marketing is the marketing role, not a place called Marketing', () => {
    const spec = compileSearch('people in marketing')!;
    expect(spec.places).toBeUndefined();
    expect(spec.positions?.[0]?.role?.families).toEqual(['marketing']);
  });
});
