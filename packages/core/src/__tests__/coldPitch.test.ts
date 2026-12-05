/**
 * Cold pitches: people who wrote to sell the student something are flagged, from the whole conversation and their
 * title. Conservative on purpose: anyone the student wrote to first, had a real exchange with, met or marked as warm
 * is never flagged, and asking for a call is not selling.
 */
import { describe, expect, it } from 'vitest';
import { type CadencePerson, cadenceActions } from '../pipeline/cadence';
import { generateCandidates } from '../suggestions/rules';
import {
  type ColdPitchInput,
  coldPitchVerdict,
  isBriefReply,
  isColdPitch,
  keptOutOfSuggestions,
  nextColdPitchMark,
  notVolunteered,
  openingKey,
  type PitchMessage,
  studentColdPitchMark,
} from '../text/coldPitch';
import type { CoffeeChat, Person, Recommendation } from '../types';

const NOW = new Date('2026-12-01T12:00:00Z');
let t = Date.parse('2026-11-01T09:00:00Z');
const msg = (direction: 'in' | 'out', text: string, extra: Partial<PitchMessage> = {}): PitchMessage => {
  t += 86_400_000;
  return { direction, text, at: new Date(t).toISOString(), ...extra };
};
const theirs = (...texts: string[]) => texts.map((x) => msg('in', x));
const verdict = (messages: PitchMessage[], o: Omit<ColdPitchInput, 'messages'> = {}) =>
  coldPitchVerdict({ messages, ...o });

describe('flagged: people selling to the student', () => {
  it.each<[string, PitchMessage[], Omit<ColdPitchInput, 'messages'>?]>([
    [
      'a lead-gen agency on LinkedIn',
      theirs(
        'Hi Anish, thanks for connecting! I help B2B founders book 15-20 qualified meetings a month through done-for-you outbound. Open to a quick call this week?',
      ),
    ],
    [
      'a dev shop pitch',
      theirs(
        'Hello! We are a team of 40 engineers in Kyiv. We help startups ship faster with dedicated development team and MVP development. Would love to show you our case studies, do you have 15 minutes on Thursday?',
      ),
    ],
    [
      'an SEO pitch with a free audit',
      theirs(
        'Hey, I checked out your website and noticed a few things that could improve your Google ranking. I can send a free audit, no strings attached.',
      ),
    ],
    [
      'a "quick call?" sequence from an SDR, bumped into silence',
      theirs(
        'Hi Anish, quick question: do you have 15 minutes this week to chat about how your team handles hiring?',
        'Just bumping this to the top of your inbox. Worth a quick chat?',
        'Circling back one last time. Should I close your file?',
      ),
      { title: 'Sales Development Representative', headline: 'SDR at Hirely | Helping startups hire faster' },
    ],
    [
      'a coaching upsell',
      theirs(
        'Hi! I help students land offers at top consulting firms. My coaching program has 3 spots left for January, enrollment closes Friday. Want the details?',
      ),
    ],
    [
      'crypto',
      theirs(
        'Hello dear, I trade bitcoin and forex and my students earn returns every week. This opportunity is open to a few people only.',
      ),
    ],
    [
      'an MLM style income offer',
      theirs(
        'Hey! Loved your profile. We are expanding our team and looking for motivated students. Be your own boss with flexible hours and unlimited earning potential.',
      ),
    ],
    [
      'a LinkedIn sponsored message',
      [msg('in', 'Unlock your potential with our MBA program. Apply today.', { sponsored: true })],
    ],
    [
      'a growth offer, answered with a quick no, then pushed again',
      [
        msg(
          'in',
          'Hi Anish, we help SaaS teams scale your outbound pipeline with AI SDRs. Can I show you a 10 minute demo?',
        ),
        msg('out', 'Thanks, not interested.'),
        msg('in', 'Totally understand! Would you be open to a quick call next month instead?'),
      ],
    ],
    [
      'a template sent by several people, with a push for a call',
      theirs(
        'Hey there, I came across your profile and would love to connect and explore synergies between our companies. Do you have 20 minutes next week?',
      ),
      { sameOpeningElsewhere: 3 },
    ],
    ['a mailing tool', [msg('in', 'Our November product update is here.', { unsubscribe: true })]],
  ])('%s', (_what, messages, o) => {
    const v = verdict(messages, o);
    expect(v.pitch).toBe(true);
    expect(v.reasons.length).toBeGreaterThan(0);
    // the reasons are shown to the student: calm words
    expect(v.reasons.join(' ')).not.toMatch(/[!—]/);
  });

  it('says it was a pitch right after the connection was accepted', () => {
    const at = '2026-11-20T10:00:00Z';
    const v = coldPitchVerdict({
      messages: [
        {
          direction: 'in',
          at: '2026-11-20T10:05:00Z',
          text: 'Thanks for connecting! I help agencies like yours with their outbound.',
        },
      ],
      connectedAt: at,
    });
    expect(v.pitch).toBe(true);
    expect(v.reasons).toContain('Pitched right after connecting');
  });
});

describe('never flagged', () => {
  it('a recruiter at a target company the student wrote to first', () => {
    const v = verdict(
      [
        msg(
          'out',
          'Hi Priya, I am a junior at Berkeley applying to the Stripe APM role. Could I ask you two questions?',
        ),
        msg(
          'in',
          'Happy to help! We help companies of every size with payments, and our team is hiring. Book a demo of the product if you like, but more usefully: grab 15 minutes on my calendar.',
        ),
      ],
      { title: 'Technical Recruiter', headline: 'Recruiting at Stripe' },
    );
    expect(v.pitch).toBe(false);
  });

  it('an alum answering the student’s ask', () => {
    const v = verdict([
      msg('out', 'Hi Sam, fellow Bear here. Would you have 15 minutes to talk about your move into product?'),
      msg(
        'in',
        'Of course! Happy to share. How about a quick call Thursday at 3? Here is my calendly.com/sam link.',
      ),
    ]);
    expect(v.pitch).toBe(false);
  });

  it('a friend’s casual "quick call?"', () => {
    expect(verdict(theirs('yo quick call? need 10 min on the case comp deck'), { warm: true }).pitch).toBe(
      false,
    );
    // and without the mark: asking for a call is not selling
    expect(verdict(theirs('yo quick call? need 10 min on the case comp deck')).pitch).toBe(false);
  });

  it('someone with a real back-and-forth, even if they sell for a living', () => {
    const v = verdict(
      [
        msg('in', 'Hi Anish, we help startups book more qualified meetings. Open to a quick call?'),
        msg(
          'out',
          'Hey, I am a student so not a buyer, but I am curious how you got into sales. I want to work in go-to-market after school, could I ask you a couple of questions about it?',
        ),
        msg('in', 'Of course, happy to help a student out.'),
      ],
      { title: 'Account Executive' },
    );
    expect(v.pitch).toBe(false);
  });

  it('someone the student met, or marked as close', () => {
    const pitch = theirs('We help founders scale your business with our agency. Free strategy call?');
    expect(verdict(pitch, { met: true }).pitch).toBe(false);
    expect(verdict(pitch, { warm: true }).pitch).toBe(false);
  });

  it('a recruiter who writes first about a real role is not selling', () => {
    const v = verdict(
      theirs(
        'Hi Anish, I lead campus recruiting at Ramp. Your project on expense data caught my eye. We have a summer SWE internship open, would you be interested in chatting for 15 minutes?',
      ),
      { title: 'University Recruiter', headline: 'University Recruiting at Ramp' },
    );
    expect(v.pitch).toBe(false);
  });

  it('a sales title and a call ask alone are not enough', () => {
    expect(
      verdict(theirs('Hi! Would love to connect, open to a quick chat?'), { title: 'Account Executive' })
        .pitch,
    ).toBe(false);
  });
});

describe('prospecting questions from strangers (the "Who should I message today?" rows that got through)', () => {
  // the owner's examples, paraphrased: each a first message from someone the student never wrote to
  const PITCHES: [string, string, Omit<ColdPitchInput, 'messages'>?][] = [
    ['marketing channels', "What's feeling hardest right now: SEO, paid, or tying channels back to revenue?"],
    [
      'payroll',
      'Hi Anish, was wondering if payroll is mostly automated for your team, or does it still take a lot of time?',
    ],
    [
      'form routing',
      'When an entry comes in through the get-discovered form, how does it get routed to whoever responds?',
    ],
    [
      'data and outreach tools',
      'Before you commit or spend more on data, outreach tools etc, would you be against taking a look at what we built?',
    ],
    ['product discovery', 'How are you handling product discovery across markets today?'],
    [
      'hiring for a venture',
      "Curious, as you're building your new venture, are you planning to grow your team locally or remotely?",
    ],
    [
      'scaling companies',
      'What has helped you keep execution moving while building and scaling companies?',
      { title: 'Founder & CEO' },
    ],
  ];

  it.each(PITCHES)('flags %s', (_what, text, o) => {
    const v = verdict(theirs(text), o);
    expect(v.pitch).toBe(true);
    expect(v.reasons.join(' ')).not.toMatch(/[!—]/);
  });

  it('flags "Worth comparing notes on this?" after an earlier hook from the same person', () => {
    const v = verdict(
      theirs(
        'How are you handling product discovery across markets today?',
        'Worth comparing notes on this?',
      ),
    );
    expect(v.pitch).toBe(true);
    expect(v.reasons).toContain('Kept asking with no answer');
  });

  it('flags a founder sending stock questions into silence, even with no vendor word', () => {
    const v = verdict(theirs('Quick question for you.', 'Worth comparing notes on this?', 'Curious?'), {
      title: 'Co-founder',
      headline: 'Founder at Northwind',
    });
    expect(v.pitch).toBe(true);
  });

  it('still flags after a brief reply from the student', () => {
    const v = verdict([
      msg('in', 'Hi Anish, was wondering if payroll is mostly automated for your team?'),
      msg('out', 'Thanks!'),
      msg('in', 'Would you be against taking a quick look at a demo?'),
    ]);
    expect(v.pitch).toBe(true);
  });

  it('keeps the real ones', () => {
    for (const text of [
      "Hey Anish how's it going?",
      'Yo is it true you can skip school in Washington?',
      // a real question to the student, low priority but real
      'Are there any suitable job openings in your company, and how can I apply?',
    ]) {
      const v = verdict(theirs(text));
      expect(v.pitch, text).toBe(false);
      expect(notVolunteered({}, v), text).toBe(false);
    }
    // a student with a founder-ish title asking for a role is still not a pitch
    expect(
      verdict(theirs('Are there any suitable job openings in your company, and how can I apply?'), {
        title: 'Student, founder of a campus club',
      }).pitch,
    ).toBe(false);
  });

  it('one weak word is not enough', () => {
    for (const text of [
      'Curious how your semester is going?',
      'How does your team handle the case comp next week?',
      'Saw your post about the demo day, congrats. What did you build?',
    ])
      expect(verdict(theirs(text)).pitch, text).toBe(false);
  });

  it('never flags someone the student wrote to first, whatever they ask', () => {
    for (const [, text, o] of PITCHES) {
      const v = verdict([msg('out', 'Hi, could I ask you about your work?'), msg('in', text)], o);
      expect(v.pitch).toBe(false);
      expect(v.unsure).toBe(false);
    }
  });

  it('never flags someone with a real exchange, or met, or marked close', () => {
    const text = PITCHES[1]![1];
    expect(
      verdict([
        msg('in', text),
        msg(
          'out',
          'Ha, I am a student, but my club does run payroll for its tutors by hand. How do other clubs do it?',
        ),
        msg('in', 'Most use a spreadsheet, honestly.'),
      ]).pitch,
    ).toBe(false);
    expect(verdict(theirs(text), { met: true }).pitch).toBe(false);
    expect(verdict(theirs(text), { warm: true }).pitch).toBe(false);
  });
});

describe('a tax strategy pitch to business owners, bumped for months (the case that got through)', () => {
  const pitch = [
    msg(
      'in',
      'Hi Anish, great to connect. I work with business owners on tax planning and asset protection.',
    ),
    msg(
      'in',
      'Most business owners overpay the IRS because their CPA only files. Our clients keep $40k a year with a proper tax strategy. Worth a talk?',
    ),
    msg('in', 'Following up on my note. Happy to share how our tax strategy works for owners like you.'),
    msg('in', 'Reaching out once more about tax planning before the year ends. Let me know.'),
  ];

  it('is flagged, with the reasons in calm words', () => {
    const v = verdict(pitch, { title: 'COO', headline: 'COO at WellSprings Financial Services' });
    expect(v.pitch).toBe(true);
    expect(v.reasons).toEqual(expect.arrayContaining(['Sells financial services']));
  });

  it('stays flagged after a short reply that asks nothing back', () => {
    const v = verdict([
      ...pitch,
      msg('out', 'Hi John, hope you are doing well and that the end of the year is going great.'),
    ]);
    expect(v.pitch).toBe(true);
  });

  it('a real answer with a question back is still a conversation', () => {
    const v = verdict([
      ...pitch,
      msg(
        'out',
        'I am a student, so no business to plan for, but how did you get into running operations at a firm like yours?',
      ),
    ]);
    expect(v.pitch).toBe(false);
  });

  it('a tax associate writing once to an accounting student is not flagged, and only kept out of nudges', () => {
    const v = verdict(
      theirs(
        'Hi Anish, I am a tax associate at Deloitte working in tax planning. Saw you are in the accounting club, happy to chat about recruiting for 15 minutes.',
      ),
      { title: 'Tax Associate', headline: 'Tax at Deloitte' },
    );
    expect(v.pitch).toBe(false);
    expect(v.sells).toBe(true);
  });
});

describe('who Orbit never brings up on its own', () => {
  it('a flagged person, someone whose words sell, never someone the student cleared', () => {
    expect(notVolunteered({ coldPitch: studentColdPitchMark(true, NOW) })).toBe(true);
    expect(notVolunteered({}, { pitch: true, unsure: false })).toBe(true);
    expect(notVolunteered({}, { pitch: false, unsure: true, sells: true })).toBe(true);
    // a call asked for twice is not selling: a recruiter's InMail is still raised
    expect(notVolunteered({}, { pitch: false, unsure: true, sells: false })).toBe(false);
    expect(notVolunteered({}, { pitch: false, unsure: false })).toBe(false);
    expect(
      notVolunteered({ coldPitch: studentColdPitchMark(false, NOW) }, { pitch: true, unsure: false }),
    ).toBe(false);
    expect(notVolunteered(undefined, undefined)).toBe(false);
  });
});

describe('the pieces', () => {
  it('brief replies and brush-offs are not a conversation', () => {
    expect(isBriefReply('Thanks, not interested.')).toBe(true);
    expect(isBriefReply('Hi!')).toBe(true);
    expect(
      isBriefReply(
        'Thanks for reaching out. I am just a student, so I am not in a position to buy anything, but best of luck with the company and the launch.',
      ),
    ).toBe(true);
    expect(
      isBriefReply(
        'That sounds great. I am applying to product roles this fall and would love to hear how you think about the first ninety days in the job.',
      ),
    ).toBe(false);
  });

  it('the same template reads the same whoever sent it', () => {
    const a = openingKey(
      'Hi Anish, I came across your profile and would love to connect and explore synergies between our companies next week.',
    );
    const b = openingKey(
      'Hello Maya! I came across your profile and would love to connect and explore synergies between our companies next week.',
    );
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    expect(openingKey('Hi Anish, thanks!')).toBe('');
  });

  it("the student's word is final; Orbit's own mark follows the messages", () => {
    const pitch = { pitch: true, unsure: false, reasons: ['Talks about leads'] };
    const none = { pitch: false, unsure: false, reasons: [] };
    const orbit = nextColdPitchMark(undefined, pitch, NOW);
    expect(orbit).toMatchObject({ verdict: 'pitch', by: 'orbit', reasons: ['Talks about leads'] });
    expect(nextColdPitchMark(orbit, pitch, NOW)).toBeUndefined();
    expect(nextColdPitchMark(orbit, none, NOW)).toBeNull();
    expect(nextColdPitchMark(undefined, none, NOW)).toBeUndefined();
    const not = studentColdPitchMark(false, NOW);
    expect(nextColdPitchMark(not, pitch, NOW)).toBeUndefined();
    expect(nextColdPitchMark(studentColdPitchMark(true, NOW), none, NOW)).toBeUndefined();
  });

  it('kept out of suggestions', () => {
    const flagged = { coldPitch: studentColdPitchMark(true, NOW) };
    expect(isColdPitch(flagged)).toBe(true);
    expect(isColdPitch({ coldPitch: studentColdPitchMark(false, NOW) })).toBe(false);
    expect(keptOutOfSuggestions(flagged)).toBe(true);
    expect(keptOutOfSuggestions({ hiddenAt: NOW.toISOString() })).toBe(true);
    expect(keptOutOfSuggestions({})).toBe(false);
  });
});

describe('a flagged person is never followed up', () => {
  const settings = {
    userId: 'u',
    briefTimeLocal: '07:00',
    briefChannels: ['in_app' as const],
    quietDays: [],
    weeklyOutreachTarget: 4,
    dailySendCapGmail: 15,
    dailySendCapLinkedin: 10,
    perPersonCooldownHours: 72,
    maxBumps: 2,
    tonePreset: 'warm' as const,
    warmUpEnabled: true,
    warmUpDays: 4,
  };
  const person = (id: string, extra: Partial<Person> = {}): Person =>
    ({
      id,
      userId: 'u',
      displayName: `${id} Lee`,
      firstName: id,
      lastName: 'Lee',
      isHuman: true,
      relationshipType: 'unknown',
      strength: 0.3,
      currentOrganizationRaw: `${id} Corp`,
      tags: [],
      ...extra,
    }) as Person;
  const chat = (id: string, personId: string): CoffeeChat =>
    ({
      id,
      userId: 'u',
      personId,
      stage: 'outreach_sent',
      stageEnteredAt: '2026-10-01T14:00:00Z',
      source: 'detected',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      lastOutboundAt: '2026-10-01T14:00:00Z',
      firstOutreachAt: '2026-10-01T14:00:00Z',
      createdAt: '2026-10-01T14:00:00Z',
      updatedAt: '2026-10-01T14:00:00Z',
    }) as CoffeeChat;
  const now = new Date('2026-10-20T14:00:00Z');
  const rules = (people: Person[], chats: CoffeeChat[], recommendations: Recommendation[] = []) =>
    generateCandidates({
      userId: 'u',
      now,
      settings,
      people: new Map(people.map((p) => [p.id, p])),
      chats,
      lastInboundByChat: new Map(),
      events: [],
      actionItems: [],
      factsByPerson: new Map(),
      targetCompanies: [],
      recommendations,
      dismissCounts: new Map(),
      outreachSentThisWeek: 0,
      freeSlotsIso: [],
      recentlyContacted: new Set(),
      timezone: 'America/New_York',
    });
  const pitch = { coldPitch: { verdict: 'pitch' as const, by: 'orbit' as const, at: now.toISOString() } };

  it('no bump, no first message from Discover', () => {
    const rec = (personId: string): Recommendation => ({
      id: `r-${personId}`,
      userId: 'u',
      personId,
      score: 0.9,
      fitScore: 0.9,
      reachScore: 0.5,
      responsePrior: 0.5,
      reasons: [{ code: 'fit', text: 'Works in product' }],
      status: 'new',
      batchDate: now.toISOString(),
    });
    const before = rules([person('dana'), person('sam')], [chat('c1', 'dana')], [rec('sam')]);
    expect(before.some((c) => c.kind === 'follow_up_bump' && c.personId === 'dana')).toBe(true);
    expect(before.some((c) => c.kind === 'new_outreach' && c.personId === 'sam')).toBe(true);
    const flagged = rules([person('dana', pitch), person('sam', pitch)], [chat('c1', 'dana')], [rec('sam')]);
    expect(flagged.filter((c) => c.personId === 'dana' || c.personId === 'sam')).toEqual([]);
  });

  it('no cadence bump on the server; a send the student scheduled still goes', () => {
    const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
    const run = (flag: boolean) =>
      cadenceActions({
        chats: [{ ...chat('c1', 'dana'), lastOutboundAt: ago(12) }],
        drafts: [
          {
            id: 'd1',
            personId: 'dana',
            kind: 'reply',
            status: 'approved',
            sendAt: ago(0.01),
            createdAt: ago(1),
          },
        ],
        messages: [{ personId: 'dana', direction: 'out', at: ago(12), channel: 'email' }],
        people: new Map<string, CadencePerson>([
          ['dana', { person: { id: 'dana', firstName: 'Dana', ...(flag ? pitch : {}) }, score: 10 }],
        ]),
        goals: [],
        settings: { maxBumps: 2, timezone: 'America/New_York' },
        now,
      });
    expect(run(false).some((a) => a.kind === 'bump')).toBe(true);
    expect(run(true).some((a) => a.kind === 'bump')).toBe(false);
    expect(run(true).some((a) => a.kind === 'send_due' && a.draftId === 'd1')).toBe(true);
  });
});
