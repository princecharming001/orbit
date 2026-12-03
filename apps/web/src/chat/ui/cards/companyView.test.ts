/**
 * CH-15: a company card draws each person once, and its numbers count what it draws. The audit saw Maya and Amara in
 * the list and again under "Warm intros", Kenji twice (known, and "Through Sebastian Mori"), and counts that did not
 * match the rows.
 */
import type { Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { companyView } from './companyView';
import type { WarmIntro } from './shapes';

const person = (id: string, name: string): Person =>
  ({ id, displayName: name, firstName: name.split(' ')[0], lastName: name.split(' ')[1] ?? '' }) as Person;
const intro = (over: Partial<WarmIntro> & Pick<WarmIntro, 'introducer' | 'hops'>): WarmIntro => ({
  warmth: 0.8,
  warmthWord: 'warm',
  ...over,
});

const maya = person('p-maya', 'Maya Chen');
const amara = person('p-amara', 'Amara Adeyemi');
const kenji = person('p-kenji', 'Kenji Silva');
const jordan = person('p-jordan', 'Jordan Moreno');
const lena = person('p-lena', 'Lena Park');

describe('the people on a company card, each once (CH-15)', () => {
  it('drops an introducer who works there and is a contact already', () => {
    const v = companyView(
      [maya, amara],
      [],
      [
        intro({
          introducer: 'Amara Adeyemi',
          introducerId: 'p-amara',
          hops: ['You', 'Amara Adeyemi', 'Stripe'],
        }),
        intro({ introducer: 'Maya Chen', hops: ['You', 'Maya Chen', 'Stripe'] }),
      ],
      'Stripe',
    );
    expect(v.known.map((p) => p.displayName)).toEqual(['Maya Chen', 'Amara Adeyemi']);
    expect(v.warm).toEqual([]);
    expect(v.waysIn).toBe(0);
  });

  it('keeps a route through a contact to someone else there: it adds a person', () => {
    const v = companyView(
      [maya],
      [],
      [
        intro({
          introducer: 'Maya Chen',
          introducerId: 'p-maya',
          hops: ['You', 'Maya Chen', 'Priya Ahmed', 'Stripe'],
        }),
      ],
      'Stripe',
    );
    expect(v.warm.map((w) => w.hops.at(-2))).toEqual(['Priya Ahmed']);
    expect(v.waysIn).toBe(1);
  });

  it('shows someone the student knows once, under the closer tie, not again as reached through a friend', () => {
    const v = companyView(
      [maya, kenji],
      [
        { target: kenji, through: 'Sebastian Mori' },
        { target: jordan, through: 'Sebastian Mori' },
        { target: jordan, through: 'Priya Nair' },
        { target: jordan, through: 'Priya Nair' },
      ],
      [],
    );
    expect(v.reached.map((r) => [r.target.displayName, r.throughs])).toEqual([
      ['Jordan Moreno', ['Sebastian Mori', 'Priya Nair']],
    ]);
    // 2 known + 1 reached: the rows the card draws
    expect(v.known.length + v.reached.length).toBe(3);
    expect(v.waysIn).toBe(1);
  });

  it('drops an intro that is a route already drawn as a person, and one to a person already listed', () => {
    const v = companyView(
      [maya],
      [{ target: kenji, through: 'Sebastian Mori' }],
      [
        // the same "through Sebastian to Kenji" as the reached row, said as an intro
        intro({ introducer: 'Sebastian Mori', hops: ['You', 'Sebastian Mori', 'Kenji Silva'] }),
        // an intro to someone the lookup names, who is drawn as a contact
        intro({ introducer: 'Noor Haddad', hops: ['You', 'Noor Haddad', 'Maya Chen'], targetId: 'p-maya' }),
        // an intro that adds a person nobody else on the card does
        intro({ introducer: 'Priya Nair', hops: ['You', 'Priya Nair', 'Lena Park'], targetId: lena.id }),
        // the same intro twice
        intro({ introducer: 'Priya Nair', hops: ['You', 'Priya Nair', 'Lena Park'], targetId: lena.id }),
      ],
    );
    expect(v.warm.map((w) => w.introducer)).toEqual(['Priya Nair']);
    // the ways in are the people reached plus the intros that add someone: 1 + 1, as the card shows them
    expect(v.reached).toHaveLength(1);
    expect(v.waysIn).toBe(2);
  });

  it('counts a person once however many ways reach them', () => {
    const v = companyView(
      [],
      [
        { target: kenji, through: 'A' },
        { target: kenji, through: 'B' },
        { target: kenji, through: 'C' },
      ],
      [],
    );
    expect(v.reached).toHaveLength(1);
    expect(v.reached[0]!.throughs).toEqual(['A', 'B', 'C']);
    expect(v.waysIn).toBe(1);
  });
});
