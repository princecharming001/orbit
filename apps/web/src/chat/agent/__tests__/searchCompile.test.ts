import {
  buildFactsIndex,
  buildPersonDoc,
  keysFor,
  lintSpec,
  type QuerySpec,
  runSpec,
  type SearchContext,
} from '@orbit/core/search';
import { describe, expect, it } from 'vitest';
import { searchNetworkSpec } from '../../tools/search';
import { compileSearch } from '../searchCompile';

describe('compileSearch', () => {
  it('reads YC founders, with and without a batch', () => {
    const a = compileSearch('YC founders in my network');
    expect(a?.positions?.[0]?.company?.yc).toEqual({ any: true });
    expect(a?.positions?.[0]?.role?.founder).toBe(true);
    expect(a?.positions?.[0]?.when).toBe('ever');
    expect(compileSearch('who do I know from yc w24')?.positions?.[0]?.company?.yc).toEqual({
      batches: ['W24'],
    });
    expect(compileSearch('founders from YC Summer 2023')?.positions?.[0]?.company?.yc).toEqual({
      batches: ['S23'],
    });
  });

  it('reads school, company and place together', () => {
    const s = compileSearch('Berkeley alums at Stripe in SF');
    expect(s?.schools?.[0]?.names).toEqual(['Berkeley']);
    expect(s?.positions?.[0]?.company?.names).toEqual(['Stripe']);
    expect(s?.places?.[0]?.names).toEqual(['SF']);
    expect(compileSearch('any Stanford alumni I know in New York')?.schools?.[0]?.names).toEqual([
      'Stanford',
    ]);
  });

  it('reads a role with how long since the student talked to them', () => {
    const s = compileSearch('PMs I have not talked to in a year');
    expect(s?.positions?.[0]?.role?.families).toEqual(['product']);
    expect(s?.relationship?.quietForDays).toBe(365);
    expect(compileSearch("engineers I haven't talked to in 6 months")?.relationship?.quietForDays).toBe(180);
  });

  it('reads "who haven\'t I talked to in a month" with the I after the verb (CA-19)', () => {
    expect(compileSearch("who haven't I talked to in a month")?.relationship?.quietForDays).toBe(30);
    expect(compileSearch('who have I not talked to in 2 weeks')?.relationship?.quietForDays).toBe(14);
    expect(compileSearch("who haven't i spoken to in a year")?.relationship?.quietForDays).toBe(365);
  });

  it('reads bare batches, trailing "I know", "went to" and ex-companies', () => {
    expect(compileSearch('any W25 founders I know')?.positions?.[0]?.company?.yc).toEqual({
      batches: ['W25'],
    });
    expect(compileSearch('engineers at Stripe I know')?.positions?.[0]?.company?.names).toEqual(['Stripe']);
    expect(compileSearch('who in my network went to Michigan')?.schools).toEqual([{ names: ['Michigan'] }]);
    expect(compileSearch('who do I know that went to YC')?.schools).toBeUndefined();
    const ex = compileSearch('ex-Google founders in my network');
    expect(ex?.positions).toEqual([
      { role: { founder: true } },
      { company: { names: ['Google'] }, when: 'past' },
    ]);
  });

  it('reads who someone is as criteria read from names, beside the school, company, job or field', () => {
    expect(compileSearch('give me 10 brown girls who go to berkeley that im connected with')).toEqual({
      ask: 'give me 10 brown girls who go to berkeley that im connected with',
      schools: [{ names: ['berkeley'] }],
      criteria: [{ text: 'Has a South Asian name' }, { text: 'Is a woman' }],
      limit: 10,
    });
    expect(compileSearch('indian guys at google i know')).toMatchObject({
      positions: [{ company: { names: ['google'] } }],
      criteria: [{ text: 'Has an Indian name' }, { text: 'Is a man' }],
    });
    expect(compileSearch('latina founders in my network')).toMatchObject({
      positions: [{ role: { founder: true } }],
      criteria: [{ text: 'Has a Hispanic or Latino name' }, { text: 'Is a woman' }],
    });
    expect(compileSearch('black women in finance i know')).toMatchObject({
      keywords: { terms: ['finance'] },
      criteria: [{ text: 'Is Black' }, { text: 'Is a woman' }],
    });
    // no "I know", but a kind of person beside a job or a company is a search for people
    expect(compileSearch('find me korean engineers')).toMatchObject({
      positions: [{ role: { families: ['engineering'] } }],
      criteria: [{ text: 'Has a Korean name' }],
    });
    // "PMs at stripe" is a search over the student's own people on its face, so a name typed in lower case gets its
    // capital (the same way "in austin" does); the engine matches the company by the same key either way
    expect(compileSearch('women PMs at stripe')).toMatchObject({
      positions: [{ role: { families: ['product'] }, company: { names: ['Stripe'] } }],
      criteria: [{ text: 'Is a woman' }],
    });
    expect(keysFor('Stripe')).toEqual(keysFor('stripe'));
    expect(keysFor('Stripe').length).toBeGreaterThan(0);
    // a school by that name is the school, not who someone is
    const brownU = compileSearch('Brown alums I know');
    expect(brownU?.schools).toEqual([{ names: ['Brown'] }]);
    expect(brownU?.criteria).toBeUndefined();
    expect(compileSearch('engineers I know who went to Brown')?.criteria).toBeUndefined();
    expect(compileSearch('Indian Institute of Technology alums I know')?.criteria).toBeUndefined();
    // "brown" and "Indian" said together are one criterion
    expect(compileSearch('brown indian girls I know')?.criteria).toEqual([
      { text: 'Has an Indian name' },
      { text: 'Is a woman' },
    ]);
  });

  it('reads a named job as that title, and a whole kind of work as the kind', () => {
    const role = (said: string) => compileSearch(`${said} in my network`)?.positions?.[0]?.role;
    expect(role('data scientists')).toEqual({ families: ['data_ml'], titles: ['data scientist'] });
    expect(role('ML engineers')).toEqual({ families: ['data_ml'], titles: ['machine learning engineer'] });
    expect(role('AI researchers')?.titles).toEqual(['AI researcher']);
    expect(role('professors')).toEqual({ families: ['education_academia'], titles: ['professor'] });
    expect(role('angels')).toEqual({ families: ['investing'], titles: ['angel investor'] });
    expect(role('angel investors')).toEqual(role('angels'));
    expect(role('lawyers')?.titles).toEqual(['lawyer']);
    expect(role('software engineers')).toEqual({ families: ['engineering'], titles: ['software engineer'] });
    // a level within a kind of work: "manager" as a title says no job, and every engineer came back
    expect(role('engineering managers')).toEqual({ families: ['engineering'], seniority: ['manager'] });
    expect(role('engineering managers and data scientists')?.titles).toEqual([
      'engineering manager',
      'data scientist',
    ]);
    // a list with founders in it is anyone in it; founders who do a job are both
    expect(role('founders and engineers')).toEqual({
      founder: true,
      families: ['engineering'],
      titles: ['founder', 'engineer'],
    });
    // the search tool takes it as it is
    expect(searchNetworkSpec.input.safeParse(compileSearch('founders and engineers i know')).success).toBe(
      true,
    );
    expect(role('data scientists, engineers and founders')?.titles).toEqual([
      'founder',
      'data scientist',
      'engineer',
    ]);
    expect(role('founders who are engineers')).toEqual({ founder: true, families: ['engineering'] });
    expect(role('founders')).toEqual({ founder: true });
    for (const [said, family] of [
      ['engineers', 'engineering'],
      ['researchers', 'research'],
      ['investors', 'investing'],
      ['designers', 'design'],
    ])
      expect(role(said!)).toEqual({ families: [family] });
    // one of each: everyone in the whole kind of work, and only that job of the other
    expect(role('investors and data scientists')).toEqual({
      families: ['investing'],
      titles: ['data scientist', 'investor'],
    });
  });

  it('means the same people as the same jobs asked for by title', () => {
    const people = {
      ds: ['Data Scientist', 'Maplewick'],
      da: ['Marketing Data Lead', 'Maplewick'],
      mle: ['Machine Learning Engineer', 'Fernway'],
      swe: ['Software Engineer', 'Maplewick'],
      prof: ['Professor of Biology', 'Northfield'],
      ta: ['Teaching Assistant', 'Northfield'],
      angel: ['Angel Investor', 'Self'],
      vc: ['Venture Capital Associate', 'Anfold'],
      res: ['Undergraduate Researcher', 'Fernway Lab'],
      mech: ['Mechanical Engineering', 'Northfield University'],
      cs: ['Computer Science', 'Northfield University'],
      em: ['Engineering Manager', 'Maplewick'],
      pm: ['Product Manager', 'Maplewick'],
      cofounder: ['Co-Founder', 'Saltmarsh'],
    };
    const docs = Object.entries(people).map(([id, [currentTitle, currentOrganizationRaw]]) =>
      buildPersonDoc({ id, displayName: id, currentTitle, currentOrganizationRaw, tags: [] }, [], {}),
    );
    const ctx = {
      facts: buildFactsIndex([]),
      rel: () => undefined,
      channels: {},
      mySchools: [],
      now: Date.UTC(2026, 11, 1),
    } as unknown as SearchContext;
    const found = (spec: QuerySpec) =>
      runSpec(lintSpec(spec).spec!, docs, ctx)
        .rows.filter((r) => r.band === 'strong' || r.band === 'likely')
        .map((r) => r.id)
        .sort();
    const both = (said: string, families: string[]) => {
      const mine = found(compileSearch(`${said} in my network`)!);
      expect(mine).toEqual(found({ ask: said, positions: [{ role: { families: families as never } }] }));
      return mine;
    };
    expect(both('data scientists', ['data scientists'])).toEqual(['ds']);
    expect(both('ML engineers', ['ML engineers'])).toEqual(['mle']);
    expect(both('software engineers', ['software engineers'])).toEqual(['em', 'mle', 'swe']);
    expect(both('engineers', ['engineers'])).toEqual(['em', 'mle', 'swe']);
    expect(both('engineering managers', ['engineering managers'])).toEqual(['em']);
    expect(
      both('engineering managers and data scientists', ['engineering managers', 'data scientists']),
    ).toEqual(['ds', 'em']);
    expect(both('founders and engineers', ['founders', 'engineers'])).toEqual([
      'cofounder',
      'em',
      'mle',
      'swe',
    ]);
    expect(
      both('founders, product managers and data scientists', ['founders', 'PMs', 'data scientists']),
    ).toEqual(['cofounder', 'ds', 'pm']);
    expect(both('professors', ['professors'])).toEqual(['prof']);
    expect(both('angels', ['angel investors'])).toEqual(['angel']);
    expect(both('investors', ['investors'])).toEqual(['angel', 'vc']);
    expect(both('researchers', ['researchers'])).toEqual(['prof', 'res']);
    expect(both('investors and data scientists', ['investors', 'data scientists'])).toEqual([
      'angel',
      'ds',
      'vc',
    ]);
  });

  it('reads a degree, a field of work and its leaders as what was asked', () => {
    const role = (t: string) => compileSearch(t)?.positions?.[0]?.role;
    expect(role('PhDs in my network')).toEqual({ titles: ['PhD'] });
    expect(role('PhD students at MIT')).toEqual({ titles: ['PhD student'] });
    expect(role('marketing leaders at Stripe')).toEqual({ titles: ['marketing leader'] });
    expect(role('engineering people at Stripe')).toEqual({ families: ['engineering'] });
    expect(role('people in product at Stripe')).toEqual({ families: ['product'] });
    expect(role('legal people')).toEqual({ families: ['legal'] });
    expect(role('people in healthcare')).toEqual({ families: ['healthcare'] });
    const lookup = () => undefined;
    const doc = (title: string, org: string) =>
      buildPersonDoc(
        {
          id: title,
          displayName: 'Wren Talloway',
          headline: `${title} @ ${org}`,
          currentTitle: title,
          currentOrganizationRaw: org,
          tags: [],
        },
        [],
        { isSchool: lookup },
      );
    const off = { connected: false };
    const ctx: SearchContext = {
      facts: buildFactsIndex([]),
      schools: { lookup } as never,
      rel: () => undefined,
      channels: { email: off, meeting: off, text: off, linkedin: off },
      mySchools: [],
      now: Date.parse('2027-01-01'),
    };
    const found = (t: string) =>
      runSpec(
        lintSpec(compileSearch(t) as QuerySpec).spec,
        [
          doc('PhD Student', 'MIT'),
          doc('VP of Marketing', 'Dunlark'),
          doc('Marketing Coordinator', 'Dunlark'),
        ],
        ctx,
      )
        .rows.filter((r) => r.band === 'strong')
        .map((r) => r.id);
    expect(found('PhDs in my network')).toEqual(['PhD Student']);
    expect(found('marketing leaders in my network')).toEqual(['VP of Marketing']);
  });

  it('reads levels listed alone as those levels, and other engineers as their own job', () => {
    const role = (t: string) => compileSearch(t, { any: true })?.positions?.[0]?.role;
    expect(role('directors or VPs at Corvant')).toEqual({ seniority: ['director_head', 'vp'] });
    expect(role('managers and interns at Corvant')).toEqual({ seniority: ['manager', 'intern'] });
    expect(role('directors and engineers at Corvant')).toEqual({ families: ['engineering'] });
    // a job beside the levels is not dropped for them
    expect(role('directors or VPs of sales at Corvant')?.seniority).toBeUndefined();
    expect(role('sales directors or VPs at Corvant')?.seniority).toBeUndefined();
    for (const f of ['sales', 'solutions', 'analytics', 'mechanical'])
      expect(role(`${f} engineers at Corvant`)).toEqual({ titles: [`${f} engineer`] });
    expect(role('software engineers at Corvant')?.families).toEqual(['engineering']);
  });

  it('keeps a level said before a job', () => {
    const titles = (q: string) => compileSearch(q)?.positions?.[0]?.role?.titles;
    expect(titles('staff engineers at Corvant')).toEqual(['staff engineer']);
    expect(titles('senior designers at Corvant')).toEqual(['senior designer']);
    expect(titles('chief engineers at Corvant')).toEqual(['chief engineer']);
    expect(compileSearch('engineers at Corvant')?.positions?.[0]?.role).toEqual({
      families: ['engineering'],
    });
  });

  it('reads one level alone in the Find people box only', () => {
    const role = (q: string, any: boolean) => compileSearch(q, { any })?.positions?.[0]?.role;
    expect(role('managers at Corvant', true)).toEqual({ titles: ['manager'] });
    expect(role('managers at Corvant', false)?.titles).toBeUndefined();
  });

  it('leaves other questions alone', () => {
    for (const t of [
      'who do I know at Stripe',
      'who do I know at Stripe through friends',
      'show only alumni on the map',
      'untick the alumni question',
      'find Lena',
      'routes into McKinsey',
      'write to Ava',
      'who are my friends on orbit',
    ])
      expect(compileSearch(t), t).toBeUndefined();
  });
});
