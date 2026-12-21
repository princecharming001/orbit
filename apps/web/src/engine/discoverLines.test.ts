import type { Person, WhyReason } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { cityOf, type FoundCard, type NetworkCard, networkAround } from './discoverFeed';
import { discoverLines, headlineFacts } from './discoverLines';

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
    local: over.local,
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
  it('names the friend at their company, and when the student was last in touch with them', () => {
    const lines = discoverLines(
      found({
        headline: 'APM @ Google',
        colleague: { personId: 'n', firstName: 'Nishita', name: 'Nishita K', lastAt: '2026-10-23T12:00:00Z' },
      }),
      NOW,
    );
    expect(lines).toEqual([
      'Nishita K, whom you know well, is at Google too. You were last in touch Oct 23',
      'Went to Berkeley like you, now at Google, one of your top targets',
      '38 LinkedIn connections in common with you',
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
    expect(a).toContain('Studied EECS at UC Berkeley, your school too');
    expect(a).toContain('Previously at Roblox and Amazon');
    expect(b).toContain('Went to Berkeley Haas, your school too');
    expect(b).toContain('Also on their profile: TransferED Consultant');
    // the school is said once
    for (const l of [a, b]) expect(l.filter((x) => /Berkeley/.test(x))).toHaveLength(1);
  });

  it('never says more than is on record', () => {
    expect(discoverLines(found({ why: [mutuals(1)] }), NOW)).toEqual([
      '1 LinkedIn connection in common with you',
    ]);
    expect(discoverLines(found({ why: [] }), NOW)).toEqual([]);
  });

  it('gives dates in place of "knows you a little"', () => {
    const why: WhyReason[] = [
      {
        kind: 'history',
        text: 'You already know each other a little, from what Orbit has on record.',
        strength: 45,
        short: 'Knows you a little',
      },
    ];
    const lines = discoverLines(
      network(
        {
          headline: 'Product Management | Digital Experience | Growth & GTM Operations',
          currentTitle: 'Product Management',
          linkedinConnectedOn: '2026-03-06T12:00:00Z',
          lastInteractionAt: '2026-04-09T12:00:00Z',
        },
        why,
      ),
      NOW,
    );
    expect(lines).toEqual([
      'Connected on LinkedIn Mar 6, last in touch Apr 9',
      'Also on their profile: Digital Experience, Growth & GTM Operations',
    ]);
    // nothing dated and nothing else: no line
    expect(discoverLines(network({}, why), NOW)).toEqual([]);
  });

  it('keeps the whole sentence of a reason with specifics, and at most four lines', () => {
    const say = (kind: WhyReason['kind'], text: string): WhyReason => ({ kind, text, strength: 80 });
    const lines = discoverLines(
      network({ currentOrganizationRaw: 'Ramp' }, [
        say('warm_path', 'Maya Chen, who worked with them at Plaid, could introduce you.'),
        say('school', `Also went to ${SCHOOL} (class of 2023), two years ahead of you.`),
        say(
          'role_change',
          'Moved from Plaid to Ramp in October as a PM: a good moment to congratulate them.',
        ),
        say('past_employer', 'Also worked at Tesla (Intern, 2022), where you interned in 2025.'),
        say('city', 'Based in New York, one of the places you want to work.'),
      ]),
      NOW,
    );
    expect(lines).toEqual([
      'Maya Chen, who worked with them at Plaid, could introduce you',
      'Also went to Berkeley (class of 2023), two years ahead of you',
      'Moved from Plaid to Ramp in October as a PM',
      'Also worked at Tesla (Intern, 2022), where you interned in 2025',
    ]);
  });

  it('leads people you both know with how one of them knows this person', () => {
    const w = (over: Partial<WhyReason>): WhyReason => ({
      kind: 'mutuals',
      text: 'Knows',
      strength: 90,
      ...over,
    });
    const [zara, priya, mateo] = ['Zara Fischer', 'Priya Hassan', 'Mateo Mehta'].map((name) => ({
      id: name,
      name,
    }));
    const at = (over: Partial<WhyReason>) => discoverLines(network({}, [w(over)]), NOW)[0];
    expect(
      at({
        text: 'Knows 4 people you know well, including Zara Fischer, Priya Hassan and Mateo Mehta. Zara works with Elena at Figma (since 2026).',
        more: 'Zara works with Elena at Figma (since 2026).',
        people: [zara!, priya!, mateo!],
      }),
    ).toBe('Zara works with Elena at Figma (since 2026). Also knows Priya Hassan and 2 more you know');
    expect(at({ more: 'Zara works with Elena at Figma.', people: [zara!] })).toBe(
      'Zara works with Elena at Figma',
    );
    expect(at({ people: [zara!, priya!] })).toBe('Knows Zara Fischer and Priya Hassan, whom you know well');
    expect(at({ people: [zara!, priya!, mateo!] })).toBe(
      'Knows Zara Fischer, Priya Hassan and 1 more, whom you know well',
    );
  });

  it('does not read a university recruiter as a degree, and says the school once', () => {
    expect(
      headlineFacts('University Recruiter at Anthropic', { company: 'Anthropic', school: SCHOOL }).study,
    ).toBe(undefined);
    const lines = discoverLines(
      network({ currentOrganizationRaw: 'Datadog', headline: 'SWE | CS @ UC Berkeley' }, [
        alum('Datadog'),
        {
          kind: 'school',
          text: `Graduated from ${SCHOOL} (BS, class of 2020), 8 years ahead of you.`,
          strength: 70,
        },
      ]),
      NOW,
    );
    expect(lines).toEqual([
      'Graduated from Berkeley (BS, class of 2020), 8 years ahead of you',
      'Datadog is one of your top targets',
    ]);
  });

  it('says when they started once', () => {
    const goal: WhyReason = {
      kind: 'goal',
      text: 'Works at Ramp as a PM since May 2024. Ramp is on your target list.',
      strength: 85,
    };
    const points = [{ kind: 'does' as const, text: '2 years in the role, since 2024' }];
    const ramp = { currentOrganizationRaw: 'Ramp' };
    expect(discoverLines(network(ramp, [goal], { points }), NOW)).toEqual([
      'At Ramp since May 2024, on your target list',
    ]);
    const started: WhyReason = {
      kind: 'role_change',
      text: 'Started as a PM at Ramp in October.',
      strength: 50,
    };
    expect(discoverLines(network(ramp, [goal, started]), NOW)).toEqual([
      'Started as a PM at Ramp in October',
      'Ramp is on your target list',
    ]);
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

  it('names different people on two cards from one company, the same line of work first', () => {
    const a = networkAround([
      p('Ann', 'Amazon'),
      p('Ben', 'Amazon', { currentTitle: 'Product Manager' }),
      p('Cy', 'Amazon.com'),
      p('Di', 'Amazon', { lastInteractionAt: '2026-11-01T00:00:00Z' }),
      p('Ed', 'UC Berkeley'),
      p('Bot', 'Amazon', { isHuman: false }),
    ]);
    const one = a.crew('Amazon', 'Product Lead');
    const two = a.crew('Amazon', 'Recruiter');
    expect(one!.names).toEqual(['Ben', 'Di']);
    expect(one!.names.some((n) => two!.names.includes(n))).toBe(false);
    // half the student's network is at their school: that is no way in
    expect(a.crew('UC Berkeley')).toBeUndefined();
    expect(a.crew('Triumph')).toBeUndefined();
  });

  it('reads a city, never a country', () => {
    expect(cityOf('New York, New York, United States')).toBe('New York');
    expect(cityOf('Hong Kong SAR')).toBe('Hong Kong');
    expect(cityOf('United States')).toBeUndefined();
  });

  it('says how many and who, and fills with the city only when there is room', () => {
    const lines = discoverLines(
      found({
        company: 'Amazon',
        crew: { count: 37, names: ['Ben', 'Di'] },
        local: { name: 'Fay', city: 'Seattle' },
      }),
      NOW,
    );
    expect(lines).toContain('37 people in your network are at Amazon, including Ben and Di');
    expect(lines).toContain('Fay, whom you know well, is in Seattle too');
    expect(discoverLines(found({ company: 'Triumph', crew: { count: 1, names: ['Ben'] } }), NOW)).toContain(
      'Ben from your network is at Triumph too',
    );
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
