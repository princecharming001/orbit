import { describe, expect, it } from 'vitest';
import { type DraftContext, generateDraft } from '../drafts/templates';
import { isBlocked, validateDraft } from '../drafts/validate';
import { decideTransition } from '../pipeline/transitions';
import { defaultStyleCard } from '../style/card';
import {
  addBusinessDays,
  bumpDue,
  businessDaysBetween,
  type Candidate,
  clip,
  generateCandidates,
  introTarget,
  isQuietDay,
  isRuleSuggestion,
  lastContactPhrase,
  monthPhrase,
  parseReturnDate,
  type RuleInput,
  selectForBrief,
  usHolidays,
} from '../suggestions/rules';
import type { CoffeeChat, Person, PersonFact, Recommendation, TargetCompany, UserSettings } from '../types';
import { buildWarmUpPlan, warmUpProgress, warmUpStepDue } from '../warmup/rules';

const TZ = 'America/New_York';
const H = 3_600_000;
const D = 86_400_000;
const at = (iso: string) => new Date(iso);

const settings: UserSettings = {
  userId: 'u',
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
};

function person(id: string, extra: Partial<Person> = {}): Person {
  return {
    id,
    userId: 'u',
    displayName: `${id} Lee`,
    firstName: id,
    lastName: 'Lee',
    isHuman: true,
    relationshipType: 'unknown',
    strength: 0.3,
    currentOrganizationRaw: `${id} Corp`,
    ...extra,
  } as Person;
}

function chat(id: string, personId: string, extra: Partial<CoffeeChat> = {}): CoffeeChat {
  return {
    id,
    userId: 'u',
    personId,
    stage: 'identified',
    stageEnteredAt: '2026-01-01T00:00:00Z',
    source: 'detected',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...extra,
  } as CoffeeChat;
}

function fact(
  id: string,
  personId: string,
  type: PersonFact['type'],
  text: string,
  occurredAt: string,
): PersonFact {
  return {
    id,
    userId: 'u',
    personId,
    type,
    text,
    occurredAt,
    createdAt: occurredAt,
    confidence: 1,
  } as PersonFact;
}

function input(now: Date, over: Omit<Partial<RuleInput>, 'people'> & { people: Person[] }): RuleInput {
  const { people, ...rest } = over;
  return {
    userId: 'u',
    now,
    settings,
    chats: [],
    lastInboundByChat: new Map(),
    events: [],
    actionItems: [],
    factsByPerson: new Map(),
    targetCompanies: [],
    recommendations: [],
    dismissCounts: new Map(),
    outreachSentThisWeek: 0,
    freeSlotsIso: [],
    recentlyContacted: new Set(),
    timezone: TZ,
    ...rest,
    people: new Map(people.map((p) => [p.id, p])),
  };
}

const cand = (kind: Candidate['kind'], personId: string, urgency: number, extra: Partial<Candidate> = {}) =>
  ({
    kind,
    personId,
    dedupeKey: `${kind}:${personId}`,
    reasonText: kind,
    signals: {},
    payload: {},
    urgency,
    goalRelevance: 0.6,
    confidence: 1,
    ...extra,
  }) as Candidate;

describe('business days (EG-11)', () => {
  it('knows the federal holidays, observed dates included', () => {
    const h = usHolidays(2026);
    expect(h.has('2026-11-26')).toBe(true); // Thanksgiving
    expect(h.has('2026-11-27')).toBe(true); // the day after
    expect(h.has('2026-07-03')).toBe(true); // July 4 is a Saturday in 2026
    expect(h.has('2026-01-19')).toBe(true); // MLK Day
    expect(h.has('2026-10-12')).toBe(true); // second Monday of October
    expect(h.has('2026-10-13')).toBe(false);
  });

  it('skips Thanksgiving, the winter freeze and weekends, and counts whole days after the send', () => {
    // sent Friday Nov 20: Mon 23, Tue 24, Wed 25, Mon 30 are business days; Thu 26 and Fri 27 are not
    expect(businessDaysBetween(at('2026-11-20T15:00:00Z'), at('2026-11-30T15:00:00Z'), TZ)).toBe(4);
    // sent Friday Dec 18: nothing counts until the freeze ends
    expect(businessDaysBetween(at('2026-12-18T15:00:00Z'), at('2026-12-26T15:00:00Z'), TZ)).toBe(0);
    expect(businessDaysBetween(at('2026-12-18T15:00:00Z'), at('2027-01-05T15:00:00Z'), TZ)).toBe(2);
    // Monday to Tuesday is one business day, not two
    expect(businessDaysBetween(at('2026-09-28T13:00:00Z'), at('2026-09-29T20:00:00Z'), TZ)).toBe(1);
    expect(addBusinessDays(at('2026-11-25T15:00:00Z'), 1, TZ).toISOString()).toBe('2026-11-30T15:00:00.000Z');
  });

  it('does not bump over Thanksgiving week or on Dec 26', () => {
    const p = person('dana');
    const c = chat('c1', 'dana', { stage: 'outreach_sent', lastOutboundAt: '2026-11-20T15:00:00Z' });
    expect(bumpDue(c, p, { now: at('2026-11-30T15:00:00Z'), settings, timezone: TZ })).toBeUndefined();
    expect(bumpDue(c, p, { now: at('2026-12-01T15:00:00Z'), settings, timezone: TZ })?.bdays).toBe(5);
    const dec = { ...c, lastOutboundAt: '2026-12-18T15:00:00Z' };
    expect(bumpDue(dec, p, { now: at('2026-12-26T15:00:00Z'), settings, timezone: TZ })).toBeUndefined();
  });

  it('waits longer before the second, last bump and says so', () => {
    // finance allows two bumps
    const p = person('dana', {
      currentTitle: 'Investment Banking Analyst',
      currentOrganizationRaw: 'Goldman Sachs',
    });
    // first bump went out Monday Oct 5; 6 business days later is not enough for the second
    const c = chat('c1', 'dana', {
      stage: 'outreach_sent',
      lastOutboundAt: '2026-10-05T14:00:00Z',
      bumpCount: 1,
    });
    const early = generateCandidates(input(at('2026-10-14T14:00:00Z'), { people: [p], chats: [c] }));
    expect(early.some((x) => x.kind === 'follow_up_bump')).toBe(false);
    const late = generateCandidates(input(at('2026-10-16T14:00:00Z'), { people: [p], chats: [c] }));
    const bump = late.find((x) => x.kind === 'follow_up_bump')!;
    expect(bump.dedupeKey).toBe('bump:c1:2');
    expect(bump.payload.bumpNumber).toBe(2);
    expect(bump.reasonText).toMatch(/last word/);
  });

  it('keeps bumps, check-ins and cold outreach out of the brief on quiet days', () => {
    // only the student's own quiet days count: weekends and holidays are when many students do their networking
    expect(isQuietDay(at('2026-10-10T15:00:00Z'), settings, TZ)).toBe(false); // Saturday, quietDays []
    expect(isQuietDay(at('2026-11-26T15:00:00Z'), settings, TZ)).toBe(false); // Thanksgiving, quietDays []
    expect(isQuietDay(at('2026-10-11T15:00:00Z'), { quietDays: [0, 6] }, TZ)).toBe(true); // Sunday, chosen
    expect(isQuietDay(at('2026-10-07T15:00:00Z'), settings, TZ)).toBe(false);
    expect(isQuietDay(at('2026-10-07T15:00:00Z'), { quietDays: [3] }, TZ)).toBe(true); // the student's own
    const sel = selectForBrief(
      [
        cand('follow_up_bump', 'a', 0.9),
        cand('new_outreach', 'b', 0.5),
        cand('nurture_checkin', 'c', 0.4),
        cand('thank_you', 'd', 0.95),
        cand('action_item_reminder', 'e', 0.7),
        cand('schedule_propose', 'f', 0.9),
      ],
      new Map(),
      7,
      { quiet: true },
    );
    expect(sel.map((s) => s.kind).sort()).toEqual(['action_item_reminder', 'schedule_propose', 'thank_you']);
  });
});

describe('out of office (EG-12)', () => {
  it('reads the return date from common phrasings', () => {
    const sent = at('2026-10-06T16:00:00Z'); // Tuesday
    const day = (d?: Date) => d?.toISOString().slice(0, 10);
    expect(
      day(parseReturnDate('I am out of the office until Monday, October 19 with limited access.', sent, TZ)),
    ).toBe('2026-10-19');
    expect(day(parseReturnDate("I'll be back on 10/14 and will reply then.", sent, TZ))).toBe('2026-10-14');
    expect(day(parseReturnDate('Out of office through Oct 9.', sent, TZ))).toBe('2026-10-10');
    expect(day(parseReturnDate('Away until Friday.', sent, TZ))).toBe('2026-10-09');
    expect(day(parseReturnDate('Returning January 4th.', sent, TZ))).toBe('2027-01-04');
    expect(parseReturnDate('I am currently out of the office.', sent, TZ)).toBeUndefined();
  });

  it('holds the bump until they are back, then words it for the return', () => {
    const p = person('felix');
    const c = chat('c1', 'felix', {
      stage: 'outreach_sent',
      lastOutboundAt: '2026-09-22T13:00:00Z',
      bumpNotBefore: addBusinessDays(at('2026-10-19T13:00:00Z'), 2, TZ).toISOString(),
    });
    const held = generateCandidates(input(at('2026-10-06T14:00:00Z'), { people: [p], chats: [c] }));
    expect(held.some((x) => x.kind === 'follow_up_bump')).toBe(false);
    const back = generateCandidates(input(at('2026-10-21T14:00:00Z'), { people: [p], chats: [c] }));
    const bump = back.find((x) => x.kind === 'follow_up_bump')!;
    expect(bump.reasonText).toMatch(/out of office/);
  });

  it('closes a silent thread on business days after the last bump', () => {
    const t = (b: number) =>
      decideTransition('outreach_sent', {
        type: 'timer_no_response',
        bumps: 2,
        maxBumps: 2,
        daysSilent: 13,
        businessDaysSilent: b,
      });
    expect(t(9)).toBeUndefined();
    expect(t(10)?.to).toBe('no_response');
  });

  it('moves a completed chat with no thank-you on record to nurturing after two weeks', () => {
    expect(decideTransition('completed', { type: 'timer_completed_14d' })?.to).toBe('nurturing');
    expect(decideTransition('scheduled', { type: 'timer_completed_14d' })).toBeUndefined();
  });
});

describe('company concentration and promises (EG-05, EG-14)', () => {
  const rec = (id: string, personId: string): Recommendation =>
    ({
      id,
      userId: 'u',
      personId,
      score: 0.9,
      fitScore: 0.9,
      reasons: [{ text: 'Alum at a target company' }],
      status: 'new',
    }) as unknown as Recommendation;

  it('does not start a third thread at a company with two live ones', () => {
    const stripe = (id: string) =>
      person(id, { currentOrganizationRaw: 'Stripe', currentOrganizationId: 'org_stripe' });
    const people = [stripe('a'), stripe('b'), stripe('c'), person('d')];
    const chats = [
      chat('ca', 'a', { stage: 'outreach_sent', lastOutboundAt: '2026-10-05T13:00:00Z' }),
      chat('cb', 'b', { stage: 'replied' }),
    ];
    const cands = generateCandidates(
      input(at('2026-10-07T14:00:00Z'), { people, chats, recommendations: [rec('r1', 'c'), rec('r2', 'd')] }),
    );
    const outreach = cands.filter((x) => x.kind === 'new_outreach').map((x) => x.personId);
    expect(outreach).toEqual(['d']);
  });

  it('never crowds out a promise due today, whatever the scores', () => {
    const many = Array.from({ length: 8 }, (_, i) => cand('follow_up_bump', `p${i}`, 0.9));
    const promise = cand('action_item_reminder', 'z', 0.7, { goalRelevance: 1 });
    const sel = selectForBrief([...many, promise], new Map(), 7);
    expect(sel.some((s) => s.kind === 'action_item_reminder')).toBe(true);
  });
});

describe('offered intros (EG-08)', () => {
  const now = at('2026-10-06T14:00:00Z');
  const sofia = person('Sofia', { relationshipType: 'mentor', currentOrganizationRaw: 'Figma' });
  const nurturing = chat('cs', 'Sofia', { stage: 'nurturing', lastOutboundAt: '2026-08-17T13:00:00Z' });
  const offer = (ago: number) =>
    fact(
      'f1',
      'Sofia',
      'offer',
      'Happy to intro me to their PM lead.',
      new Date(now.getTime() - ago * D).toISOString(),
    );

  it('reads who the intro is to', () => {
    expect(introTarget('Happy to intro me to their PM lead.')).toEqual({
      phrase: 'their PM lead',
      name: 'your PM lead',
    });
    expect(introTarget('Sam offered to connect me with Priya on the growth team').name).toBe(
      'Priya on the growth team',
    );
    expect(introTarget('Happy to help however I can').name).toBe('the person you mentioned');
  });

  it('follows up on an intro offered a week or more ago that has not happened', () => {
    const cands = generateCandidates(
      input(now, { people: [sofia], chats: [nurturing], factsByPerson: new Map([['Sofia', [offer(20)]]]) }),
    );
    const fu = cands.find((x) => x.kind === 'intro_request')!;
    expect(fu.dedupeKey).toBe('introfu:f1');
    expect(fu.reasonText).toBe(
      'Sofia offered to introduce you to their PM lead 20 days ago; follow up with a blurb they can forward',
    );
    expect((fu.payload.target as { name: string; offered: boolean }).offered).toBe(true);
    expect(isRuleSuggestion({ kind: 'intro_request', dedupeKey: fu.dedupeKey })).toBe(true);
    expect(isRuleSuggestion({ kind: 'intro_request', dedupeKey: 'intro:p1:t1' })).toBe(false);
    // the intro offer is not a "how did that go?" hook for the check-in
    const n = cands.find((x) => x.kind === 'nurture_checkin');
    expect(n?.signals.hookId).toBeUndefined();
  });

  it('waits a week, and stops once the intro happened', () => {
    const fresh = generateCandidates(
      input(now, { people: [sofia], chats: [nurturing], factsByPerson: new Map([['Sofia', [offer(3)]]]) }),
    );
    expect(fresh.some((x) => x.kind === 'intro_request')).toBe(false);
    const introduced = chat('cp', 'pm', {
      stage: 'identified',
      referrerPersonId: 'Sofia',
      createdAt: new Date(now.getTime() - 5 * D).toISOString(),
    });
    const done = generateCandidates(
      input(now, {
        people: [sofia, person('pm')],
        chats: [nurturing, introduced],
        factsByPerson: new Map([['Sofia', [offer(20)]]]),
      }),
    );
    expect(done.some((x) => x.kind === 'intro_request')).toBe(false);
  });
});

describe('referral timing and status news (EG-09)', () => {
  const now = at('2026-10-06T14:00:00Z');
  const dana = person('Dana', { currentOrganizationRaw: 'Stripe', strength: 0.6 });
  const settled = chat('cd', 'Dana', { stage: 'followed_up', followedUpAt: '2026-09-25T14:00:00Z' });
  const tc = (extra: Partial<TargetCompany>): TargetCompany =>
    ({
      id: 'tc1',
      userId: 'u',
      nameRaw: 'Stripe',
      priority: 1,
      status: 'researching',
      ...extra,
    }) as TargetCompany;

  it('asks for the referral before the application when the deadline is within a month', () => {
    const soon = generateCandidates(
      input(now, {
        people: [dana],
        chats: [settled],
        targetCompanies: [tc({ deadline: new Date(now.getTime() + 25 * D).toISOString() })],
      }),
    );
    const ask = soon.find((x) => x.kind === 'ask_referral')!;
    expect(ask.reasonText).toBe('Stripe closes in 25 days; ask Dana for a referral before you apply');
    const noDeadline = generateCandidates(
      input(now, { people: [dana], chats: [settled], targetCompanies: [tc({})] }),
    );
    expect(noDeadline.some((x) => x.kind === 'ask_referral')).toBe(false);
    const offered = generateCandidates(
      input(now, {
        people: [{ ...dana, strength: 0.2 }],
        chats: [settled],
        targetCompanies: [tc({})],
        factsByPerson: new Map([
          [
            'Dana',
            [fact('f2', 'Dana', 'offer', 'Happy to refer you when you apply.', '2026-09-24T14:00:00Z')],
          ],
        ]),
      }),
    );
    expect(offered.find((x) => x.kind === 'ask_referral')?.reasonText).toBe(
      'Dana offered to refer you; ask before you apply to Stripe',
    );
  });

  it('turns a status change into one update per person who helped there, and mentors for an offer', () => {
    const mentor = person('Sofia', { relationshipType: 'mentor', currentOrganizationRaw: 'Figma' });
    const mentorChat = chat('cs', 'Sofia', { stage: 'nurturing' });
    const changed = new Date(now.getTime() - 2 * D).toISOString();
    const run = (
      status: TargetCompany['status'],
      statusChangedAt = changed,
      lastTalk = '2026-09-20T14:00:00Z',
    ) =>
      generateCandidates(
        input(now, {
          people: [dana, mentor],
          chats: [settled, mentorChat],
          targetCompanies: [tc({ status, statusChangedAt })],
          lastConversationByPerson: new Map([
            ['Dana', lastTalk],
            ['Sofia', '2026-09-01T14:00:00Z'],
          ]),
          recentlyContacted: new Set(['Dana', 'Sofia']),
        }),
      ).filter((x) => x.dedupeKey.startsWith('status:'));
    const applied = run('interviewing');
    expect(applied.map((x) => x.personId)).toEqual(['Dana']);
    expect(applied[0]!.payload.update).toBe("I'm now interviewing with Stripe");
    expect(applied[0]!.reasonText).toBe("You're interviewing at Stripe; tell Dana, who helped you get there");
    const offer = run('offer');
    expect(offer.map((x) => x.personId).sort()).toEqual(['Dana', 'Sofia']);
    expect(run('applied', new Date(now.getTime() - 30 * D).toISOString())).toEqual([]);
    expect(run('applied', changed, new Date(now.getTime() - 1 * D).toISOString())).toEqual([]);
  });

  it('drafts the update and the offered-intro follow-up cleanly', () => {
    const ctx = (over: Partial<DraftContext>): DraftContext => ({
      user: {
        firstName: 'Alex',
        fullName: 'Alex Rivera',
        school: 'Cornell University',
        majors: ['Computer Science'],
        cycleLabel: 'Summer 2027 internship',
        targetFunctions: ['swe'],
        timezone: TZ,
      },
      styleCard: defaultStyleCard('warm', 'Alex'),
      person: {
        firstName: 'Sofia',
        fullName: 'Sofia Bennett',
        title: 'Product Designer',
        org: 'Figma',
        relationshipType: 'mentor',
        strength: 0.6,
      },
      facts: [],
      kind: 'nurture',
      channel: 'gmail',
      now,
      seed: 'sofia',
      chat: { completedAt: '2026-08-16T16:30:00Z', stage: 'nurturing' },
      ...over,
    });
    const update = generateDraft(
      ctx({
        update: 'I received an offer from Stripe, and I wanted to thank you for your help along the way',
      }),
    );
    expect(update.needsInput).toEqual([]);
    expect(update.body).toMatch(/offer from Stripe/);
    const intro = ctx({
      kind: 'intro_request',
      target: { name: 'your PM lead', firstName: 'your PM lead', org: 'Figma', offered: true },
    });
    const d = generateDraft(intro);
    expect(d.body).toMatch(/you kindly offered to introduce me to your PM lead/);
    expect(d.body).not.toMatch(/[–—!]/);
    const issues = validateDraft(d, {
      kind: 'intro_request',
      facts: [],
      allowedUrls: [],
      recipientFirstName: 'Sofia',
      recipientFullName: 'Sofia Bennett',
    });
    expect(isBlocked(issues)).toBe(false);
  });
});

describe('nurture without a stored hook (EG-19)', () => {
  it('suggests a plain update to a quiet mentor and leaves the update to the student', () => {
    const now = at('2026-10-06T14:00:00Z');
    const mentor = person('Sofia', { relationshipType: 'mentor' });
    const cands = generateCandidates(
      input(now, {
        people: [mentor],
        chats: [chat('cs', 'Sofia', { stage: 'nurturing' })],
        lastConversationByPerson: new Map([['Sofia', new Date(now.getTime() - 97 * D).toISOString()]]),
      }),
    );
    const n = cands.find((x) => x.kind === 'nurture_checkin')!;
    expect(n.reasonText).toBe(
      '97 days since your last conversation; a short update on your search keeps you in touch',
    );
    expect(n.payload.needsUpdate).toBe(true);
  });
});

describe('warm-up readiness (SND-15)', () => {
  const start = at('2026-10-05T14:00:00Z');
  it('does not call a skipped warm-up done, and offers the request at once', () => {
    const plan = buildWarmUpPlan('dana', start);
    for (const a of plan.actions.slice(0, 3))
      a.skippedAt = new Date(start.getTime() + 5 * 60_000).toISOString();
    const prog = warmUpProgress(plan, new Date(start.getTime() + 10 * 60_000));
    expect(prog.ready).toBe(true);
    expect(prog.skippedAll).toBe(true);
    const dana = person('Dana');
    const c = chat('cw', 'Dana', { stage: 'warming', warmUp: plan });
    const cands = generateCandidates(
      input(new Date(start.getTime() + 10 * 60_000), { people: [dana], chats: [c] }),
    );
    const card = cands.find((x) => x.kind === 'new_outreach')!;
    expect(card.reasonText).toBe('You skipped the warm-up. Send Dana the connection request without it?');
    expect(card.signals.warmUpSend).toBe('connect');
  });

  it('keeps the request for day 2 even when every step is done in ten minutes', () => {
    // 10:00 in New York
    const plan = buildWarmUpPlan('dana', start, TZ);
    for (const a of plan.actions.slice(0, 3))
      a.doneAt = new Date(start.getTime() + 10 * 60_000).toISOString();
    expect(warmUpProgress(plan, new Date(start.getTime() + 20 * 60_000), TZ).ready).toBe(false);
    // 23:00 the same day in New York: still day 1
    expect(warmUpProgress(plan, new Date(start.getTime() + 13 * H), TZ).ready).toBe(false);
    // 00:30 the next day there: day 2, so the request is offered
    const prog = warmUpProgress(plan, new Date(start.getTime() + 14.5 * H), TZ);
    expect(prog.ready).toBe(true);
    expect(prog.done).toBe(3);
    expect(prog.total).toBe(3);
    expect(prog.sendStep?.kind).toBe('connect');
    // day 2, 10:00 in the student's timezone, whatever zone the runtime is in
    expect(prog.readyFrom).toBe('2026-10-06T14:00:00.000Z');
  });

  it('counts the days in the student timezone, not the runtime zone', () => {
    // the same instant is 23:00 on Monday in Tokyo: day 2 starts an hour later there
    const tokyo = 'Asia/Tokyo';
    const plan = buildWarmUpPlan('dana', start, tokyo);
    for (const a of plan.actions.slice(0, 3))
      a.doneAt = new Date(start.getTime() + 10 * 60_000).toISOString();
    expect(warmUpProgress(plan, new Date(start.getTime() + 30 * 60_000), tokyo).ready).toBe(false);
    const prog = warmUpProgress(plan, new Date(start.getTime() + 2 * H), tokyo);
    expect(prog.ready).toBe(true);
    expect(prog.readyFrom).toBe('2026-10-06T01:00:00.000Z');
  });

  it('is not ready on day 2 while a warm-up step is still open, and is once it is done or skipped', () => {
    const plan = buildWarmUpPlan('dana', start, TZ);
    plan.actions[0]!.doneAt = new Date(start.getTime() + 5 * 60_000).toISOString();
    const day2 = new Date(start.getTime() + 26 * H);
    expect(warmUpProgress(plan, day2, TZ).ready).toBe(false);
    expect(warmUpProgress(plan, day2, TZ).nextAction?.id).toBe('w2');
    plan.actions[1]!.doneAt = day2.toISOString();
    plan.actions[2]!.skippedAt = day2.toISOString();
    const prog = warmUpProgress(plan, day2, TZ);
    expect(prog.ready).toBe(true);
    expect(prog.nextAction?.kind).toBe('connect');
    const dana = person('Dana');
    const cands = generateCandidates(
      input(day2, { people: [dana], chats: [chat('cw', 'Dana', { stage: 'warming', warmUp: plan })] }),
    );
    expect(cands.find((x) => x.kind === 'new_outreach')?.reasonText).toBe(
      'The warm-up is done. Send Dana the connection request.',
    );
    // no separate step card for the request, and none once the request is out
    expect(cands.some((x) => x.kind === 'warm_up_engage')).toBe(false);
    const sent = generateCandidates(
      input(day2, {
        people: [dana],
        chats: [
          chat('cw', 'Dana', { stage: 'warming', warmUp: plan, connectionRequestedAt: day2.toISOString() }),
        ],
      }),
    );
    expect(sent.some((x) => x.kind === 'new_outreach')).toBe(false);
  });

  it('ends with the message, not a request, for someone who can be messaged already', () => {
    const plan = buildWarmUpPlan('dana', start, TZ, { needsRequest: false });
    expect(plan.actions[3]!.kind).toBe('message');
    for (const a of plan.actions.slice(0, 3))
      a.doneAt = new Date(start.getTime() + 10 * 60_000).toISOString();
    const day2 = new Date(start.getTime() + 26 * H);
    const dana = person('Dana');
    const cands = generateCandidates(
      input(day2, { people: [dana], chats: [chat('cw', 'Dana', { stage: 'warming', warmUp: plan })] }),
    );
    const card = cands.find((x) => x.kind === 'new_outreach')!;
    expect(card.reasonText).toBe('The warm-up is done. Send Dana your message.');
    expect(card.signals.warmUpSend).toBe('message');
  });
});

describe('warm-up pacing', () => {
  it('offers the view and the react on day 1 and the comment on day 2', () => {
    const start = at('2026-10-05T14:00:00Z'); // Monday 10:00 in New York
    const plan = buildWarmUpPlan('dana', start, TZ);
    const dana = person('Dana');
    const c = chat('cw', 'Dana', { stage: 'warming', warmUp: plan });
    const first = generateCandidates(
      input(new Date(start.getTime() + 60_000), { people: [dana], chats: [c] }),
    );
    expect(first.find((x) => x.kind === 'warm_up_engage')?.signals.actionId).toBe('w1');
    expect(first.find((x) => x.kind === 'warm_up_engage')?.reasonText).toBe(
      'Look at their profile and what they post about, before your connection request to Dana',
    );
    plan.actions[0]!.doneAt = new Date(start.getTime() + 5 * 60_000).toISOString();
    const sameDay = generateCandidates(
      input(new Date(start.getTime() + 10 * 60_000), { people: [dana], chats: [c] }),
    );
    expect(sameDay.find((x) => x.kind === 'warm_up_engage')?.signals.actionId).toBe('w2');
    plan.actions[1]!.doneAt = new Date(start.getTime() + 12 * 60_000).toISOString();
    // the comment is day 2's: no card in between
    const later = generateCandidates(
      input(new Date(start.getTime() + 20 * 60_000), { people: [dana], chats: [c] }),
    );
    expect(later.some((x) => x.kind === 'warm_up_engage')).toBe(false);
    const due = new Date(plan.actions[2]!.dueAt);
    expect(warmUpStepDue(plan.actions[2]!, due, TZ)).toBe(true);
    const nextDay = generateCandidates(input(due, { people: [dana], chats: [c] }));
    expect(nextDay.find((x) => x.kind === 'warm_up_engage')?.signals.actionId).toBe('w3');
  });
});

describe('history wording (DR-13)', () => {
  const now = at('2026-10-06T14:00:00Z');
  it('only calls interactions recent within 90 days and dates old ones in words', () => {
    expect(lastContactPhrase([], now, TZ)).toBe('No interactions yet.');
    expect(
      lastContactPhrase(
        [
          { kind: 'email_in', occurredAt: '2026-10-04T14:00:00Z' },
          { kind: 'meeting', occurredAt: '2026-09-01T14:00:00Z' },
        ],
        now,
        TZ,
      ),
    ).toBe('You have 2 interactions in the last 90 days, most recently 2 days ago.');
    expect(
      lastContactPhrase([{ kind: 'linkedin_connected', occurredAt: '2025-11-10T14:00:00Z' }], now, TZ),
    ).toBe('You last connected on LinkedIn last November.');
    expect(lastContactPhrase([{ kind: 'meeting', occurredAt: '2025-09-10T14:00:00Z' }], now, TZ)).toBe(
      'You last met in September 2025.',
    );
    expect(lastContactPhrase([{ kind: 'email_cc', occurredAt: '2024-03-10T14:00:00Z' }], now, TZ)).toBe(
      'You were last on the same email thread in March 2024.',
    );
    expect(monthPhrase('2026-03-10T14:00:00Z', now, TZ)).toBe('in March');
    expect(monthPhrase('2026-09-10T14:00:00Z', now, TZ)).toBe('last month');
  });

  it('clips quoted text on a word boundary', () => {
    expect(clip('Sofia said the team is launching a new product in November and is hiring', 60)).toBe(
      'Sofia said the team is launching a new product in...',
    );
    expect(clip('launching in November.', 60)).toBe('launching in November');
  });
});

describe('warm-up plan dates (SND-20)', () => {
  it('never makes the first action due before the plan started', () => {
    // 15:30 in New York
    const start = at('2026-10-02T19:30:00Z');
    const plan = buildWarmUpPlan('dana', start, TZ);
    expect(plan.actions[0]!.dueAt).toBe(start.toISOString());
    expect(warmUpProgress(plan, new Date(start.getTime() + 23 * H)).overdue).toBe(false);
    // an early-morning start still gets 10:00 local
    const early = buildWarmUpPlan('dana', at('2026-10-02T11:00:00Z'), TZ);
    expect(early.actions[0]!.dueAt).toBe('2026-10-02T14:00:00.000Z');
  });

  it('takes two calendar days, weekends included, and ends with the connection request', () => {
    const start = at('2026-10-02T19:30:00Z');
    // started on a Friday afternoon: day 2 is Saturday, not Monday
    const plan = buildWarmUpPlan('dana', start, TZ);
    expect(plan.actions.map((a) => a.kind)).toEqual([
      'view_profile',
      'react_post',
      'comment_post',
      'connect',
    ]);
    expect(plan.actions.map((a) => a.dueAt)).toEqual([
      start.toISOString(),
      start.toISOString(),
      '2026-10-03T14:00:00.000Z',
      '2026-10-03T14:00:00.000Z',
    ]);
    expect(plan.readyAt).toBe('2026-10-03T14:00:00.000Z');
    expect(plan.actions[3]!.label).toBe('Send the connection request');
    // nothing is ever due later than the day after the start
    for (const iso of ['2026-10-02T03:00:00Z', '2026-10-04T23:30:00Z', '2026-12-31T16:00:00Z']) {
      const p = buildWarmUpPlan('dana', at(iso), TZ);
      for (const a of p.actions) expect(Date.parse(a.dueAt) - Date.parse(iso)).toBeLessThan(2 * D);
    }
  });

  it('places the days in the student timezone across a DST change', () => {
    // 2026-11-01 is the end of DST in New York. Started Saturday Oct 31 (EDT): day 2 is Sunday Nov 1, and 10:00
    // local is 15:00Z after the change
    const plan = buildWarmUpPlan('dana', at('2026-10-31T20:00:00Z'), TZ);
    expect(plan.readyAt).toBe('2026-11-01T15:00:00.000Z');
    expect(plan.actions[2]!.dueAt).toBe('2026-11-01T15:00:00.000Z');
  });
});

describe('a warm-up the student fell behind on (UX round 6)', () => {
  it('moves the steps left forward so none is in the past and none is later than tomorrow', async () => {
    const { buildWarmUpPlan, replanWarmUp } = await import('../warmup/rules');
    const tz = 'America/New_York';
    const plan = buildWarmUpPlan('jo', new Date('2026-10-12T14:00:00Z'), tz);
    const now = new Date('2026-10-24T14:00:00Z'); // twelve days later, a Saturday
    expect(replanWarmUp(plan, new Date('2026-10-12T15:00:00Z'), tz)).toBeUndefined();
    const re = replanWarmUp(plan, now, tz)!;
    for (const a of re.actions)
      expect(new Date(a.dueAt).getTime()).toBeGreaterThanOrEqual(now.getTime() - 60_000);
    // the view and the react today (a Saturday: weekends count), the comment and the request tomorrow
    expect(re.actions.map((a) => a.dueAt.slice(0, 10))).toEqual([
      '2026-10-24',
      '2026-10-24',
      '2026-10-25',
      '2026-10-25',
    ]);
    expect(re.readyAt).toBe(re.actions[3]!.dueAt);
  });

  it('pulls everything left to today once a step was done on an earlier day', async () => {
    const { buildWarmUpPlan, replanWarmUp, warmUpProgress } = await import('../warmup/rules');
    const tz = 'America/New_York';
    const plan = buildWarmUpPlan('jo', new Date('2026-10-12T14:00:00Z'), tz);
    plan.actions[0]!.doneAt = '2026-10-12T15:00:00Z';
    const now = new Date('2026-10-20T14:00:00Z');
    const re = replanWarmUp(plan, now, tz)!;
    for (const a of re.actions.slice(1)) expect(a.dueAt.slice(0, 10)).toBe('2026-10-20');
    expect(re.actions[0]).toEqual(plan.actions[0]);
    // the react and the comment resolved today: the request is offered today
    re.actions[1]!.doneAt = now.toISOString();
    re.actions[2]!.skippedAt = now.toISOString();
    expect(warmUpProgress(re, now, tz).ready).toBe(true);
  });

  it('gives a plan from before the 2-day warm-up its last step, pulled in to tomorrow at the latest', async () => {
    const { replanWarmUp, warmUpProgress } = await import('../warmup/rules');
    const tz = 'America/New_York';
    const old = {
      startedAt: '2026-10-12T14:00:00.000Z',
      readyAt: '2026-10-16T13:00:00.000Z',
      actions: [
        {
          id: 'w1',
          kind: 'view_profile' as const,
          label: 'Look at their profile and what they post about',
          url: 'https://www.linkedin.com/in/jo/',
          dueAt: '2026-10-12T14:00:00.000Z',
          doneAt: '2026-10-12T14:30:00.000Z',
        },
        {
          id: 'w2',
          kind: 'react_post' as const,
          label: 'React to one recent post that you genuinely find useful',
          url: 'https://www.linkedin.com/in/jo/recent-activity/all/',
          dueAt: '2026-10-14T14:00:00.000Z',
        },
        {
          id: 'w3',
          kind: 'comment_post' as const,
          label: 'Leave one substantive comment: a question or an added point, not praise',
          url: 'https://www.linkedin.com/in/jo/recent-activity/all/',
          dueAt: '2026-10-15T14:00:00.000Z',
        },
      ],
    };
    // the old plan still reads as it is
    expect(warmUpProgress(old, new Date('2026-10-13T14:00:00Z'), tz).nextAction?.id).toBe('w2');
    const now = new Date('2026-10-13T16:00:00Z');
    const re = replanWarmUp(old, now, tz)!;
    expect(re.actions.map((a) => a.kind)).toEqual(['view_profile', 'react_post', 'comment_post', 'connect']);
    expect(re.actions[3]!.url).toBe('https://www.linkedin.com/in/jo/');
    // a step was done yesterday: everything left is due today
    for (const a of re.actions.slice(1)) expect(a.dueAt.slice(0, 10)).toBe('2026-10-13');
    // settled: reading it again changes nothing
    expect(replanWarmUp(re, now, tz)).toBeUndefined();
    // someone they can already message ends with the message instead
    const msg = replanWarmUp(old, now, tz, { needsRequest: false })!;
    expect(msg.actions[3]!.kind).toBe('message');
    expect(replanWarmUp(msg, now, tz, { needsRequest: true })!.actions[3]!.kind).toBe('connect');
  });

  it('closes the plan when the request already went', async () => {
    const { buildWarmUpPlan, replanWarmUp, warmUpProgress } = await import('../warmup/rules');
    const tz = 'America/New_York';
    const plan = buildWarmUpPlan('jo', new Date('2026-10-12T14:00:00Z'), tz);
    plan.actions[0]!.doneAt = '2026-10-12T15:00:00Z';
    const sentAt = '2026-10-12T18:00:00.000Z';
    const re = replanWarmUp(plan, new Date('2026-10-12T19:00:00Z'), tz, { sentAt })!;
    expect(re.actions.map((a) => a.doneAt ?? a.skippedAt)).toEqual([
      '2026-10-12T15:00:00Z',
      sentAt,
      sentAt,
      sentAt,
    ]);
    expect(re.actions[3]!.doneAt).toBe(sentAt);
    const prog = warmUpProgress(re, new Date('2026-10-13T19:00:00Z'), tz);
    expect(prog.sent).toBe(true);
    expect(prog.ready).toBe(false);
    expect(replanWarmUp(re, new Date('2026-10-13T19:00:00Z'), tz, { sentAt })).toBeUndefined();
  });

  it('lets the student send the request now: the steps left are skipped', async () => {
    const { buildWarmUpPlan, skipToSendStep, warmUpProgress } = await import('../warmup/rules');
    const tz = 'America/New_York';
    const start = new Date('2026-10-12T14:00:00Z');
    const plan = buildWarmUpPlan('jo', start, tz);
    plan.actions[0]!.doneAt = '2026-10-12T15:00:00Z';
    const now = new Date('2026-10-12T16:00:00Z');
    expect(warmUpProgress(plan, now, tz).ready).toBe(false);
    const re = skipToSendStep(plan, now);
    expect(warmUpProgress(re, now, tz).ready).toBe(true);
    expect(re.actions[0]!.doneAt).toBe('2026-10-12T15:00:00Z');
  });
});
