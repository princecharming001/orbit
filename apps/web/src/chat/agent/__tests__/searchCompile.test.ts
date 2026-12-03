import { keysFor } from '@orbit/core/search';
import { describe, expect, it } from 'vitest';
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
