/**
 * The strongest ways into a company (engine/waysIn.ts): the one ranked list the Map's "Best ways in" and "Plan my way
 * in" both read. Writing to someone close and an introduction through someone close are on one scale, the number the
 * route's ring shows; a person is there once; someone the student is only connected to is never a best way in while a
 * warmer one exists.
 */
import type { Edge, Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { MAX_BRIDGE_USES } from '../../../../supabase/functions/_shared/sourcing/warmth';
import { type CompanyPerson, companyPeople, reachGraphFrom } from './graph';
import { planPicks } from './targetPlan';
import { belowWays, showMore, shownAtFirst, strongestWaysIn, WAYS_SHOWN } from './waysIn';

const NOW = new Date('2026-10-20T15:00:00Z');

const person = (id: string, extra: Partial<Person> = {}): Person => ({
  id,
  userId: 'u',
  displayName: `${id} Lee`,
  firstName: id,
  lastName: 'Lee',
  nameNormalized: `${id.toLowerCase()} lee`,
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: '',
  updatedAt: '',
  currentOrganizationRaw: 'Google',
  ...extra,
});
const edge = (a: string, b: string, w = 0.7): Edge => ({
  id: `${a}|${b}`,
  userId: 'u',
  personAId: a,
  personBId: b,
  type: 'co_tenure',
  weight: w,
  confidence: 0.9,
  kinds: ['co_tenure'],
  evidence: {},
});
// someone the student really knows (the stored warm-connector pool): only they may start a route
const close = { connectorReason: 'email', connectorStrength: 0.75 } as const;
const connected = { linkedinConnectedOn: '2026-01-10', strength: 0.05 } as const;

// made-up people at the company, with the route the Map would show for each
const made = (
  id: string,
  kind: 'direct' | 'warm' | 'cold',
  score: number,
  via?: string,
  extra: Partial<Person> = {},
): CompanyPerson => ({
  person: person(id, extra),
  team: 'engineering',
  alum: false,
  route: {
    kind,
    score,
    line:
      kind === 'warm'
        ? `via ${via}`
        : kind === 'direct'
          ? `You know ${id}`
          : 'No one you know knows them yet',
    via: via ? { id: via, name: via } : undefined,
  },
  action: kind === 'warm' ? 'ask' : kind === 'direct' ? 'write' : 'save',
});
const order = (people: CompanyPerson[]) => strongestWaysIn(people).ways.map((w) => w.entry.person.id);

describe('the strongest ways into a company, one ranked list', () => {
  it('a warm direct tie comes first, above a weak two-step route', () => {
    const w = strongestWaysIn([made('Shrey', 'warm', 0.22, 'Yash'), made('Nishita', 'direct', 0.45)]);
    expect(w.ways.map((x) => [x.entry.person.id, x.kind])).toEqual([
      ['Nishita', 'direct'],
      ['Shrey', 'intro'],
    ]);
    expect(w.warm).toBe(2);
  });

  it('a strong intro is above a faint direct tie, and above a weaker warm tie: one scale', () => {
    const people = [
      made('Faint', 'direct', 0.12),
      made('Warm', 'direct', 0.45),
      made('Shrey', 'warm', 0.6, 'Yash'),
    ];
    expect(order(people)).toEqual(['Shrey', 'Warm', 'Faint']);
    const w = strongestWaysIn(people);
    // the faint tie is a way in, but not one that leads
    expect(w.ways.at(-1)).toMatchObject({ kind: 'direct', slight: true });
    expect(w.warm).toBe(2);
  });

  it('a faint direct tie is never above a route through someone, however weak the route', () => {
    // the route reads 16 and the tie 30: the tie is still someone the student has not really talked with
    expect(order([made('Light', 'direct', 0.3), made('Shrey', 'warm', 0.16, 'Yash')])).toEqual([
      'Shrey',
      'Light',
    ]);
  });

  it('writing to someone yourself comes before an intro of the same strength', () => {
    expect(order([made('Shrey', 'warm', 0.5, 'Yash'), made('Nishita', 'direct', 0.5)])).toEqual([
      'Nishita',
      'Shrey',
    ]);
  });

  it('a person is in the list once, and someone with no way to them is not in it', () => {
    const twice = made('Shrey', 'warm', 0.4, 'Yash');
    const w = strongestWaysIn([twice, { ...twice }, made('Omar', 'cold', 0)]);
    expect(w.ways).toHaveLength(1);
  });

  it('shows three at most at first, and only ways that lead', () => {
    const many = ['A', 'B', 'C', 'D', 'E'].map((id, i) => made(id, 'direct', 0.9 - i * 0.1));
    expect(shownAtFirst(strongestWaysIn(many))).toBe(WAYS_SHOWN);
    expect(order(many).slice(0, 3)).toEqual(['A', 'B', 'C']);
    // one warm tie and four people only connected to: one card, not three
    const oneWarm = [made('A', 'direct', 0.6), ...['B', 'C', 'D', 'E'].map((id) => made(id, 'direct', 0.12))];
    expect(shownAtFirst(strongestWaysIn(oneWarm))).toBe(1);
  });

  it('nothing warm falls back: no way leads, and the slight ties are all there is', () => {
    const w = strongestWaysIn([made('B', 'direct', 0.12), made('C', 'direct', 0.2), made('Omar', 'cold', 0)]);
    expect(w.warm).toBe(0);
    expect(shownAtFirst(w)).toBe(0);
    expect(w.ways.map((x) => x.entry.person.id)).toEqual(['C', 'B']);
    expect(strongestWaysIn([])).toEqual({ ways: [], warm: 0 });
  });

  it('each introducer leads once, then their other routes, a few at most (MAX_BRIDGE_USES)', () => {
    const people = [
      made('A1', 'warm', 0.5, 'Ana'),
      made('A2', 'warm', 0.48, 'Ana'),
      made('A3', 'warm', 0.46, 'Ana'),
      made('A4', 'warm', 0.44, 'Ana'),
      made('A5', 'warm', 0.42, 'Ana'),
      made('B1', 'warm', 0.3, 'Bo'),
      made('Dana', 'direct', 0.41),
    ];
    // Ana's best route, the tie of the student's own and Bo's route lead; then Ana's next two; the rest are left out
    expect(order(people)).toEqual(['A1', 'Dana', 'B1', 'A2', 'A3']);
    expect(order(people).filter((id) => id.startsWith('A'))).toHaveLength(MAX_BRIDGE_USES);
  });
});

describe('the ways in from a real network', () => {
  // Nishita works there and the student writes to her; Yash (elsewhere) is close and knows Shrey and Felix there;
  // Felix and Dana are LinkedIn connections the student never talked to
  const nishita = person('Nishita', { strength: 0.72, currentTitle: 'Software Engineer', ...close });
  const yash = person('Yash', { strength: 0.8, currentOrganizationRaw: 'Ramp', ...close });
  const shrey = person('Shrey', { currentTitle: 'Product Manager' });
  const felix = person('Felix', { currentTitle: 'Designer', ...connected });
  const dana = person('Dana', { currentTitle: 'Recruiter', ...connected });
  const { g } = reachGraphFrom(
    [nishita, yash, shrey, felix, dana],
    [edge('Yash', 'Shrey', 0.8), edge('Yash', 'Felix', 0.75)],
    NOW,
  );
  const there = companyPeople(g, [nishita, shrey, felix, dana]);
  const w = strongestWaysIn(there);

  it('mixes writing to someone close and intros through someone close, strongest first', () => {
    expect(w.ways.map((x) => [x.entry.person.id, x.kind, x.slight])).toEqual([
      ['Nishita', 'direct', false],
      ['Shrey', 'intro', false],
      ['Felix', 'intro', false],
      ['Dana', 'direct', true],
    ]);
    expect(w.warm).toBe(3);
    // the numbers are the routes' own: never a higher one under a lower one among the ways that lead
    const lead = w.ways.slice(0, 2).map((x) => x.score);
    expect(lead[0]).toBeGreaterThan(lead[1]!);
    // every route through someone starts with someone the student really knows
    for (const x of w.ways.filter((y) => y.kind === 'intro'))
      expect(x.entry.route.path!.hops[0]!.toId).toBe('Yash');
  });

  it('someone reached through an introducer is there once, by their stronger path', () => {
    expect(w.ways.filter((x) => x.entry.person.id === 'Felix')).toHaveLength(1);
  });

  it('"Plan my way in" starts with the same first path, and takes the same three in the same order', () => {
    const picks = planPicks({ people: there, chats: [], posting: { company: 'Google', role: '' }, now: NOW });
    const top = w.ways.slice(0, 3).map((x) => x.entry.person.id);
    expect(picks.steps[0]!.personId).toBe(top[0]);
    expect(picks.steps[0]!.when.kind).toBe('today');
    expect(picks.steps.map((s) => s.personId)).toEqual(top);
    // the first move is the route the panel's first card draws
    expect(picks.steps[0]!.route).toMatchObject({ kind: 'direct', score: w.ways[0]!.score });
    expect(picks.steps[1]!.route).toMatchObject({ kind: 'warm', viaId: 'Yash' });
    expect(picks.steps[1]!.draft).toBe('intro_request');
  });

  it('in the plan too, an intro path beats a faint direct tie', () => {
    // without Nishita: the route through Yash leads, and Dana (only connected to) is the last fallback
    const picks = planPicks({
      people: there.filter((c) => c.person.id !== 'Nishita'),
      chats: [],
      posting: { company: 'Google', role: '' },
      now: NOW,
    });
    expect(picks.steps.map((s) => [s.personId, s.route.kind])).toEqual([
      ['Shrey', 'warm'],
      ['Felix', 'warm'],
      ['Dana', 'direct'],
    ]);
    expect(picks.steps[0]!.draft).toBe('intro_request');
  });

  it('a faint tie is the plan only when nothing better is there', () => {
    const picks = planPicks({
      people: there.filter((c) => c.person.id === 'Dana'),
      chats: [],
      posting: { company: 'Google', role: '' },
      now: NOW,
    });
    expect(picks.steps.map((s) => s.personId)).toEqual(['Dana']);
  });

  it('someone already in the pipeline is out of the plan, and the next way in moves up', () => {
    const picks = planPicks({
      people: there,
      chats: [{ personId: 'Nishita', stage: 'replied', updatedAt: '2026-10-15T15:00:00Z' }],
      posting: { company: 'Google', role: '' },
      now: NOW,
    });
    expect(picks.steps[0]!.personId).toBe('Shrey');
    expect(picks.inPipeline.map((x) => x.personId)).toEqual(['Nishita']);
  });

  it('a big company: people not looked at yet are marked, and a deeper look finds their ways in', () => {
    // only the most reachable person past the ones the student knows gets a route at first
    const first = companyPeople(g, [nishita, shrey, felix, dana], 'close', 1);
    expect(first.filter((c) => c.route.unrouted)).toHaveLength(2);
    expect(strongestWaysIn(first).ways).toHaveLength(2);
    // "Show more ways in" at the end of the list looks at the rest
    const deeper = companyPeople(g, [nishita, shrey, felix, dana], 'close', 3);
    expect(deeper.filter((c) => c.route.unrouted)).toHaveLength(0);
    expect(strongestWaysIn(deeper).ways).toHaveLength(4);
    // someone with no way to them at all is cold, and not waiting on a look
    const omar = person('Omar');
    const { g: g2 } = reachGraphFrom([nishita, omar], [], NOW);
    expect(companyPeople(g2, [nishita, omar]).find((c) => c.person.id === 'Omar')!.route).toMatchObject({
      kind: 'cold',
    });
    expect(companyPeople(g2, [nishita, omar]).some((c) => c.route.unrouted)).toBe(false);
  });
});

describe('"Show more ways in"', () => {
  it('brings three more each press, and all of the rest when only one would be left', () => {
    expect(showMore(3, 10)).toBe(6);
    expect(showMore(6, 10)).toBe(10);
    expect(showMore(3, 5)).toBe(5);
    expect(showMore(3, 7)).toBe(7);
    expect(showMore(3, 8)).toBe(6);
    expect(showMore(1, 2)).toBe(2);
  });
});

describe('the lists under the cards', () => {
  it('whoever a card shows comes last, the rest keep their order', () => {
    const list = ['a', 'b', 'c', 'd'].map((id) => ({ person: { id } }));
    expect(belowWays(list, ['a', 'c']).map((d) => d.person.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(belowWays(list, []).map((d) => d.person.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});
