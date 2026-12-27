import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { paletteActions } from '../commandActions';
import { readLocally } from './readLocally';
import { named, whoFor } from './readSearch';

const person = (id: string, displayName: string, currentOrganizationRaw = 'Datadog') =>
  ({
    id,
    displayName,
    firstName: displayName.split(' ')[0],
    currentOrganizationRaw,
    isHuman: true,
    strength: 1,
    relationshipType: 'unknown',
  }) as Person;
const people = [
  person('1', 'Elena Cohen'),
  person('2', 'Maya Chen', 'Stripe'),
  person('3', 'Priya Nair'),
  person('4', 'Priya Ahmed', 'Stripe'),
];
const actions = paletteActions({ roles: false });

/** What Orbi makes of it, with Elena the one they were just talking about. */
function read(q: string): string {
  const l = readLocally(named(q, people[0], people), { actions, people });
  if (!l) return 'assistant';
  if (l.kind === 'search') return `search ${l.words}${l.page ? ` @${l.page.to}` : ''}`;
  if (l.kind === 'then') return `${l.page.to} then ${l.rest}`;
  if (l.kind === 'action') return `go ${l.action.to ?? l.action.run}`;
  if (l.kind === 'person') return `person ${l.person.displayName}`;
  return l.kind;
}

describe('what a student says when they want something looked for', () => {
  it.each([
    ['go to map screen and searh for her and show me search', 'search Elena Cohen @/map'],
    ['search for elena cohen on map', 'search elena cohen @/map'],
    ['search the map for Stripe', 'search Stripe @/map'],
    ['find Elena on the map', 'search Elena @/map'],
    ['go to the map and find her', 'search Elena Cohen @/map'],
    ['go to people and look her up', 'search Elena Cohen @/people'],
    ['go to people and look up maya', 'search maya @/people'],
    ['go to map, then show me Elena', 'search Elena @/map'],
    ['search Ernst and Young on the map', 'search Ernst and Young @/map'],
    ['serach Maya in people', 'search Maya @/people'],
    ['elna cohen on the map', 'search elna cohen @/map'],
    ['search for her', 'search Elena Cohen'],
    ['look up Stripe', 'search Stripe'],
    ['can you please go to discover and search for data science?', 'search data science @/discover'],
  ])('%s', (q, want) => expect(read(q)).toBe(want));

  it.each([
    ['go to the map', 'go /map'],
    ['take me to my drafts', 'go /inbox'],
    ['search for my drafts', 'go /inbox'],
  ])('a page by its name is the page: %s', (q, want) => expect(read(q)).toBe(want));

  it.each(['what did she say?', 'move him to replied', 'search', 'search for', 'write to her about friday'])(
    'nothing to look for: %s',
    (q) => expect(read(q)).not.toMatch(/^search/),
  );

  it('does the page first when there is more to do after it', () => {
    expect(read('go to people and search for Maya and write to her')).toMatch(/^\/people then /);
    expect(read('show me the filters on the map')).toBe('/map then show me the filters');
  });
});

describe('who a name is for', () => {
  it('one person, several, or nobody', () => {
    expect(whoFor('elena cohen', people)).toMatchObject({ one: { id: '1' }, many: 1 });
    expect(whoFor('priya', people)).toEqual({ many: 2 });
    expect(whoFor('zzqx', people)).toEqual({ many: 0 });
  });
  it('a slip in a whole name is the closest one, and nobody when two are as close', () => {
    expect(whoFor('elna cohen', people).one?.id).toBe('1');
    expect(whoFor('elna cohen', [...people, person('5', 'Anna Cohen')]).one?.id).toBe('1');
    expect(whoFor('mara chen', [people[1]!, person('6', 'Mary Chen')]).one).toBeUndefined();
  });
  it('she and him are who the talk is about, unless someone else is named', () => {
    expect(named('is her email right', people[0], people)).toBe("is Elena Cohen's email right");
    expect(named('introduce her to Maya Chen', people[0], people)).toContain('Maya Chen');
    expect(named('search for her', undefined, people)).toBe('search for her');
  });
});
