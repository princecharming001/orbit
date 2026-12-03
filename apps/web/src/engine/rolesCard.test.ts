/**
 * What a role's card and its open pane say, in words: the one time signal (a deadline beats the posted date), the
 * place and pay, the way in, the must-haves met or missing, the dealbreakers (only for the students they apply to),
 * and when the student applied with their note.
 */
import {
  capsFor,
  type FitAnswers,
  fitOf,
  type Job,
  type JobRequirement,
  type RoleMatch,
  type RoleProfile,
} from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { factsOf, placeWords, wayInWords } from '../components/roles/RoleCards';
import { db, wipeDatabase } from '../db/schema';
import {
  appliedOf,
  appliedWords,
  dayWords,
  dealbreakersOf,
  mustHaves,
  type RoleIntro,
  type RolePath,
  saveAppliedNote,
  timeSignal,
} from './roles';
import { SAMPLE_JOBS, workOf } from './rolesSample';

const NOW = new Date('2026-11-24T12:00:00Z');

const job = (extra: Partial<Job> = {}): Job => ({
  id: 'j1',
  source: 'greenhouse',
  externalId: 'j1',
  companyKey: 'stripe',
  companyName: 'Stripe',
  title: 'Software Engineer Intern',
  places: ['San Francisco, CA'],
  countries: ['US'],
  degrees: [],
  url: 'https://boards.greenhouse.io/stripe/jobs/1',
  postedAt: '2026-11-21T08:00:00.000Z',
  firstSeenAt: '2026-11-21T08:00:00.000Z',
  ...extra,
});

describe('the one time signal on a role', () => {
  it('is when it was posted, in words', () => {
    expect(timeSignal(job(), NOW)).toEqual({ text: 'Posted 3 days ago', kind: 'posted' });
    expect(timeSignal(job({ postedAt: '2026-11-24T08:00:00.000Z' }), NOW)?.text).toBe('Posted today');
    expect(timeSignal(job({ postedAt: '2026-11-23T08:00:00.000Z' }), NOW)?.text).toBe('Posted yesterday');
  });

  it('a deadline beats the posted date, and is marked when it is within a week', () => {
    expect(timeSignal(job({ deadline: '2026-12-05' }), NOW)).toEqual({
      text: 'Closes Dec 5',
      kind: 'closes',
      soon: false,
    });
    expect(timeSignal(job({ deadline: '2026-11-28' }), NOW)).toEqual({
      text: 'Closes Nov 28',
      kind: 'closes',
      soon: true,
    });
    expect(timeSignal(job({ deadline: '2026-11-24' }), NOW)?.text).toBe('Closes today');
    // next year says so
    expect(timeSignal(job({ deadline: '2027-01-15' }), NOW)?.text).toBe('Closes Jan 15, 2027');
  });

  it('a deadline that has passed is not a signal: the posted date shows again', () => {
    expect(timeSignal(job({ deadline: '2026-11-20' }), NOW)).toEqual({
      text: 'Posted 3 days ago',
      kind: 'posted',
    });
  });

  it('says nothing when the role has neither', () => {
    expect(timeSignal(job({ postedAt: undefined, firstSeenAt: '' }), NOW)).toBeUndefined();
    expect(dayWords(undefined, NOW)).toBe('');
  });
});

describe('place and pay, the two facts beside the company', () => {
  const m = (j: Job): RoleMatch => ({ id: 'm', job: j, state: 'read', rank: 0, status: 'new' });
  it('the place in few words, and pay only when the posting gives it', () => {
    expect(factsOf(m(job()))).toEqual(['San Francisco']);
    expect(factsOf(m(job({ pay: { min: 52, max: 58, per: 'hour' } })))).toEqual([
      'San Francisco',
      '$52 to $58/hr',
    ]);
    expect(placeWords(job({ places: ['New York, NY', 'Boston, MA', 'Austin, TX'] }))).toBe('New York +2');
    expect(placeWords(job({ remote: 'hybrid' }))).toBe('San Francisco, hybrid');
    expect(placeWords(job({ remote: 'remote', places: [] }))).toBe('Remote');
  });

  it('leaves out the level, the kind of job, the team and sponsorship', () => {
    const facts = factsOf(
      m(
        job({
          level: 'intern',
          employment: 'internship',
          team: 'Payments',
          term: 'Summer 2027',
          sponsorship: 'none',
        }),
      ),
    ).join(' ');
    expect(facts).toBe('San Francisco');
  });
});

describe('the way in, in one line', () => {
  const none: RolePath = { known: [], alumni: [], level: 0 };
  const intro: RoleIntro = {
    via: { id: 'p3', name: 'Sam Lee' },
    to: { id: 'p4', name: 'Priya Shah' },
    score: 0.6,
  };
  it('who they know, alumni, or who could introduce them', () => {
    expect(
      wayInWords({ known: [{ id: 'p1', name: 'Priya Shah', level: 3 }], alumni: [], level: 3 }, [], 'Stripe')
        ?.words,
    ).toBe('Priya at Stripe can refer you');
    expect(
      wayInWords({
        known: [
          { id: 'p1', name: 'Priya Shah', level: 3 },
          { id: 'p2', name: 'Dana Whitfield', level: 1 },
          { id: 'p5', name: 'Omar Haddad', level: 1 },
        ],
        alumni: [],
        level: 3,
      })?.words,
    ).toBe('Priya can refer you');
    expect(
      wayInWords({
        known: [
          { id: 'p1', name: 'Priya Shah', level: 3 },
          { id: 'p2', name: 'Dana Whitfield', level: 2 },
          { id: 'p5', name: 'Omar Haddad', level: 1 },
        ],
        alumni: [],
        level: 3,
      })?.words,
    ).toBe('Priya and 1 more can refer you');
    // a faint tie is not someone who can refer: the line leaves Omar out, and the faces are the ones who can
    const mixed = wayInWords({
      known: [
        { id: 'p1', name: 'Priya Shah', level: 3 },
        { id: 'p5', name: 'Omar Haddad', level: 1 },
        { id: 'p2', name: 'Dana Whitfield', level: 1 },
      ],
      alumni: [],
      level: 3,
    });
    expect(mixed?.words).toBe('Priya can refer you');
    expect(mixed?.faces.map((f) => f.id)).toEqual(['p1']);
    expect(
      wayInWords(
        { known: [{ id: 'p2', name: 'Dana Whitfield', level: 1 }], alumni: [], level: 1 },
        [],
        'Stripe',
      )?.words,
    ).toBe('You know Dana there, a little');
    expect(
      wayInWords({
        known: [
          { id: 'p2', name: 'Dana Whitfield', level: 1 },
          { id: 'p5', name: 'Omar Haddad', level: 1 },
          { id: 'p6', name: 'Lee Park', level: 0 },
        ],
        alumni: [],
        level: 1,
      })?.words,
    ).toBe('Dana and 2 more work there');
    expect(
      wayInWords({
        known: [],
        alumni: [
          { id: 'a1', name: 'Ava Patel' },
          { id: 'a2', name: 'Noah Kim' },
        ],
        level: 1,
      })?.words,
    ).toBe('2 alumni there');
    expect(wayInWords({ known: [], alumni: [{ id: 'a1', name: 'Ava Patel' }], level: 1 })?.words).toBe(
      '1 alum there',
    );
    expect(wayInWords(none, [intro])?.words).toBe('Sam can introduce you');
  });

  it('is nothing at all when there is no way in', () => {
    expect(wayInWords(none)).toBeUndefined();
    expect(wayInWords(none, [])).toBeUndefined();
  });
});

const answers = (extra: Partial<FitAnswers> = {}): FitAnswers => ({
  skills: [
    { name: 'Kubernetes', need: 'must', answer: 'none', posting: 'Kubernetes' },
    { name: 'Go', need: 'must', answer: 'work', you: 'Built services in Go', posting: 'Go' },
    { name: 'SQL', need: 'must', answer: 'listed', posting: 'SQL' },
    { name: 'Rust', need: 'nice', answer: 'none', posting: 'Rust is a plus' },
  ],
  experience: { answer: 'related' },
  education: { answer: 'fits' },
  level: { answer: 'at' },
  caps: [],
  reason: 'Go from your internship',
  gaps: [],
  ...extra,
});

describe('why this score: the must-haves, met or missing', () => {
  it('lists only must-haves, the met ones first, and says when one is only listed', () => {
    const m: RoleMatch = { id: 'm', job: job(), state: 'read', rank: 0, status: 'new', answers: answers() };
    expect(mustHaves(m)).toEqual([
      { name: 'Go', met: true, listedOnly: false },
      { name: 'SQL', met: true, listedOnly: true },
      { name: 'Kubernetes', met: false, listedOnly: false },
    ]);
    // a nice-to-have is never in the list
    expect(mustHaves(m).some((s) => s.name === 'Rust')).toBe(false);
  });

  it('is empty for a role not read closely', () => {
    expect(mustHaves({ id: 'm', job: job(), state: 'to_read', rank: 0, status: 'new' })).toEqual([]);
  });
});

describe('dealbreakers show only to the students they apply to', () => {
  const base: RoleProfile = {
    level: 'student',
    graduation: '2028-05',
    degree: 'bachelor',
    courses: [],
    experience: [],
    projects: [],
    skills: [],
    kinds: [],
    wants: { levels: [], places: [], notPlaces: [], remote: false },
    eligibility: {},
    sources: ['resume'],
    fullTimeMonths: 0,
  };
  const reqs: JobRequirement[] = [
    {
      kind: 'eligibility',
      need: 'must',
      name: 'No visa sponsorship',
      quote: 'We are unable to sponsor visas for this role',
      eligibility: 'no_sponsorship',
    },
    { kind: 'education', need: 'must', name: 'PhD', quote: 'PhD in a quantitative field', degree: 'phd' },
    {
      kind: 'eligibility',
      need: 'must',
      name: 'Graduating 2027',
      quote: 'Graduating between December 2026 and June 2027',
      eligibility: 'graduation_window',
      gradFrom: '2026-12',
      gradTo: '2027-06',
    },
  ];
  const onSite = job({ places: ['Austin, TX'], remote: 'on_site' });
  const match = (p: RoleProfile, j = onSite): RoleMatch => {
    const a = answers({ caps: capsFor(reqs, p, j) });
    return { id: 'm', job: j, state: 'read', rank: 0, status: 'new', answers: a, fit: fitOf(a) };
  };
  const kinds = (p: RoleProfile, j?: Job) => dealbreakersOf(match(p, j)).map((c) => c.kind);

  it('no sponsorship: only for a student who said they need it', () => {
    expect(kinds({ ...base, eligibility: { needsSponsorship: true } })).toContain('sponsorship');
    expect(kinds({ ...base, eligibility: { needsSponsorship: false } })).not.toContain('sponsorship');
    // never asked: unknown is not a dealbreaker
    expect(kinds(base)).not.toContain('sponsorship');
    expect(
      dealbreakersOf(match({ ...base, eligibility: { needsSponsorship: true } })).find(
        (c) => c.kind === 'sponsorship',
      )?.label,
    ).toBe('Does not sponsor visas');
  });

  it('a degree they do not have, and a graduation year outside the window', () => {
    expect(kinds(base)).toEqual(expect.arrayContaining(['degree', 'graduation']));
    expect(kinds({ ...base, degree: 'phd' })).not.toContain('degree');
    expect(kinds({ ...base, graduation: '2027-05' })).not.toContain('graduation');
  });

  it('on site in a place they ruled out: only when they ruled it out, and never for a remote role', () => {
    const away = { ...base, wants: { ...base.wants, notPlaces: ['Austin'] } };
    expect(kinds(away)).toContain('place');
    expect(dealbreakersOf(match(away)).find((c) => c.kind === 'place')?.label).toBe('On site in Austin, TX');
    expect(kinds(base)).not.toContain('place');
    expect(kinds(away, job({ places: ['Austin, TX'], remote: 'remote' }))).not.toContain('place');
  });

  it('a posting that says little holds the score down but is not a dealbreaker; a role with none has none', () => {
    const thin = answers({ skills: [], caps: [{ kind: 'thin', label: 'The posting says little' }] });
    const m: RoleMatch = {
      id: 'm',
      job: job(),
      state: 'read',
      rank: 0,
      status: 'new',
      answers: thin,
      fit: fitOf(thin),
    };
    expect(m.fit!.caps.map((c) => c.kind)).toContain('thin');
    expect(dealbreakersOf(m)).toEqual([]);
    expect(dealbreakersOf({ id: 'm', job: job(), state: 'to_read', rank: 0, status: 'new' })).toEqual([]);
  });
});

describe('what the job is day to day, in the sample roles', () => {
  it('two or three plain lines for a posting that describes the work, none for one that says little', () => {
    const stripe = SAMPLE_JOBS.find((s) => s.id === 'j_stripe_swe_intern')!;
    expect(workOf(stripe)).toHaveLength(3);
    for (const s of SAMPLE_JOBS) {
      const lines = workOf(s);
      expect(lines.length).toBeLessThanOrEqual(3);
      for (const l of lines) {
        expect(l.length).toBeLessThanOrEqual(90);
        expect(l).not.toMatch(/[—–!]/);
      }
      if (s.caps?.some((c) => c.kind === 'thin')) expect(lines).toEqual([]);
    }
  });
});

describe('after applying: when, and a note, kept in this browser', () => {
  beforeEach(async () => {
    await wipeDatabase();
  });

  it('says the day when this browser saw it, and only "Applied" when it did not', () => {
    expect(appliedWords('applied', { at: '2026-11-21T15:00:00.000Z' }, NOW)).toBe('Applied Nov 21');
    expect(appliedWords('applied', undefined, NOW)).toBe('Applied');
    expect(appliedWords('interviewing', { at: '2026-11-21T15:00:00.000Z' }, NOW)).toBe('Interviewing');
  });

  it('keeps a one-line note beside the day, and an emptied note is no note', async () => {
    await db.kv.put({ key: 'roles:applied:u1:m1', value: { at: '2026-11-21T15:00:00.000Z' } });
    await saveAppliedNote('u1', 'm1', '  Maya passed my resume on  ');
    expect(await appliedOf('u1', 'm1')).toEqual({
      at: '2026-11-21T15:00:00.000Z',
      note: 'Maya passed my resume on',
    });
    await saveAppliedNote('u1', 'm1', ' ');
    expect((await appliedOf('u1', 'm1'))?.note).toBeUndefined();
    expect((await appliedOf('u1', 'm1'))?.at).toBe('2026-11-21T15:00:00.000Z');
    // another role has its own
    expect(await appliedOf('u1', 'm2')).toBeUndefined();
  });
});
