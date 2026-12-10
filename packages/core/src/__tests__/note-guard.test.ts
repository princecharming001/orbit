/**
 * The guard on the rule "a LinkedIn connection note Orbit writes is at most 200 characters": the template composer is
 * run across the people and goals the drafts review uses (every persona, every kind of recipient) and across a spread
 * of the longest names, companies, schools and lines it could be handed, and every note it produces is checked. A new
 * template, a new fallback or a longer sign-off that lets a note past 200 fails here.
 */
import { describe, expect, it } from 'vitest';
import { coachSample, coachSampleContext } from '../drafts/coach';
import { LINKEDIN_NOTE_TARGET } from '../drafts/note';
import { type DraftContext, generateDraft } from '../drafts/templates';
import { validateDraft } from '../drafts/validate';
import { defaultStyleCard } from '../style/card';
import type { MessageKind, PersonFact } from '../types';
import { buildContext, RECIPIENTS, SCENARIOS } from './sim-drafts/harness';
import { buildPersonas } from './sim-drafts/personas';

const NOW = new Date('2026-10-07T14:00:00Z');

/** What a note must be: 200 characters at most, a greeting, an ask, whole to the last word. */
function expectNote(note: string, label: string) {
  expect(note.length, `${label}: ${note.length} chars: ${note}`).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
  expect(note, label).toMatch(/^(Hi|Hey|Hello|Dear) /i);
  expect(note, label).toMatch(/\?/);
  expect(note, label).not.toMatch(/…|\.\.\.|[,;:(]$/);
  expect(note, label).not.toMatch(/\s(and|or|to|the|a|of|at|for|with|about)$/i);
}

describe('every connection note the templates write is at most 200 characters', () => {
  it('across every persona and recipient of the drafts review, in every scenario', () => {
    let notes = 0;
    for (const p of buildPersonas())
      for (const r of RECIPIENTS)
        for (const s of SCENARIOS) {
          const { ctx } = buildContext(p, r, s);
          // every scenario of the review, asked for on LinkedIn: the channel a note goes on
          const d = generateDraft({ ...ctx, channel: 'linkedin' });
          if (!d.bodyShort) continue;
          notes++;
          expectNote(d.bodyShort, `${p.name.first} to ${r} (${s})`);
        }
    // the review's LinkedIn first messages alone are a few hundred notes
    expect(notes).toBeGreaterThan(250);
  }, 60_000);

  const fact = (id: string, type: PersonFact['type'], text: string): PersonFact => ({
    id,
    userId: 'u',
    personId: 'p',
    type,
    text,
    sourceTable: 'notes',
    sourceId: 'n',
    confidence: 0.8,
    occurredAt: '2026-09-30T00:00:00Z',
    createdAt: '',
  });

  const USERS: Pick<DraftContext['user'], 'firstName' | 'fullName' | 'school' | 'majors' | 'degree'>[] = [
    { firstName: 'Al', fullName: 'Al Wu', school: 'Rice University', majors: ['Math'], degree: 'BS' },
    {
      firstName: 'Maximiliano-Alejandro',
      fullName: 'Maximiliano-Alejandro Fernandez de la Vega',
      school: 'Florida Agricultural and Mechanical University',
      majors: [
        'Electrical Engineering and Computer Sciences',
        'Industrial Engineering and Operations Research',
      ],
      degree: 'BS',
    },
    {
      firstName: 'Oluwaseun',
      fullName: 'Oluwaseun Adebayo-Williams',
      school: 'The University of North Carolina at Chapel Hill',
      majors: ['Business Administration'],
      degree: 'MBA',
    },
    {
      firstName: 'Siobhan',
      fullName: 'Siobhan Ni Chonghaile',
      school: 'California Polytechnic State University, San Luis Obispo',
      majors: [],
      degree: 'PhD',
    },
  ];
  const PEOPLE: Partial<DraftContext['person']>[] = [
    {
      firstName: 'Bo',
      fullName: 'Bo Li',
      title: 'PM',
      org: 'Figma',
      isAlumni: true,
      relationshipType: 'alumni',
    },
    {
      firstName: 'Bartholomew-Alexander',
      fullName: 'Bartholomew-Alexander Featherstonehaugh',
      title: 'Senior Vice President, Global Leveraged Finance and Capital Markets Origination',
      org: 'Morgan Stanley & Co. International plc',
      previousOrg: 'Credit Suisse First Boston Securities (Europe) Limited',
      previousTitle: 'Executive Director, Structured Credit',
      relationshipType: 'weak',
    },
    {
      firstName: 'Chimamanda',
      fullName: 'Chimamanda Okonkwo-Fitzgerald',
      title: 'Lead University Recruiter, Early Careers and Campus Programs',
      org: 'PricewaterhouseCoopers Advisory Services LLC',
      relationshipType: 'recruiter',
    },
    {
      firstName: 'Wolfeschlegelstein',
      fullName: 'Wolfeschlegelstein Hausenbergerdorff',
      title: 'Co-Founder and Chief Executive Officer',
      org: 'The International Business Machines Corporation Research Laboratory',
      headline:
        'Co-Founder and CEO at a company building reinforcement learning infrastructure for robotics teams across three continents',
      relationshipType: 'founder',
    },
    {
      firstName: 'Xochitl',
      fullName: 'Xochitl Hernandez',
      title: 'Associate Professor of Computational and Systems Biology',
      org: 'Massachusetts Institute of Technology',
      relationshipType: 'professor',
      isAlumni: true,
    },
    { firstName: 'Sam', fullName: 'Sam Roe', relationshipType: 'weak' },
  ];
  const LONG_LINE =
    'we were both on the panel about how first-generation students find their way into quantitative research roles at the Society of Hispanic Professional Engineers national convention in Salt Lake City';
  const SITUATIONS: Partial<DraftContext>[] = [
    {},
    { connection: { kind: 'user_supplied', text: LONG_LINE } },
    {
      connection: {
        kind: 'referral',
        text: 'Anastasia Konstantinopoulos-Vandersloot suggested I write to you',
        referrerName: 'Anastasia Konstantinopoulos-Vandersloot',
        referrerTie: 'my teaching assistant for the graduate seminar on market microstructure',
      },
    },
    {
      connection: {
        kind: 'event',
        text: 'the Grace Hopper Celebration of Women in Computing career fair',
        eventName: 'Grace Hopper Celebration of Women in Computing Early Career Networking Reception',
      },
    },
    {
      facts: [
        fact(
          'f1',
          'hook',
          'Posted a long essay arguing that junior engineers should own one production metric from their very first week, and that most onboarding programs get this exactly backwards',
        ),
        fact(
          'f2',
          'background',
          'Moved from Credit Suisse First Boston Securities to Morgan Stanley Investment Management to lead a new team',
        ),
      ],
    },
    {
      chat: {
        warmUpNote:
          'junior engineers should own a production metric from their first week and be on call for it within a month',
        warmUpDone: 3,
        commentedOnPost: true,
      },
    },
    {
      researchOpener:
        'Your talk at the International Conference on Machine Learning on scaling reinforcement learning to warehouse robots changed how I think about simulation',
    },
    {
      targetCompany: {
        name: 'PricewaterhouseCoopers Advisory Services LLC',
        roleLabel: 'Technology Consulting Summer Associate Intern (Cloud and Digital Transformation)',
        applied: true,
        office: 'San Francisco Bay Area',
      },
    },
    {
      history: { lastAt: '2026-06-01T00:00:00Z', lastInbound: true, repliedEver: true, channel: 'linkedin' },
    },
    { sameOrgContacts: [{ name: 'Persephone Athanasopoulos-Montgomery', title: 'Engineering Manager' }] },
  ];
  const ctxOf = (
    user: (typeof USERS)[number],
    person: Partial<DraftContext['person']>,
    over: Partial<DraftContext>,
    seed: string,
    fn: string,
  ): DraftContext => ({
    user: {
      ...user,
      gradYear: 2028,
      cycleLabel: 'Summer 2027 internship',
      targetFunctions: [fn],
      timezone: 'America/New_York',
      pastOrgs: ['Bain & Company', 'Morgan Stanley & Co. International plc'],
      credibility:
        'built a campus marketplace used by 2,400 students across three universities in its first semester',
    },
    styleCard: defaultStyleCard('warm', user.firstName),
    person: {
      firstName: 'Priya',
      fullName: 'Priya Patel',
      relationshipType: 'weak',
      strength: 0.1,
      linkedinConnected: false,
      ...person,
    },
    facts: [],
    kind: 'outreach',
    channel: 'linkedin',
    now: NOW,
    seed,
    ...over,
  });

  it('with the longest names, companies, schools and lines it could be handed', () => {
    let notes = 0;
    let longest = 0;
    for (const user of USERS)
      for (const person of PEOPLE)
        for (const [i, situation] of SITUATIONS.entries())
          for (const fn of ['swe', 'ib', 'consulting'])
            for (const seed of ['a', 'b', 'c']) {
              const ctx = ctxOf(user, person, situation, `${seed}-${i}`, fn);
              const d = generateDraft(ctx);
              expect(d.bodyShort, `${user.firstName} to ${person.firstName} #${i}`).toBeTruthy();
              const note = d.bodyShort!;
              notes++;
              longest = Math.max(longest, note.length);
              expectNote(note, `${user.firstName} to ${person.firstName} #${i} ${fn}`);
              expect(
                note.startsWith(`Hi ${ctx.person.firstName},`) ||
                  note.startsWith(`Hey ${ctx.person.firstName},`),
              ).toBe(true);
              // the validator holds Orbit's own note to the same 200
              const issues = validateDraft(d, {
                kind: 'outreach',
                facts: ctx.facts,
                allowedUrls: [],
                recipientFirstName: ctx.person.firstName,
                recipientFullName: ctx.person.fullName,
                channel: 'linkedin',
              });
              expect(issues.some((x) => x.code === 'linkedin_note_too_long')).toBe(false);
            }
    expect(notes).toBe(USERS.length * PEOPLE.length * SITUATIONS.length * 3 * 3);
    // the spread does reach the limit: the fallbacks are what is being tested
    expect(longest).toBeGreaterThan(170);
  }, 60_000);

  it('a note over 200 is an issue for the validator, whoever wrote it', () => {
    const ctx = ctxOf(USERS[0]!, PEOPLE[0]!, {}, 'a', 'swe');
    const d = generateDraft(ctx);
    const opts = {
      kind: 'outreach' as MessageKind,
      facts: [],
      allowedUrls: [],
      recipientFirstName: ctx.person.firstName,
      recipientFullName: ctx.person.fullName,
      channel: 'linkedin' as const,
    };
    // padded just past 200, so it is over the note target and still under LinkedIn's own 300
    let long = d.bodyShort ?? '';
    while (long.length <= 200) long += ' It would mean a lot to hear how you see it.';
    expect(long.length).toBeGreaterThan(200);
    expect(long.length).toBeLessThanOrEqual(300);
    expect(
      validateDraft({ ...d, bodyShort: long }, opts).find((x) => x.code === 'linkedin_note_too_long'),
    ).toMatchObject({ blocking: true });
  });

  it("the coach's example of a LinkedIn note is one Orbit would write: at most 200", () => {
    for (const user of USERS) {
      const input = {
        user: ctxOf(user, {}, {}, 'a', 'swe').user,
        styleCard: defaultStyleCard('warm', user.firstName),
        now: NOW,
      };
      const sample = coachSample('linkedin_note', input);
      expect(sample.chars).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
      expect(coachSampleContext('linkedin_note', input).channel).toBe('linkedin');
    }
  });
});
