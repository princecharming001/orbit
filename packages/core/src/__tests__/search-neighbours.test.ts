/**
 * Jobs that sit next to the one asked for. "Product managers at Stripe" is not a Product Designer (the word "product"
 * names the team, not the job), and "engineers" are not the engineering managers or the analytics engineers unless
 * the ask says so.
 */
import { describe, expect, it } from 'vitest';
import { buildFactsIndex } from '../search/companies';
import { buildPersonDoc, type DocPerson } from '../search/doc';
import { buildPlaceIndex } from '../search/places';
import { PLACES_DATA } from '../search/places.data';
import type { SearchContext } from '../search/predicates';
import { runSpec } from '../search/run';
import { buildSchoolIndex } from '../search/schools';
import type { QuerySpec } from '../search/spec';
import { readTitle } from '../search/titles';

const schools = buildSchoolIndex([]);
const places = buildPlaceIndex(PLACES_DATA);
const ctx: SearchContext = {
  facts: buildFactsIndex([]),
  places,
  schools,
  rel: () => undefined,
  channels: {
    email: { connected: true },
    meeting: { connected: false },
    text: { connected: false },
    linkedin: { connected: true },
  },
  mySchools: [],
  now: Date.parse('2026-11-22'),
  noJudge: true,
};

const TITLES: Record<string, string> = {
  Pm: 'Product Manager',
  Apm: 'Associate Product Manager',
  Pd: 'Product Designer',
  Pmk: 'Product Marketing Manager',
  Se: 'Software Engineer',
  Sse: 'Senior Software Engineer',
  Ml: 'Machine Learning Engineer',
  Em: 'Engineering Manager',
  Ae: 'Analytics Engineer',
  Sal: 'Sales Engineer',
  Dl: 'Design Lead',
};

const docs = Object.entries(TITLES).map(([name, title], i) => {
  const person: DocPerson = {
    id: `p${i}`,
    displayName: name,
    tags: [],
    headline: `${title} at Figma`,
    currentTitle: title,
    currentOrganizationRaw: 'Figma',
  };
  return buildPersonDoc(person, [], { isSchool: (t) => schools.lookup(t), places });
});

function run(spec: QuerySpec) {
  const r = runSpec(spec, docs, ctx);
  const names = (band: string) =>
    r.rows
      .filter((x) => x.band === band)
      .map((x) => x.name)
      .sort();
  return { sure: names('strong'), likely: names('likely') };
}

describe('product is a team before another job', () => {
  it('Product Designer and Product Marketing Manager do not read as a maybe product manager', () => {
    expect(readTitle('Product Designer', 'Stripe').maybe).not.toContain('product');
    expect(readTitle('Product Marketing Manager', 'Stripe').maybe).not.toContain('product');
    expect(readTitle('Product Designer', 'Stripe').families).toEqual(['design']);
  });
  it('a line that only uses the word is still a maybe', () => {
    expect(readTitle('Helping Non-Technical Founders Build Their First Product').maybe).toContain('product');
  });
  it('a search for product managers lists the managers and no designer, not even as a likely', () => {
    const r = run({
      ask: 'product managers at figma',
      positions: [{ role: { families: ['product'] }, company: { names: ['Figma'] }, when: 'current' }],
    });
    expect(r.sure).toEqual(['Apm', 'Pm']);
    expect(r.likely).toEqual([]);
  });
});

describe('engineers are not the neighbouring jobs', () => {
  const ask = (exceptTitles?: string[]): QuerySpec => ({
    ask: 'engineers at figma',
    positions: [
      {
        role: { families: ['engineering'], ...(exceptTitles ? { exceptTitles } : {}) },
        company: { names: ['Figma'] },
        when: 'current',
      },
    ],
  });
  it('without the exception the whole kind of work is listed (what the Discover chips mean)', () => {
    expect(run(ask()).sure).toEqual(['Ae', 'Em', 'Ml', 'Sal', 'Se', 'Sse']);
  });
  it('with it, a title that has one of the words is ruled out', () => {
    expect(run(ask(['manager', 'analytics', 'sales'])).sure).toEqual(['Ml', 'Se', 'Sse']);
  });
  it('the words match whole words, not the start of one', () => {
    expect(run(ask(['man'])).sure).toEqual(['Ae', 'Em', 'Ml', 'Sal', 'Se', 'Sse']);
  });
});
