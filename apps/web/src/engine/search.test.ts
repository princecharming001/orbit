/**
 * People search (audit PP-02): every word typed is found somewhere on the person, in any order and any field, and the
 * best matches come first. The list, the board and the command palette read the same rules.
 */
import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { filterPeople, matchesQuery, rankPeople, searchTerms } from './search';

const at = '2026-10-06T10:00:00.000Z';
const person = (name: string, over: Partial<Person> = {}): Person => {
  const [firstName = '', ...rest] = name.split(' ');
  return {
    id: name.toLowerCase().replace(/\W+/g, '-'),
    userId: 'u1',
    displayName: name,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.3,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
    ...over,
  } as Person;
};

const people = [
  person('Daniel Okafor', {
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Stripe',
    strength: 0.2,
    headline: 'Payments at Stripe, Cornell 2019',
  }),
  person('Jordan Fischer', {
    currentTitle: 'Analyst',
    currentOrganizationRaw: 'Goldman Sachs',
    strength: 0.9,
  }),
  person('Jordan Moreno', {
    currentTitle: 'Software Engineer',
    currentOrganizationRaw: 'Ramp',
    strength: 0.8,
  }),
  person('Elena Cohen', { currentTitle: 'Product Manager', currentOrganizationRaw: 'Figma', strength: 0.5 }),
  person('Lena Novak', { currentTitle: 'Product Manager', currentOrganizationRaw: 'Datadog', strength: 0.4 }),
  person('José Álvarez', { currentTitle: 'Engineer', currentOrganizationRaw: 'Ramp', location: 'New York' }),
  person('Priya Rao', { currentTitle: 'Associate', currentOrganizationRaw: 'McKinsey & Company' }),
];
const ids = (xs: Person[]) => xs.map((p) => p.displayName);
const find = (q: string) =>
  ids(filterPeople(people, { query: q, activeChat: new Set(), targetNames: new Set() }));

describe('a search of several words (PP-02)', () => {
  it('finds a person by words from different fields, in any order', () => {
    expect(find('daniel stripe')).toEqual(['Daniel Okafor']);
    expect(find('stripe daniel')).toEqual(['Daniel Okafor']);
    expect(find('okafor daniel')).toEqual(['Daniel Okafor']);
    expect(find('software engineer stripe')).toEqual(['Daniel Okafor']);
    expect(ids(rankPeople(people, 'ramp engineer')).sort()).toEqual(['José Álvarez', 'Jordan Moreno'].sort());
  });

  it('needs every word: two companies at once finds nobody who is at only one', () => {
    expect(find('figma datadog')).toEqual([]);
    expect(find('daniel figma')).toEqual([]);
  });

  it('a phrase inside one field still works', () => {
    expect(find('product manager')).toEqual(['Elena Cohen', 'Lena Novak']);
  });

  it('reaches the headline, the school and the city after name, company and title', () => {
    expect(find('cornell')).toEqual(['Daniel Okafor']);
    expect(find('york')).toEqual(['José Álvarez']);
  });

  it('ignores accents and a lone ampersand', () => {
    expect(find('jose alvarez')).toEqual(['José Álvarez']);
    expect(find('mckinsey & company')).toEqual(['Priya Rao']);
    expect(find('&')).toEqual(['Priya Rao']);
  });

  it('an empty search finds everyone', () => {
    expect(find('   ')).toHaveLength(people.length);
    expect(searchTerms('  Daniel   Stripe ')).toEqual(['daniel', 'stripe']);
  });
});

describe('the best match first (PP-02)', () => {
  it('"dan" lists Daniel before the Jordans, though the Jordans are closer', () => {
    expect(find('dan')[0]).toBe('Daniel Okafor');
    expect(find('dan')).toEqual(['Daniel Okafor', 'Jordan Fischer', 'Jordan Moreno']);
  });

  it('a name that starts with it beats a word inside another name', () => {
    expect(ids(rankPeople(people, 'lena'))).toEqual(['Lena Novak', 'Elena Cohen']);
  });

  it('the palette finds "dan ok" and ranks the name first', () => {
    expect(ids(rankPeople(people, 'dan ok'))).toEqual(['Daniel Okafor']);
    // a company match sits after a name match
    expect(ids(rankPeople(people, 'ramp'))[0]).not.toBe('Jordan Fischer');
  });

  it('the chosen order breaks ties between equal matches', () => {
    const byName = ids(
      filterPeople(people, { query: 'jordan', sort: 'name', activeChat: new Set(), targetNames: new Set() }),
    );
    expect(byName).toEqual(['Jordan Fischer', 'Jordan Moreno']);
  });

  it('"open chats first" puts the people with an open chat first, in pipeline order, then the closest (PP-26)', () => {
    const byOpen = ids(
      filterPeople(people, {
        sort: 'open',
        activeChat: new Set(),
        targetNames: new Set(),
        // Daniel and Priya are the least close people, and both have a chat: Priya's is further along
        stageRank: new Map([
          ['daniel-okafor', 3],
          ['priya-rao', 1],
        ]),
      }),
    );
    expect(byOpen.slice(0, 2)).toEqual(['Priya Rao', 'Daniel Okafor']);
    // everyone else by closeness, as before
    expect(byOpen.slice(2, 4)).toEqual(['Jordan Fischer', 'Jordan Moreno']);
    expect(byOpen).toHaveLength(people.length);
    // "By closeness" is unchanged: the closest first, chat or not
    const byCloseness = ids(
      filterPeople(people, {
        sort: 'strength',
        activeChat: new Set(),
        targetNames: new Set(),
        stageRank: new Map([['daniel-okafor', 3]]),
      }),
    );
    expect(byCloseness[0]).toBe('Jordan Fischer');
    expect(byCloseness.at(-1)).not.toBe('Jordan Fischer');
  });

  it('without any open chat, "open chats first" is the closeness order', () => {
    const opts = { activeChat: new Set<string>(), targetNames: new Set<string>() };
    expect(ids(filterPeople(people, { ...opts, sort: 'open' }))).toEqual(
      ids(filterPeople(people, { ...opts, sort: 'strength' })),
    );
  });

  it('the board and companies use the same words', () => {
    expect(matchesQuery(people[0]!, 'daniel stripe')).toBe(true);
    expect(matchesQuery(people[1]!, 'daniel stripe')).toBe(false);
    expect(matchesQuery(people[1]!, '')).toBe(true);
  });
});
