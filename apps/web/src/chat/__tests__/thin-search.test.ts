/**
 * A search of a small network that finds fewer than five people goes on by itself: the people friends and groups can
 * introduce, then new people, each group said for what it is, and never a table of one. Here: what the card is, what
 * the model reads and is told to do next for zero, one, three and six people found, and the friends' list itself.
 */
import type { FriendCloseness, Person, User } from '@orbit/core';
import {
  lintSpec,
  type QuerySpec,
  SENIORITIES,
  type SearchSeniority,
  TITLE_FAMILIES,
} from '@orbit/core/search';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const llm = vi.hoisted(() => ({ judge: vi.fn() }));
vi.mock('../../integrations/anthropic', async (orig) => ({
  ...(await orig<typeof import('../../integrations/anthropic')>()),
  claudeReachable: () => true,
  llmSearchJudge: llm.judge,
}));
const through = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock('../../engine/networkSearch/through', async (orig) => {
  const real = await orig<typeof import('../../engine/networkSearch/through')>();
  through.search.mockImplementation(real.searchThrough);
  return { ...real, searchThrough: through.search };
});

import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { explainInSet, getSet, resetSearchSetsForTests } from '../../engine/networkSearch';
import { resetSearchDataForTests } from '../../engine/networkSearch/data';
import { resetDocsForTests } from '../../engine/networkSearch/docs';
import { readGrowSaid, resetGrowForTests } from '../../engine/networkSearch/grow';
import {
  aboutOf,
  exactlyOf,
  nobodyKnown,
  partsOf,
  peopleOf,
  topicOf,
  wantedOf,
  widenedLine,
} from '../../engine/networkSearch/ladder';
import {
  keepThrough,
  resetThroughForTests,
  type ThroughResult,
  throughCheck,
  throughOfSet,
} from '../../engine/networkSearch/through';
import { flushQueue } from '../../engine/serverSync';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { leaveFakeApi, signInToFakeApi } from '../../test/account';
import {
  type FakeFriendShare,
  type FakeOrbitApi,
  fakeFriend,
  withSchoolGroup,
} from '../../test/fakeOrbitApi';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, routeUtterance } from '../agent/router';
import type { ThreadContext } from '../agent/routerThread';
import { compileSearch } from '../agent/searchCompile';
import { execute, modelResult, registry } from '../registry';
import { askedFor, bandTableRows, resetTurnSearchesForTests, THROUGH_WAIT_MS } from '../tools/search';
import type { ResultEnvelope } from '../types';
import { makeCtx } from './helpers';

const ANA = 'u_ana';
const at = '2026-11-20T12:00:00.000Z';
const DENVER = 'Denver, Colorado, United States';
const BOSTON = 'Boston, Massachusetts, United States';

let api: FakeOrbitApi;
let user: User;

const NAMES = ['Ines Calder', 'Theo Marsh', 'Lena Voss', 'Omar Finch', 'Ruth Abley', 'Caleb Stroud'];

/** The student's own recruiters, `n` of them, and a few people who are not. */
async function seed(n: number, over: (i: number) => Partial<Person> = () => ({})): Promise<void> {
  const row = (id: string, name: string, title: string, org: string, more: Partial<Person> = {}) =>
    ({
      id,
      userId: user.id,
      displayName: name,
      firstName: name.split(' ')[0],
      lastName: name.split(' ')[1],
      nameNormalized: name.toLowerCase(),
      emails: [],
      relationshipType: 'unknown',
      strength: 0.5,
      interactionCount: 0,
      sources: ['linkedin'],
      isHuman: true,
      tags: [],
      createdAt: at,
      updatedAt: at,
      headline: `${title} at ${org}`,
      currentTitle: title,
      currentOrganizationRaw: org,
      ...more,
    }) as unknown as Person;
  await db.people.bulkPut([
    ...Array.from({ length: n }, (_, i) =>
      row(`r${i}`, NAMES[i]!, 'Technical Recruiter', `Brightpan ${i}`, over(i)),
    ),
    row('x1', 'Gus Harrow', 'Barista', 'Coppermill'),
    row('x2', 'Nell Irving', 'Nurse', 'Saltmarsh Clinic'),
  ]);
}

function shared(
  id: string,
  displayName: string,
  title: string,
  company: string,
  over: Partial<FakeFriendShare> = {},
): FakeFriendShare {
  return {
    personId: id,
    displayName,
    title,
    company,
    companyDomain: null,
    linkedinSlug: displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    school: null,
    isAlumni: false,
    photoUrl: null,
    closeness: 1,
    ...over,
  };
}

/** Ana, a friend, sharing `n` recruiters and someone who is not one. */
function ana(n: number): void {
  api.state.friends.push(
    fakeFriend({
      userId: ANA,
      name: 'Ana Quill',
      people: [
        ...Array.from({ length: n }, (_, i) =>
          shared(`a${i}`, `Friend${i} Tarrow`, 'University Recruiter', `Pebble ${i}`, {
            closeness: (i === 0 ? 3 : 2) as FriendCloseness,
          }),
        ),
        shared('z', 'Zed Ulmer', 'Nurse', 'Coppermill'),
      ],
    }),
  );
}

type Payload = {
  setId: string;
  network?: number;
  widen?: { label: string; adds: number }[];
  throughFriends?: { count: number; people?: Record<string, unknown>[]; notChecked?: string[] };
  nextStep?: string;
  available?: boolean;
  replyStyle: string;
  counts: { strong: number; likely: number };
  rows: { name: string }[];
};
const payload = (env: ResultEnvelope, tool = 'search_network') =>
  (modelResult(tool, env) as { data: Payload }).data;

/** A search that found nobody: the same table, holding only the closest people, each with why it is there. */
function onlyClosest(ui: unknown) {
  const u = ui as {
    fallback?: { rows: { person: { id: string } }[] }[];
    table?: { result: { rows: { personId?: string; aside?: string; match: number }[] } };
  };
  const closest = [...new Set((u.fallback ?? []).flatMap((s) => s.rows.map((r) => r.person.id)))];
  if (!closest.length) {
    expect(u.table).toBeUndefined();
    return;
  }
  expect(u.table!.result.rows.map((r) => r.personId)).toEqual(closest);
  for (const r of u.table!.result.rows) {
    expect(r.aside).toBeTruthy();
    // never read as a match: under every "likely" one
    expect(r.match).toBeLessThanOrEqual(60);
  }
}

async function search(input: Record<string, unknown>, said?: string) {
  const env = await execute('search_network', input, makeCtx(user, { caller: 'llm', said }));
  // never a table of one, whatever was asked
  if (env.kind === 'people_table') {
    const ui = (env.data as { ui: { rows: { band: string }[]; table?: { result: { rows: unknown[] } } } }).ui;
    expect(ui.table?.result.rows.length).not.toBe(1);
    // the card leaves out who could not be checked
    expect(ui.rows.filter((r) => r.band === 'strong' || r.band === 'likely')).not.toHaveLength(1);
  }
  const d = payload(env);
  expect(`${env.summary} ${d.nextStep ?? ''} ${d.replyStyle}`).not.toMatch(/[—–!]/);
  return { env, d };
}
const REACH = { ask: 'recruiters to talk to', roles: ['recruiters'] };
const LOOKUP = { ask: 'which recruiters do I know', roles: ['recruiters'] };
const more = (setId: string, said?: string) =>
  execute('search_network_more', { setId, action: 'friends' }, makeCtx(user, { caller: 'llm', said }));
const asked = () => api.calls.filter((c) => c.route === '/friends/find').length;

beforeEach(async () => {
  await wipeDatabase();
  resetSearchSetsForTests();
  resetSearchDataForTests();
  resetDocsForTests();
  resetThroughForTests();
  resetTurnSearchesForTests();
  through.search.mockClear();
  llm.judge.mockReset();
  ({ api, user } = await signInToFakeApi());
});
afterEach(async () => {
  await flushQueue().catch(() => undefined);
  await leaveFakeApi();
});

const FRIENDS_STEP = (id: string) =>
  `In this same turn, without asking, call search_network_more with setId "${id}" and action "friends"`;

describe('how a thin search goes on', () => {
  it('nobody found: the fallback card, friends first, then new people without asking', async () => {
    await seed(0);
    ana(2);
    const { env, d } = await search(LOOKUP);
    expect(env.kind).toBe('people_table');
    // nobody fits: the same table, with the closest people only, each saying why it is there
    onlyClosest((env.data as { ui: unknown }).ui);
    expect(JSON.stringify((env.data as { ui: unknown }).ui)).not.toContain('Tarrow');
    expect(d.network).toBe(2);
    expect(d.throughFriends).toEqual({
      count: 2,
      people: [
        {
          name: 'Friend0 Tarrow',
          title: 'University Recruiter',
          company: 'Pebble 0',
          via: 'Ana',
          viaKind: 'friend',
        },
        {
          name: 'Friend1 Tarrow',
          title: 'University Recruiter',
          company: 'Pebble 1',
          via: 'Ana',
          viaKind: 'friend',
        },
      ],
    });
    expect(d.nextStep!.startsWith(FRIENDS_STEP(d.setId))).toBe(true);
    // nobody at all: new people run whatever the words were
    expect(d.nextStep).toMatch(/without asking, call find_people/);
    expect(d.nextStep!.indexOf('search_network_more')).toBeLessThan(d.nextStep!.indexOf('find_people'));
    expect(d.nextStep).toMatch(/the friends' people first, then the new people/);
  });

  it('one found: a sentence and no card, friends first, then new people', async () => {
    await seed(1);
    ana(1);
    const { env, d } = await search(REACH);
    expect(env.kind).toBe('text');
    expect(env.summary).toBe(
      'Ines Calder is the one person you know who fits: Technical Recruiter at Brightpan 0.',
    );
    expect(d.network).toBe(3);
    expect(d.rows.map((r) => r.name)).toEqual(['Ines Calder']);
    expect(d.throughFriends?.count).toBe(1);
    expect(d.nextStep).toBe(
      `${FRIENDS_STEP(d.setId)}: it shows the people friends and groups can introduce. Then, without asking, call find_people with the same ask (purpose, query, and the organization, school or topic). Keep the groups apart in words: who they know, who a friend can introduce, who is new to them.`,
    );
  });

  it('three found: the table, the count said once, and only an offer when they asked who they know', async () => {
    await seed(3);
    const { env, d } = await search(LOOKUP);
    expect(env.kind).toBe('people_table');
    expect(
      (env.data as { ui: { table: { result: { rows: unknown[] } } } }).ui.table.result.rows,
    ).toHaveLength(3);
    expect(d.replyStyle).toMatch(/Only 3 fit: say that once, plainly, with no apology/);
    // nobody shares with them: friends are not promised
    expect(d).not.toHaveProperty('throughFriends.count');
    expect(d.nextStep).toBe(
      'Offer once, in one short question at the end, to find new people beyond their network (find_people).',
    );
    expect((await search(REACH)).d.nextStep).toMatch(/^In this same turn, without asking, call find_people/);
  });

  it('friends bring it to five: no new people are looked for', async () => {
    await seed(3);
    ana(2);
    const { d } = await search(REACH);
    expect(d.nextStep).toMatch(/action "friends"/);
    expect(d.nextStep).not.toMatch(/find_people/);
  });

  it('friends share but nobody fits: the model is told so, and not sent to them', async () => {
    await seed(3);
    ana(0);
    const { d } = await search(REACH);
    expect(d.throughFriends).toEqual({ count: 0 });
    expect(d.nextStep).not.toMatch(/friends/);
  });

  it('six found: as before, nothing added and nobody else asked', async () => {
    await seed(6);
    ana(2);
    const { env, d } = await search(REACH);
    expect(env.kind).toBe('people_table');
    for (const k of ['network', 'widen', 'throughFriends', 'nextStep'] as const)
      expect(d[k], k).toBeUndefined();
    expect(d.replyStyle).not.toMatch(/Only \d+ fit/);
    expect(asked()).toBe(0);
  });

  it('what widening would bring is one tap answer, in the one question', async () => {
    await seed(6, (i) => ({ location: i < 2 ? DENVER : BOSTON }));
    const { d } = await search({ ...LOOKUP, ask: 'recruiters I know in Denver', places: ['Denver'] });
    expect(d.widen).toEqual([{ label: 'any city', adds: 4 }]);
    expect(d.nextStep).toContain(
      `"4 more without the city" can be a tap answer to that same question; if picked, call search_network with refine "${d.setId}" and only that filter changed.`,
    );
    const reach = await search({ ...REACH, places: ['Denver'] });
    expect(reach.d.nextStep).toMatch(/can be a tap answer to your one closing question/);
  });

  it('a classmate is named by the group', async () => {
    await seed(1);
    const g = withSchoolGroup(api, 'berkeley', { joined: true, members: [{ name: 'Sol Reddick' }] });
    g.members[0]!.people = [shared('s1', 'Gil Underhay', 'Recruiter', 'Saltmarsh')];
    const { d } = await search(REACH);
    expect(d.throughFriends?.people?.[0]).toMatchObject({ via: 'Sol', viaKind: 'Berkeley' });
    const list = await more(d.setId);
    expect((list.data as { ui: { title: string } }).ui.title).toBe(
      'People your friends and groups can introduce',
    );
    expect(payload(list, 'search_network_more').replyStyle).toMatch(/ask_friend_for_intro cannot ask them/);
  });

  type Listed = { ui: { items: Record<string, unknown>[] } };
  type Asked = { people: Record<string, unknown>[] };

  it('someone only a classmate knows: no link or ids that work for friends alone, and how to ask', async () => {
    await seed(1);
    const g = withSchoolGroup(api, 'berkeley', { joined: true, members: [{ name: 'Sol Reddick' }] });
    g.members[0]!.people = [shared('s1', 'Gil Underhay', 'Recruiter', 'Saltmarsh')];
    const env = await more((await search(REACH)).d.setId);
    expect((env.data as Listed).ui.items[0]).toMatchObject({
      text: 'Gil Underhay',
      chip: 'via Sol · Berkeley',
      href: '/friends',
    });
    const [p] = (payload(env, 'search_network_more') as unknown as Asked).people;
    expect(p).toMatchObject({
      viaKind: 'Berkeley',
      howToAsk: 'On the Friends page, open the Berkeley group and press Ask beside Sol Reddick.',
    });
    expect(p).not.toHaveProperty('friendUserId');
    expect(p).not.toHaveProperty('targetId');
  });

  it('someone a friend and a classmate both know: the friend is asked', async () => {
    await seed(1);
    ana(1);
    const g = withSchoolGroup(api, 'berkeley', { joined: true, members: [{ name: 'Sol Reddick' }] });
    // the same person by their public profile, and the classmate knows them better
    g.members[0]!.people = [
      shared('s1', 'Friend0 Tarrow', 'University Recruiter', 'Pebble 0', { closeness: 3 }),
    ];
    const env = await more((await search(REACH)).d.setId);
    const { items } = (env.data as Listed).ui;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ chip: 'via Ana', href: `/friends?ask=${ANA}&target=a0` });
    const [p] = (payload(env, 'search_network_more') as unknown as Asked).people;
    expect(p).toMatchObject({ via: 'Ana Quill', friendUserId: ANA, targetId: 'a0' });
    expect(p).not.toHaveProperty('howToAsk');
  });

  it('a must-have criterion still goes on to new people, and never to friends, who cannot be read for it', async () => {
    await seed(3);
    ana(2);
    // the reader says yes to the first recruiter and does not know the others
    llm.judge.mockImplementation(
      async (_s: string, build: (w: (t: string, s: string) => string) => string) => ({
        people: build((_t, s) => s)
          .split(/\n(?=P\d+ \(answer )/)
          .filter((b) => /^P\d+ \(answer /.test(b))
          .map((b) => ({
            person: /^P\d+/.exec(b)![0],
            answers: /\(answer ([^)]*)\)/
              .exec(b)![1]!
              .split(', ')
              .map((question) =>
                b.includes('Brightpan 0')
                  ? { question, answer: 'yes', quote: 'Brightpan 0' }
                  : { question, answer: 'unknown', quote: null },
              ),
          })),
      }),
    );
    const { env, d } = await search({ ...REACH, criteria: ['hires interns'] });
    expect(env.kind).toBe('text');
    expect(env.summary).toMatch(/^Ines Calder is the one person/);
    expect(d.throughFriends).toBeUndefined();
    expect(asked()).toBe(0);
    expect(d.nextStep).toMatch(/^In this same turn, without asking, call find_people/);
  });

  it('a criterion nobody could read: nobody is counted as found', async () => {
    await seed(3);
    llm.judge.mockResolvedValue(undefined);
    const { d } = await search({ ...REACH, criteria: ['hires interns'] });
    expect(d.nextStep).toMatch(/find_people/);
    expect(d.replyStyle).not.toMatch(/Only \d+ fit/);
  });
});

describe('people nobody has read against a must-have', () => {
  type Ui = {
    setId: string;
    rows: { person: { id: string }; band: string }[];
    table?: { result: { rows: unknown[] } };
    fallback?: unknown[];
  };
  /** A reader that answers the same for everyone but the people named, who get a yes with their own words. */
  const reader = (yes: RegExp) =>
    llm.judge.mockImplementation(
      async (_s: string, build: (w: (t: string, s: string) => string) => string) => ({
        people: build((_t, s) => s)
          .split(/\n(?=P\d+ \(answer )/)
          .filter((b) => /^P\d+ \(answer /.test(b))
          .map((b) => ({
            person: /^P\d+/.exec(b)![0],
            answers: /\(answer ([^)]*)\)/
              .exec(b)![1]!
              .split(', ')
              .map((question) => {
                const quote = yes.exec(b)?.[0];
                return quote ? { question, answer: 'yes', quote } : { question, answer: 'no', quote: null };
              }),
          })),
      }),
    );
  /** 320 people, more than one search reads. */
  const crowd = async () => {
    await seed(0);
    const [one] = await db.people.toArray();
    await db.people.clear();
    await db.people.bulkPut(
      Array.from({ length: 320 }, (_, i) => ({
        ...one!,
        id: `c${i}`,
        displayName: `Pat Number${i}`,
        firstName: 'Pat',
        lastName: `Number${i}`,
        nameNormalized: `pat number${i}`,
        headline: `Barista at Coppermill ${i}`,
        currentOrganizationRaw: `Coppermill ${i}`,
        strength: 0.9 - i / 1000,
      })),
    );
  };
  const HIRING = { ask: 'anyone hiring', criteria: ['is hiring'] };

  it('nobody found among the ones read: never "nobody", nobody unread is listed, and there is a way on', async () => {
    await crowd();
    reader(/never this/);
    const { env, d } = await search(HIRING);
    const ui = (env.data as { ui: Ui }).ui;
    expect(d.counts.strong + d.counts.likely).toBe(0);
    onlyClosest(ui);
    // who was read and told nothing stays in the data as unchecked, which the card never draws
    expect(ui.rows.filter((r) => r.band !== 'unchecked')).toEqual([]);
    for (const r of ui.rows)
      expect(
        explainInSet(ui.setId, r.person.id)!.checks.some((c) => c.evidence === 'not checked yet'),
        r.person.id,
      ).toBe(false);
    expect(d.nextStep).toMatch(/without asking, .*find_people/);
    expect(env.summary).toMatch(/^I could not check everyone for that yet\./);
    expect(`${env.summary} ${d.nextStep}`).not.toMatch(/Nobody (?:I can see|the student knows|you know)/);
    expect(d.nextStep).toMatch(/not everyone could be checked for that yet: say so, never that nobody fits/);
    expect(d.replyStyle).toContain('Not everyone could be checked for this');
    // the card's own tab reads the kept set: nobody unread there either
    expect(await bandTableRows(ui.setId, 'likely')).toEqual([]);
    // and asked about one of them, the answer is not "likely matches"
    const unread = getSet(ui.setId)!.result.rows.find((r) => r.checks.some((c) => c.unread))!;
    const why = await execute(
      'search_network_more',
      { setId: ui.setId, action: 'explain', personId: unread.id },
      makeCtx(user, { caller: 'llm' }),
    );
    expect(why.summary).toMatch(/could not be checked/);
  });

  it('reading further says nobody else fits, and lists the ones who do wherever they stand', async () => {
    await crowd();
    reader(/never this/);
    const { d } = await search(HIRING);
    const next = () =>
      execute('search_network_more', { setId: d.setId, action: 'more' }, makeCtx(user, { caller: 'llm' }));
    const none = await next();
    expect(none.kind).toBe('text');
    expect(none.summary).toBe('Nobody else fits so far.');
    reader(/Coppermill \d+/);
    const some = await next();
    expect(some.kind).toBe('people_table');
    const first = (some.data as { ui: Ui }).ui.rows.map((r) => r.person.id);
    expect(first.length).toBeGreaterThan(1);
    expect(first.length).toBeLessThanOrEqual(25);
    const again = (await next()).data as { ui: Ui };
    expect(again.ui.rows.some((r) => first.includes(r.person.id))).toBe(false);
  });

  it('a reader that is down, and nothing else in the ask: the whole network is never the answer', async () => {
    await crowd();
    llm.judge.mockResolvedValue(undefined);
    const { env, d } = await search(HIRING);
    const ui = (env.data as { ui: Ui }).ui;
    onlyClosest(ui);
    expect(ui.rows).toEqual([]);
    expect(d.nextStep).toMatch(/find_people/);
    expect(env.summary).toMatch(/^I can't check that right now\./);
    expect(d.nextStep).toMatch(/Nobody could be checked for that right now: say so/);
  });

  it('a reader that is down for a job and a criterion: the people with the job, never "nobody fits that"', async () => {
    await seed(6);
    llm.judge.mockResolvedValue(undefined);
    const { env, d } = await search({
      ask: 'recruiters who are hiring',
      roles: ['recruiters'],
      criteria: ['is hiring'],
    });
    expect(d.counts.strong + d.counts.likely).toBe(0);
    expect(env.summary).toMatch(
      /^I can't check that right now\. Closest: 6 recruiters \(.+\); I can't tell which are hiring\./,
    );
  });

  it('everyone was read and nobody is: said as that', async () => {
    await seed(3);
    reader(/never this/);
    const { env, d } = await search(HIRING);
    expect(env.summary).toMatch(/^Nobody I can see is hiring\./);
    expect(d.replyStyle).not.toContain('Not everyone could be checked');
  });
});

describe('a card that shows five is not thin', () => {
  it('two in the city and four whose city is unknown', async () => {
    await seed(6, (i) => (i < 2 ? { location: DENVER } : {}));
    ana(2);
    const { env, d } = await search({ ...REACH, places: ['Denver'] });
    const ui = (env.data as { ui: { table: { result: { rows: unknown[] } } } }).ui;
    expect(ui.table.result.rows).toHaveLength(6);
    expect(d.network).toBeUndefined();
    expect(d.nextStep).toBeUndefined();
    expect(asked()).toBe(0);
  });
});

describe('a search that does not go on', () => {
  const held: [string, Record<string, unknown>][] = [
    ['one person was asked for', { limit: 1 }],
    ['about how warm they are', { warmthAtLeast: 'light' }],
    ['about when they talked', { quietForDays: 90 }],
    ['about contact', { contact: 'not_talked' }],
  ];
  it.each(held)('%s: as before', async (_what, over) => {
    await seed(1);
    ana(2);
    const { d } = await search({ ...REACH, ...over });
    for (const k of ['network', 'widen', 'throughFriends'] as const) expect(d[k], k).toBeUndefined();
    // somebody found: nothing follows; nobody found: the rung it always had
    if (d.counts.strong + d.counts.likely) expect(d.nextStep).toBeUndefined();
    else expect(d.nextStep).not.toMatch(/search_network_more/);
    expect(asked()).toBe(0);
  });

  it('a revised list, and one cut to the people shown', async () => {
    await seed(3);
    ana(2);
    const first = await search(REACH);
    const before = asked();
    for (const onlyThese of [undefined, true]) {
      const { env, d } = await search({
        ask: 'the one at Brightpan 1',
        roles: ['recruiters'],
        companies: ['Brightpan 1'],
        refine: first.d.setId,
        onlyThese,
      });
      expect(env.kind).toBe('text');
      expect(d.nextStep).toBeUndefined();
      expect(d.network).toBeUndefined();
    }
    expect(asked()).toBe(before);
  });

  it('what a name reads as', async () => {
    await seed(1);
    ana(2);
    llm.judge.mockResolvedValue(undefined);
    const { d } = await search({ ...REACH, criteria: ['Is a woman'] });
    expect(d.network).toBeUndefined();
    expect(asked()).toBe(0);
  });
});

describe('looking through friends never breaks the search', () => {
  it('it throws', async () => {
    await seed(1);
    through.search.mockRejectedValueOnce(new Error('broken'));
    const { env, d } = await search(REACH);
    expect(env.kind).toBe('text');
    expect(d.throughFriends).toBeUndefined();
    expect(d.nextStep).toMatch(/find_people/);
  });

  it('it never answers', async () => {
    await seed(1);
    through.search.mockImplementationOnce(() => new Promise(() => undefined));
    const t0 = Date.now();
    const { env, d } = await search(REACH);
    expect(env.kind).toBe('text');
    expect(d.throughFriends).toBeUndefined();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(THROUGH_WAIT_MS - 50);
    // It waits the whole real limit, so the default five seconds is too tight on a busy machine.
  }, 30_000);
});

describe('search_network_more, friends', () => {
  const list = (env: ResultEnvelope) =>
    (env.data as { ui: { title: string; items: Record<string, unknown>[] } }).ui;

  it('is the list card friends already have: via chips, and the ask goes to the friend', async () => {
    await seed(1);
    ana(2);
    const { d } = await search({ ...REACH, places: ['Denver'] });
    const before = asked();
    const env = await more(d.setId);
    // what the search found is kept: no second request
    expect(asked()).toBe(before);
    expect(env.kind).toBe('list');
    expect(list(env).title).toBe('People your friends can introduce');
    expect(list(env).items[0]).toEqual({
      text: 'Friend0 Tarrow',
      sub: 'University Recruiter at Pebble 0 · Ana is close to Friend0',
      chip: 'via Ana',
      href: `/friends?ask=${ANA}&target=a0`,
      avatar: { name: 'Friend0 Tarrow', src: undefined },
    });
    expect(list(env).items[1]).toMatchObject({ href: `/friends?ask=${ANA}&target=a1` });
    const m = payload(env, 'search_network_more') as unknown as Record<string, unknown>;
    expect(m.total).toBe(2);
    expect((m.people as unknown[])[0]).toEqual({
      name: 'Friend0 Tarrow',
      title: 'University Recruiter',
      company: 'Pebble 0',
      via: 'Ana Quill',
      friendUserId: ANA,
      targetId: 'a0',
    });
    // the city was asked for, and a friend's people carry none
    expect(m.notChecked).toMatch(/where they live/);
    expect(m.replyStyle).toMatch(/does NOT know these people/);
    expect(m.replyStyle).toMatch(/goes to the friend/);
    expect(JSON.stringify(m)).not.toMatch(/linkedin\.com|[—–!]/);
  });

  it('shows ten, and says how many there are', async () => {
    await seed(1);
    ana(13);
    const { d } = await search(REACH);
    expect(d.throughFriends?.count).toBe(13);
    expect(d.throughFriends?.people).toHaveLength(5);
    const env = await more(d.setId);
    expect(list(env).items).toHaveLength(10);
    expect((payload(env, 'search_network_more') as unknown as { total: number }).total).toBe(13);
    expect(env.summary).toMatch(/and 10 more\. These are the closest 10\./);
  });

  it('a search that found plenty looks through friends when asked', async () => {
    await seed(6);
    ana(2);
    const { d } = await search(REACH);
    expect(asked()).toBe(0);
    const env = await more(d.setId);
    expect(asked()).toBe(1);
    expect(list(env).items).toHaveLength(2);
  });

  it('"through friends" in the ask goes there whatever was found, and only offers new people', async () => {
    const said = 'source recruiters through friends';
    await seed(6);
    expect((await search({ ...REACH, ask: said }, said)).d.nextStep).toMatch(/action "friends"/);
    await db.people.clear();
    resetDocsForTests();
    await seed(1);
    const { d } = await search({ ...REACH, ask: said }, `${said} please`);
    expect(d.nextStep).toMatch(/action "friends"/);
    expect(d.nextStep).toMatch(/Offer once/);
  });

  it('nobody shares, nobody fits, not available, no longer open: a line and no card', async () => {
    await seed(1);
    const alone = await more((await search(REACH)).d.setId);
    expect(alone.kind).toBe('text');
    expect(alone.summary).toBe(
      'Nobody shares their people with you yet. Friends on Orbit or a school group would add theirs to your searches.',
    );
    ana(0);
    const none = await more((await search(REACH)).d.setId);
    expect(none.kind).toBe('text');
    expect(none.summary).toBe('Nobody your friends and groups share fits that.');
    const quiet = await more((await search({ ...REACH, contact: 'not_talked' })).d.setId);
    expect(quiet.kind).toBe('text');
    expect(quiet.summary).toMatch(/can't look through your friends' people/);
    expect((await more('rs999')).kind).toBe('error');
  });

  it('a copy with no account says so the same way', async () => {
    await leaveFakeApi();
    await wipeDatabase();
    setOrbitApiBaseForTests(null);
    user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex' });
    await seed(1);
    const { d } = await search(REACH);
    expect(d.throughFriends).toBeUndefined();
    expect((await more(d.setId)).kind).toBe('text');
    setOrbitApiBaseForTests(undefined);
  });
});

describe('when "nobody" would not be true', () => {
  const NOBODY = /nobody your friends|none of|no one/i;
  const UNSURE = (n: string) =>
    `${n} your friends share might fit, but Orbit does not know what kind of company they work at.`;
  const PARTIAL =
    'Your friends share more people than I could look through at once, and I have not found a fit among them yet.';
  const KIND = { ...REACH, ask: 'recruiters at startups', companyKinds: ['startup'] };
  const body = (env: ResultEnvelope) =>
    payload(env, 'search_network_more') as unknown as Record<string, unknown>;
  /** The real answer with `over` on it, once: what only a very large group of friends would bring. */
  const answering = (over: Partial<ThroughResult>) =>
    through.search.mockImplementationOnce(async (u: User, spec: QuerySpec) => ({
      rows: [],
      total: 0,
      owners: 1,
      notChecked: [],
      unsure: 0,
      partial: false,
      ...over,
      asked: throughCheck(u, spec),
    }));

  it('only people at companies Orbit knows nothing about: counted, said, and a way to look without the kind', async () => {
    await seed(0);
    ana(3);
    const { d } = await search(KIND);
    expect(d.throughFriends).toEqual({ count: 0, unsure: 3 });
    expect(d.nextStep).toContain(`Say "${UNSURE('3 people')}"`);
    expect(d.nextStep).toMatch(/search_network again without companyKinds and industries/);
    expect(d.nextStep).not.toMatch(/search_network_more/);
    // nobody to count towards five
    expect(d.nextStep).toMatch(/find_people/);
    const before = asked();
    const env = await more(d.setId);
    // kept though it has no rows
    expect(asked()).toBe(before);
    expect(env.kind).toBe('text');
    expect(env.summary).toBe(UNSURE('3 people'));
    expect(body(env)).toMatchObject({ count: 0, unsure: 3 });
    expect(JSON.stringify(body(env))).not.toContain('Tarrow');
    // the way on: the same ask without the kind of company finds them
    const again = await search({ ...REACH, ask: 'recruiters through friends' });
    expect(again.d.throughFriends?.count).toBe(3);
    expect(again.d.nextStep).toMatch(/action "friends"/);
  });

  it('one of them is a person', async () => {
    await seed(0);
    ana(1);
    expect((await search(KIND)).d.nextStep).toContain(UNSURE('1 person'));
  });

  it('some fit and some are unsure: the list, and the rest said once', async () => {
    await seed(0);
    ana(2);
    const rows = (await import('../../engine/networkSearch/through')).searchThrough;
    const real = await rows(user, {
      ask: 'recruiters',
      positions: [{ role: { families: ['people_recruiting'] } }],
    });
    answering({ ...real, unsure: 4, notChecked: ['where they live', 'what kind of company it is'] });
    const { d } = await search(REACH);
    expect(d.throughFriends).toMatchObject({ count: 2, unsure: 4 });
    const env = await more(d.setId);
    expect(env.kind).toBe('list');
    expect(env.summary).toContain(UNSURE('4 more people'));
    expect(env.summary).toContain("I can't tell where they live.");
    // the kind of company did rule people out, so it is never said to be left out
    expect(body(env).notChecked).not.toMatch(/company/);
  });

  it('cut by the server, with people: "at least", never an exact count', async () => {
    await seed(0);
    ana(401);
    const { d } = await search(REACH);
    expect(d.throughFriends).toMatchObject({ count: 400, partial: true });
    expect(d.throughFriends?.people).toHaveLength(5);
    const env = await more(d.setId);
    expect(env.summary).toMatch(/, and at least 397 more\./);
    expect(body(env)).toMatchObject({ total: 400, partial: true });
    expect(body(env).replyStyle).toMatch(/say "at least 400", never an exact count/);
  });

  it('cut by the server, with nobody among them: never "nobody"', async () => {
    await seed(0);
    ana(1);
    answering({ partial: true });
    const { d } = await search(REACH);
    expect(d.throughFriends).toEqual({ count: 0, partial: true });
    expect(d.nextStep).toContain(`Say "${PARTIAL}" Never say friends know nobody.`);
    const env = await more(d.setId);
    expect(env.kind).toBe('text');
    expect(env.summary).toBe(PARTIAL);
    expect(env.summary).not.toMatch(NOBODY);
    expect(body(env)).toMatchObject({ count: 0, partial: true });
  });

  it('cut by the server and unsure: both', async () => {
    await seed(0);
    ana(1);
    answering({ partial: true, unsure: 2 });
    const { d } = await search(REACH);
    expect((await more(d.setId)).summary).toBe(UNSURE('At least 2 people'));
  });

  it('a kept result answers only the student, the chat and the ask it was for', async () => {
    await seed(1);
    ana(2);
    const { d } = await search(REACH);
    for (const over of [{ conversationId: 'conv_other' }, { user: { ...user, id: 'u_other' } }]) {
      const env = await execute(
        'search_network_more',
        { setId: d.setId, action: 'friends' },
        makeCtx(user, { caller: 'llm', ...over }),
      );
      expect(env.kind).toBe('error');
      expect(JSON.stringify(env)).not.toContain('Tarrow');
    }
    // another ask's result kept under the same id, as after a page load: looked up again, not shown
    const wrong = {
      ...throughOfSet(d.setId)!,
      asked: throughCheck(user, { ask: 'x', keywords: { terms: ['x'] } }),
    };
    wrong.rows = wrong.rows.map((r) => ({ ...r, name: 'Wrong Person' }));
    for (const bad of [wrong, { ...wrong, asked: { ...throughOfSet(d.setId)!.asked!, userId: 'u_other' } }]) {
      keepThrough(d.setId, bad);
      const before = asked();
      const env = await more(d.setId);
      expect(asked()).toBe(before + 1);
      expect(env.summary).toMatch(/Friend0 Tarrow/);
      expect(env.summary).not.toMatch(/Wrong/);
    }
  });
});

describe('what the ask was about, in words', () => {
  const of = (spec: Partial<QuerySpec>) => {
    const full: QuerySpec = { ask: 'anyone good', ...spec };
    return `${topicOf(full)} | ${peopleOf(full)}`;
  };

  it('every kind of work, as "No exact match for ... yet" and "The student knows no ..."', () => {
    expect(
      Object.fromEntries(TITLE_FAMILIES.map((f) => [f, of({ positions: [{ role: { families: [f] } }] })])),
    ).toEqual({
      founder: 'founders | founders',
      executive: 'executives | executives',
      engineering: 'engineering | people in engineering',
      data_ml: 'data and ML | people in data and ML',
      research: 'research | people in research',
      product: 'product | people in product',
      design: 'design | people in design',
      sales: 'sales | people in sales',
      marketing: 'marketing | people in marketing',
      growth: 'growth | people in growth',
      operations: 'operations | people in operations',
      finance: 'finance | people in finance',
      investing: 'investing | people in investing',
      consulting: 'consulting | people in consulting',
      banking: 'banking | people in banking',
      legal: 'law | people in law',
      people_recruiting: 'recruiting | people in recruiting',
      customer: 'customer success | people in customer success',
      education_academia: 'education | people in education',
      healthcare: 'health care | people in health care',
      student: 'students | students',
      creator: 'creators | creators',
      policy_government: 'policy and government | people in policy and government',
      media: 'media | people in media',
      life_sciences: 'life sciences | people in life sciences',
      real_estate: 'real estate | people in real estate',
      military: 'the military | people in the military',
    });
  });

  it('a company, a school, a title, a place, a topic, and nothing to name', () => {
    expect(of({ positions: [{ company: { names: ['SpaceX'] } }] })).toBe('SpaceX | people at SpaceX');
    expect(of({ schools: [{ names: ['Berkeley'] }] })).toBe('Berkeley | people from Berkeley');
    expect(of({ positions: [{ role: { titles: ['chief of staff'] } }] })).toBe(
      'chief of staff | chiefs of staff',
    );
    expect(of({ positions: [{ role: { founder: true } }], places: [{ names: ['Austin'] }] })).toBe(
      'founders | founders',
    );
    expect(of({ places: [{ names: ['Austin'] }] })).toBe('Austin | people in Austin');
    expect(of({ keywords: { terms: ['robotics'] } })).toBe('robotics | people in robotics');
    expect(of({})).toBe('anyone good | people who fit');
    // a criterion is a sentence, never a topic
    expect(of({ criteria: [{ text: 'Company is at seed stage' }] })).toBe('anyone good | people who fit');
  });

  it('the step that follows a search that found nobody says it that way', async () => {
    await seed(0);
    expect((await search(REACH)).d.nextStep).toMatch(
      /^The student knows no people in recruiting, and nobody close to that\. .* to show people in recruiting the student could reach/,
    );
    const { d } = await search({ ask: 'founders', roles: ['founders'] });
    expect(d.nextStep).toMatch(/^The student knows no founders, and nobody close to that\./);
  });
});

describe('every kind of work, in a city nobody with it lives in', () => {
  it.each([...TITLE_FAMILIES])('%s is named in each line, never only "people"', (family) => {
    const spec: QuerySpec = {
      ask: 'x',
      positions: [{ role: { families: [family] } }],
      places: [{ names: ['Denver'] }],
    };
    const lines = {
      wanted: wantedOf(spec),
      exactly: exactlyOf(spec)!,
      nobody: nobodyKnown(spec),
      widened: widenedLine(spec, 'missed', 3, 0),
      one: partsOf(spec)[0]!.one,
      many: partsOf(spec)[0]!.many,
      about: aboutOf(spec)!,
    };
    for (const [k, line] of Object.entries(lines)) {
      expect(line, k).toBeTruthy();
      expect(line, k).not.toMatch(/\bpeople (?:in Denver|you know)|undefined|_|\bin in\b|missed/);
    }
    expect(lines.wanted).toMatch(/ in Denver$/);
    expect(lines.widened).toMatch(
      /^Nobody you know (?:is an?|works in) .+ in Denver\. These are the .+ you know, elsewhere\.$/,
    );
    expect(lines.one).toMatch(/^(?:is an? |works in )/);
  });
});

describe('"software engineers" are never the managers and the sales engineers', () => {
  const TEAM: [string, string][] = [
    ['Ines Calder', 'Software Engineer'],
    ['Theo Marsh', 'Engineering Manager'],
    ['Lena Voss', 'Sales Engineer'],
    ['Omar Finch', 'Engineering Director'],
    ['Ruth Abley', 'Solutions Engineer'],
    ['Caleb Stroud', 'Software Engineer'],
  ];
  const team = async () => {
    await seed(6, (i) => ({
      displayName: TEAM[i]![0],
      headline: `${TEAM[i]![1]} at Google`,
      currentTitle: TEAM[i]![1],
      currentOrganizationRaw: 'Google',
    }));
  };
  const names = (env: ResultEnvelope) =>
    (env.data as { ui: { rows: { person: { displayName: string }; band: string }[] } }).ui.rows
      .filter((r) => r.band === 'strong' || r.band === 'likely')
      .map((r) => r.person.displayName)
      .sort();

  it.each(['engineers', 'software engineers', 'swes', 'developers'])('%s at google', async (said) => {
    await team();
    const ask = `${said} at google`;
    const model = await search({ ask, roles: [said], companies: ['Google'] });
    expect(names(model.env), 'the model').toEqual(['Caleb Stroud', 'Ines Calder']);
    const compiled = compileSearch(ask, { any: true });
    expect(compiled, ask).toBeDefined();
    resetSearchSetsForTests();
    const router = await execute('search_network_spec', compiled!, makeCtx(user, { caller: 'router' }));
    expect(names(router), 'the router').toEqual(['Caleb Stroud', 'Ines Calder']);
  });

  it('a manager asked for by name is still found', async () => {
    await team();
    const { env } = await search({
      ask: 'engineering managers at google',
      roles: ['engineering managers'],
      companies: ['Google'],
    });
    expect(env.summary).toContain('Theo Marsh');
  });
});

describe('a search that had to be widened', () => {
  const inDenver = { ...REACH, ask: 'recruiters in Denver', places: ['Denver'] };

  it('one person: what nobody fits comes first, then who does without it', async () => {
    await seed(1, () => ({ location: BOSTON }));
    ana(1);
    const { env, d } = await search(inDenver);
    expect(env.kind).toBe('text');
    expect(env.summary).toBe(
      'Nobody you know is in Denver. 1 is a recruiter. In any city, Ines Calder is the one person you know who fits: Technical Recruiter at Brightpan 0.',
    );
    expect(d.replyStyle).toMatch(/^Nobody fits all of the ask\. In any city, one person/);
    expect(d.replyStyle).not.toMatch(/Exactly one person the student knows fits/);
    // friends are still held to the whole ask: the city they cannot answer is named
    expect(d.throughFriends?.notChecked).toEqual(['where they live']);
  });

  it('several: the model says so, and the card names what was let go of', async () => {
    await seed(3, () => ({ location: BOSTON }));
    const { env, d } = await search(inDenver);
    expect(env.kind).toBe('people_table');
    expect((env.data as { ui: { relaxed?: string } }).ui.relaxed).toBe('the city');
    expect(d.replyStyle).toMatch(/Nobody fits all of the ask\. In any city, these do/);
  });
});

describe('nobody fits the whole ask: what is said is true of all of it, and the closest people come first', () => {
  type Tier = { tier: string; label: string; rows: { name: string; why: string }[] };
  type Full = Omit<Payload, 'rows'> & {
    relaxed?: string;
    nextTier?: Tier[];
    rows: { name: string; missing?: string }[];
  };
  const person = (id: string, name: string, over: Partial<Person>) =>
    ({
      id,
      userId: user.id,
      displayName: name,
      firstName: name.split(' ')[0],
      lastName: name.split(' ')[1],
      nameNormalized: name.toLowerCase(),
      emails: [],
      relationshipType: 'unknown',
      strength: 0.5,
      interactionCount: 0,
      sources: ['linkedin'],
      isHuman: true,
      tags: [],
      createdAt: at,
      updatedAt: at,
      ...over,
    }) as unknown as Person;
  const job = (title: string, org: string, over: Partial<Person> = {}): Partial<Person> => ({
    headline: `${title} at ${org}`,
    currentTitle: title,
    currentOrganizationRaw: org,
    ...over,
  });
  const NEW_YORK = 'New York, New York, United States';
  /** Three data scientists elsewhere, and two people in New York: a nurse, and one with no job on file. */
  const scientists = (where: (string | undefined)[] = [BOSTON, BOSTON, DENVER]) =>
    db.people.bulkPut([
      ...where.map((location, i) =>
        person(`d${i}`, NAMES[i]!, job('Data Scientist', `Brightpan ${i}`, { location })),
      ),
      person('n1', 'Nell Irving', job('Nurse', 'Saltmarsh Clinic', { location: NEW_YORK })),
      person('n2', 'Gus Harrow', { location: NEW_YORK }),
    ]);
  const IN_NY = { ask: 'data scientists in new york', roles: ['data scientists'], places: ['new york'] };
  /** A reader that can tell nothing about anyone, or says no with their own words. */
  const nobodyIs = (quote?: RegExp) =>
    llm.judge.mockImplementation(
      async (_s: string, build: (w: (t: string, s: string) => string) => string) => ({
        people: build((_t, s) => s)
          .split(/\n(?=P\d+ \(answer )/)
          .filter((b) => /^P\d+ \(answer /.test(b))
          .map((b) => ({
            person: /^P\d+/.exec(b)![0],
            answers: /\(answer ([^)]*)\)/
              .exec(b)![1]!
              .split(', ')
              .map((question) => ({ question, answer: 'no', quote: quote?.exec(b)?.[0] ?? null })),
          })),
      }),
    );
  /** Engineers at small companies Orbit knows, whose stage nothing says. */
  async function engineers(n: number): Promise<void> {
    await db.searchCache.put({
      key: 'companyFacts',
      userId: '',
      at,
      value: {
        facts: Array.from({ length: n }, (_, i) => ({
          key: `quillmoss${i}`,
          name: `Quillmoss${i}`,
          teamSize: 12,
          source: 'curated',
        })),
        fetchedAt: Date.now(),
      },
    });
    await db.people.bulkPut([
      ...Array.from({ length: n }, (_, i) =>
        person(`e${i}`, NAMES[i]!, job('Software Engineer', `Quillmoss${i}`)),
      ),
      person('n1', 'Nell Irving', job('Nurse', 'Saltmarsh Clinic')),
      person('n2', 'Gus Harrow', job('Barista', 'Coppermill')),
    ]);
  }
  const SEED = {
    ask: 'engineers at seed stage startups',
    roles: ['engineers'],
    companyKinds: ['startup'],
    criteria: ['Company is at seed stage'],
  };

  it('a job and a city: widened to any city though someone in the city has no job on file', async () => {
    await scientists();
    const { env, d: p } = await search(IN_NY);
    const d = p as Full;
    expect(d.relaxed).toBe('any city');
    expect(d.counts).toEqual({ strong: 3, likely: 0 });
    expect(env.summary).toBe(
      'Nobody you know is a data scientist in New York. These are the data scientists you know, elsewhere.',
    );
    expect(d.replyStyle).toContain(env.summary);
    expect(d.nextTier).toBeUndefined();
    expect(d.rows.map((r) => r.name).sort()).toEqual(['Ines Calder', 'Lena Voss', 'Theo Marsh']);
    // each with the one thing that does not fit
    expect(d.rows.find((r) => r.name === 'Lena Voss')!.missing).toBe(`Lives in ${DENVER}, not New York`);
    expect(`${d.nextStep} ${d.replyStyle}`).not.toMatch(/knows no/);
  });

  it('a job in words widens to its field in the same city before the city goes', async () => {
    await scientists();
    await db.people.put(
      person('m1', 'Ruth Abley', job('Machine Learning Engineer', 'Quillmoss', { location: NEW_YORK })),
    );
    const { env, d: p } = await search(IN_NY);
    const d = p as Full;
    expect(d.relaxed).toBe('any title in the same field');
    expect(env.summary).toMatch(
      /With any title in that field, Ruth Abley is the one person you know who fits: /,
    );
  });

  it('a kind of work with no noun of its own is still said, in every line', async () => {
    const people = (where: string) =>
      [0, 1, 2].map((i) =>
        person(`f${i}`, NAMES[i]!, job('Financial Analyst', `Brightpan ${i}`, { location: where })),
      );
    await db.people.bulkPut(people(BOSTON));
    const wide = await search({ ask: 'finance people in Denver', roles: ['finance'], places: ['Denver'] });
    expect(wide.env.summary).toBe(
      'Nobody you know works in finance in Denver. These are the people in finance you know, elsewhere.',
    );
    const at_ = await search({
      ask: 'finance people at Pellworth',
      roles: ['finance'],
      companies: ['Pellworth'],
    });
    expect(at_.env.summary).toMatch(
      /^Nobody you know is at Pellworth\. 3 work in finance\. Closest: 3 people in finance \(.+\), none at Pellworth\./,
    );
    expect(
      wantedOf({
        ask: 'x',
        positions: [{ role: { families: ['finance'] } }],
        places: [{ names: ['Denver'] }],
      }),
    ).toBe('people in finance in Denver');
  });

  it('a city nobody can tell is never called elsewhere', async () => {
    await scientists([undefined, undefined, undefined]);
    expect((await search(IN_NY)).env.summary).toBe(
      "Nobody you know is a data scientist in New York. These are the data scientists you know; I can't tell where they live.",
    );
    await scientists([BOSTON, BOSTON, undefined]);
    resetDocsForTests();
    resetTurnSearchesForTests();
    expect((await search(IN_NY)).env.summary).toMatch(
      /These are the data scientists you know, elsewhere or in a city I can't see\.$/,
    );
  });

  it('nobody with the job anywhere: only then people who could know someone', async () => {
    await scientists([]);
    const { d: p } = await search(IN_NY);
    const d = p as Full;
    expect(d.relaxed).toBeUndefined();
    expect(d.nextTier!.map((t) => t.tier)).toEqual(['connector']);
    expect(d.nextStep).toMatch(
      /^The student knows no data scientists in New York, and nobody close to that\./,
    );
  });

  it('a job and a company: the people with the job come before anyone to ask, each with where they are', async () => {
    await scientists();
    const { env, d: p } = await search({
      ask: 'data scientists at Pellworth',
      roles: ['data scientists'],
      companies: ['Pellworth'],
    });
    const d = p as Full;
    expect(d.nextTier![0]!.tier).toBe('near');
    expect(d.nextTier![0]!.rows.map((r) => r.why).sort()).toEqual([
      'At Brightpan 0, not at Pellworth',
      'At Brightpan 1, not at Pellworth',
      'At Brightpan 2, not at Pellworth',
    ]);
    expect(env.summary).toMatch(
      /^Nobody you know is at Pellworth\. 3 are data scientists\. Closest: 3 data scientists \(.+\), none at Pellworth\. Also 2 who could know someone/,
    );
    expect(d.nextStep).toMatch(/^Present the closest people above\./);
  });

  it('a criterion nobody could tell: the people who fit the rest are the closest, never people to ask', async () => {
    await engineers(6);
    nobodyIs();
    const { env, d: p } = await search(SEED);
    const d = p as Full;
    expect(d.counts.strong + d.counts.likely).toBe(0);
    expect(d.nextTier![0]!.tier).toBe('near');
    for (const r of d.nextTier![0]!.rows) expect(r.why).toBe("I can't tell if the company is at seed stage");
    expect(env.summary).toMatch(
      /^Nobody you know fits all of it for certain\. Closest: 6 engineers at startups \(.+\); I can't tell which are at seed stage\./,
    );
    expect(d.nextStep).toMatch(/^Present the closest people above\./);
    expect(`${env.summary} ${d.nextStep}`).not.toMatch(/in company/);
  });

  it('a criterion, and the engineers are all somewhere else: the engineers, not people to ask or blank profiles', async () => {
    await engineers(0);
    await db.people.bulkPut([
      person('e1', 'Ines Calder', job('Software Engineer', 'Google')),
      person('e2', 'Theo Marsh', job('Software Engineer', 'Microsoft')),
      person('b1', 'Ruth Abley', {}),
    ]);
    nobodyIs();
    const { env, d: p } = await search(SEED);
    const d = p as Full;
    expect(d.nextTier![0]!).toMatchObject({ tier: 'near', label: 'Closest to what you asked' });
    expect(d.nextTier![0]!.rows.map((r) => r.why).sort()).toEqual([
      'At Google, not at startups',
      'At Microsoft, not at startups',
    ]);
    expect(env.summary).toMatch(/Closest: 2 engineers \(.+\), none at startups\./);
    expect(d.rows.map((r) => r.name)).not.toContain('Ruth Abley');
  });

  it('a criterion and a city: once nobody is sure to fit the widened ask either, the answer is about the ask made', async () => {
    await scientists();
    nobodyIs();
    const { env, d: p } = await search({ ...IN_NY, criteria: ['is hiring'] });
    const d = p as Full;
    expect(d.relaxed).toBeUndefined();
    expect(d.counts.strong + d.counts.likely).toBe(0);
    expect(env.summary).not.toMatch(/These are the/);
    expect(d.nextStep).not.toMatch(/knows no people/);
  });

  it('an ask that is only a criterion is said in its own words, with no field made out of them', async () => {
    await engineers(4);
    nobodyIs();
    const { env, d: p } = await search({
      ask: "who's hiring right now",
      criteria: ['Says they are hiring right now'],
    });
    const d = p as Full;
    expect(env.summary).toMatch(
      /^Nobody I can see says they are hiring right now\. Closest: \d who could know/,
    );
    expect(d.nextTier!.map((t) => t.tier)).toEqual(['connector']);
    expect(d.nextStep).toMatch(/^Nobody the student knows clearly fits "who's hiring right now"\./);
    expect(`${env.summary} ${d.nextStep}`).not.toMatch(/for says|in says|in hiring/);
  });
});

describe('the count, the limit and the widened list say the same thing', () => {
  const inDenver = { ...REACH, ask: 'recruiters in Denver I could reach out to', places: ['Denver'] };
  type Ui = {
    setId: string;
    rows: { person: { displayName: string }; missing?: string }[];
    table?: { result: { rows: unknown[] } };
  };
  const uiOf = (env: ResultEnvelope) => (env.data as { ui: Ui }).ui;
  /** `n` recruiters in Boston, more than one page of them when asked. */
  const boston = async (n: number) => {
    await seed(1, () => ({ location: BOSTON }));
    const one = (await db.people.get('r0'))!;
    await db.people.bulkPut(
      Array.from({ length: n }, (_, i) => ({
        ...one,
        id: `r${i}`,
        displayName: `Pat Number${i}`,
        firstName: 'Pat',
        lastName: `Number${i}`,
        nameNormalized: `pat number${i}`,
        strength: 0.9 - i / 1000,
      })),
    );
  };
  const next = (setId: string, over: Record<string, unknown> = {}) =>
    execute('search_network_more', { setId, action: 'more', ...over }, makeCtx(user, { caller: 'llm' }));

  it('six recruiters, none in the city: nobody fits, so friends and new people still come', async () => {
    await seed(6, () => ({ location: BOSTON }));
    ana(2);
    const { env, d } = await search(inDenver);
    expect(uiOf(env).table!.result.rows).toHaveLength(6);
    expect(env.summary).toBe(
      'Nobody you know is a recruiter in Denver. These are the recruiters you know, elsewhere.',
    );
    expect(d.throughFriends?.count).toBe(2);
    expect(d.nextStep!.startsWith(FRIENDS_STEP(d.setId))).toBe(true);
    expect(d.nextStep).toMatch(/Then, without asking, call find_people/);
    expect(d.replyStyle).toMatch(/Nobody fits all of the ask\..* Then do nextStep\./);
    expect(d.replyStyle).not.toMatch(/Only \d+ fit/);
  });

  it('someone whose city is unknown is not counted as fitting, nor offered again', async () => {
    await seed(4, (i) => (i < 3 ? { location: DENVER } : {}));
    const { env, d } = await search(inDenver);
    expect(d.counts).toEqual({ strong: 3, likely: 0 });
    expect(env.summary).toBe('3 people match.');
    expect(d.replyStyle).toMatch(/Only 3 fit/);
    expect(d.widen).toBeUndefined();
    expect(d.nextStep).not.toMatch(/without the city/);
  });

  it('as many as they asked for is enough; fewer is not', async () => {
    await seed(4);
    const two = await search({ ...REACH, ask: 'show me 2 recruiters', limit: 2 });
    expect(two.d.nextStep).toBeUndefined();
    expect(two.d.replyStyle).not.toMatch(/Only \d+ fit/);
    expect(two.env.summary).toBe('4 people match.');
    const ten = await search({ ...REACH, ask: 'show me 10 recruiters', limit: 10 });
    expect(ten.d.replyStyle).toMatch(/Only 4 fit/);
    expect(ten.d.nextStep).toMatch(/find_people/);
  });

  it('widened: never "only 3 fit" beside "nobody fits all of it"', async () => {
    await seed(3, () => ({ location: BOSTON }));
    const { d } = await search(inDenver);
    expect(d.replyStyle).toMatch(/Nobody fits all of the ask/);
    expect(d.replyStyle).not.toMatch(/Only \d+ fit/);
  });

  it('"show more" on a widened list still says nobody fits, and where each one lives', async () => {
    // the card draws forty of them
    await boston(45);
    const { d } = await search(inDenver);
    const env = await next(d.setId);
    expect(env.kind).toBe('people_table');
    expect(env.summary).toBe(
      'Nobody you know is a recruiter in Denver. These are the recruiters you know, elsewhere.',
    );
    expect(uiOf(env).rows).toHaveLength(5);
    for (const r of uiOf(env).rows) expect(r.missing).toBe(`Lives in ${BOSTON}, not Denver`);
    expect(payload(env, 'search_network_more').replyStyle).toMatch(/Nobody fits all of the ask/);
    // the card's own tab lists them the same way
    for (const r of (await bandTableRows(d.setId, 'strong'))!)
      expect(r.missing).toBe(`Lives in ${BOSTON}, not Denver`);
  });

  it('one more on a widened list, and why someone is on it', async () => {
    await boston(41);
    const { d } = await search(inDenver);
    const env = await next(d.setId);
    expect(env.kind).toBe('text');
    expect(env.summary).toMatch(
      /^In any city, one more: Pat Number\d+, Technical Recruiter at Brightpan 0\. Lives in Boston, .*, not Denver\.$/,
    );
    const why = await next(d.setId, { action: 'explain', personId: 'r0' });
    expect(why.summary).toMatch(/^Pat Number0 fits without the city, not all of what you asked\./);
    const items = (why.data as { ui: { items: { text: string; chip: string }[] } }).ui.items;
    expect(items.find((i) => /Denver/.test(i.text))?.chip).toBe('no');
  });

  it('a list that was not widened is explained as it always was', async () => {
    await seed(6);
    const { d } = await search(REACH);
    const why = await next(d.setId, { action: 'explain', personId: 'r0' });
    expect(why.summary).toMatch(/^Ines Calder matches\./);
  });
});

describe('"more" starts where the card stopped', () => {
  const ids = (env: ResultEnvelope) => {
    const ui = (
      env.data as {
        ui: { rows: { person: { id: string } }[]; table?: { result: { rows: { personId?: string }[] } } };
      }
    ).ui;
    return ui.table ? ui.table.result.rows.map((r) => r.personId!) : ui.rows.map((r) => r.person.id);
  };
  const crew = async (n: number) => {
    await seed(1);
    const one = (await db.people.get('r0'))!;
    await db.people.bulkPut(
      Array.from({ length: n }, (_, i) => ({
        ...one,
        id: `r${i}`,
        displayName: `Pat Number${i}`,
        firstName: 'Pat',
        lastName: `Number${i}`,
        nameNormalized: `pat number${i}`,
        strength: 0.9 - i / 100,
      })),
    );
  };
  const next = (setId: string) =>
    execute('search_network_more', { setId, action: 'more' }, makeCtx(user, { caller: 'llm' }));

  it.each([
    [3, 10, [7]],
    [10, 40, [25, 5]],
    [undefined, 70, [25, 5]],
  ])(
    'a limit of %s with %d found: everyone is shown once, then that is everyone',
    async (limit, n, pages) => {
      await crew(n);
      const { env, d } = await search({ ...REACH, ...(limit ? { limit } : {}) });
      const seen = ids(env);
      expect(seen).toHaveLength(limit ?? 40);
      for (const size of pages) {
        const page = await next(d.setId);
        expect(page.kind).toBe('people_table');
        expect(ids(page)).toHaveLength(size);
        seen.push(...ids(page));
      }
      expect(seen).toHaveLength(n);
      expect(new Set(seen).size).toBe(n);
      expect((await next(d.setId)).summary).toBe('That is everyone this search found.');
    },
  );
});

describe('found some, and not everyone was read against a must-have', () => {
  /** Says yes to the people named, no to the rest, and nothing at all about whoever `silent` names or from call `downFrom`. */
  const reader = (yes: RegExp, silent: RegExp, downFrom = Infinity) => {
    let calls = 0;
    llm.judge.mockImplementation(
      async (_s: string, build: (w: (t: string, s: string) => string) => string) => {
        if (++calls > downFrom) return undefined;
        return {
          people: build((_t, s) => s)
            .split(/\n(?=P\d+ \(answer )/)
            .filter((b) => /^P\d+ \(answer /.test(b) && !silent.test(b))
            .map((b) => ({
              person: /^P\d+/.exec(b)![0],
              answers: /\(answer ([^)]*)\)/
                .exec(b)![1]!
                .split(', ')
                .map((question) => {
                  const quote = yes.exec(b)?.[0];
                  return quote ? { question, answer: 'yes', quote } : { question, answer: 'no', quote: null };
                }),
            })),
        };
      },
    );
  };
  const HIRING = { ask: 'recruiters who are hiring', roles: ['recruiters'], criteria: ['is hiring'] };
  const CAVEAT = 'I could not check everyone for that yet.';
  const many = async (n: number) => {
    await seed(1);
    const one = (await db.people.get('r0'))!;
    await db.people.bulkPut(
      Array.from({ length: n }, (_, i) => ({
        ...one,
        id: `r${i}`,
        displayName: `Pat Number${i}`,
        firstName: 'Pat',
        lastName: `Number${i}`,
        nameNormalized: `pat number${i}`,
        headline: `Technical Recruiter at Brightpan ${i}`,
        currentOrganizationRaw: `Brightpan ${i}`,
        strength: 0.9 - i / 1000,
      })),
    );
  };

  it('2 fit and 3 were never answered for: "so far", in the line and in what the model is told', async () => {
    await seed(5);
    reader(/Brightpan [01]\b/, /Brightpan [234]\b/);
    const { env, d } = await search(HIRING);
    expect(d.counts).toEqual({ strong: 2, likely: 0 });
    expect(env.summary).toBe(`2 people match so far. ${CAVEAT}`);
    expect(d.replyStyle).toContain('2 fit so far, and not everyone could be checked yet: say both');
    expect(d.replyStyle).not.toMatch(
      /Only 2 fit|Do not mention people who could not be checked|never say checked/,
    );
  });

  it('the reader goes down after the first batch of a long list: the cut is said', async () => {
    await many(250);
    reader(/Brightpan [01]\b/, /nobody at all/, 4);
    const { env, d } = await search(HIRING);
    expect(d.counts.strong).toBe(2);
    expect(env.summary).toContain('so far');
    expect(env.summary).toContain(CAVEAT);
    expect(d.replyStyle).toContain('not everyone could be checked yet: say both');
    expect(d.replyStyle).not.toMatch(/Only \d+ fit|Do not mention people who could not be checked/);
  });

  it('1 fits and 4 were never answered for: fits so far, never the one who fits', async () => {
    await seed(5);
    reader(/Brightpan 0\b/, /Brightpan [1-4]\b/);
    const { env, d } = await search(HIRING);
    expect(env.kind).toBe('text');
    expect(env.summary).toBe(
      `Ines Calder is the one person you know who fits so far: Technical Recruiter at Brightpan 0. ${CAVEAT}`,
    );
    expect(d.replyStyle).toContain('One person the student knows fits so far, and no card is shown.');
    expect(d.replyStyle).toContain('only so far, and not everyone could be checked yet: say both');
    expect(d.replyStyle).not.toContain('Exactly one');
  });

  it('asked for one, 2 fit and 3 were never answered for: one of several so far, in the line and the style', async () => {
    await seed(5, (i) => ({ strength: 0.9 - i / 10 }));
    reader(/Brightpan [01]\b/, /Brightpan [234]\b/);
    const { env, d } = await search({ ...HIRING, limit: 1 });
    expect(env.summary).toBe(
      `Ines Calder is one of the 2 people you know who fit so far: Technical Recruiter at Brightpan 0. ${CAVEAT}`,
    );
    expect(d.replyStyle).toContain('more than one fits');
    expect(d.replyStyle).toContain('only so far, and not everyone could be checked yet: say both');
    expect(d.replyStyle).not.toMatch(/the one who fits|Exactly one/);
  });

  it('asked for one, 2 fit and everyone was read: no "so far" anywhere', async () => {
    await seed(5, (i) => ({ strength: 0.9 - i / 10 }));
    reader(/Brightpan [01]\b/, /nobody at all/);
    const { env, d } = await search({ ...HIRING, limit: 1 });
    expect(env.summary).toBe('Ines Calder fits: Technical Recruiter at Brightpan 0.');
    expect(d.replyStyle).toContain('more than one fits');
    expect(d.replyStyle).not.toMatch(/so far|the one who fits|Exactly one/);
  });

  it('a longer list says it too', async () => {
    await seed(6);
    reader(/Brightpan [0-4]\b/, /Brightpan 5\b/);
    const { env, d } = await search(HIRING);
    expect(env.summary).toBe(`5 people match so far. ${CAVEAT}`);
    expect(d.replyStyle).toMatch(/who fits so far, and not everyone could be checked yet/);
    expect(d.replyStyle).not.toContain('Do not mention people who could not be checked');
  });

  it('read from names, and some never answered for: the line says so once', async () => {
    await seed(5);
    reader(/Brightpan [01]\b/, /Brightpan [234]\b/);
    const { env } = await search({
      ask: 'recruiters who are women',
      roles: ['recruiters'],
      criteria: ['is a woman'],
    });
    expect(env.summary).toMatch(/guess(?:es)? from names\./);
    expect(env.summary.split(CAVEAT)).toHaveLength(2);
  });

  it.each([
    [3, /Brightpan [0-2]\b/, /Brightpan [34]\b/],
    [6, /Brightpan [0-5]\b/, /Brightpan [78]\b/],
  ])(
    'widened to %d, and not everyone was read: "so far" in the line as in the style',
    async (n, yes, silent) => {
      await many(9);
      await db.people.toCollection().modify((p: Person) => {
        if (p.id.startsWith('r')) p.location = BOSTON;
      });
      reader(yes, silent);
      const { env, d } = await search({
        ...HIRING,
        ask: 'recruiters in Denver who are hiring',
        places: ['Denver'],
      });
      expect(getSet(d.setId)!.relaxed).toBe('any city');
      expect(d.counts.strong + d.counts.likely).toBe(n);
      expect(env.summary).toContain(`That is who fits so far. ${CAVEAT}`);
      expect(d.replyStyle).toMatch(/so far, and not everyone could be checked yet/);
    },
  );

  it('everyone was read: as it always was', async () => {
    await seed(5);
    reader(/Brightpan [01]\b/, /nobody at all/);
    const { env, d } = await search(HIRING);
    expect(env.summary).toBe('2 people match.');
    expect(d.replyStyle).toMatch(/Do not mention people who could not be checked\. Only 2 fit/);
  });
});

describe('the level asked for is part of who they are', () => {
  /** What each level of three kinds of work is called; undefined where there is no natural way to say it. */
  const MANY: Record<SearchSeniority, [string | undefined, string | undefined, string | undefined]> = {
    intern: ['engineering interns', 'marketing interns', 'product interns'],
    student: [undefined, undefined, undefined],
    entry: ['junior engineers', 'people in junior marketing roles', 'junior PMs'],
    mid: ['mid-level engineers', 'people in mid-level marketing roles', 'mid-level PMs'],
    senior: ['senior engineers', 'people in senior marketing roles', 'senior PMs'],
    staff_lead: ['staff or lead engineers', 'marketing leads', 'product leads'],
    manager: ['engineering managers', 'marketing managers', undefined],
    director_head: [
      'directors or heads of engineering',
      'directors or heads of marketing',
      'directors or heads of product',
    ],
    vp: ['VPs of engineering', 'VPs of marketing', 'VPs of product'],
    c_level: [
      'C-level executives in engineering',
      'C-level executives in marketing',
      'C-level executives in product',
    ],
  };
  const FAMILIES = ['engineering', 'marketing', 'product'] as const;
  const PLAIN = { engineering: 'engineers', marketing: 'people in marketing', product: 'PMs' };

  it.each(
    SENIORITIES.flatMap((level) => FAMILIES.map((family, i) => [level, family, MANY[level][i]] as const)),
  )('%s in %s: %s', (level, family, many) => {
    const spec: QuerySpec = {
      ask: 'the words they typed',
      positions: [{ role: { families: [family], seniority: [level] } }],
    };
    const there: QuerySpec = { ...spec, places: [{ names: ['Denver'] }] };
    const part = partsOf(spec)[0]!;
    if (!many) {
      // no natural noun: nothing says less than was asked
      const at = `${PLAIN[family]} at that level`;
      expect(part.unsaid).toBe(true);
      for (const s of [spec, there]) {
        expect(wantedOf(s)).toBe('people who fit "the words they typed"');
        expect(exactlyOf(s)).toBeUndefined();
        expect(nobodyKnown(s)).toBe(
          'The student knows nobody who fits the whole ask, and nobody close to that.',
        );
      }
      expect(peopleOf(spec)).toBe('people who fit "the words they typed"');
      expect(widenedLine(there, 'Nobody you know fits all of that.', 3, 0)).toBe(
        `Nobody you know fits all of that. These are the ${at} you know, elsewhere.`,
      );
      expect(askedFor(there)).toMatchObject({ noun: at, where: ' in Denver' });
      expect(aboutOf(spec)).toBeUndefined();
      return;
    }
    const one = part.one.replace(/^(?:is|works) /, '');
    expect(part.many).toBe(many.startsWith('people ') ? many.replace('people', 'work') : `are ${many}`);
    expect(part.one).toMatch(/^(?:is an? |works in a )/);
    expect(part.one).not.toMatch(/\ba [aeiou]|\ban [^aeiou]/);
    expect(peopleOf(spec)).toBe(many);
    expect(wantedOf(spec)).toBe(many);
    expect(wantedOf(there)).toBe(`${many} in Denver`);
    expect(exactlyOf(there)).toBe(`${many} in Denver`);
    expect(nobodyKnown(spec)).toBe(`The student knows no ${many}, and nobody close to that.`);
    expect(nobodyKnown(there)).toBe(`The student knows no ${many} in Denver, and nobody close to that.`);
    expect(widenedLine(there, 'missed', 3, 0)).toBe(
      `Nobody you know ${part.one} in Denver. These are the ${many} you know, elsewhere.`,
    );
    expect(askedFor(there)).toMatchObject({ noun: many, where: ' in Denver' });
    expect(askedFor(spec).single).toBe(one.startsWith('in ') ? `person ${one}` : one.replace(/^an? /, ''));
    expect(aboutOf(spec)).toBe(one.startsWith('in ') ? `someone who works ${one}` : one);
  });

  it('several levels, a level and up, founders at a level, two kinds of work: never said as less', () => {
    for (const role of [
      { families: ['engineering'], seniority: ['entry', 'mid'] },
      { families: ['engineering'], seniorityAtLeast: 'senior' },
      { founder: true, seniority: ['senior'] },
      { families: ['engineering', 'design'], seniority: ['senior'] },
    ] as const) {
      const spec = { ask: 'as typed', positions: [{ role }] } as unknown as QuerySpec;
      expect(partsOf(spec).filter((p) => !p.unsaid)).toEqual([]);
      expect(exactlyOf(spec)).toBeUndefined();
      expect(wantedOf(spec)).toBe('people who fit "as typed"');
      expect(askedFor(spec).noun).toMatch(/ at that level$/);
    }
  });

  it('a level with a job title, or alone', () => {
    const one = (role: object) => partsOf({ ask: 'x', positions: [{ role }] } as QuerySpec)[0]!.one;
    expect(one({ titles: ['data scientist'], seniority: ['senior'] })).toBe('is a senior data scientist');
    expect(one({ titles: ['account manager'], seniority: ['manager'] })).toBe('is an account manager');
    expect(one({ seniority: ['vp'] })).toBe('is a VP');
    expect(one({ seniority: ['senior'] })).toBe('works in a senior role');
  });

  const team = (titles: string[], org = 'Corvant') =>
    seed(titles.length, (i) => ({
      headline: `${titles[i]} at ${org}`,
      currentTitle: titles[i],
      currentOrganizationRaw: org,
    }));
  type Ui = { fallback?: { tier: string; rows: { person: { displayName: string }; evidence?: string }[] }[] };

  it('engineering managers at a company where they know three engineers: the closest, never people to ask', async () => {
    await team(['Software Engineer', 'Software Engineer', 'Software Engineer']);
    const { env, d } = await search({
      ask: 'engineering managers at Corvant',
      roles: ['engineering managers'],
      companies: ['Corvant'],
    });
    expect(env.summary).toMatch(
      /^Nobody you know is an engineering manager\. 3 are at Corvant\. Closest: 3 engineers at Corvant \(.+\), none at that level\./,
    );
    expect(d.nextStep).toMatch(/^Present the closest people above\. .*find_people with the same ask/);
    expect(d.nextStep).not.toMatch(/\bengineers\b/);
    expect(wantedOf(getSet(d.setId)!.spec)).toBe('engineering managers at Corvant');
    const fallback = (env.data as { ui: Ui }).ui.fallback!;
    expect(fallback[0]).toMatchObject({ tier: 'near' });
    expect(fallback[0]!.rows.map((r) => r.evidence)).toEqual(Array(3).fill('Not at that level'));
    const asked = fallback.filter((s) => s.tier === 'connector').flatMap((s) => s.rows);
    expect(asked.map((r) => r.person.displayName).filter((n) => NAMES.slice(0, 3).includes(n))).toEqual([]);
  });

  it('senior engineers, knowing others: the level is in what nobody is', async () => {
    await team(['Software Engineer', 'Software Engineer', 'Engineering Manager', 'Staff Engineer']);
    const { env } = await search({ ask: 'senior engineers I know', roles: ['senior engineers'] });
    expect(env.summary).toMatch(
      /^Nobody you know is a senior engineer\. One level up or down, \d people fit\.$/,
    );
  });

  it('a level with no words of its own: "fits all of that", and the ask whole for what to look for', async () => {
    await team(['Software Engineer', 'Software Engineer']);
    const { env, d } = await search({
      ask: 'engineering students at Corvant',
      companies: ['Corvant'],
      roles: ['engineering students'],
    });
    expect(env.summary).not.toMatch(/Nobody you know is an engineer\b/);
    expect(d.nextStep ?? '').not.toMatch(/to show engineers/);
  });
});

describe('a list of jobs is said whole', () => {
  const team = async (titles: string[], over: Partial<Person> = {}) => {
    await seed(titles.length, (i) => ({
      currentTitle: titles[i],
      headline: `${titles[i]} at Brightpan ${i}`,
      location: BOSTON,
      ...over,
    }));
  };

  it.each([
    [
      ['data scientists', 'lawyers'],
      ['Lawyer', 'Attorney'],
      'data scientists or lawyers',
      'a data scientist or a lawyer',
    ],
    [['founders', 'engineers'], ['Software Engineer'], 'founders or engineers', 'a founder or an engineer'],
    [
      ['design managers', 'VPs of engineering'],
      ['Design Manager', 'VP of Engineering'],
      'design managers or VPs of engineering',
      'a design manager or a VP of engineering',
    ],
    [['directors', 'VPs'], ['VP of Sales', 'Director of Sales'], 'directors or VPs', 'a director or a VP'],
  ])('%j with %j', async (roles, titles, are, one) => {
    await team(titles);
    const said = titles.length === 1 ? `1 is ${one}` : `${titles.length} are ${are}`;
    const { env } = await search({ ask: `${roles.join(' or ')} at Corvant`, roles, companies: ['Corvant'] });
    expect(env.summary).toContain(`Nobody you know is at Corvant. ${said}.`);
    resetTurnSearchesForTests();
    const there = await search({ ask: `${roles.join(' or ')} in Denver`, roles, places: ['Denver'] });
    expect(there.env.summary).toContain(
      titles.length === 1
        ? `Nobody you know is in Denver. ${said}.`
        : `Nobody you know is ${one} in Denver. These are the ${are} you know, elsewhere.`,
    );
  });

  it.each([
    ['banking managers', 'Investment Banker', '1 banker at Corvant'],
    ['investing leads', 'VC Associate', '1 investor at Corvant'],
  ])('%s: the %s there is the closest', async (role, title, close) => {
    await team([title], { currentOrganizationRaw: 'Corvant', headline: `${title} at Corvant` });
    const { env } = await search({ ask: `${role} at Corvant`, roles: [role], companies: ['Corvant'] });
    const ui = (
      env.data as { ui: { fallback: { tier: string; rows: { evidence: string }[]; said: object }[] } }
    ).ui;
    expect(ui.fallback[0]!.tier).toBe('near');
    expect(ui.fallback[0]!.rows[0]!.evidence).toBe('Not at that level');
    expect(env.summary).toContain(close);
    expect(env.summary).toContain('not at that level');
  });

  it('nobody does any of it: each job is named', async () => {
    await seed(0);
    const { env } = await search({
      ask: 'data scientists or lawyers',
      roles: ['data scientists', 'lawyers'],
    });
    expect(env.summary).toContain('Nobody you know is a data scientist or a lawyer.');
  });

  it('a list with a job of no known field is never widened to another field', async () => {
    await seed(2, (i) => ({
      currentTitle: ['CEO', 'Founding Engineer & CTO'][i],
      headline: ['CEO at Brightpan', 'Founding Engineer & CTO at Brightpan'][i],
    }));
    const { env, d } = await search({
      ask: 'chiefs of staff or analysts',
      roles: ['chiefs of staff', 'analysts'],
    });
    expect(getSet(d.setId)!.relaxed).toBeUndefined();
    expect(d.counts.strong + d.counts.likely).toBe(0);
    expect(env.summary).not.toContain('With any title in that field');
  });

  it('too many to read out, or a word that is no job: "that", never one of them', async () => {
    await team(['Lawyer', 'Product Designer']);
    for (const roles of [['engineers', 'PMs', 'nurses', 'lawyers', 'designers'], ['tech']]) {
      resetTurnSearchesForTests();
      const { env, d } = await search({ ask: `${roles.join(', ')} in Denver`, roles, places: ['Denver'] });
      expect(env.summary).toMatch(/^Nobody you know (?:fits all of (?:that|it)|is in Denver)\./);
      expect(`${env.summary} ${d.nextStep}`).not.toMatch(/is an engineer|engineers in Denver|a tech\b/);
    }
  });
});

describe('asked for one person', () => {
  it('6 fit: the one named is not called the only one, and "more" has the rest', async () => {
    await seed(6, (i) => ({ strength: 0.9 - i / 10 }));
    const { env, d } = await search({ ask: 'show me 1 recruiter', roles: ['recruiters'], limit: 1 });
    expect(env.kind).toBe('text');
    expect(env.summary).toBe('Ines Calder fits: Technical Recruiter at Brightpan 0.');
    expect(d.counts.strong).toBe(6);
    expect(d.replyStyle).toContain('Never call them the only one');
    expect(d.replyStyle).not.toContain('Exactly one');
    const rest = await execute(
      'search_network_more',
      { setId: d.setId, action: 'more' },
      makeCtx(user, { caller: 'llm' }),
    );
    expect((rest.data as { ui: { rows: unknown[] } }).ui.rows).toHaveLength(5);
  });

  it('1 fits: said as the one', async () => {
    await seed(1);
    const { env, d } = await search({ ask: 'show me 1 recruiter', roles: ['recruiters'], limit: 1 });
    expect(env.summary).toBe(
      'Ines Calder is the one person you know who fits: Technical Recruiter at Brightpan 0.',
    );
    expect(d.replyStyle).toContain('Exactly one person the student knows fits');
  });
});

describe('the card lists some of who fits', () => {
  it.each([2, 3])('a limit of %d of 5: both numbers, and where the rest is', async (limit) => {
    await seed(5, (i) => ({ strength: 0.9 - i / 10 }));
    const { env, d } = await search({ ask: `show me ${limit} recruiters`, roles: ['recruiters'], limit });
    expect(env.summary).toBe('5 people match.');
    expect(d.replyStyle).toContain(`The card lists ${limit} of the 5 who fit`);
    expect(d.replyStyle).toContain('search_network_more action more');
    expect(d.replyStyle).not.toMatch(/already lists everyone|how many rows the card shows/);
    const page = await execute(
      'search_network_more',
      { setId: d.setId, action: 'more' },
      makeCtx(user, { caller: 'llm' }),
    );
    const style = payload(page, 'search_network_more').replyStyle;
    expect(style).toContain(
      `The card lists ${5 - limit} more people who fit, beside the ones already shown.`,
    );
    expect(style).toContain('Everyone found so far has now been shown.');
    expect(style).not.toContain('already lists everyone');
  });

  it('a limit nobody is cut by: everyone', async () => {
    await seed(5);
    const { d } = await search({ ask: 'show me 5 recruiters', roles: ['recruiters'], limit: 5 });
    expect(d.replyStyle).toContain('The card already lists everyone');
  });
});

describe('blank filters ask for nothing', () => {
  it.each(['roles', 'companies', 'schools', 'industries', 'places', 'topics', 'criteria', 'yc'])(
    '%s: [""]',
    async (key) => {
      await seed(3);
      const env = await execute(
        'search_network',
        { ask: 'who do I know', [key]: ['', '  '] },
        makeCtx(user, { caller: 'llm' }),
      );
      expect(env.kind).toBe('error');
      const bare = await execute(
        'search_network',
        { ask: 'who do I know' },
        makeCtx(user, { caller: 'llm' }),
      );
      expect(env.summary).toBe(bare.summary);
      expect(env.summary).not.toContain('Calder');
    },
  );
});

describe('a full spec with only blanks in it asks for nothing either', () => {
  it.each([
    { positions: [{ role: { titles: [''] } }] },
    { positions: [{ company: { names: [' '] }, when: 'ever' }] },
    { positions: [{ company: { yc: { batches: [''] } } }] },
    { places: [{ names: [''], need: 'must' }] },
    { schools: [{ names: [' '] }] },
  ])('%j', async (part) => {
    await seed(3);
    const env = await execute('search_network_spec', { ask: 'who do I know', ...part }, makeCtx(user));
    expect(env.kind).toBe('error');
  });

  it('and a blank beside a job changes nothing', async () => {
    await seed(3);
    const env = await execute(
      'search_network_spec',
      { ask: 'recruiters', positions: [{ role: { titles: ['', 'recruiter'] }, company: { names: [''] } }] },
      makeCtx(user),
    );
    expect(env.summary).toBe('3 people match.');
  });
});

describe('a spec that went through lint is taken back', () => {
  it.each([
    [{ families: ['founders', 'engineers'] }],
    [{ families: ['software engineers', 'data scientists'] }],
    [{ families: ['directors', 'VPs'] }],
  ])('%j', async (role) => {
    await seed(1);
    const given = { ask: 'who do I know', positions: [{ role }] } as unknown as QuerySpec;
    // as it is kept, notes and all
    const once = { ...lintSpec(given).spec, lint: ['a note'] };
    const env = await execute('search_network_spec', once, makeCtx(user, { caller: 'router' }));
    expect(env.kind).not.toBe('error');
    expect(lintSpec(once).spec.positions).toEqual(once.positions);
  });
});

describe('a lookup, or someone to reach', () => {
  const step = async (ask: string) => {
    resetTurnSearchesForTests();
    return (await search({ ...REACH, ask }, ask)).d.nextStep!;
  };
  it('asks about the people they have only get an offer', async () => {
    await seed(3);
    for (const ask of [
      'do I have any recruiters',
      'do i already have recruiters?',
      'have I got any recruiters',
      'who are my recruiters',
      'who do I know who works in open source recruiting',
      'which open-source recruiters do I know',
    ])
      expect(await step(ask), ask).toMatch(/^Offer once, in one short question/);
  });
  it('asks for someone to reach run on', async () => {
    await seed(3);
    for (const ask of [
      'help me source recruiters I know',
      'source recruiters, who do I know',
      'I want to source people I know in recruiting',
      'do I have any recruiters I could reach out to',
    ])
      expect(await step(ask), ask).toMatch(/^In this same turn, without asking, call find_people/);
  });
  it('nobody found: new people are looked for whatever the words were', async () => {
    await seed(0);
    expect(await step('do I have any recruiters')).toMatch(/without asking, call find_people/);
  });
});

describe('friends in search switched off: said as that, never as if nobody shared', () => {
  const LINE = "I can't look through your friends' people right now.";
  const off = () => db.kv.put({ key: 'flag:friendsInSearch', value: false });

  it.each([1, 3, 6])('%d found and asked through friends: no friends step, and the line', async (n) => {
    await seed(n);
    ana(2);
    await off();
    const { d } = await search({ ...REACH, ask: 'recruiters through friends' }, 'recruiters through friends');
    expect(d.nextStep).not.toMatch(/search_network_more/);
    expect(d.nextStep).toContain(`Say "${LINE}"`);
    expect(d.throughFriends).toBeUndefined();
    const env = await more(d.setId, 'through friends');
    expect(env.kind).toBe('text');
    expect(env.summary).toBe(LINE);
    expect(JSON.stringify([d, env])).not.toMatch(/Nobody shares/);
    expect(payload(env, 'search_network_more').available).toBe(false);
    expect(asked()).toBe(0);
    expect(throughOfSet(d.setId)).toBeUndefined();
  });

  it('not asked about friends: nothing of them is said', async () => {
    await seed(3);
    ana(2);
    await off();
    const { d } = await search(REACH);
    expect(d.nextStep).toMatch(/^In this same turn, without asking, call find_people/);
    expect(JSON.stringify(d)).not.toMatch(/Nobody shares/);
  });
});

describe('friends are looked through while the search reads on', () => {
  it('the lookup has started before the further read ends, and runs once', async () => {
    await seed(1);
    const one = (await db.people.get('r0'))!;
    await db.people.clear();
    await db.people.bulkPut(
      Array.from({ length: 60 }, (_, i) => ({
        ...one,
        id: `v${i}`,
        displayName: `Pat Number${i}`,
        nameNormalized: `pat number${i}`,
      })),
    );
    const order: string[] = [];
    through.search.mockImplementationOnce(async () => {
      order.push('friends');
      return undefined;
    });
    llm.judge.mockImplementation(
      async (_s: string, build: (w: (t: string, s: string) => string) => string) => {
        const call = llm.judge.mock.calls.length;
        if (call > 4) await new Promise((r) => setTimeout(r, 30));
        order.push(call > 4 ? 'further' : 'first');
        return {
          people: build((_t, s) => s)
            .split(/\n(?=P\d+ \(answer )/)
            .filter((b) => /^P\d+ \(answer /.test(b))
            .map((b) => ({
              person: /^P\d+/.exec(b)![0],
              answers: [{ question: 'Q1', answer: 'no', quote: 'Technical Recruiter' }],
            })),
        };
      },
    );
    await search({ ...REACH, criteria: ['hires interns'] });
    expect(order.filter((x) => x === 'friends')).toHaveLength(1);
    expect(order.filter((x) => x === 'further')).toHaveLength(2);
    expect(order.indexOf('friends')).toBeLessThan(order.indexOf('further'));
  });
});

describe('the router: "through friends" after a search', () => {
  const route = (text: string, thread?: ThreadContext) =>
    routeUtterance(text, {
      registry,
      people: [] as MatchablePerson[],
      companies: [],
      cards: [],
      drafts: [],
      modeNote: '',
      settingsHref: '/settings/integrations',
      thread,
    } as RouterContext);
  const threads: [string, ThreadContext][] = [
    ['a table', { lastKind: 'people_table', table: { setId: 'rs7' } }],
    [
      'one person',
      {
        lastKind: 'text',
        focus: { id: 'p1', name: 'Ines Calder' },
        onlyOne: { setId: 'rs7', ask: 'recruiters', person: { id: 'p1', name: 'Ines Calder' } },
      },
    ],
  ];
  it.each(threads)('after %s', (_what, thread) => {
    for (const say of [
      'through friends',
      'through my friends?',
      'who can my friends introduce',
      'who can my friends introduce me to?',
      'anyone through friends',
      "friends' people",
      "my friends' people",
      'what about through friends',
      'who do my friends know',
    ])
      expect(route(say, thread), say).toMatchObject({
        kind: 'tool',
        tool: 'search_network_more',
        input: { setId: 'rs7', action: 'friends' },
      });
    // these keep their own meaning
    for (const say of ['show my friends', 'show more', 'why'])
      expect(JSON.stringify(route(say, thread)), say).not.toMatch(/"action":"friends"/);
  });

  it('with no search before it, it is not one', () => {
    expect(JSON.stringify(route('through friends'))).not.toMatch(/"action":"friends"/);
  });
});

/**
 * A search that comes up short ends on one way to have more people next time: joining a group, adding friends, or the
 * daily goal, whichever fits this student, and never more than one, nor the same one again soon.
 */
describe('a short search ends on one way to grow who they can reach', () => {
  type Suggest = { kind: string; say: string; page: string; how: string; facts: Record<string, unknown> };
  const suggest = (d: Payload) => (d as Payload & { thenSuggest?: Suggest }).thenSuggest;
  const inChat = (id: string, input: Record<string, unknown>, caller: 'llm' | 'router' = 'llm') =>
    execute('search_network', input, makeCtx(user, { caller, conversationId: id }));
  const FEW = { ask: 'recruiters to talk to', roles: ['recruiters'] };
  const OTHER = { ask: 'nurses to talk to', roles: ['nurse'] };

  beforeEach(() => {
    resetGrowForTests();
    // the default groups of the fake server are joined here unless a test says otherwise
    for (const g of api.state.groups) g.joined = true;
  });

  it('enough people: nothing is suggested', async () => {
    await seed(6);
    expect(suggest(payload(await inChat('c1', FEW)))).toBeUndefined();
  });

  it('nobody shares with them: friends, as one sentence with where it is done', async () => {
    await seed(3);
    const s = suggest(payload(await inChat('c1', FEW)))!;
    expect(s.kind).toBe('friends');
    expect(s.say).toBe('Adding a friend or two on Orbit puts their people in your searches too.');
    expect(s.page).toBe('Friends');
    expect(s.how).toMatch(/one short sentence/);
    expect(s.how).toMatch(/never a question/);
    expect(`${s.say} ${s.how}`).not.toMatch(/[—–!]/);
  });

  it('their school has a group they are not in: the group comes first, with how many people it adds', async () => {
    await seed(3);
    withSchoolGroup(api, 'berkeley', {
      proof: 'email',
      yours: true,
      joined: false,
      members: [{ name: 'Sol Reddick', shares: 3 }],
    });
    const s = suggest(payload(await inChat('c1', FEW)))!;
    expect(s.kind).toBe('group');
    expect(s.say).toMatch(/^The Berkeley group on Orbit would add /);
    expect(s.say).toMatch(/your school email already gets you in\.$/);
  });

  it('one per conversation, and not the same one again in a new conversation', async () => {
    await seed(3);
    expect(suggest(payload(await inChat('c1', FEW)))?.kind).toBe('friends');
    resetTurnSearchesForTests();
    // the same conversation: said once is enough
    expect(suggest(payload(await inChat('c1', OTHER)))).toBeUndefined();
    resetTurnSearchesForTests();
    // a new conversation a little later: nothing yet, so a student is never told in every chat
    expect(suggest(payload(await inChat('c2', OTHER)))).toBeUndefined();
    const said = await readGrowSaid(user.id);
    expect(Object.keys(said.at)).toEqual(['friends']);
    expect(said.conversationId).toBe('c1');
  });

  it('the off switch turns it off', async () => {
    await seed(3);
    await db.kv.put({ key: 'flag:growNudge', value: false });
    expect(suggest(payload(await inChat('c1', FEW)))).toBeUndefined();
    expect((await readGrowSaid(user.id)).lastAt).toBeUndefined();
  });

  it('with no AI writing the reply: a table says nothing more, and it is not counted as said', async () => {
    await seed(3);
    const env = await inChat('c1', FEW, 'router');
    expect(env.kind).toBe('people_table');
    expect(env.summary).not.toMatch(/friend or two/);
    expect((await readGrowSaid(user.id)).lastAt).toBeUndefined();
  });

  it('with no AI writing the reply: an answer in one sentence ends on it', async () => {
    await seed(1);
    const env = await inChat('c1', FEW, 'router');
    expect(env.kind).toBe('text');
    expect(env.summary).toMatch(/ Adding a friend or two on Orbit puts their people in your searches too\.$/);
    expect((await readGrowSaid(user.id)).at.friends).toBeDefined();
  });
});

/**
 * With no AI to take the next step, a one-person answer to "find me ..." is marked for the chat to go on to new
 * people itself. "Who do I know" is a question about their own people and stops there, and a model is told in words.
 */
describe('one person found with no AI: the chat goes on to new people', () => {
  const goes = (env: ResultEnvelope) =>
    (env.data as { ui?: { onlyOne?: { newPeople?: boolean } } } | undefined)?.ui?.onlyOne?.newPeople;
  const ask = (input: Record<string, unknown>, caller: 'llm' | 'router') =>
    execute('search_network', input, makeCtx(user, { caller }));

  it('asked to find people: marked', async () => {
    await seed(1);
    const env = await ask(REACH, 'router');
    expect(env.kind).toBe('text');
    expect(goes(env)).toBe(true);
  });

  it('"which recruiters do I know": not marked', async () => {
    await seed(1);
    expect(goes(await ask(LOOKUP, 'router'))).toBeUndefined();
  });

  it('a model takes the step from its own instructions: not marked', async () => {
    await seed(1);
    expect(goes(await ask(REACH, 'llm'))).toBeUndefined();
  });

  it('"I haven’t talked to": everyone new fits that, so it is marked; "went quiet" is about people they know', async () => {
    await seed(1);
    // the search as the chat with no AI writes it
    const spec = (relationship: Record<string, unknown>) =>
      execute(
        'search_network_spec',
        {
          ask: 'find recruiters',
          positions: [{ role: { families: ['people_recruiting'] } }],
          relationship,
        },
        makeCtx(user, { caller: 'router' }),
      );
    const not = await spec({ contact: 'not_talked' });
    expect(not.kind).toBe('text');
    expect(goes(not)).toBe(true);
    resetTurnSearchesForTests();
    expect(goes(await spec({ warmthAtLeast: 'faint' }))).toBeUndefined();
  });
});
