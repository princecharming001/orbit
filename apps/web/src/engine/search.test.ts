/**
 * People search (audit PP-02): every word typed is found somewhere on the person, in any order and any field, and the
 * best matches come first. The list, the board and the command palette read the same rules.
 */
import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import {
  filterCounts,
  filterPeople,
  lastTouch,
  lastWarmUpStep,
  linkedInConnectedWords,
  matchesQuery,
  rankPeople,
  searchTerms,
} from './search';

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

describe('a search reaches what the row shows (PL-27)', () => {
  const withBadges = [
    person('Maya Chen', {
      currentTitle: 'Product Manager',
      currentOrganizationRaw: 'Figma',
      isAlumni: true,
      relationshipType: 'mentor',
    }),
    person('Sam Lee', { currentTitle: 'PM', currentOrganizationRaw: 'Figma' }),
    person('Noor Aziz', { currentTitle: 'Technical Recruiter', currentOrganizationRaw: 'Ramp' }),
    person('Tom Hale', { currentTitle: 'Analyst', currentOrganizationRaw: 'Goldman Sachs' }),
  ];
  const f = (q: string) =>
    ids(filterPeople(withBadges, { query: q, activeChat: new Set(), targetNames: new Set() })).sort();

  it('"alum" finds the people who carry the Alum badge', () => {
    expect(f('alum')).toEqual(['Maya Chen']);
    expect(f('alumni')).toEqual(['Maya Chen']);
    expect(f('alum figma')).toEqual(['Maya Chen']);
    expect(f('alum goldman')).toEqual([]);
  });

  it('"figma pm" finds a Product Manager and a PM at Figma, and nobody else', () => {
    expect(f('figma pm')).toEqual(['Maya Chen', 'Sam Lee']);
    expect(f('pm figma')).toEqual(['Maya Chen', 'Sam Lee']);
    expect(f('ramp pm')).toEqual([]);
  });

  it('a long title finds the short one the other way round', () => {
    expect(f('product manager figma')).toEqual(['Maya Chen', 'Sam Lee']);
  });

  it('the way they know them and a recruiter badge are found too, and every word is still needed', () => {
    expect(f('mentor')).toEqual(['Maya Chen']);
    expect(f('recruiter ramp')).toEqual(['Noor Aziz']);
    expect(f('recruiter figma')).toEqual([]);
  });

  it('the palette and the board read the same words', () => {
    expect(ids(rankPeople(withBadges, 'figma pm')).sort()).toEqual(['Maya Chen', 'Sam Lee']);
    expect(matchesQuery(withBadges[0]!, 'alum')).toBe(true);
    expect(matchesQuery(withBadges[3]!, 'alum')).toBe(false);
  });

  it('a word that is only in the badges ranks after a name or a company match', () => {
    const both = [
      person('Alum Patel', { currentTitle: 'Analyst', currentOrganizationRaw: 'Ramp' }),
      person('Zed Quinn', { isAlumni: true, currentTitle: 'Analyst', currentOrganizationRaw: 'Ramp' }),
    ];
    expect(ids(filterPeople(both, { query: 'alum', activeChat: new Set(), targetNames: new Set() }))).toEqual(
      ['Alum Patel', 'Zed Quinn'],
    );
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

describe('what a LinkedIn connect date says (NU-13) and a stopped warm-up leaves (PL-24)', () => {
  it('a connect date is "Connected on LinkedIn in March 2024", whatever the time zone', () => {
    expect(linkedInConnectedWords({ linkedinConnectedOn: '2024-03-27' })).toBe(
      'Connected on LinkedIn in March 2024',
    );
    // the first of a month is still that month
    expect(linkedInConnectedWords({ linkedinConnectedOn: '2024-04-01' })).toBe(
      'Connected on LinkedIn in April 2024',
    );
    expect(linkedInConnectedWords({ linkedinConnectedOn: '2024-04-01T00:00:00.000Z' })).toBe(
      'Connected on LinkedIn in April 2024',
    );
  });

  it('says nothing for no date or a date that is not one', () => {
    expect(linkedInConnectedWords({})).toBeUndefined();
    expect(linkedInConnectedWords({ linkedinConnectedOn: 'sometime in 2024' })).toBeUndefined();
  });

  it('a connect date is not a touch: the last touch stays empty, and the words never say met or contact', () => {
    const p = person('Hannah Brooks', {
      linkedinConnectedOn: '2024-03-27',
      lastInteractionAt: '2024-03-27T12:00:00.000Z',
    });
    // lastInteractionAt holds the connect date here; the touch rule reads the strength breakdown, which has no conversation
    expect(linkedInConnectedWords(p)).not.toMatch(/\b(met|contact)\b/i);
    const withBreakdown = {
      ...p,
      strengthBreakdown: { counts: {}, lastConversationAt: undefined },
    } as unknown as Person;
    expect(lastTouch(withBreakdown)).toBeUndefined();
  });

  it('the newest warm-up step that was done, in plain words', () => {
    const chat = {
      warmUp: {
        actions: [
          { kind: 'view_profile', doneAt: '2026-11-10T12:00:00.000Z' },
          { kind: 'react_post', doneAt: '2026-11-12T12:00:00.000Z' },
          { kind: 'follow' },
        ],
      },
    };
    expect(lastWarmUpStep(chat)).toEqual({ words: 'Liked their post', at: '2026-11-12T12:00:00.000Z' });
    expect(lastWarmUpStep({ warmUp: { actions: [{ kind: 'follow' }] } })).toBeUndefined();
    expect(lastWarmUpStep(undefined)).toBeUndefined();
  });
});

describe('every choice of the People filter says how many it holds (PL-37)', () => {
  it('counts each choice, the hidden people only under Hidden, and zero as 0', () => {
    const crowd = [
      person('Ana Cruz', { isAlumni: true, strength: 0.7 }),
      person('Ben Ito', { isAlumni: true, strength: 0.2 }),
      person('Cal Doe', { strength: 0.65, relationshipType: 'recruiter' }),
      person('Dee Roe', { hiddenAt: at }),
    ];
    const known = crowd.filter((p) => !p.hiddenAt);
    const counts = filterCounts(known, crowd, {
      activeChat: new Set([crowd[0]!.id]),
      targetNames: new Set(),
      quiet: new Set(),
    });
    expect(counts).toEqual({
      all: 3,
      alumni: 2,
      strong: 2,
      chats: 1,
      targets: 0,
      recruiters: 1,
      quiet: 0,
      talked: 0,
      not_talked: 0,
      hidden: 1,
    });
  });

  it('a count is the number of people the filter then lists', () => {
    const crowd = [person('Ana Cruz', { isAlumni: true }), person('Ben Ito')];
    const opts = { activeChat: new Set<string>(), targetNames: new Set<string>() };
    const counts = filterCounts(crowd, crowd, opts);
    expect(filterPeople(crowd, { ...opts, filter: 'alumni' })).toHaveLength(counts.alumni);
  });

  it('every count is the length of its list, with hidden people and accounts that are no person in the crowd', () => {
    const crowd = [
      person('Ana Cruz', { isAlumni: true, strength: 0.7, currentOrganizationRaw: 'McKinsey & Company' }),
      person('Ben Ito', { strength: 0.2, currentTitle: 'Campus Recruiter' }),
      person('Cal Doe', {
        strength: 0.65,
        relationshipType: 'recruiter',
        currentOrganizationRaw: 'mckinsey',
      }),
      person('Dee Roe', { hiddenAt: at, isAlumni: true, strength: 0.9 }),
      person('Eli Fox', { isHuman: false, isAlumni: true, strength: 0.9 }),
      person('Fay Guo', { hiddenAt: at, isHuman: false }),
      person('Gus Hill'),
    ];
    const [ana, ben, cal, dee, eli, , gus] = crowd.map((p) => p.id);
    const opts = {
      activeChat: new Set([ana!, dee!, eli!]),
      targetNames: new Set(['mckinsey']),
      quiet: new Set([ben!, dee!]),
      talked: new Set([ana!, cal!, eli!]),
      notTalked: new Set([ben!, gus!, dee!]),
    };
    const known = crowd.filter((p) => !p.hiddenAt);
    const counts = filterCounts(known, crowd, opts);
    for (const filter of Object.keys(counts) as (keyof typeof counts)[])
      expect([filter, counts[filter]]).toEqual([
        filter,
        filterPeople(filter === 'hidden' ? crowd : known, { ...opts, filter }).length,
      ]);
    expect(counts).toMatchObject({ all: 4, alumni: 1, strong: 2, chats: 1, hidden: 2, quiet: 1 });
  });
});
