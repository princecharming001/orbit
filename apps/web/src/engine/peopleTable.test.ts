import type { CoffeeChat, Person, Suggestion } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import {
  applyTableFilters,
  dayWords,
  FIRST_SORT,
  meetingWords,
  type SortKey,
  type TableFacts,
  type TableFilters,
  tableFacts,
  tableOrder,
} from './peopleTable';

const now = new Date(2026, 11, 28, 12);
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
const person = (id: string, over: Partial<Person> = {}) =>
  ({ id, userId: 'u', displayName: id, strength: 0, isHuman: true, ...over }) as Person;
const chat = (stage: CoffeeChat['stage'], over: Partial<CoffeeChat> = {}) =>
  ({ id: 'c', stage, updatedAt: daysAgo(1), stageEnteredAt: daysAgo(1), ...over }) as CoffeeChat;
const step = (kind: Suggestion['kind']) => ({ id: 's', kind }) as Suggestion;

describe('what a row says', () => {
  it('an answer owed is the student\u2019s turn, above a meeting, a silence and a step', () => {
    const p = person('a');
    expect(tableFacts(p, { waiting: true, meetingAt: daysAgo(-2), now }).next).toBe('turn');
    expect(tableFacts(p, { meetingAt: daysAgo(-2), next: step('prep_brief'), now }).next).toBe('meeting');
    expect(tableFacts(p, { next: step('thank_you'), now }).next).toBe('turn');
    expect(tableFacts(p, { next: step('nurture_checkin'), now }).next).toBe('checkin');
    expect(tableFacts(p, { now }).next).toBe('none');
    // someone hidden is never something to do
    expect(tableFacts(person('h', { hiddenAt: daysAgo(1) }), { waiting: true, now }).next).toBe('none');
  });

  it('last talked is the newest message either way', () => {
    const f = tableFacts(person('a'), {
      chat: chat('replied', { lastInboundAt: daysAgo(3), lastOutboundAt: daysAgo(12) }),
      now,
    });
    expect(f.lastAt).toBe(daysAgo(3));
    expect(f.last).toBe('week');
    expect(tableFacts(person('b'), { now }).last).toBe('never');
  });

  it('days and meetings read as words', () => {
    expect(dayWords(new Date(2026, 11, 28, 1).toISOString(), now)).toBe('Today');
    expect(dayWords(new Date(2026, 11, 27, 23).toISOString(), now)).toBe('Yesterday');
    expect(dayWords(new Date(2026, 11, 18).toISOString(), now)).toBe('Dec 18');
    expect(dayWords(new Date(2025, 11, 18).toISOString(), now)).toBe('Dec 18, 2025');
    expect(meetingWords(new Date(2026, 11, 29, 9, 30).toISOString(), now)).toBe('Tomorrow, 9:30 AM');
    expect(meetingWords(new Date(2027, 0, 1, 15).toISOString(), now)).toBe('Friday, 3 PM');
    expect(meetingWords(new Date(2027, 0, 9, 11).toISOString(), now)).toBe('Jan 9, 11 AM');
  });
});

describe('the filters', () => {
  const people = [
    person('a', { currentOrganizationRaw: 'Google', strength: 0.8 }),
    person('b', { currentOrganizationRaw: 'Google', strength: 0.1 }),
    person('c', { currentOrganizationRaw: 'Stripe', strength: 0.8 }),
    person('d'),
  ];
  const facts = new Map<string, TableFacts>(people.map((p) => [p.id, tableFacts(p, { now })]));
  const google = facts.get('a')!.company;
  const stripe = facts.get('c')!.company;
  const run = (f: TableFilters) => {
    const { rows, options } = applyTableFilters(people, facts, f);
    return { ids: rows.map((p) => p.id), options };
  };
  const counts = (o: { label: string; count: number }[]) => o.map((x) => `${x.label} ${x.count}`);

  it('two picks in one filter widen it; two filters narrow each other', () => {
    expect(run({}).ids).toEqual(['a', 'b', 'c', 'd']);
    expect(run({ company: [google, stripe] }).ids).toEqual(['a', 'b', 'c']);
    expect(run({ company: [google], close: ['close'] }).ids).toEqual(['a']);
  });

  it('each number is how many a pick would show, so a filter leaves its own picks out of its count', () => {
    const { options } = run({ company: [google] });
    expect(counts(options.company)).toEqual(['Google 2', 'Stripe 1', 'No company 1']);
    expect(counts(options.close)).toEqual(['Close 1', 'Not close yet 1']);
  });

  it('a pick that no longer matches anyone stays in the menu, to be taken off', () => {
    const { ids, options } = run({ company: [stripe], close: ['not'] });
    expect(ids).toEqual([]);
    expect(counts(options.company)).toContain('Stripe 0');
  });
});

describe('the order', () => {
  const people = [
    person('Cy', { currentOrganizationRaw: 'Asana', strength: 0.5 }),
    person('Al', { strength: 0.9 }),
    person('Bo', { currentOrganizationRaw: 'Zoom', strength: 0.1 }),
  ];
  const facts = new Map<string, TableFacts>([
    ['Cy', tableFacts(people[0]!, { chat: chat('replied'), next: step('thank_you'), now })],
    ['Al', tableFacts(people[1]!, { chat: chat('declined'), now })],
    ['Bo', tableFacts(people[2]!, { waiting: true, chat: chat('identified'), now })],
  ]);
  const by = (key: SortKey, flip = false) =>
    [...people].sort(tableOrder(facts, { key, flip })).map((p) => p.id);

  it('starts with who needs the student: an answer owed, then a step, then the rest', () => {
    expect(by(FIRST_SORT.key, FIRST_SORT.flip)).toEqual(['Bo', 'Cy', 'Al']);
  });

  it('turns round, and an empty cell stays last both ways', () => {
    expect(by('name')).toEqual(['Al', 'Bo', 'Cy']);
    expect(by('name', true)).toEqual(['Cy', 'Bo', 'Al']);
    expect(by('company')).toEqual(['Cy', 'Bo', 'Al']);
    expect(by('company', true)).toEqual(['Bo', 'Cy', 'Al']);
    expect(by('close')).toEqual(['Al', 'Cy', 'Bo']);
    // a chat that ended is below every open one
    expect(by('stage')).toEqual(['Cy', 'Bo', 'Al']);
  });
});
