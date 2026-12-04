/**
 * The first step (F-1) and who leads a company's ways in (F-3), on the round 3 audit's student: a first-year with a
 * summer software internship goal, Google and Stripe as targets, and a 41-row LinkedIn file in which everyone is
 * known only slightly. The order has to come from what the people do, never from the file's order.
 */
import { type Person, scoreCandidate, type User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { generateBrief, raiseFirstSteps, revalidatePending } from './brief';
import { strongRoute } from './companyFinds';
import {
  type FirstStepInput,
  firstStepCandidates,
  firstStepCount,
  leadText,
  pickFirstSteps,
  startWithText,
} from './firstStep';
import { fitFor, rankContext, rankPeople, rankWays } from './fitRank';
import { importLinkedInExport } from './linkedin';

const goals = {
  targetRoles: ['Software Engineer Intern'],
  targetFunctions: ['swe', 'data'],
  aim: 'A summer 2027 software engineering internship, ideally at a fintech or a big tech company',
  cycleLabel: 'Summer 2027 internship recruiting',
};
const ctx = rankContext({
  goals,
  targets: [{ nameRaw: 'Google' }, { nameRaw: 'Stripe' }],
  school: 'University of Michigan - Dearborn',
});

const p = (name: string, title: string | undefined, org: string, extra: Partial<Person> = {}) =>
  ({
    id: name,
    displayName: name,
    firstName: name.split(' ')[0],
    currentTitle: title,
    currentOrganizationRaw: org,
    strength: 0.1,
    ...extra,
  }) as Person;

describe('who leads (F-3)', () => {
  const faint = { kind: 'direct' as const, score: 0.1 };
  const ways = (...people: Person[]) => people.map((person) => ({ person, route: faint }));
  const names = (xs: { person: { displayName?: string } }[]) => xs.map((x) => x.person.displayName);

  it('Google: the university recruiter leads, not the staff engineer the file lists first', () => {
    const ranked = rankWays(
      ways(
        p('Ines Garcia', 'Staff Software Engineer', 'Google'),
        p('Priya Natarajan', 'Software Engineer', 'Google'),
        p('Daniel Okafor', undefined, 'Google'),
        p('Chloe Muller', 'University Recruiter', 'Google'),
      ),
      ctx,
      strongRoute,
    );
    expect(names(ranked)[0]).toBe('Chloe Muller');
    // the person with no title is last, whatever else is true of them
    expect(names(ranked).at(-1)).toBe('Daniel Okafor');
    expect(fitFor(ranked[0]!.person, ctx)?.why).toBe('Chloe recruits interns at Google');
  });

  it('Stripe: the technical recruiter leads, the account executive does not', () => {
    const ranked = rankWays(
      ways(
        p('Sofia Alvarez', 'Account Executive', 'Stripe'),
        p('Ethan Park', 'Software Engineer II', 'Stripe'),
        p('Hannah Lindqvist', 'Technical Recruiter', 'Stripe'),
      ),
      ctx,
      strongRoute,
    );
    expect(names(ranked)).toEqual(['Hannah Lindqvist', 'Ethan Park', 'Sofia Alvarez']);
    expect(fitFor(ranked[0]!.person, ctx)?.why).toBe('Hannah recruits at Stripe');
  });

  it('McKinsey: a contact with no title is never the headline', () => {
    const ranked = rankWays(
      ways(
        p('Elena Petrova', undefined, 'McKinsey & Company'),
        p('Kwame Mensah', 'Engagement Manager', 'McKinsey & Company'),
      ),
      ctx,
      strongRoute,
    );
    expect(names(ranked)).toEqual(['Kwame Mensah', 'Elena Petrova']);
    expect(fitFor(ranked[1]!.person, ctx)).toBeUndefined();
  });

  it('someone the student knows well still leads a tier of faint ties', () => {
    const friend = {
      person: p('Maya Chen', 'Marketing Manager', 'Stripe'),
      route: { kind: 'direct' as const, score: 0.8 },
    };
    const recruiter = { person: p('Hannah Lindqvist', 'Technical Recruiter', 'Stripe'), route: faint };
    expect(names(rankWays([recruiter, friend], ctx, strongRoute))).toEqual(['Maya Chen', 'Hannah Lindqvist']);
  });

  it('an alum is said by school, with the campus left off', () => {
    const fit = fitFor(p('Ines Garcia', 'Software Engineer', 'Google', { isAlumni: true }), ctx);
    expect(fit?.kind).toBe('alum');
    expect(fit?.why).toBe('Ines went to Michigan and works at Google');
  });

  it('a recruiter who is not for students is not said to recruit interns', () => {
    expect(fitFor(p('Owen Doyle', 'Tech Recruiter', 'Capital One'), ctx)?.why).toBe(
      'Owen recruits at Capital One',
    );
    expect(fitFor(p('Tomas Ferreira', 'Campus Recruiting Coordinator', 'Goldman Sachs'), ctx)?.why).toBe(
      'Tomas recruits interns at Goldman Sachs',
    );
  });

  it('people are ranked for the first step too: target recruiters, then the rest', () => {
    const order = rankPeople(
      [
        { person: p('Sofia Alvarez', 'Account Executive', 'Stripe') },
        { person: p('Tomas Ferreira', 'Campus Recruiting Coordinator', 'Goldman Sachs') },
        { person: p('Chloe Muller', 'University Recruiter', 'Google') },
        { person: p('Liam OConnor', 'Consulting Analyst', 'Deloitte') },
      ],
      ctx,
    ).map((x) => x.person.displayName);
    expect(order.slice(0, 2)).toEqual(['Chloe Muller', 'Tomas Ferreira']);
    expect(order.at(-1)).toBe('Liam OConnor');
  });
});

describe('how many first messages to raise', () => {
  const NOW = new Date('2026-12-03T15:00:00Z'); // a Thursday
  const base = (extra: Partial<FirstStepInput> = {}): FirstStepInput => ({
    now: NOW,
    settings: {
      weeklyOutreachTarget: 4,
      quietDays: [],
      dailySendCapGmail: 15,
      dailySendCapLinkedin: 10,
    } as never,
    people: new Map(),
    chats: [],
    targetCompanies: [],
    dismissCounts: new Map(),
    recentlyContacted: new Set(),
    outreachSentThisWeek: 0,
    outreachSentToday: 0,
    setupDoneAt: NOW.toISOString(),
    timezone: 'UTC',
    ...extra,
  });

  it('the day setup ends: one, and one more after each send, until the week is met', () => {
    expect(firstStepCount(base())).toBe(1);
    expect(firstStepCount(base({ outreachSentThisWeek: 1, outreachSentToday: 1 }))).toBe(1);
    expect(firstStepCount(base({ outreachSentThisWeek: 3, outreachSentToday: 3 }))).toBe(1);
    expect(firstStepCount(base({ outreachSentThisWeek: 4, outreachSentToday: 4 }))).toBe(0);
  });

  it('not on a day the student keeps free of messages', () => {
    expect(firstStepCount(base({ settings: { ...base().settings, quietDays: [4] } }))).toBe(0);
  });

  it('later days follow the pace: nothing at the weekend, today share on a working day', () => {
    const setup = '2026-12-01T15:00:00Z';
    const sat = new Date('2026-12-05T15:00:00Z');
    expect(firstStepCount(base({ now: sat, setupDoneAt: setup }))).toBe(0);
    expect(
      firstStepCount(base({ now: new Date('2026-12-07T15:00:00Z'), setupDoneAt: setup })),
    ).toBeGreaterThan(0);
  });
});

describe('picking the people', () => {
  const NOW = new Date('2026-12-03T15:00:00Z');
  const input = (people: Person[], extra: Partial<FirstStepInput> = {}): FirstStepInput => ({
    now: NOW,
    settings: {
      weeklyOutreachTarget: 4,
      quietDays: [],
      dailySendCapGmail: 15,
      dailySendCapLinkedin: 10,
    } as never,
    people: new Map(people.map((x) => [x.id, x])),
    chats: [],
    targetCompanies: [],
    dismissCounts: new Map(),
    recentlyContacted: new Set(),
    outreachSentThisWeek: 0,
    outreachSentToday: 0,
    setupDoneAt: NOW.toISOString(),
    timezone: 'UTC',
    ...extra,
  });
  const reach = { isHuman: true, linkedinSlug: 'x' };

  it('skips people with no title, with a chat, dismissed, hidden, or with nothing to reach them by', () => {
    const everyone = [
      p('A Notitle', undefined, 'Google', reach),
      p('B Chatted', 'University Recruiter', 'Google', reach),
      p('C Dismissed', 'University Recruiter', 'Google', reach),
      p('D Hidden', 'University Recruiter', 'Google', { ...reach, hiddenAt: '2026-01-01T00:00:00Z' }),
      p('E Noreach', 'University Recruiter', 'Google', { isHuman: true }),
      p('F Fine', 'Technical Recruiter', 'Stripe', reach),
    ];
    const inp = input(everyone, {
      chats: [{ personId: 'B Chatted', stage: 'outreach_sent' } as never],
      dismissCounts: new Map([['new_outreach:C Dismissed', 1]]),
    });
    expect(pickFirstSteps(inp, ctx, 5).map((x) => x.person.id)).toEqual(['F Fine']);
  });

  it('the cards sort the way the people were picked: the best fit leads Today, whatever the ids', () => {
    // a working day after setup, with several first messages planned, and ids that would sort the Stripe recruiter first
    const everyone = [
      p('a Hannah Lindqvist', 'Technical Recruiter', 'Stripe', reach),
      p('b Priya Natarajan', 'Software Engineer', 'Google', reach),
      p('c Chloe Muller', 'University Recruiter', 'Google', reach),
      p('d Ines Garcia', 'Staff Software Engineer', 'Google', reach),
    ];
    const inp = input(everyone, {
      setupDoneAt: '2026-11-20T15:00:00Z',
      goals,
      targetCompanies: [{ nameRaw: 'Google' }, { nameRaw: 'Stripe' }] as never,
      school: 'University of Michigan - Dearborn',
    });
    const picked = pickFirstSteps(inp, ctx, firstStepCount(inp)).map((x) => x.person.id);
    expect(picked.length).toBeGreaterThan(1);
    const cards = firstStepCandidates(inp);
    expect(cards.map((c) => c.personId)).toEqual(picked);
    const byScore = [...cards].sort(
      (a, b) =>
        scoreCandidate(b, new Map()) - scoreCandidate(a, new Map()) || a.personId!.localeCompare(b.personId!),
    );
    expect(byScore.map((c) => c.personId)).toEqual(picked);
    expect(new Set(cards.map((c) => scoreCandidate(c, new Map()))).size).toBe(cards.length);
    expect(picked[0]).toBe('c Chloe Muller');
  });

  it('does not call someone the student has already talked to a first message', () => {
    const talked = p('G Talked', 'University Recruiter', 'Google', {
      ...reach,
      strengthBreakdown: { lastConversationAt: '2026-11-01T00:00:00Z' } as never,
    });
    const fresh = p('H Fresh', 'Technical Recruiter', 'Stripe', reach);
    expect(pickFirstSteps(input([talked, fresh]), ctx, 5).map((x) => x.person.id)).toEqual(['H Fresh']);
  });

  it('leaves people the goals say nothing about to the other rules', () => {
    const inp = input([p('Z Barista', 'Barista / Shift Lead', 'Local Roots Coffee', reach)]);
    expect(pickFirstSteps(inp, ctx, 3)).toEqual([]);
  });

  it('words it: who to start with, and who is next once something went out', () => {
    const chloe = p('Chloe Muller', 'University Recruiter', 'Google');
    expect(startWithText(chloe)).toBe('Start with Chloe Muller, University Recruiter at Google.');
    expect(startWithText(chloe, true)).toBe('Next: Chloe Muller, University Recruiter at Google.');
    expect(startWithText(p('Pat Lee', undefined, 'Stripe'))).toBe('Start with Pat Lee at Stripe.');
    const card = { kind: 'new_outreach' as const, personId: 'Chloe Muller', signals: { firstStep: true } };
    const people = new Map([['Chloe Muller', chloe]]);
    expect(leadText([card], people)).toBe('Start with Chloe Muller, University Recruiter at Google.');
    expect(leadText([card, card], people)).toBe(
      'Start with Chloe Muller, University Recruiter at Google. 1 more is ready after that.',
    );
    // anything else on Today: the count says it
    expect(leadText([card, { kind: 'needs_you' as const }], people)).toBeUndefined();
  });
});

describe('a new student with a LinkedIn file (F-1)', () => {
  const NOW = new Date('2026-12-03T15:00:00Z');
  const HDR = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n';
  const row = (f: string, l: string, org: string, pos: string, on: string) =>
    `${f},${l},https://www.linkedin.com/in/${f.toLowerCase()}${l.toLowerCase()}-1,,${org},${pos},${on}\n`;
  const csv =
    HDR +
    row('Priya', 'Natarajan', 'Google', 'Software Engineer', '03 Mar 2025') +
    row('Chloe', 'Muller', 'Google', 'University Recruiter', '22 Jan 2025') +
    row('Daniel', 'Okafor', 'Google', '', '09 Dec 2024') +
    row('Sofia', 'Alvarez', 'Stripe', 'Account Executive', '30 Nov 2024') +
    row('Hannah', 'Lindqvist', 'Stripe', 'Technical Recruiter', '01 Oct 2024') +
    row('Liam', 'OConnor', 'Deloitte', 'Consulting Analyst', '04 May 2024') +
    row('Noah', 'Fischer', 'Deloitte', 'Talent Acquisition Specialist', '08 Apr 2024') +
    row('Ines', 'Garcia', 'Google', 'Staff Software Engineer', '01 Feb 2023');
  let user: User;

  beforeEach(async () => {
    await wipeDatabase();
    user = {
      id: 'u1',
      email: 'jbrooks@umich.edu',
      fullName: 'Jamie Brooks',
      firstName: 'Jamie',
      lastName: 'Brooks',
      school: 'University of Michigan - Dearborn',
      majors: [],
      timezone: 'UTC',
      onboardingStep: 5,
      createdAt: NOW.toISOString(),
    };
    await db.users.put(user);
    await db.settings.put({
      userId: 'u1',
      briefTimeLocal: '07:00',
      briefChannels: ['in_app'],
      quietDays: [],
      weeklyOutreachTarget: 4,
      dailySendCapGmail: 15,
      dailySendCapLinkedin: 10,
      perPersonCooldownHours: 72,
      maxBumps: 2,
      tonePreset: 'warm',
      warmUpEnabled: true,
      warmUpDays: 4,
    });
    await db.goals.put({
      userId: 'u1',
      cycleLabel: goals.cycleLabel,
      targetRoles: goals.targetRoles,
      targetFunctions: goals.targetFunctions,
      targetIndustries: [],
      targetLocations: [],
      ambition: 2,
      aim: goals.aim,
    });
    for (const [i, name] of ['Google', 'Stripe'].entries())
      await db.targetCompanies.put({
        id: `tc${i}`,
        userId: 'u1',
        nameRaw: name,
        priority: 1,
        status: 'researching',
      });
    await importLinkedInExport(user, csv);
    // setup ends now
    await db.users.update('u1', { onboardingCompletedAt: NOW.toISOString() });
    user = (await db.users.get('u1'))!;
  }, 60_000);

  it('Today names the recruiter at a target company and has her draft ready, on the day setup ends', async () => {
    const brief = await generateBrief(user, 'daily', NOW);
    expect(brief.summaryText).toBe('Start with Chloe Muller, University Recruiter at Google.');
    const open = await db.suggestions
      .where('userId')
      .equals('u1')
      .filter((s) => s.status === 'pending')
      .toArray();
    expect(open).toHaveLength(1);
    const [card] = open;
    expect(card!.kind).toBe('new_outreach');
    expect((await db.people.get(card!.personId!))?.displayName).toBe('Chloe Muller');
    expect(card!.reasonText).toBe('Chloe recruits interns at Google');
    const draft = await db.outbound.get(card!.outboundMessageId!);
    expect(draft?.status).toBe('draft');
    // nothing was sent by raising it
    expect(await db.outbound.filter((o) => o.status === 'sent').count()).toBe(0);
    // opening Today later does not retire it or raise a second one beside it
    await revalidatePending('u1', NOW);
    expect(await raiseFirstSteps(user, NOW)).toEqual([]);
    expect(
      await db.suggestions
        .where('userId')
        .equals('u1')
        .filter((s) => s.status === 'pending')
        .count(),
    ).toBe(1);
  }, 60_000);

  it('after the first send, the next person is offered (the technical recruiter at Stripe)', async () => {
    await generateBrief(user, 'daily', NOW);
    const first = (
      await db.suggestions
        .where('userId')
        .equals('u1')
        .filter((s) => s.status === 'pending')
        .toArray()
    )[0]!;
    // the student reads the draft and sends it: the card is done, a chat opens, one first message is sent
    await db.suggestions.update(first.id, { status: 'sent' });
    await db.outbound.update(first.outboundMessageId!, { status: 'sent', sentAt: NOW.toISOString() });
    await db.chats.put({
      id: 'c1',
      userId: 'u1',
      personId: first.personId!,
      stage: 'outreach_sent',
      source: 'manual',
      createdAt: NOW.toISOString(),
      lastOutboundAt: NOW.toISOString(),
    } as never);
    const raised = await raiseFirstSteps(user, NOW);
    expect(raised).toHaveLength(1);
    const next = await db.people.get(raised[0]!.personId!);
    expect(next?.displayName).toBe('Hannah Lindqvist');
    expect(raised[0]!.reasonText).toBe('Hannah recruits at Stripe');
    expect(raised[0]!.outboundMessageId).toBeTruthy();
  }, 60_000);

  it('stops at the weekly target', async () => {
    await db.settings.update('u1', { weeklyOutreachTarget: 1 });
    await generateBrief(user, 'daily', NOW);
    const first = (
      await db.suggestions
        .where('userId')
        .equals('u1')
        .filter((s) => s.status === 'pending')
        .toArray()
    )[0]!;
    await db.suggestions.update(first.id, { status: 'sent' });
    await db.outbound.update(first.outboundMessageId!, { status: 'sent', sentAt: NOW.toISOString() });
    await db.chats.put({
      id: 'c1',
      userId: 'u1',
      personId: first.personId!,
      stage: 'outreach_sent',
      source: 'manual',
      createdAt: NOW.toISOString(),
      lastOutboundAt: NOW.toISOString(),
    } as never);
    expect(await raiseFirstSteps(user, NOW)).toEqual([]);
  }, 60_000);
});
