import 'fake-indexeddb/auto';
import { buildDiscoverProfile, type Person } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import {
  changeMind,
  clumsiness,
  hardWeek,
  hear,
  keepAnswer,
  type Mind,
  momentFor,
  questionFor,
  readAnswer,
  readMind,
  readWeek,
  remarkFor,
  saidIt,
  type Week,
} from './orbiMind';

const NOW = new Date('2026-12-16T15:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const person = (id: string, displayName: string, strength = 0.5) =>
  ({ id, userId: 'u', displayName, firstName: displayName.split(' ')[0], isHuman: true, strength }) as Person;
const maya = person('maya', 'Maya Ito');
const jonah = person('jonah', 'Jonah Reed', 0.9);
const people = new Map([maya, jonah].map((p) => [p.id, p]));
const week = (over: Partial<Week> = {}): Week => ({
  sent: 0,
  replied: [],
  answers: new Map(),
  daysWritten: 0,
  repliesThisWeek: 0,
  nosThisWeek: 0,
  hoping: [],
  calls: new Map(),
  ...over,
});
const mind = (over: Partial<Mind> = {}): Mind => ({
  met: ago(20),
  landings: 0,
  bumps: 0,
  said: {},
  asked: [],
  nerves: [],
  ...over,
});
const answered = (p: Person, at: string, no = false) => new Map([[p.id, { at, no, automatic: false }]]);
/** everything it could ask is known */
const known = {
  story: 'a',
  wantToMeet: 'b',
  proudOf: 'c',
  aim: 'd',
  networkingHard: 'e',
};
const askedAll = ['nerdOut', 'lookUpTo', 'offClock'];

beforeEach(() => localStorage.clear());

describe('big from small', () => {
  it('an old answer a first sync brought in is not news', () => {
    const old = week({ sent: 3, replied: [maya], answers: answered(maya, ago(90)) });
    expect(momentFor(old, mind({ replies: 0, sent: 3 }))).toBeUndefined();
  });
  it('says nothing about what was there before it first looked', () => {
    expect(momentFor(week({ replied: [maya], answers: answered(maya, ago(1)) }), mind())).toBeUndefined();
  });
  it('a lap for the first reply ever, a nod for a later one, nothing for a no', () => {
    const one = week({ sent: 3, replied: [maya], answers: answered(maya, ago(0.1)) });
    expect(momentFor(one, mind({ replies: 0, sent: 3 }))).toMatchObject({ kind: 'lap', who: maya });
    expect(momentFor(one, mind({ replies: 1, sent: 3 }), 0)).toBeUndefined();
    const two = week({
      ...one,
      replied: [maya, jonah],
      answers: new Map([...one.answers, ...answered(jonah, ago(0))]),
    });
    expect(momentFor(two, mind({ replies: 1, sent: 3 }))).toEqual({ kind: 'nod' });
    const no = week({ sent: 3, replied: [maya], answers: answered(maya, ago(0.1), true) });
    expect(momentFor(no, mind({ replies: 0, sent: 3 }))).toBeUndefined();
  });
  it('a smile for the first message out, and only now and then after', () => {
    expect(momentFor(week({ sent: 1 }), mind({ replies: 0, sent: 0 }), 0.99)).toEqual({ kind: 'smile' });
    expect(momentFor(week({ sent: 9 }), mind({ replies: 0, sent: 8 }), 0.99)).toBeUndefined();
    expect(momentFor(week({ sent: 9 }), mind({ replies: 0, sent: 8 }), 0.1)).toEqual({ kind: 'smile' });
  });
});

describe('what it says when opened', () => {
  it('nothing on the day they met, and once a day at most', () => {
    expect(remarkFor(week(), mind({ met: ago(0) }), {}, people, NOW)).toBeUndefined();
    const r = remarkFor(week(), mind(), {}, people, NOW)!;
    expect(r.kind).toBe('question');
    saidIt('u', r, NOW);
    expect(remarkFor(week(), { ...readMind('u', NOW), met: ago(20) }, {}, people, NOW)).toBeUndefined();
  });
  it('a hard week comes first and asks for nothing', () => {
    hear('u', 'ugh this was a rough week', undefined, NOW);
    const m = { ...readMind('u', NOW), met: ago(20) };
    expect(hardWeek(week(), m, NOW)).toBe(true);
    expect(remarkFor(week({ daysWritten: 6 }), m, {}, people, NOW)).toEqual({ kind: 'dayOff' });
    // said already: then it says nothing, and still does not ask
    expect(remarkFor(week(), { ...m, said: { dayOff: ago(1) } }, {}, people, NOW)).toBeUndefined();
    expect(hardWeek(week({ repliesThisWeek: 2, nosThisWeek: 2 }), mind(), NOW)).toBe(true);
    expect(hardWeek(week({ repliesThisWeek: 3, nosThisWeek: 2 }), mind(), NOW)).toBe(false);
  });
  it('brings back who they were scared of once there is a call or an answer, and once', () => {
    hear('u', "i'm so scared to text Maya", maya, NOW);
    const m = { ...readMind('u', NOW), met: ago(20), nerves: [{ personId: 'maya', at: ago(3) }] };
    expect(readMind('u', NOW).nerves).toHaveLength(1);
    const call = new Date(NOW.getTime() + 86_400_000).toISOString();
    const calls = new Map([['maya', call]]);
    const r = remarkFor(week({ calls, answers: answered(maya, ago(1)) }), m, known, people, NOW)!;
    expect(r).toMatchObject({ kind: 'cameTrue', who: maya, call });
    // a call that was already there is what scared them, not a win
    expect(remarkFor(week({ calls }), { ...m, asked: askedAll }, known, people, NOW)).toBeUndefined();
    expect(remarkFor(week({ answers: answered(maya, ago(1)) }), m, known, people, NOW)).toMatchObject({
      kind: 'cameTrue',
    });
    // a no is not brought up
    expect(
      remarkFor(
        week({ answers: answered(maya, ago(1), true) }),
        { ...m, asked: askedAll },
        known,
        people,
        NOW,
      ),
    ).toBeUndefined();
    saidIt('u', r, NOW);
    expect(readMind('u', NOW).said['nerves:maya']).toBeTruthy();
  });
  it('does not take "nervous" about nobody, or a plain mention, for nerves', () => {
    hear('u', "i'm nervous", undefined, NOW);
    hear('u', 'text Maya about the offer', maya, NOW);
    hear('u', "i'm so nervous about my call with Maya", maya, NOW);
    expect(readMind('u', NOW).nerves).toEqual([]);
  });
  it('knows when they are over it, and whose week it was', () => {
    hear('u', "i'm scared to text Maya", maya, NOW);
    hear('u', "i'm not scared of Maya anymore", maya, NOW);
    expect(readMind('u', NOW).nerves).toEqual([]);
    for (const t of [
      'Tell Maya I hope her tough week got better',
      "i'm not exhausted",
      'a hard day at work for him',
    ])
      hear('u', t, undefined, NOW);
    expect(readMind('u', NOW).rough).toBeUndefined();
    for (const t of [
      'rough week',
      "it's been a brutal few days",
      'i had a really hard week',
      "i'm so burnt out",
    ]) {
      localStorage.clear();
      hear('u', t, undefined, NOW);
      expect(readMind('u', NOW).rough, t).toBeTruthy();
    }
  });
  it('notices effort only when it is there and nobody answered', () => {
    const m = mind({ asked: askedAll });
    expect(remarkFor(week({ daysWritten: 5 }), m, known, people, NOW)).toEqual({ kind: 'effort', days: 5 });
    expect(remarkFor(week({ daysWritten: 5, repliesThisWeek: 1 }), m, known, people, NOW)).toBeUndefined();
    expect(remarkFor(week({ daysWritten: 4 }), m, known, people, NOW)).toBeUndefined();
  });
  it('roots for someone, and remembers when it was right', () => {
    const m = mind({ asked: askedAll });
    const r = remarkFor(week({ hoping: [jonah] }), m, known, people, NOW)!;
    expect(r).toEqual({ kind: 'fave', who: jonah });
    saidIt('u', r, NOW);
    const next = new Date(NOW.getTime() + 2 * 86_400_000);
    const later = { ...readMind('u', next), met: ago(20) };
    const w = week({ answers: answered(jonah, new Date(NOW.getTime() + 86_400_000).toISOString()) });
    expect(remarkFor(w, later, known, people, next)).toEqual({ kind: 'calledIt', who: jonah });
  });
});

describe('its one question a week', () => {
  it('asks only what is not known, never twice, and waits a week', () => {
    expect(questionFor({ targetIndustries: ['Fintech'] }, mind(), NOW)!.text).toBe(
      "Wait, how'd you even get into fintech?",
    );
    expect(questionFor({ targetIndustries: ['AI'] }, mind(), NOW)!.text).toContain('AI?');
    expect(questionFor({ story: 'x' }, mind(), NOW)!.id).toBe('wantToMeet');
    expect(questionFor({}, mind({ asked: ['story'] }), NOW)!.id).toBe('wantToMeet');
    expect(questionFor({}, mind({ said: { question: ago(6) } }), NOW)).toBeUndefined();
    expect(questionFor(known, mind({ asked: askedAll }), NOW)).toBeUndefined();
  });
  it('tells an answer from a pass and from something else', () => {
    for (const t of [
      'my dad ran a bank',
      'a robotics club in high school',
      'founders at climate startups',
      'write music',
      'When I was 12 my dad got laid off',
      'Help people learn to code',
      'find peace honestly',
      'going to open mics',
    ])
      expect(readAnswer(t), t).toBe('answer');
    for (const t of ['nah', 'idk', 'not now', 'Skip.', 'never mind', 'rather not say', 'no thanks'])
      expect(readAnswer(t), t).toBe('pass');
    for (const t of [
      'show me my map',
      'who should I text?',
      '/fb slow',
      'find people at Stripe',
      'I want to email Maya',
      'Tell me about Stripe',
      'Schedule a call with Maya',
      'Give me 10 people at Stripe',
      'write Maya a message',
      'who should I text',
      'can you draft something for Jonah',
    ])
      expect(readAnswer(t), t).toBe('other');
  });
  it('what they answer reaches Discover, can be taken back, and never replaces their own words', async () => {
    await db.goals.clear();
    const q = questionFor({ story: 'x' }, mind(), NOW)!;
    const kept = (await keepAnswer({ id: 'u' }, q, 'Founders of climate startups'))!;
    const goals = (await db.goals.get('u'))!;
    expect(goals.wantToMeet).toBe('Founders of climate startups');
    const profile = buildDiscoverProfile({
      user: { id: 'u', school: 'Cornell', majors: [] },
      goals,
      targetCompanies: [],
      resumeFacets: [],
    } as never);
    expect(profile.wantToMeet?.titles).toEqual(['Founder']);
    expect(await keepAnswer({ id: 'u' }, q, 'someone else')).toBeUndefined();
    expect(await kept.undo()).toBe(true);
    expect((await db.goals.get('u'))?.wantToMeet || undefined).toBeUndefined();
  });
});

describe('landing', () => {
  it('gets better with the months and with practice, and is never perfect', () => {
    const new_ = clumsiness({ met: ago(0), landings: 0 }, NOW);
    const month = clumsiness({ met: ago(30), landings: 60 }, NOW);
    expect(new_).toBeCloseTo(0.33);
    expect(month).toBeLessThan(new_);
    expect(clumsiness({ met: ago(120), landings: 500 }, NOW)).toBe(0.02);
  });
});

describe('the week, read from what the app holds', () => {
  it('counts days written, who answered after, and who it is still hoping for', async () => {
    await Promise.all([db.people.clear(), db.outbound.clear(), db.messages.clear(), db.events.clear()]);
    await db.people.bulkPut([maya, jonah]);
    await db.outbound.bulkPut([
      { id: 'o1', userId: 'u', personId: 'maya', status: 'sent', sentAt: ago(3) },
      { id: 'o2', userId: 'u', personId: 'jonah', status: 'sent', sentAt: ago(2) },
    ] as never);
    await db.messages.bulkPut([
      { id: 'm0', userId: 'u', fromPersonId: 'maya', direction: 'inbound', sentAt: ago(9), bodyText: 'old' },
      {
        id: 'm1',
        userId: 'u',
        fromPersonId: 'maya',
        direction: 'inbound',
        sentAt: ago(1),
        bodyText: 'Sure, happy to chat. Does Thursday work?',
      },
    ] as never);
    const w = await readWeek('u', NOW);
    expect([w.sent, w.daysWritten, w.repliesThisWeek, w.nosThisWeek]).toEqual([2, 2, 1, 0]);
    expect(w.replied.map((p) => p.id)).toEqual(['maya']);
    expect(w.hoping.map((p) => p.id)).toEqual(['jonah']);
  });
});

it('a blocked store never stops it', () => {
  localStorage.setItem('orbit:orbi:u', '{bad');
  expect(readMind('u', NOW).landings).toBe(0);
  expect(changeMind('u', (m) => ({ landings: m.landings + 1 }), NOW).landings).toBe(1);
});
