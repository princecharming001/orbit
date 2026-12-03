import type { Edge, Person } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { leaveOutKnown } from '../components/friends/ThroughFriends';
import { companyCounts, groupAlso, viaGroups } from './companyAsks';
import type { FriendRoute } from './friends';
import {
  type CompanyPerson,
  companyPeople,
  isColdDirect,
  ROUTE_FLOOR,
  ROUTE_SCORE_CAP,
  reachGraphFrom,
  reachPersonIn,
  routeBand,
  tieScoreOf,
} from './graph';
import { fitTeams, planPicks } from './targetPlan';
import { chainNote, introChainNote, rankWarmIntros, warmIntrosFor, type WarmIntro } from './warmIntros';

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
  currentOrganizationRaw: 'Stripe',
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
// people the student writes to, in the stored warm-connector pool: they can be asked for an intro
const close = { connectorReason: 'email', connectorStrength: 0.8 } as const;

/** Felix, with the given tie; Mia and Ines are close ties who know him (and Yuki connects Ines to him). */
const network = (felix: number) => {
  const people = [
    person('Felix', { strength: felix, tieScore: Math.round(felix * 100), currentTitle: 'Product Manager' }),
    person('Mia', { strength: 0.8, currentOrganizationRaw: 'Linear', ...close }),
    person('Ines', { strength: 0.82, currentOrganizationRaw: 'Linear', ...close }),
    person('Yuki', { strength: 0, currentOrganizationRaw: 'Linear' }),
    person('Rhea', { strength: 0.6, currentOrganizationRaw: 'Linear', ...close }),
  ];
  const edges = [
    edge('Mia', 'Felix', 0.85),
    edge('Ines', 'Yuki', 0.9),
    edge('Yuki', 'Felix', 0.9),
    edge('Rhea', 'Felix', 0.7),
  ];
  return reachGraphFrom(people, edges, NOW).g;
};

describe('one honest number per tie (MP-01)', () => {
  it('a faint direct tie reads its own tie, never the chance they answer, and sits where its number puts it', () => {
    const paths = reachPersonIn(network(0.12), 'Felix');
    const direct = paths.find((p) => p.hops.length === 1)!;
    // the number the person page shows (12), not a reply probability
    expect(Math.round(direct.score * 100)).toBe(12);
    expect(isColdDirect(direct)).toBe(true);
    // no number is higher than the one before it: a 52 never sits last
    const scores = paths.map((p) => p.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(paths.at(-1)).toBe(direct);
  });

  it('a Light tie that beats the routes is listed before them, by the number it shows', () => {
    const paths = reachPersonIn(network(0.38), 'Felix');
    const scores = paths.map((p) => p.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    const direct = paths.find((p) => p.hops.length === 1)!;
    expect(Math.round(direct.score * 100)).toBe(38);
    expect(paths.some((p) => p.hops.length > 1)).toBe(true);
  });
});

describe('a Warm tie is written to first (MP-02)', () => {
  it('a tie of 44 (Warm) leads, and the routes through others are the other ways in', () => {
    const paths = reachPersonIn(network(0.44), 'Felix');
    expect(paths[0]!.hops.map((h) => h.toId)).toEqual(['Felix']);
    const others = paths.slice(1);
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((p) => p.hops.length > 1)).toBe(true);
    // the heading opens the group once
    expect(others.map((p) => p.other)).toEqual(others.map((_, i) => (i === 0 ? 'first' : 'more')));
    expect(paths[0]!.other).toBeUndefined();
  });

  it('a tie just under Warm (39) is not: the warm route through a friend comes first', () => {
    const paths = reachPersonIn(network(0.12), 'Felix');
    expect(paths[0]!.hops.length).toBeGreaterThan(1);
    expect(paths.some((p) => p.other)).toBe(false);
  });
});

describe('no route reads above the tie the student has, or 100 (MP-03)', () => {
  it('with a Close tie (89) every route through others reads under it, and at most three follow', () => {
    const paths = reachPersonIn(network(0.89), 'Felix');
    expect(Math.round(paths[0]!.score * 100)).toBe(89);
    expect(paths.slice(1).length).toBeLessThanOrEqual(3);
    for (const p of paths.slice(1)) expect(p.score).toBeLessThan(paths[0]!.score);
  });

  it('a route through someone never reads 100, with or without a tie', () => {
    for (const felix of [0, 0.12, 0.89]) {
      for (const p of reachPersonIn(network(felix), 'Felix'))
        if (p.hops.length > 1) expect(p.score).toBeLessThanOrEqual(ROUTE_SCORE_CAP);
    }
  });
});

describe('route words match the number, and the faintest routes are left out (MP-22)', () => {
  it('bands: under 25 a long shot, 25 to 49 possible, 50 and up strong', () => {
    expect(routeBand(0.04)).toBe('long_shot');
    expect(routeBand(0.24)).toBe('long_shot');
    expect(routeBand(0.25)).toBe('possible');
    expect(routeBand(0.43)).toBe('possible');
    expect(routeBand(0.5)).toBe('strong');
  });

  it('every route carries the band its own number reads in', () => {
    for (const p of reachPersonIn(network(0), 'Felix', 5))
      if (p.hops.length > 1) expect(p.band).toBe(routeBand(p.score));
  });

  it('a route under the floor is left out unless all are asked for', () => {
    // Rhea is a faint tie who barely knows him: a route of a few percent
    const weak = reachGraphFrom(
      [
        person('Felix'),
        person('Faint', { strength: 0.2, ...close }),
        person('Mia', { strength: 0.8, ...close }),
      ],
      [edge('Faint', 'Felix', 0.4), edge('Mia', 'Felix', 0.85)],
      NOW,
    ).g;
    const quiet = reachPersonIn(weak, 'Felix', 5);
    const all = reachPersonIn(weak, 'Felix', 5, [], { all: true });
    expect(all.length).toBeGreaterThan(quiet.length);
    expect(quiet.every((p) => p.score >= ROUTE_FLOOR)).toBe(true);
    expect(all.some((p) => p.score < ROUTE_FLOOR)).toBe(true);
    // the Map's "All connections" asks for all of them the same way
    expect(reachPersonIn(weak, 'Felix', 5, [], { pool: 'all' }).length).toBe(all.length);
  });
});

describe('an ask on a longer route is honest about the chain (MP-07)', () => {
  const people = [
    { firstName: 'Yuki', displayName: 'Yuki Khan' },
    { firstName: 'Priya', displayName: 'Priya Lee' },
  ];
  it('names the person who knows the target, not "Ines knows Felix"', () => {
    const note = chainNote([people[0]!], 'Felix')!;
    expect(note).toContain('Yuki Khan');
    expect(note).toMatch(/who knows Felix/);
    expect(note).not.toMatch(/[–—!]/);
  });
  it('a chain of two says each step', () => {
    expect(chainNote(people, 'Felix')).toBe(
      'I think you know Yuki Khan, who knows Priya Lee, who knows Felix.',
    );
  });
  it('says nothing for a route where the first person knows the target', () => {
    expect(chainNote([], 'Felix')).toBeUndefined();
  });
  it('reads a Village chain by its names: You, Ines, Yuki, Felix is an ask to Ines about Felix through Yuki', () => {
    const w = { hops: ['You', 'Ines Rahman', 'Yuki Khan', 'Felix Garcia'], targetPersonId: 'f' };
    expect(introChainNote(w, false)).toContain('Yuki Khan');
    // a company's chain ends on the company
    expect(introChainNote({ ...w, hops: [...w.hops, 'Stripe'] }, true)).toContain('Yuki Khan');
    // two hops: the first person knows them
    expect(
      introChainNote({ hops: ['You', 'Maya Chen', 'Dan Lee'], targetPersonId: 'd' }, false),
    ).toBeUndefined();
  });
});

const intro = (name: string, hops: string[], warmth: number, word: WarmIntro['warmthWord']): WarmIntro => ({
  introducer: { name, personId: name },
  warmth,
  warmthWord: word,
  hops,
  targetPersonId: hops.length > 2 ? 't' : undefined,
  source: 'demo',
});

describe('warm intros are ranked by the shortest chain and leave out the stretches (MP-07, MP-22)', () => {
  // the audit's Stripe panel: Ines through Yuki to Felix (warm) above Maya, who works there (good)
  const ines = intro('Ines', ['You', 'Ines', 'Yuki', 'Felix', 'Stripe'], 0.83, 'warm');
  const maya = intro('Maya', ['You', 'Maya', 'Stripe'], 0.6, 'good');
  const ana = intro('Ana', ['You', 'Ana', 'Dan', 'Stripe'], 0.7, 'warm');
  const far = intro('Zed', ['You', 'Zed', 'A', 'B', 'C', 'Stripe'], 0.3, 'a stretch');

  it('someone who works there, then a two person route, then the three person chain', () => {
    const ranked = rankWarmIntros([ines, ana, maya, far], { company: true });
    expect(ranked.map((w) => w.introducer.name)).toEqual(['Maya', 'Ana', 'Ines']);
  });

  it('a stretch and a chain of more than three hops are left out unless all are asked for', () => {
    expect(rankWarmIntros([far, maya], { company: true }).map((w) => w.introducer.name)).toEqual(['Maya']);
    expect(rankWarmIntros([far, maya], { company: true, all: true }).map((w) => w.introducer.name)).toEqual([
      'Maya',
      'Zed',
    ]);
    const long = intro('Long', ['You', 'L', 'A', 'B', 'T'], 0.8, 'warm');
    expect(rankWarmIntros([long], {})).toEqual([]);
  });

  it('someone the student already knows well gets no intros to them, unless all are asked for', async () => {
    const dana = person('Dana', { strength: 0.84 });
    expect(await warmIntrosFor({ id: 'u' }, { person: dana })).toEqual([]);
    expect(tieScoreOf(dana)).toBe(84);
  });
});

describe('the company plan follows the student’s goals (MP-06)', () => {
  const goals = ['Software Engineering Intern', 'Product Management Intern', 'swe', 'pm'];
  // the student writes to Kenji (a close tie): Pat, an engineer, is a route through him; Sam, in marketing, is a faint
  // tie of their own; Lee is a faint engineer
  const people = [
    person('Kenji', { strength: 0.82, currentOrganizationRaw: 'Lazard', currentTitle: 'Analyst', ...close }),
    person('Pat', { currentTitle: 'Software Engineer' }),
    person('Sam', { currentTitle: 'Marketing Associate', strength: 0.12, tieScore: 12 }),
    person('Lee', { currentTitle: 'Software Engineer', strength: 0.12, tieScore: 12 }),
  ];
  const { g } = reachGraphFrom(people, [edge('Kenji', 'Pat', 0.8)], NOW);
  const atCompany = companyPeople(
    g,
    people.filter((p) => p.currentOrganizationRaw === 'Stripe'),
  );

  it('reads every target role and function as the teams a plan is for', () => {
    expect([...fitTeams({ role: undefined }, goals)].sort()).toEqual(['engineering', 'product']);
    // a posting's own role decides for a job link
    expect([...fitTeams({ role: 'Data Scientist Intern' }, goals)]).toEqual(['data']);
    expect([...fitTeams({ role: undefined })]).toEqual([]);
  });

  it('never picks, or leads with, a faint tie in a function the student is not going for', () => {
    const picks = planPicks({
      people: atCompany,
      chats: [],
      posting: { company: 'Stripe', role: undefined as unknown as string },
      fitRole: goals,
      now: NOW,
      tz: 'UTC',
    });
    expect(picks.steps.some((s) => s.personId === 'Sam')).toBe(false);
    expect(picks.steps[0]!.personId).toBe('Pat');
    expect(picks.steps[0]!.when.kind).toBe('today');
  });

  it('a faint tie leads only when nothing better is there, and then by the number it shows', () => {
    const picks = planPicks({
      people: atCompany.filter((c) => c.person.id !== 'Pat'),
      chats: [],
      posting: { company: 'Stripe', role: undefined as unknown as string },
      fitRole: goals,
      now: NOW,
    });
    expect(picks.steps.map((s) => s.personId)).toEqual(['Lee']);
  });
});

describe('the company page counts, one definition per word (MP-09)', () => {
  const wp = (id: string, strength: number, extra: Partial<Person> = {}) =>
    person(id, { strength, tieScore: Math.round(strength * 100), interactionCount: 3, ...extra });
  const people = [
    wp('Dana', 0.68, { isAlumni: true }),
    wp('Amara', 0.44),
    wp('Faint1', 0.12),
    wp('Faint2', 0.19),
    person('Kenji', { strength: 0.8, currentOrganizationRaw: 'Lazard', ...close }),
    person('Priya'),
  ];
  const { g } = reachGraphFrom(people, [edge('Kenji', 'Priya', 0.8)], NOW);
  const here = people.filter((p) => p.currentOrganizationRaw === 'Stripe');
  const list = companyPeople(g, here);
  const reach = {
    direct: here.filter((p) => p.strength > 0).map((p) => ({ person: p, strength: p.strength })),
    people: list,
  };

  it('"you know" is any tie, "warm" a Warm tie or closer, "through someone" a route past the first hop', () => {
    expect(companyCounts(reach)).toEqual({ known: 4, warm: 2, through: 1, alumni: 1 });
  });

  it('a faint tie is not counted as someone the student writes to as a known tie', () => {
    const faint = list.find((c) => c.person.id === 'Faint1')!;
    expect(faint.route.kind).toBe('direct');
    // its score is its tie (12), so it never beats a Warm tie as the page's best route
    expect(Math.round(faint.route.score * 100)).toBe(12);
    const best = list.reduce((b, c) => (c.route.path && c.route.score > b.route.score ? c : b), list[0]!);
    expect(['Dana', 'Amara', 'Kenji']).toContain(best.person.id);
  });
});

describe('one ask for the person who is the way in to several (MP-26)', () => {
  const row = (id: string, via: string | undefined, score: number): CompanyPerson =>
    ({
      person: person(id),
      team: 'engineering',
      alum: false,
      action: via ? 'ask' : 'write',
      route: {
        kind: via ? 'warm' : 'direct',
        score,
        via: via ? { id: via, name: via } : undefined,
        path: { hops: [{ fromId: 'user', toId: via ?? id, weight: 0.5, type: 'strength', text: '' }] },
        line: '',
      },
    }) as unknown as CompanyPerson;

  it('gathers three or more asks to one person into one item at the place of the first, best route first', () => {
    const rows = [
      row('A', 'Maya', 0.2),
      row('B', undefined, 0.5),
      row('C', 'Maya', 0.4),
      row('D', 'Maya', 0.3),
      row('E', 'Ines', 0.3),
    ];
    const items = viaGroups(rows);
    expect(items).toHaveLength(3);
    expect('group' in items[0]! && items[0]!.group.map((c) => c.person.id)).toEqual(['C', 'D', 'A']);
    expect('c' in items[1]! && items[1]!.c.person.id).toBe('B');
    expect('c' in items[2]! && items[2]!.c.person.id).toBe('E');
  });

  it('keeps two asks to one person as two rows', () => {
    expect(viaGroups([row('A', 'Maya', 0.2), row('C', 'Maya', 0.4)]).every((i) => 'c' in i)).toBe(true);
  });

  it('the ask names the others, with no dash', () => {
    expect(groupAlso([])).toBeUndefined();
    expect(groupAlso([row('D', 'Maya', 0.3), row('A', 'Maya', 0.2)])).toBe(
      'I would also be glad to meet D Lee and A Lee, whichever is easiest for you.',
    );
    const many = groupAlso(['A', 'B', 'C', 'D', 'E', 'F'].map((id) => row(id, 'Maya', 0.2)))!;
    expect(many).toContain('and 2 more');
    expect(many).not.toMatch(/[–—!]/);
  });
});

describe('Through friends leaves out people the student already knows well (MP-10)', () => {
  const route = (nodeId: string, personId?: string): FriendRoute =>
    ({
      pathId: `p:${nodeId}`,
      friend: { userId: 'f', name: 'Ana Lee', first: 'Ana' },
      target: { nodeId, name: nodeId, first: nodeId, ...(personId ? { personId } : {}) },
    }) as unknown as FriendRoute;

  it('drops a Warm tie or closer, keeps a faint one and someone the student does not have', () => {
    const own = new Map([
      ['maya', person('Maya', { id: 'maya', strength: 0.76 })],
      ['warm', person('Warm', { id: 'warm', strength: 0.4 })],
      ['faint', person('Faint', { id: 'faint', strength: 0.12 })],
    ]);
    const kept = leaveOutKnown(
      [route('n1', 'maya'), route('n2', 'warm'), route('n3', 'faint'), route('n4')],
      own,
    );
    expect(kept.map((r) => r.target.nodeId)).toEqual(['n3', 'n4']);
  });
});
