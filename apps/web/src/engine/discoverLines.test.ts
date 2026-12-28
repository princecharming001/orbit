import { isSmallCompany, type Person, type WhyReason } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { type FoundCard, type NetworkCard, networkAround } from './discoverFeed';
import { discoverFact, discoverLines, headlineFacts } from './discoverLines';
import { realHow } from './realHow';

const SCHOOL = 'University of California, Berkeley';
const NOW = new Date('2026-12-20T12:00:00Z');

const alum = (company: string, short = 'one of your top target companies'): WhyReason => ({
  kind: 'goal',
  text: `Went to ${SCHOOL}, like you, and now works at ${company}, ${short}.`,
  strength: 95,
  short: 'Berkeley alum',
});
const mutuals = (n: number): WhyReason => ({
  kind: 'mutuals',
  text: `LinkedIn shows ${n} mutual connections between you.`,
  strength: 40,
});

const found = (
  over: { headline?: string; company?: string; role?: string; why?: WhyReason[] } & Partial<FoundCard> = {},
): FoundCard =>
  ({
    kind: 'found',
    id: 'li:x',
    name: 'Andrew C.',
    role: over.role ?? 'APM',
    entry: { memberId: 'x', name: 'Andrew C.', headline: over.headline, company: over.company ?? 'Google' },
    why: over.why ?? [alum(over.company ?? 'Google'), mutuals(38)],
    mySchool: SCHOOL,
    colleague: over.colleague,
    crew: over.crew,
    profile: over.profile,
    me: over.me,
  }) as unknown as FoundCard;

const network = (person: object, why: WhyReason[], over: Partial<NetworkCard> = {}): NetworkCard =>
  ({
    kind: 'network',
    id: 'r',
    name: 'Dhanush',
    person: { id: 'p', firstName: 'Dhanush', ...person },
    why,
    points: [],
    action: 'write',
    mySchool: SCHOOL,
    ...over,
  }) as unknown as NetworkCard;

describe('headlineFacts', () => {
  it('reads employers before, the study and the rest, without the job the card shows', () => {
    const f = headlineFacts('SWE @ Stripe | Prev EECS @ UC Berkeley, Roblox, Amazon, Quizlet', {
      company: 'Stripe',
      title: 'SWE',
      school: SCHOOL,
    });
    expect(f.before).toEqual(['Roblox', 'Amazon', 'Quizlet']);
    expect(f.study).toEqual({ text: 'EECS at UC Berkeley', field: true, mine: true });
    expect(f.also).toEqual([]);
  });

  it.each([
    ['ML @ Google DeepMind (Gemini) | Prev @ Glean, Meta, Scale AI', 'Google', ['Glean', 'Meta', 'Scale AI']],
    [
      'Senior Software Engineer | Ex-Google, Meta, Snowflake | Bay Area Tech',
      'Acme',
      ['Google', 'Meta', 'Snowflake'],
    ],
    ['Incoming @ Stripe | Prev @ Snorkel Ai | Passionate about impactful tech', 'Stripe', ['Snorkel Ai']],
    ['APM @ Google', 'Google', []],
    ['Ex-Google', 'Google', []],
    ['Exploring new ideas', 'Google', []],
    ['Expert in fraud', 'Google', []],
  ])('employers before in "%s"', (headline, company, before) => {
    expect(headlineFacts(headline, { company, school: SCHOOL }).before).toEqual(before);
  });

  it('does not call another campus the student’s own school', () => {
    expect(headlineFacts('CS @ UC Davis', { school: SCHOOL }).study?.mine).toBe(false);
  });

  it.each([
    ['Staff Engineer at Stripe | Berkeley alum', undefined],
    ['MTS @ Anthropic | UC Berkeley', undefined],
    ['Platforms at Stripe | Berkeley Haas ’24', 'Berkeley Haas'],
    ['Analyst | Yale University graduate', 'Yale University'],
    ['PM at Figma | Georgia Tech alum', 'Georgia Tech'],
  ])('the study in "%s"', (headline, text) => {
    expect(headlineFacts(headline, { school: SCHOOL }).study?.text).toBe(text);
  });

  it('holds nothing for an empty headline', () => {
    expect(headlineFacts(undefined)).toEqual({ before: [], also: [] });
  });
});

describe('discoverLines', () => {
  const say = (
    kind: WhyReason['kind'],
    text: string,
    short?: string,
    over: Partial<WhyReason> = {},
  ): WhyReason => ({
    kind,
    text,
    strength: 80,
    ...(short ? { short } : {}),
    ...over,
  });

  it('says a found person in a few words each', () => {
    expect(discoverLines(found({ headline: 'APM @ Google' }), NOW)).toEqual([
      'Berkeley alum',
      'Top target company',
      '38 mutuals',
    ]);
  });

  it('tells two people at one company apart by what they did before and studied', () => {
    const a = discoverLines(
      found({
        company: 'Stripe',
        role: 'SWE',
        headline: 'SWE @ Stripe | Prev EECS @ UC Berkeley, Roblox, Amazon',
      }),
      NOW,
    );
    const b = discoverLines(
      found({
        company: 'Stripe',
        role: 'Platforms',
        headline: 'Platforms at Stripe | TransferED Consultant | Berkeley Haas',
        why: [alum('Stripe'), mutuals(6)],
      }),
      NOW,
    );
    expect(a).toEqual(['EECS at UC Berkeley', 'Ex-Roblox, Amazon', 'Top target company']);
    expect(b).toEqual(['Berkeley Haas alum', 'TransferED Consultant', 'Top target company']);
  });

  it('never says more than is on record', () => {
    expect(discoverLines(found({ why: [mutuals(1)] }), NOW)).toEqual(['1 mutual']);
    expect(discoverLines(found({ why: [] }), NOW)).toEqual([]);
  });

  it('gives the day in place of "knows you a little", and drops words any headline has', () => {
    const why = [
      say(
        'history',
        'You already know each other a little, from what Orbit has on record.',
        'Knows you a little',
      ),
    ];
    const at = (headline: string) =>
      discoverLines(
        network(
          {
            headline,
            linkedinConnectedOn: '2026-03-06T12:00:00Z',
            lastInteractionAt: '2026-04-09T12:00:00Z',
          },
          why,
        ),
        NOW,
      );
    expect(at('Product Management | Digital Experience | Growth & GTM Operations')).toEqual([
      'Last in touch Apr 9',
    ]);
    expect(at('Founder, Builder & Product Leader | research @ bair')).toEqual([
      'Last in touch Apr 9',
      'research @ bair',
    ]);
    expect(discoverLines(network({}, why), NOW)).toEqual([]);
  });

  it('says what passed between them as a number and a day', () => {
    const h = (text: string, short?: string) =>
      discoverLines(network({}, [say('history', text, short)]), NOW);
    expect(
      h(
        'You have written to each other six times by email since March about “Invitation to a panel”; the last was their reply on October 3.',
        'Replied Oct 3, waiting on you',
      ),
    ).toEqual(['6 messages since March, your turn']);
    expect(
      h(
        'You have written to each other 14 times on LinkedIn since September 2025; the last was your message on October 3.',
      ),
    ).toEqual(['14 messages since September 2025']);
    expect(h('Replied to your email on October 3.', 'Replied Oct 3')).toEqual(['Replied Oct 3']);
    expect(
      h(
        'Connected with you on LinkedIn since August 2024, though you have not written to each other.',
        'Connected since 2024',
      ),
    ).toEqual(['Connected Aug 2024, never messaged']);
  });

  it('shortens every reason and stops at three', () => {
    const lines = discoverLines(
      network({ currentOrganizationRaw: 'Ramp' }, [
        say(
          'warm_path',
          'Maya Chen, who worked with them at Tiny Robotics, could introduce you.',
          'Maya can introduce you',
        ),
        say(
          'school',
          `Also went to ${SCHOOL} (class of 2023), two years ahead of you.`,
          "Berkeley alum, '23",
        ),
        say(
          'role_change',
          'Moved from Plaid to Ramp in October as a PM: a good moment to congratulate them.',
          'New at Ramp',
        ),
        say(
          'past_employer',
          'Also worked at Tesla (Intern, 2022), where you interned in 2025.',
          'Also worked at Tesla',
        ),
        say('city', 'Based in New York, one of the places you want to work.', 'In New York'),
      ]),
      NOW,
    );
    expect(lines).toEqual([
      'Maya Chen worked with them at Tiny Robotics',
      "Berkeley '23, two years ahead",
      'Joined Ramp from Plaid in October',
    ]);
  });

  it('says how two people know each other, but not that both are at one big company', () => {
    const [zara, priya, mateo] = ['Zara Fischer', 'Priya Hassan', 'Mateo Mehta'].map((name) => ({
      id: name,
      name,
    }));
    const at = (over: Partial<WhyReason>) =>
      discoverLines(network({}, [say('mutuals', 'Knows', undefined, over)]), NOW);
    expect(at({ people: [zara!], more: 'Zara works with Elena at Tiny Robotics (since 2026).' })).toEqual([
      'Zara works with Elena at Tiny Robotics (since 2026)',
    ]);
    expect(at({ people: [zara!], more: 'Zara was on a small email thread with you and Elena.' })).toEqual([
      'Zara was on a small email thread with you and Elena',
    ]);
    expect(at({ people: [zara!], more: 'Zara works with Elena at Google (since 2026).' })).toEqual([]);
    expect(at({ people: [zara!, priya!] })).toEqual(['Knows Zara Fischer and Priya Hassan']);
    expect(at({ people: [zara!, priya!, mateo!] })).toEqual(['Knows Zara Fischer, Priya Hassan +1']);
  });

  it('does not read a university recruiter as a degree, and says the school once', () => {
    expect(
      headlineFacts('University Recruiter at Anthropic', { company: 'Anthropic', school: SCHOOL }).study,
    ).toBe(undefined);
    expect(
      discoverLines(
        network({ currentOrganizationRaw: 'Datadog', headline: 'SWE | CS @ UC Berkeley' }, [
          alum('Datadog'),
          say(
            'school',
            `Graduated from ${SCHOOL} (BS, class of 2020), 8 years ahead of you.`,
            "Berkeley alum, '20",
          ),
        ]),
        NOW,
      ),
    ).toEqual(["Berkeley '20, 8 years ahead", 'Top target company']);
  });

  it('says when they started once', () => {
    const goal = say('goal', 'Works at Ramp as a PM since May 2024. Ramp is on your target list.');
    const points = [{ kind: 'does' as const, text: '2 years in the role, since 2024' }];
    const ramp = { currentOrganizationRaw: 'Ramp' };
    expect(discoverLines(network(ramp, [goal], { points }), NOW)).toEqual([
      'There since May 2024',
      'Target company',
    ]);
    const started = say('role_change', 'Started as a PM at Ramp in October.', 'New role');
    expect(discoverLines(network(ramp, [goal, started]), NOW)).toEqual([
      'New role in October',
      'Target company',
    ]);
  });
});

describe('with their LinkedIn profile', () => {
  const experience = [
    { company: 'Google', title: 'APM', current: true, start: '2025-06' },
    {
      company: 'Tiny Lamps',
      title: 'Co-Founder',
      start: '2022-01',
      end: '2024-01',
      description: 'Sold 400+ lamps to dorms.',
    },
    { company: 'Kite Club', title: 'President', start: '2021-09', end: '2022-05' },
    {
      company: 'Blue Bank',
      title: 'Analyst Intern',
      start: '2020-06',
      end: '2020-09',
      description: 'Cut loan review time by 35% for a team of 12.',
    },
  ];
  const profile = { experience };
  const talk: WhyReason = {
    kind: 'history',
    text: 'You have written to each other six times by email since March; the last was your message on October 3.',
    strength: 80,
  };

  it('leads with what they did, not the school, the target company or the mutuals', () => {
    expect(discoverLines(found({ profile }), NOW)).toEqual([
      'Co-founded Tiny Lamps: sold 400+ lamps to dorms',
      'At Blue Bank: cut loan review time by 35% for a team of 12',
      'President at Kite Club until 2022',
    ]);
  });

  it('starts with how the two know each other, then says three things of theirs', () => {
    const card = network({ currentOrganizationRaw: 'Google', currentTitle: 'APM' }, [talk], {
      profile,
      me: { employers: ['Kite Club', 'Google'] },
    });
    expect(discoverLines(card, NOW)).toEqual([
      '6 messages since March',
      'Also at Kite Club, 2021',
      'Co-founded Tiny Lamps: sold 400+ lamps to dorms',
      'At Blue Bank: cut loan review time by 35% for a team of 12',
    ]);
  });

  it('fills three lines from what is there and invents nothing', () => {
    const thin = { experience: [{ company: 'Google', title: 'APM', current: true, start: '2025-06' }] };
    expect(discoverLines(found({ profile: thin }), NOW)).toEqual([
      'There since June 2025',
      'Berkeley alum',
      'Top target company',
    ]);
    expect(discoverLines(found({ profile: { experience: [] }, why: [] }), NOW)).toEqual([]);
  });
});

describe('who the student has there', () => {
  const p = (id: string, org: string, over: object = {}) =>
    ({
      id,
      displayName: id,
      firstName: id,
      isHuman: true,
      currentOrganizationRaw: org,
      strength: 5,
      ...over,
    }) as unknown as Person;

  it('names different people on two cards from one small company, the same line of work first', () => {
    const a = networkAround([
      p('Ann', 'Tiny Robotics'),
      p('Ben', 'Tiny Robotics', { currentTitle: 'Product Manager' }),
      p('Cy', 'Tiny Robotics, Inc.'),
      p('Di', 'Tiny Robotics', { lastInteractionAt: '2026-11-01T00:00:00Z' }),
      p('Ed', 'UC Berkeley'),
      p('Flo', 'Google'),
      p('Gus', 'Stealth Startup'),
      p('Bot', 'Tiny Robotics', { isHuman: false }),
    ]);
    const one = a.crew('Tiny Robotics', 'Product Lead');
    const two = a.crew('Tiny Robotics', 'Recruiter');
    expect(one!.names).toEqual(['Ben', 'Di']);
    expect(one!.names.some((n) => two!.names.includes(n))).toBe(false);
    // a school, a giant and "stealth" are no way in
    for (const name of ['UC Berkeley', 'Google', 'Stealth Startup', 'Triumph'])
      expect(a.crew(name)).toBeUndefined();
  });

  it('says who works there in one short line, the friend they know well first', () => {
    const at = (over: Partial<FoundCard>) =>
      discoverLines(found({ company: 'Tiny Robotics', why: [], ...over }), NOW);
    const colleague = { personId: 'k', firstName: 'Kelly', name: 'Kelly G' };
    expect(at({ colleague })).toEqual(['Kelly G works there too']);
    expect(at({ crew: { count: 2, names: ['Ben', 'Di'] } })).toEqual(['Ben and Di work there too']);
    expect(at({ colleague, crew: { count: 4, names: ['Ben', 'Di'] } })).toEqual([
      'Kelly G, Ben +3 work there too',
    ]);
  });

  it('a way in rests on more than a big employer in common', () => {
    expect(realHow('Elena worked with Priya at Google (2021 to 2023).')).toBeUndefined();
    expect(realHow('Elena worked with Priya at Stripe')).toBeUndefined();
    expect(realHow('Elena worked with Priya at Tiny Robotics (2021 to 2023).')).toBe(
      'Elena worked with Priya at Tiny Robotics (2021 to 2023)',
    );
    expect(realHow('Worked together')).toBe('Worked together');
    expect(realHow(undefined)).toBeUndefined();
  });

  it('knows a small company from a big one', () => {
    for (const name of ['Google', 'Amazon', 'Stripe', 'Anthropic', 'Stealth', 'Self-employed', ''])
      expect(isSmallCompany(name), name).toBe(false);
    for (const name of ['Tiny Robotics', 'Linear']) expect(isSmallCompany(name), name).toBe(true);
    // unknown name, but a crowd of the student's own network is there
    expect(isSmallCompany('Kaiser Permanente', 40)).toBe(false);
  });

  it('does not take a year of study for a subject, or a stray word for a fact', () => {
    const f = headlineFacts('Senior at UC Berkeley | building | Applied Math at UC Davis', {
      school: SCHOOL,
    });
    expect(f.study).toMatchObject({ text: 'Applied Math at UC Davis' });
    expect(f.also).toEqual([]);
    expect(headlineFacts('senior @ UC Berkeley', { school: SCHOOL }).study).toBeUndefined();
  });

  it('does not read a job at a school as a degree', () => {
    const f = headlineFacts('University Lecturer | Professor at Stanford University | Board member', {
      school: SCHOOL,
    });
    expect(f.study).toBeUndefined();
    expect(f.also).toEqual(['University Lecturer', 'Professor at Stanford University', 'Board member']);
  });
});

describe('discoverFact', () => {
  const job = (company: string, title: string, description?: string) => ({ company, title, description });
  const withJobs = (...experience: object[]) =>
    found({ why: [mutuals(38)], profile: { experience } as unknown as FoundCard['profile'] });

  it('says what they did first and where after it, with counts in capitals', () => {
    expect(discoverFact(withJobs(job('Ditto', 'Growth', '46m views generated')), 60, NOW)).toBe(
      '46M views generated at Ditto',
    );
  });

  it('drops the place, never a word, when the room is short', () => {
    const card = withJobs(job('AGI House', 'Growth', 'Scaled platform signups 10x'));
    expect(discoverFact(card, 60, NOW)).toBe('Scaled platform signups 10x at AGI House');
    expect(discoverFact(card, 36, NOW)).toBe('Scaled platform signups 10x');
  });

  it('puts a reply that is waiting before everything else', () => {
    const waiting: WhyReason = {
      kind: 'history',
      text: 'You have written to each other ten times by email since October; the last was their reply.',
      strength: 90,
    };
    const card = network({}, [waiting], {
      profile: {
        experience: [job('Ditto', 'Growth', '46m views generated')],
      } as unknown as NetworkCard['profile'],
    });
    expect(discoverFact(card, 60, NOW)).toBe('10 messages since October, your turn');
  });

  it('prefers what is theirs to a school or a count, and falls back to those', () => {
    expect(discoverFact(found({ headline: 'APM @ Google | Ex-Stripe' }), 60, NOW)).toBe('Ex-Stripe');
    expect(discoverFact(found({ headline: 'APM @ Google' }), 60, NOW)).toBe('Berkeley alum');
    expect(discoverFact(found({ why: [mutuals(1)] }), 60, NOW)).toBe('1 mutual');
    const target: WhyReason = { kind: 'goal', text: 'Works at Stripe, on your target list.', strength: 60 };
    const quiet = network({ linkedinConnectedOn: '2025-03-04' }, [
      { kind: 'history', text: 'You already know each other a little.', strength: 50 },
      target,
    ]);
    expect(discoverFact(quiet, 60, NOW)).toBe('Target company');
    expect(discoverFact(found({ why: [] }), 60, NOW)).toBeUndefined();
  });
});
