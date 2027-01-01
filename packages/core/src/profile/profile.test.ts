import { describe, expect, it } from 'vitest';
import {
  achievements,
  cleanInboxAt,
  fullCircleAt,
  levelOf,
  MEDALS,
  nextUp,
  profileSummary,
  profileXp,
  RETIRED_MEDALS,
  xpForLevel,
} from './achievements';
import {
  findReplies,
  heatLevels,
  type ProfileInput,
  type ProfileOutbound,
  type ProfilePerson,
  type ProfileTouch,
  profileStats,
  sentOutsideOrbit,
  weeklyStreak,
  weekStartOf,
  withoutSelf,
} from './stats';

const NOW = new Date('2026-12-16T15:00:00'); // a Wednesday, local time
const DAY = 86_400_000;
const at = (daysAgo: number, hours = 0) =>
  new Date(NOW.getTime() - daysAgo * DAY + hours * 3_600_000).toISOString();

function base(over: Partial<ProfileInput> = {}): ProfileInput {
  return {
    now: NOW,
    user: { createdAt: at(200), school: 'UC Berkeley' },
    people: [],
    chats: [],
    events: [],
    outbound: [],
    touchpoints: [],
    stageEvents: [],
    introRequests: [],
    friendAsksForwarded: 0,
    targetCompanies: [],
    weeklyTarget: 4,
    linkedinConnected: false,
    gmailConnected: false,
    goalsWritten: false,
    resumeOnFile: false,
    ...over,
  };
}

const person = (id: string, o: Partial<ProfilePerson> = {}): ProfilePerson => ({
  id,
  name: id,
  isHuman: true,
  ...o,
});
const sent = (
  personId: string,
  daysAgo: number,
  kind: ProfileOutbound['kind'] = 'first_touch',
  hours = 0,
): ProfileOutbound => ({
  personId,
  kind,
  status: 'sent',
  sentAt: at(daysAgo, hours),
});
const touch = (personId: string, kind: ProfileTouch['kind'], daysAgo: number, hours = 0): ProfileTouch => ({
  personId,
  kind,
  occurredAt: at(daysAgo, hours),
});

const medal = (input: ProfileInput, id: string, moments = {}) => {
  const m = achievements(input, profileStats(input), moments).find((x) => x.id === id);
  if (!m) throw new Error(id);
  return m;
};

describe('messages written outside Orbit', () => {
  const touchesOf = (ts: ProfileTouch[]) => {
    const m = new Map<string, ProfileTouch[]>();
    for (const t of ts) m.set(t.personId, [...(m.get(t.personId) ?? []), t]);
    return m;
  };
  it('counts a first message from Gmail, a follow-up and a thank-you, and nothing else', () => {
    const ts = [
      touch('a', 'email_out', 40),
      touch('a', 'email_out', 34),
      touch('a', 'email_in', 33),
      touch('a', 'email_out', 32),
      // b wrote first: the student's answer is a conversation, not outreach
      touch('b', 'email_in', 20),
      touch('b', 'email_out', 19),
      // c: a first message two years ago is history, not outreach
      touch('c', 'linkedin_out', 730),
      touch('d', 'email_out', 10),
      touch('d', 'email_in', 9),
      touch('d', 'email_out', 5, 3),
    ];
    const input = base({ chats: [{ id: 'k', personId: 'd', completedAt: at(5) }] });
    const out = sentOutsideOrbit(input, [], touchesOf(ts));
    expect(out.map((o) => `${o.personId}:${o.kind}`).sort()).toEqual([
      'a:bump',
      'a:outreach',
      'd:outreach',
      'd:thank_you',
    ]);
  });

  it('does not count a message Orbit sent twice, and the stats see the reply', () => {
    const ts = [
      touch('a', 'email_out', 10),
      touch('a', 'email_in', 9),
      touch('b', 'email_out', 8),
      touch('b', 'email_in', 7),
    ];
    const orbit = [sent('a', 10)];
    expect(sentOutsideOrbit(base(), orbit, touchesOf(ts)).map((o) => o.personId)).toEqual(['b']);
    const stats = profileStats(
      base({
        people: [person('a'), person('b'), person('c')],
        outbound: orbit,
        touchpoints: [...ts, touch('c', 'email_out', 6)],
      }),
    );
    expect(stats.funnel.reachedOut).toBe(3);
    expect(stats.funnel.replied).toBe(2);
    expect(stats.headline.replyRate).toBe(67);
  });
});

describe('only what is true', () => {
  it('drops the student’s own other addresses with everything attached to them', () => {
    const input = base({
      user: { name: 'Anish  Polakala' },
      people: [
        person('school', { name: 'anish polakala', tieBand: 'close', tieScore: 90 }),
        person('alt', { name: 'ap99' }),
        person('dad', { name: 'Kishore Polakala' }),
      ],
      chats: [{ id: 'k', personId: 'school', completedAt: at(5) }],
      touchpoints: [
        touch('school', 'email_out', 400),
        touch('school', 'email_in', 200),
        touch('school', 'email_in', 1),
        touch('alt', 'email_out', 3),
        touch('dad', 'email_out', 2),
      ],
    });
    const s = profileStats(withoutSelf(input, ['alt']));
    expect(s.headline).toMatchObject({ people: 1, closeTies: 0, chatsDone: 0, firstMessages: 1 });
    expect(s.records.longestRelationship).toBeUndefined();
    // one word is not a name to match on
    const one = base({ user: { name: 'Anish' }, people: [person('x', { name: 'Anish' })] });
    expect(withoutSelf(one).people).toHaveLength(1);
  });

  it('a message to someone already known from before is not a first message', () => {
    const people = [person('old', { firstContactAt: at(500) }), person('new', { firstContactAt: at(20) })];
    const touchpoints = [touch('old', 'linkedin_out', 20), touch('new', 'linkedin_out', 20)];
    expect(profileStats(base({ people, touchpoints })).facts.firstSends.map((f) => f.personId)).toEqual([
      'new',
    ]);
  });

  it('a second message minutes later is not a follow-up; one a day later is', () => {
    const quick = [
      touch('a', 'linkedin_out', 20),
      touch('a', 'linkedin_out', 20, 0.1),
      touch('a', 'linkedin_in', 9),
    ];
    expect(medal(base({ people: [person('a')], touchpoints: quick }), 'the_bump').earned).toBe(false);
    const later = [
      touch('a', 'linkedin_out', 20),
      touch('a', 'linkedin_out', 12),
      touch('a', 'linkedin_in', 9),
    ];
    expect(medal(base({ people: [person('a')], touchpoints: later }), 'the_bump').earned).toBe(true);
  });

  it('someone who wrote in the same second wrote first, and a reply in seconds is under a minute', () => {
    const both = [touch('a', 'linkedin_out', 20), touch('a', 'linkedin_in', 20)];
    const s = profileStats(base({ people: [person('a')], touchpoints: both }));
    expect(s.funnel.reachedOut).toBe(0);
    const quick = [touch('a', 'linkedin_out', 20), touch('a', 'linkedin_in', 20, 5 / 3600)];
    const q = profileStats(base({ people: [person('a')], touchpoints: quick }));
    expect(q.funnel).toMatchObject({ reachedOut: 1, replied: 1 });
    expect(q.records.fastestReplyMin).toBe(0);
  });

  it('a connection note dated by its acceptance is outreach, but never a fast reply or an active day', () => {
    const note = { ...touch('a', 'linkedin_out', 20), clock: 'accepted' as const };
    const s = profileStats(
      base({ people: [person('a')], touchpoints: [note, touch('a', 'linkedin_in', 20, 0.01)] }),
    );
    expect(s.funnel).toMatchObject({ reachedOut: 1, replied: 1 });
    expect(s.records.fastestReplyMin).toBeUndefined();
    expect(s.records.busiestWeek).toBeUndefined();
    expect(s.heatmap.every((d) => d.count === 0)).toBe(true);
  });

  it('messages others send never make an active day or a busy week', () => {
    const touchpoints = [
      ...Array.from({ length: 40 }, (_, i) => touch('a', 'linkedin_in', 30, i / 60)),
      touch('a', 'linkedin_out', 10),
      touch('a', 'meeting', 9),
    ];
    const s = profileStats(base({ people: [person('a')], touchpoints }));
    expect(s.heatmap.filter((d) => d.count > 0)).toHaveLength(2);
    expect(s.records.busiestWeek?.count).toBeLessThanOrEqual(2);
  });

  it('the path only follows people reached out to: a call with someone else is not on it', () => {
    const s = profileStats(
      base({
        people: [person('a'), person('b')],
        chats: [{ id: 'k', personId: 'b', completedAt: at(5) }],
        touchpoints: [
          touch('a', 'linkedin_out', 60),
          touch('a', 'linkedin_in', 59),
          touch('a', 'meeting', 50),
        ],
      }),
    );
    expect(s.headline.chatsDone).toBe(1);
    expect(s.funnel).toEqual({ reachedOut: 1, replied: 1, met: 1, keptInTouch: 0 });
  });

  it('the longest relationship needs both sides and three different months', () => {
    const touchpoints = [
      touch('a', 'linkedin_out', 300),
      touch('a', 'linkedin_in', 200),
      touch('a', 'linkedin_out', 100),
      touch('b', 'linkedin_out', 360),
      touch('b', 'linkedin_in', 1),
    ];
    expect(
      profileStats(base({ people: [person('a'), person('b')], touchpoints })).records.longestRelationship,
    ).toMatchObject({ personId: 'a', days: 200 });
  });

  it('booked calls that have not happened do not fill a calendar', () => {
    const ev = (d: number) => ({ startAt: at(d), status: 'confirmed' as const, isCoffeeChat: true });
    expect(medal(base({ events: [ev(-0.1), ev(-0.2), ev(-0.3)] }), 'full_calendar').earned).toBe(false);
    expect(medal(base({ events: [ev(0.1), ev(0.2), ev(0.3)] }), 'full_calendar').earned).toBe(true);
  });
});

describe('replies', () => {
  it('pairs each sent message with the first inbound after it, before the next send and within 30 days', () => {
    const touches = new Map([
      ['a', [touch('a', 'email_in', 9), touch('a', 'email_in', 2), touch('a', 'email_out', 9)]],
      ['b', [touch('b', 'linkedin_in', 1)]],
    ]);
    const r = findReplies(
      [
        sent('a', 10),
        sent('a', 5, 'bump'),
        sent('b', 60), // the reply came 59 days later: not a reply
        { personId: 'b', kind: 'first_touch', status: 'draft' },
      ],
      touches,
    );
    expect(r.map((x) => [x.personId, x.kind])).toEqual([
      ['a', 'first_touch'],
      ['a', 'bump'],
    ]);
  });
});

describe('headline stats', () => {
  it('counts the people in orbit, close ties, finished chats, the reply rate and intros, honestly', () => {
    const input = base({
      people: [
        person('a', { tieBand: 'close', tieScore: 85 }),
        person('b', { tieBand: 'strong', tieScore: 65 }),
        person('c', { tieBand: 'warm' }),
        person('hidden', { hiddenAt: at(1), tieBand: 'close' }),
        person('bot', { isHuman: false }),
      ],
      chats: [
        { id: 'c1', personId: 'a', completedAt: at(3) },
        { id: 'c2', personId: 'b' },
      ],
      outbound: [sent('a', 10), sent('b', 9), sent('c', 8)],
      touchpoints: [touch('a', 'email_in', 9), touch('c', 'intro_observed', 20)],
      introRequests: [{ targetPersonId: 'c', status: 'intro_made' }, { status: 'asked' }],
    });
    const s = profileStats(input).headline;
    expect(s).toMatchObject({
      people: 3,
      closeTies: 2,
      chatsDone: 1,
      firstMessages: 3,
      replyRate: 33,
      warmIntros: 1,
    });
  });

  it('shows no reply rate under three first messages', () => {
    const s = profileStats(base({ people: [person('a')], outbound: [sent('a', 2)] })).headline;
    expect(s.replyRate).toBeUndefined();
  });

  it('counts the weekly streak against the target, with this week not breaking it', () => {
    const now = NOW.getTime();
    const wk = (i: number) => weekStartOf(now - i * 7 * DAY);
    const weeks = new Map([
      [wk(1), 4],
      [wk(2), 5],
      [wk(3), 4],
      [wk(4), 1],
    ]);
    expect(weeklyStreak(weeks, 4, NOW)).toBe(3);
    weeks.set(wk(0), 4);
    expect(weeklyStreak(weeks, 4, NOW)).toBe(4);
    expect(weeklyStreak(weeks, 0, NOW)).toBe(0);
  });
});

describe('attributes, heatmap, funnel, records, makeup', () => {
  const input = base({
    people: [
      person('a', { tieScore: 90, org: 'Stripe', school: 'Stanford University', title: 'Engineer' }),
      person('b', { tieScore: 40, org: 'Goldman Sachs', title: 'Analyst' }),
      person('c', { org: 'Stripe' }),
    ],
    chats: [{ id: 'c1', personId: 'a', completedAt: at(60) }],
    outbound: [sent('a', 100), sent('b', 20), sent('c', 3), sent('a', 59, 'thank_you')],
    touchpoints: [
      touch('a', 'email_out', 100),
      touch('a', 'email_in', 100, 2),
      touch('a', 'email_in', 10),
      touch('b', 'linkedin_out', 20),
    ],
  });
  const s = profileStats(input);

  it('keeps every attribute between 0 and 100', () => {
    for (const v of Object.values(s.attributes)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
    expect(s.attributes.charm).toBe(33);
    // one call, one thank-you: follow-through is mostly there
    expect(s.attributes.followThrough).toBeGreaterThanOrEqual(70);
  });

  it('lays out 364 days ending today and counts what the student did, never what others sent them', () => {
    expect(s.heatmap).toHaveLength(364);
    expect(s.heatmap.reduce((a, d) => a + d.count, 0)).toBe(2);
  });

  it('counts a message to three people, or a meeting of three, once', () => {
    const people = [person('a'), person('b'), person('c')];
    const y = profileStats(
      base({
        people,
        touchpoints: people.flatMap((p) => [touch(p.id, 'linkedin_out', 5), touch(p.id, 'meeting', 6)]),
      }),
    );
    expect(y.heatmap.filter((d) => d.count).map((d) => [d.meetings, d.messages])).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(y.records.busiestWeek?.count).toBeLessThanOrEqual(2);
    expect(y.headline.meetings).toBe(1);
  });

  it("reads the year from the server's record of what the student did when there is one", () => {
    const y = profileStats(
      base({
        people: [person('a')],
        touchpoints: [touch('a', 'linkedin_out', 40)],
        activity: [{ at: at(3) }, { at: at(3, 1) }, { at: at(3, 2), meeting: true }, { at: at(-2) }],
      }),
    );
    // the touch 40 days ago is not in the record, and nothing ahead of today counts
    expect(y.heatmap.filter((d) => d.count).map((d) => [d.messages, d.meetings, d.count])).toEqual([
      [2, 1, 3],
    ]);
  });

  it('shades a day by its place among the active days, not by the busiest one', () => {
    // one day of 130 must not leave 30 looking like 1
    expect(heatLevels([0, 1, 1, 3, 8, 30, 130])).toEqual([0, 1, 1, 2, 3, 3, 4]);
    expect(heatLevels([1, 1, 0, 1])).toEqual([1, 1, 0, 1]);
    expect(heatLevels([0, 0])).toEqual([0, 0]);
  });

  it('builds the funnel and the records', () => {
    expect(s.funnel).toEqual({ reachedOut: 3, replied: 1, met: 1, keptInTouch: 1 });
    expect(s.records.fastestReplyMin).toBe(120);
    // two messages three months apart are not a relationship of three months
    expect(s.records.longestRelationship).toBeUndefined();
    expect(s.records.mostChatsInMonth?.count).toBe(1);
  });

  it('names the companies, schools and kinds of firm', () => {
    expect(s.makeup.companies[0]).toEqual({ name: 'Stripe', count: 2 });
    expect(s.makeup.schools).toEqual([{ name: 'Stanford University', count: 1 }]);
    expect(s.makeup.firmKinds.map((k) => k.kind)).toContain('bank');
    expect(s.makeup.distinctCompanies).toBe(2);
  });

  it('does not count a school, or "Stealth", as a company', () => {
    const orgs = ['UC Berkeley', 'UCSC', 'Foothill High School', 'Stealth Startup', 'Amazon', 'Duolingo'];
    const m = profileStats(base({ people: orgs.map((org, i) => person(`o${i}`, { org })) })).makeup;
    expect(m.companies.map((c) => c.name)).toEqual(['Amazon', 'Duolingo']);
    expect(m.distinctCompanies).toBe(2);
  });
});

describe('medals', () => {
  it('a new student has none: setting up is not an achievement, and neither is a full network', () => {
    const people = Array.from({ length: 60 }, (_, i) =>
      person(`p${i}`, { org: `Co ${i}`, tieBand: i < 20 ? 'close' : 'known' }),
    );
    // joined yesterday, with a year of mail, calls, replies and a long friendship behind them
    const before = people
      .slice(0, 30)
      .flatMap((p, i) => [
        touch(p.id, 'email_out', 300 - i),
        touch(p.id, 'email_in', 299 - i),
        touch(p.id, 'email_out', 200 - i),
        touch(p.id, 'email_in', 100 - i),
        touch(p.id, 'intro_observed', 90),
      ]);
    const input = base({
      user: { createdAt: at(1), school: 'UC Berkeley' },
      people,
      touchpoints: before,
      outbound: people.slice(0, 30).map((p, i) => sent(p.id, 300 - i)),
      events: people.slice(0, 12).map((p, i) => ({
        id: `e${i}`,
        startAt: at(40 + i),
        endAt: at(40 + i, 1),
        attendeePersonIds: [p.id],
        status: 'confirmed',
        isCoffeeChat: true,
      })) as ProfileInput['events'],
      linkedinConnected: true,
      gmailConnected: true,
      goalsWritten: true,
      resumeOnFile: true,
    });
    const has = achievements(input, profileStats(input)).filter((m) => m.earned || m.progress > 0);
    expect(has.map((m) => m.id)).toEqual([]);
    // the same year on Orbit is worth a shelf of them
    const old = { ...input, user: { ...input.user, createdAt: at(400) } };
    expect(achievements(old, profileStats(old)).filter((m) => m.earned).length).toBeGreaterThan(4);
  });

  it('the first medal is for the first message sent here', () => {
    const joined = { user: { createdAt: at(3), school: 'UC Berkeley' }, people: [person('a'), person('b')] };
    const old = base({ ...joined, outbound: [sent('a', 20)] });
    expect(medal(old, 'first_contact').earned).toBe(false);
    expect(medal(base({ ...joined, outbound: [sent('a', 20), sent('b', 1)] }), 'first_contact').earned).toBe(
      true,
    );
  });

  it('an answer that arrives here to a message from before does not count; one to a message sent here does', () => {
    const joined = { user: { createdAt: at(5), school: 'UC Berkeley' }, people: [person('a'), person('b')] };
    const input = base({
      ...joined,
      outbound: [sent('a', 9), sent('b', 4)],
      touchpoints: [touch('a', 'email_in', 2), touch('b', 'email_in', 2)],
    });
    expect(medal(input, 'heard_back')).toMatchObject({ have: 1 });
  });

  it('medals for setting up are gone, by name', () => {
    const ids = MEDALS.map((m) => m.id as string);
    for (const id of RETIRED_MEDALS) expect(ids).not.toContain(id);
  });

  it('Heard back climbs bronze, silver, gold on replies, not sends', () => {
    const people = Array.from({ length: 30 }, (_, i) => person(`p${i}`));
    const outbound = people.map((p, i) => sent(p.id, 40 - i));
    const replies = people.slice(0, 5).map((p, i) => touch(p.id, 'email_in', 39 - i));
    const m = medal(base({ people, outbound, touchpoints: replies }), 'heard_back');
    expect(m).toMatchObject({ earned: true, tier: 'bronze', have: 5, need: 25 });
    // thirty sends and no replies: nothing
    expect(medal(base({ people, outbound }), 'heard_back')).toMatchObject({ earned: false, have: 0 });
  });

  it('Sharpshooter needs 20 first messages at a 40% reply rate', () => {
    const people = Array.from({ length: 20 }, (_, i) => person(`p${i}`));
    const outbound = people.map((p) => sent(p.id, 30));
    const ins = people.slice(0, 8).map((p) => touch(p.id, 'linkedin_in', 29));
    expect(medal(base({ people, outbound, touchpoints: ins }), 'sharpshooter').earned).toBe(true);
    expect(medal(base({ people, outbound, touchpoints: ins.slice(0, 7) }), 'sharpshooter').earned).toBe(
      false,
    );
  });

  it('The bump, Cold to warm, Target acquired, Same day', () => {
    const input = base({
      people: [person('a', { org: 'Ramp' }), person('b')],
      outbound: [sent('a', 10), sent('a', 6, 'bump'), sent('b', 3)],
      touchpoints: [touch('a', 'email_in', 5), touch('b', 'email_out', 50), touch('b', 'email_in', 3, 0.5)],
      targetCompanies: [{ name: 'Ramp', status: 'applied' }],
    });
    expect(medal(input, 'the_bump').earned).toBe(true);
    // a never talked to before; b had an email 50 days ago
    expect(medal(input, 'cold_to_warm').earned).toBe(true);
    expect(medal(input, 'target_acquired').earned).toBe(true);
    expect(medal(input, 'same_day').earned).toBe(true);
    const warmOnly = base({
      people: [person('b')],
      outbound: [sent('b', 3)],
      // b wrote to the student first, 50 days ago: never cold
      touchpoints: [touch('b', 'email_in', 50), touch('b', 'email_in', 2)],
    });
    expect(medal(warmOnly, 'cold_to_warm').earned).toBe(false);
    expect(medal(warmOnly, 'same_day').earned).toBe(false);
  });

  it('coffee chats: First coffee, Regular, Full calendar, Gracious, Inside track', () => {
    const chats = Array.from({ length: 5 }, (_, i) => ({
      id: `c${i}`,
      personId: `p${i}`,
      completedAt: at(30 - i),
    }));
    const people = chats.map((c, i) => person(c.personId, { org: i === 0 ? 'Ramp' : 'Other' }));
    const input = base({
      people,
      chats,
      events: [
        { startAt: at(10), status: 'confirmed', isCoffeeChat: true },
        { startAt: at(10, 2), status: 'confirmed', isCoffeeChat: true },
        { startAt: at(10, 4), status: 'cancelled', isCoffeeChat: true },
      ],
      outbound: [sent('p0', 30, 'thank_you', 5)],
      targetCompanies: [{ name: 'Ramp', status: 'interviewing' }],
    });
    expect(medal(input, 'first_coffee').earned).toBe(true);
    expect(medal(input, 'regular')).toMatchObject({ tier: 'bronze', have: 5 });
    expect(medal(input, 'full_calendar')).toMatchObject({ earned: false, have: 2, need: 3 });
    expect(medal(input, 'gracious').earned).toBe(true);
    expect(medal(input, 'inside_track').earned).toBe(true);
    expect(medal({ ...input, targetCompanies: [] }, 'inside_track').earned).toBe(false);
  });

  it('Connector is also earned by helping with a bounty or by a Trusted reputation, and groups add XP', () => {
    const none = base();
    expect(medal(none, 'connector').earned).toBe(false);
    expect(medal(base({ groups: { elo: 1049, reach: 0, helped: 0 } }), 'connector').earned).toBe(false);
    expect(medal(base({ groups: { elo: 1050, reach: 0, helped: 0 } }), 'connector').earned).toBe(true);
    expect(medal(base({ groups: { elo: 990, reach: 0, helped: 1 } }), 'connector').earned).toBe(true);
    const xpOf = (input: ProfileInput) => {
      const stats = profileStats(input);
      return profileXp(input, stats, achievements(input, stats));
    };
    const plain = xpOf(none);
    // 300 people reached = 3, two bounties = 20, 1040 ELO = 4
    expect(xpOf(base({ groups: { elo: 1040, reach: 300, helped: 0 } })) - plain).toBe(3 + 4);
    expect(xpOf(base({ groups: { elo: 1000, reach: 0, helped: 2 } })) - plain).toBe(20 + 80);
    // reach stops counting at 2000, and a score below the start takes nothing away
    expect(xpOf(base({ groups: { elo: 900, reach: 50_000, helped: 0 } })) - plain).toBe(20);
  });

  it('relationships: Inner circle, Rekindled, Long game, Bridge, Connector, Wide orbit', () => {
    const people = Array.from({ length: 26 }, (_, i) =>
      person(`p${i}`, { org: `Co ${i}`, tieBand: i < 5 ? 'close' : 'faint' }),
    );
    const input = base({
      people,
      outbound: [sent('p1', 5), sent('p2', 1, 'forward_intro')],
      touchpoints: [
        touch('p1', 'email_out', 400),
        touch('p1', 'email_in', 4),
        touch('p3', 'email_out', 120),
        touch('p3', 'email_out', 60),
        touch('p3', 'email_in', 10),
        touch('p4', 'intro_observed', 30),
      ],
    });
    // five close ties, but three kept in touch with since joining
    expect(medal(input, 'inner_circle').earned).toBe(false);
    const kept = {
      ...input,
      touchpoints: [...input.touchpoints, ...people.slice(0, 26).map((p) => touch(p.id, 'email_out', 20))],
    };
    expect(medal(kept, 'inner_circle')).toMatchObject({ tier: 'bronze' });
    expect(medal(input, 'rekindled').earned).toBe(true);
    expect(medal(input, 'long_game').earned).toBe(true);
    expect(medal(input, 'bridge').earned).toBe(true);
    expect(medal(input, 'connector').earned).toBe(true);
    // knowing people at 26 companies is where they started; writing to them is the medal
    expect(medal(input, 'wide_orbit').earned).toBe(false);
    expect(medal(kept, 'wide_orbit').earned).toBe(true);
    expect(medal(input, 'wide_orbit')).toMatchObject({ need: 25 });
  });

  it('consistency: Streak (capped at the target), Steady hand, Clean inbox', () => {
    const people = Array.from({ length: 30 }, (_, i) => person(`p${i}`));
    // 4 first messages in each of the last 4 weeks
    const outbound = people.slice(0, 16).map((p, i) => sent(p.id, 7 * (Math.floor(i / 4) + 1)));
    expect(medal(base({ people, outbound }), 'streak')).toMatchObject({ tier: 'bronze', have: 4 });
    // 30 sends in one week do not make a streak
    const burst = people.map((p) => sent(p.id, 8));
    expect(medal(base({ people, outbound: burst }), 'streak').earned).toBe(false);

    const engaged = Array.from({ length: 8 }, (_, i) => touch('p0', 'email_in', 7 * (i + 1)));
    // a stranger who keeps writing is not the student's consistency
    expect(medal(base({ people, touchpoints: engaged }), 'steady_hand').earned).toBe(false);
    expect(
      medal(base({ people, touchpoints: [touch('p0', 'email_out', 90), ...engaged] }), 'steady_hand').earned,
    ).toBe(true);

    const answered = [0, 2, 5].flatMap((d) => [
      touch(`p${d}`, 'email_in', 20 - d),
      touch(`p${d}`, 'email_out', 20 - d, 3),
    ]);
    expect(cleanInboxAt(base({ people, touchpoints: answered }))).toBeDefined();
    const oneMissed = [...answered, touch('p9', 'email_in', 17)];
    expect(cleanInboxAt(base({ people, touchpoints: oneMissed }))).toBeUndefined();
  });

  it('moments are the student’s own marks', () => {
    expect(medal(base(), 'signed_offer').earned).toBe(false);
    expect(medal(base(), 'signed_offer', { signed_offer: at(1) })).toMatchObject({ earned: true });
  });

  it('hidden: Full circle and Home team', () => {
    const input = base({
      stageEvents: [
        { chatId: 'x', toStage: 'no_response', status: 'applied', createdAt: at(60) },
        { chatId: 'x', toStage: 'replied', status: 'applied', createdAt: at(20) },
        { chatId: 'y', toStage: 'declined', status: 'applied', createdAt: at(10) },
        { chatId: 'y', toStage: 'replied', status: 'rejected', createdAt: at(5) },
      ],
    });
    expect(fullCircleAt(input)).toBe(Date.parse(at(20)));
    const people = Array.from({ length: 10 }, (_, i) =>
      person(`a${i}`, { school: 'University of California, Berkeley' }),
    );
    const chats = people.map((p, i) => ({ id: `c${i}`, personId: p.id, completedAt: at(50 - i) }));
    expect(medal(base({ people, chats }), 'home_team').earned).toBe(true);
    expect(medal(base({ people, chats: chats.slice(0, 9) }), 'home_team')).toMatchObject({
      have: 9,
      need: 10,
    });
  });

  it('every medal is computed, once', () => {
    const ids = achievements(base(), profileStats(base())).map((m) => m.id);
    expect(ids.sort()).toEqual(MEDALS.map((m) => m.id).sort());
  });
});

describe('XP and levels', () => {
  it('levels follow the curve and tiers change every ten levels', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(100);
    expect(xpForLevel(3)).toBe(250);
    expect(levelOf(0)).toMatchObject({ level: 1, tier: 'Comet', into: 0, span: 100 });
    expect(levelOf(260)).toMatchObject({ level: 3, into: 10 });
    expect(levelOf(xpForLevel(11)).tier).toBe('Satellite');
    expect(levelOf(xpForLevel(41)).tier).toBe('Star');
    expect(levelOf(10_000_000).level).toBe(50);
  });

  it('sends give XP only up to the weekly target', () => {
    const people = Array.from({ length: 40 }, (_, i) => person(`p${i}`));
    const burst = base({ people, outbound: people.map((p) => sent(p.id, 8)) });
    const steady = base({ people, outbound: people.slice(0, 4).map((p) => sent(p.id, 8)) });
    const s1 = profileStats(burst);
    const s2 = profileStats(steady);
    const xpOf = (i: ProfileInput, s: ReturnType<typeof profileStats>) =>
      profileXp(
        i,
        s,
        achievements(i, s).filter((m) => m.id !== 'first_contact'),
      );
    expect(xpOf(burst, s1)).toBe(xpOf(steady, s2));
  });

  it('next up lists the nearest medals, never hidden or self-reported ones', () => {
    const input = base({ linkedinConnected: true });
    const s = profileStats(input);
    const next = nextUp(achievements(input, s));
    expect(next).toHaveLength(3);
    expect(next[0]!.id).toBe('first_contact');
    for (const m of next)
      expect(['full_circle', 'same_day', 'home_team', 'signed_offer']).not.toContain(m.id);
    expect(profileSummary(input, s).level.level).toBe(1);
  });

  it('stays fast on a founder-sized network', () => {
    const people = Array.from({ length: 7600 }, (_, i) =>
      person(`p${i}`, {
        org: `Co ${i % 900}`,
        tieScore: i % 100,
        tieBand: i % 10 === 0 ? 'strong' : 'faint',
      }),
    );
    const touchpoints = people.flatMap((p, i) =>
      i % 3 ? [] : [touch(p.id, 'email_out', (i % 300) + 2), touch(p.id, 'email_in', (i % 300) + 1)],
    );
    const outbound = people.slice(0, 600).map((p, i) => sent(p.id, (i % 300) + 2));
    const input = base({ people, touchpoints, outbound });
    const t0 = performance.now();
    const s = profileStats(input);
    profileSummary(input, s);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(s.headline.people).toBe(7600);
  });
});

describe('progress and the records in numbers', () => {
  it('counts the network at the end of each month, with undated people there from the start', () => {
    const p = profileStats(
      base({
        people: [
          person('old'),
          person('sep', { firstSeenAt: '2026-09-10T12:00:00' }),
          person('dec', { firstSeenAt: '2026-12-02T12:00:00' }),
          person('gone', { firstSeenAt: '2026-09-10T12:00:00', hiddenAt: at(3) }),
        ],
      }),
    ).progress;
    expect(p.months).toHaveLength(12);
    expect([p.months[0], p.months[11]]).toEqual(['2026-01', '2026-12']);
    expect(p.people).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 3]);
  });

  it('talked with means both wrote, or they met; one side writing is not a talk', () => {
    const p = profileStats(
      base({
        people: ['a', 'b', 'c', 'd'].map((id) => person(id)),
        touchpoints: [
          touch('a', 'email_out', 60),
          touch('a', 'email_in', 10),
          touch('b', 'email_out', 60),
          touch('c', 'linkedin_in', 60),
          touch('d', 'meeting', 50),
        ],
      }),
    ).progress;
    expect(p.talked.slice(-3)).toEqual([1, 1, 2]);
  });

  it('messages by week add up to the year, and the records read the same days', () => {
    const s = profileStats(
      base({
        people: [person('a')],
        activity: [
          { at: at(3) },
          { at: at(3, 0.1) },
          { at: at(2), meeting: true },
          { at: at(1) },
          { at: at(30) },
        ],
      }),
    );
    expect(s.progress.sent).toBe(4);
    expect(s.progress.weeks.reduce((n, w) => n + w.count, 0)).toBe(4);
    expect(s.records.longestRun).toBe(3);
    expect(s.records.busiestDay?.count).toBe(2);
  });

  it('the fastest reply is to a message that opened a conversation, not one inside a running chat', () => {
    const touchpoints = [
      touch('a', 'linkedin_out', 20),
      touch('a', 'linkedin_in', 20, 1),
      touch('a', 'linkedin_out', 20, 2),
      touch('a', 'linkedin_in', 20, 2 + 4 / 3600),
      touch('b', 'linkedin_out', 12),
      touch('b', 'linkedin_in', 12, 9 / 3600),
    ];
    const s = profileStats(base({ people: [person('a'), person('b')], touchpoints }));
    expect(s.records.fastestReplySec).toBe(9);
  });
});
