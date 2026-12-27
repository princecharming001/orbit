import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { paletteActions } from '../commandActions';
import { readLocally } from './readLocally';
import { mentioned, named, whoFor } from './readSearch';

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
    expect(read('go to people, find Maya, and write to her')).toMatch(/^\/people then /);
    expect(read('go to people and find Maya, and move her to replied')).toMatch(/^\/people then /);
    expect(read('show me the filters on the map')).toBe('/map then show me the filters');
  });
});

describe('who a name is for', () => {
  it('one person, several, or nobody', () => {
    expect(whoFor('elena cohen', people)).toMatchObject({ one: { id: '1' }, many: 1 });
    expect(whoFor('priya', people)).toEqual({ many: 2 });
    expect(whoFor('zzqx', people)).toEqual({ many: 0 });
  });
  it('a slip in a whole name is a guess at the closest one, and nobody when two are as close', () => {
    expect(whoFor('elna cohen', people)).toMatchObject({ near: { id: '1' }, many: 0 });
    expect(whoFor('elna cohen', [...people, person('5', 'Anna Cohen')]).near?.id).toBe('1');
    expect(whoFor('mara chen', [people[1]!, person('6', 'Mary Chen')]).near).toBeUndefined();
    // a real name nobody has is a question, never somebody else
    expect(whoFor('john lee', [person('7', 'Joan Lee')]).one).toBeUndefined();
  });
  it('she and him are who the talk is about', () => {
    const say = (q: string) => named(q, people[0], people);
    expect(say('is her email right')).toBe("is Elena Cohen's email right");
    expect(say('remind me to call her')).toBe('remind me to call Elena Cohen');
    expect(say('ask her for a call')).toBe('ask Elena Cohen for a call');
    expect(named('search for her', undefined, people)).toBe('search for her');
  });
  it.each([
    'introduce her to Maya Chen',
    'write to maya and ask her about the internship',
    'write to Priya and ask her for a call',
    'draft a note to Sarah Kim and ask her for a call',
    'draft a note to sarah and ask her for a call',
    'remind me to call maya and thank her',
    'delete that one',
    'send this one',
  ])('left as it was said when it may be someone or something else: %s', (q) =>
    expect(named(q, people[0], people)).toBe(q),
  );
  it('a name that is also a word is only someone when it is used as one', () => {
    const more = [...people, person('8', 'Will Park'), person('9', 'Mark Diaz')];
    expect(named('Will she reply?', people[0], more)).toBe('Will Elena Cohen reply?');
    expect(named('Mark her as replied', people[0], more)).toBe('Mark Elena Cohen as replied');
    expect(mentioned('write to Will', more)?.id).toBe('8');
    expect(mentioned('will it rain', more)).toBeUndefined();
  });
});
