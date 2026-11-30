import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPlaceIndex } from '../search/places';
import { PLACES_DATA } from '../search/places.data';
import { goalsOf } from './fit';
import {
  placeIn,
  placeIs,
  placeKeysOf,
  placeKeysOfAll,
  placeLabel,
  placeLabels,
  placesAllIn,
  setRolePlaces,
  wantedPlaceKeys,
} from './place';
import { rankOf } from './rank';

const index = buildPlaceIndex(PLACES_DATA);

describe('places by metro', () => {
  beforeAll(() => setRolePlaces(index));
  afterAll(() => setRolePlaces(undefined));

  it('the ways a board writes San Francisco are one metro', () => {
    for (const p of [
      'SF',
      'San Francisco',
      'San Francisco, CA',
      'San Francisco, CA, United States',
      'South San Francisco HQ',
      'San Jose',
      'San Jose, CA',
      'Palo Alto, CA',
      'Mountain View, California',
      'Bay Area',
    ])
      expect(placeKeysOf(p), p).toContain('m:sf_bay');
    expect(placeKeysOf('NYC')).toContain('m:nyc');
    expect(placeKeysOf('New York, NY (HQ)')).toContain('m:nyc');
    expect(placeKeysOf('Seattle, WA')).not.toContain('m:sf_bay');
  });

  it('a student who wants San Francisco finds roles written SF, and the other way round', () => {
    expect(placeIs('SF', 'San Francisco')).toBe(true);
    expect(placeIs('San Jose, CA', 'San Francisco')).toBe(true);
    expect(placeIs('San Francisco, CA', 'SF')).toBe(true);
    expect(placeIs('San Francisco, CA', 'Bay Area')).toBe(true);
    expect(placeIs('NYC', 'New York')).toBe(true);
    expect(placeIs('Seattle, WA', 'San Francisco')).toBe(false);
    expect(placeIs('New York, NY', 'San Francisco')).toBe(false);
    expect(placeIn(['Seattle, WA', 'SF'], ['Boston', 'san francisco'])).toBe(true);
    expect(placeIn(['Seattle, WA'], ['Boston', 'san francisco'])).toBe(false);
  });

  it('a state and a country are wider than a metro', () => {
    expect(placeIs('San Jose, CA', 'California')).toBe(true);
    expect(placeIs('Austin, TX', 'California')).toBe(false);
    expect(placeIs('Austin, TX', 'US')).toBe(true);
    expect(placeIs('London, UK', 'US')).toBe(false);
    expect(placeKeysOf('Remote - US')).toEqual(['c:US']);
    expect(wantedPlaceKeys('Austin, TX')).toEqual(['m:austin']);
  });

  it('every key of a role, each once', () => {
    expect(placeKeysOfAll(['SF', 'San Jose, CA', 'New York, NY']).sort()).toEqual(
      ['c:US', 'm:nyc', 'm:sf_bay', 'r:california', 'r:new york'].sort(),
    );
  });

  it('"not these places" holds only when every place of the role is ruled out', () => {
    expect(placesAllIn(['SF', 'San Jose, CA'], ['San Francisco'])).toBe(true);
    expect(placesAllIn(['SF', 'New York, NY'], ['San Francisco'])).toBe(false);
    expect(placesAllIn([], ['San Francisco'])).toBe(false);
  });

  it('a card shows one label a metro', () => {
    for (const p of ['SF', 'San Francisco', 'San Francisco, CA', 'San Jose', 'Palo Alto, CA'])
      expect(placeLabel(p), p).toBe('SF Bay Area');
    expect(placeLabel('NYC')).toBe('New York');
    expect(placeLabel('New York, NY')).toBe('New York');
    expect(placeLabel('Seattle, WA')).toBe('Seattle');
    expect(placeLabel('Austin, TX')).toBe('Austin');
    expect(placeLabel('Cambridge, MA')).toBe('Boston');
    expect(placeLabel('Remote')).toBe('Remote');
    expect(placeLabel('Remote - US')).toBe('Remote');
    expect(placeLabel('Boise, ID')).toBe('Boise');
    expect(placeLabels(['SF', 'San Jose, CA', 'NYC', 'New York, NY'])).toEqual(['SF Bay Area', 'New York']);
  });

  it('a metro label is a place a student can filter by: it finds its own metro', () => {
    for (const [id, label] of PLACES_DATA.metros) {
      const short = placeLabel(label);
      expect(wantedPlaceKeys(short), `${id}: ${short}`).toEqual([`m:${id}`]);
    }
  });

  it('the goals part and the free rank read places by metro', () => {
    const wants = { levels: [], places: ['San Francisco'], notPlaces: [], remote: false };
    expect(goalsOf({ title: 'Analyst', places: ['SF'] }, { kinds: [], wants })).toBe(1);
    expect(goalsOf({ title: 'Analyst', places: ['San Jose, CA'] }, { kinds: [], wants })).toBe(1);
    expect(goalsOf({ title: 'Analyst', places: ['Seattle, WA'] }, { kinds: [], wants })).toBe(0);
    const ctx = {
      kinds: [],
      levels: [],
      skills: [],
      places: ['San Francisco'],
      remote: false,
      warm: new Set<string>(),
      now: new Date('2026-11-30T00:00:00Z'),
    };
    const base = { id: 'a', title: 'Analyst', companyKey: 'x' };
    expect(rankOf({ ...base, places: ['SF'] }, ctx)).toBeGreaterThan(
      rankOf({ ...base, places: ['Seattle, WA'] }, ctx),
    );
  });
});

describe('places before the index is there', () => {
  it('fall back to the words, as before', () => {
    setRolePlaces(undefined);
    expect(placeKeysOf('SF')).toEqual([]);
    expect(placeIs('San Francisco, CA', 'san francisco')).toBe(true);
    expect(placeIs('SF', 'San Francisco')).toBe(false);
    expect(placeLabel('San Francisco, CA')).toBe('San Francisco');
    expect(placeIn(['New York, NY'], ['york'])).toBe(true);
  });
});
