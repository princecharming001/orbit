/**
 * The small rules every pick list shares (Find people, the people found at a company): how a click on a circle
 * changes the picks, and how a save is said. The menu itself is tested where it is used (FindPeople.test.tsx,
 * CompanyPeopleFound.test.tsx).
 */
import { describe, expect, it } from 'vitest';
import { addedWords, pickRange } from './actOnPicked';

const order = ['a', 'b', 'c', 'd', 'e'];

describe('pickRange', () => {
  it('a plain click picks or unpicks that row only, and never changes the set it was given', () => {
    const before = new Set(['a']);
    expect([...pickRange(order, before, 'c', true)]).toEqual(['a', 'c']);
    expect([...pickRange(order, new Set(['a', 'c']), 'a', false)]).toEqual(['c']);
    expect([...before]).toEqual(['a']);
  });

  it('with the row clicked before (Shift), everyone between goes the same way, in either direction', () => {
    expect([...pickRange(order, new Set(['b']), 'd', true, 'b')].sort()).toEqual(['b', 'c', 'd']);
    expect([...pickRange(order, new Set(['e']), 'b', true, 'e')].sort()).toEqual(['b', 'c', 'd', 'e']);
    expect([...pickRange(order, new Set(order), 'c', false, 'a')].sort()).toEqual(['d', 'e']);
  });

  it('a row clicked before that is no longer listed is ignored: only this row changes', () => {
    expect([...pickRange(order, new Set(), 'c', true, 'gone')]).toEqual(['c']);
  });
});

describe('addedWords', () => {
  it('names one or two people, and counts more: a save is said as an add to To contact, never People alone', () => {
    expect(addedWords([{ displayName: 'Maya Chen' }])).toBe('Added Maya Chen to To contact.');
    expect(addedWords([{ displayName: 'Maya Chen' }, { displayName: 'Leo Grant' }])).toBe(
      'Added Maya Chen and Leo Grant to To contact.',
    );
    expect(addedWords([{ displayName: 'A' }, { displayName: 'B' }, { displayName: 'C' }])).toBe(
      'Added 3 people to To contact.',
    );
    // a name missing: counted, never half a sentence
    expect(addedWords([{}])).toBe('Added 1 person to To contact.');
  });
});
