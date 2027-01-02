/**
 * How the people of an ask are said. Each ask goes through lint, as the chat's search does, and then through every
 * phrase that words a role: natural nouns with the right article and plural, every job of a list, or "fits that".
 */
import { lintSpec, type QuerySpec, type RoleSpec } from '@orbit/core/search';
import { describe, expect, it } from 'vitest';
import { askedFor, nameReadLine } from '../../chat/tools/search';
import { aboutOf, exactlyOf, nobodyKnown, partsOf, peopleOf, wantedOf, widenedLine } from './ladder';
import { nounsOf, withArticle } from './nouns';

/** What was asked for, then one person and several as a sentence says them; undefined when no words do. */
const ASKS: [string, string | undefined, string | undefined][] = [
  ['class of 2027', 'is in the class of 2027', 'are in the class of 2027'],
  ['seniors', 'is a senior', 'are seniors'],
  ['MBAs', 'is an MBA student or graduate', 'are MBA students or graduates'],
  ['PhDs', 'is a PhD', 'are PhDs'],
  ['MDs', 'is an MD', 'are MDs'],
  ['cs majors', 'is a CS major', 'are CS majors'],
  ['chiefs of staff', 'is a chief of staff', 'are chiefs of staff'],
  ['heads of people', 'is a head of people', 'are heads of people'],
  ['members of technical staff', 'is a member of technical staff', 'are members of technical staff'],
  [
    'VPs of engineering, design managers',
    'is a VP of engineering or a design manager',
    'are VPs of engineering or design managers',
  ],
  ['support staff', undefined, undefined],
  ['tech', undefined, undefined],
  ['techs', undefined, undefined],
  ['heads of', undefined, undefined],
  ['2027s', undefined, undefined],
  ['women', undefined, undefined],
  ['leads', undefined, undefined],
  ['SDRs', 'is an SDR', 'are SDRs'],
  ['HR leads', 'is an HR lead', 'are HR leads'],
  ['ux researchers', 'is a UX researcher', 'are UX researchers'],
  ['user researchers', 'is a user researcher', 'are user researchers'],
  ['angel investors', 'is an angel investor', 'are angel investors'],
  ['account executives', 'is an account executive', 'are account executives'],
  ['CTOs', 'is a CTO', 'are CTOs'],
  ['ML engineers', 'is an ML engineer', 'are ML engineers'],
  ['quants', 'is a quant', 'are quants'],
  ['secretaries', 'is a secretary', 'are secretaries'],
  ['social workers', 'is a social worker', 'are social workers'],
  ['nurses', 'is a nurse', 'are nurses'],
  ['interns', 'is an intern', 'are interns'],
  ['VPs', 'is a VP', 'are VPs'],
  ['senior people', 'works in a senior role', 'work in senior roles'],
  ['finance people', 'works in finance', 'work in finance'],
  ['recruiters', 'is a recruiter', 'are recruiters'],
  ['banking managers', 'is a banking manager', 'are banking managers'],
  ['directors, VPs', 'is a director or a VP', 'are directors or VPs'],
  ['data scientists, lawyers', 'is a data scientist or a lawyer', 'are data scientists or lawyers'],
  ['founders, engineers', 'is a founder or an engineer', 'are founders or engineers'],
  [
    'founders, engineers, designers',
    'is a founder, an engineer or a designer',
    'are founders, engineers or designers',
  ],
  ['engineers, marketing', 'is an engineer or in marketing', 'are engineers or in marketing'],
  ['engineers, PMs, designers, lawyers', undefined, undefined],
  ['lawyers, tech', undefined, undefined],
];

// ("a chief of staff" is right; "a head of" with nothing after it is not)
const UNNATURAL =
  /\b(?:a|an) (?:people|class of|tech|(?:head|[a-z]+) of(?= you| in [A-Z]|[.,;]|$))\b|staffs\b|\bofs\b|\d{4}s\b/;
/** "a" before a vowel sound, "an" before any other. */
const WRONG_ARTICLE =
  /\ba (?:[aeio]|u(?!x|ser|ni)|MBA|MD\b|SDR|HR|ML)|\ban (?:[bcdfgjklmnpqrstvwyz]|PhD|UX|VP|CTO|user)/;

describe.each(ASKS)('%s', (said, is, are) => {
  const jobs = said.split(', ');
  const given = { ask: said, positions: [{ role: { families: jobs } }] } as unknown as QuerySpec;
  const spec = lintSpec(given).spec;
  const there: QuerySpec = { ...spec, places: [{ names: ['Denver'] }] };

  it('is said as it should be, in every phrase', () => {
    const role = spec.positions![0]!.role!;
    expect([nounsOf(role)?.is, nounsOf(role)?.are]).toEqual([is, are]);
    const part = partsOf(spec)[0]!;
    expect([part.one, part.many, !!part.unsaid]).toEqual([is ?? 'does that job', are ?? 'do that job', !is]);
    const lines = [
      ...partsOf(there).flatMap((p) => [`Nobody you know ${p.one}.`, `2 ${p.many}.`]),
      ...[spec, there].flatMap((s) => [
        aboutOf(s),
        exactlyOf(s),
        nobodyKnown(s),
        // the student's own words, whole, are theirs to write
        wantedOf(s).replace(`"${said}"`, 'that'),
        peopleOf(s).replace(`"${said}"`, 'that'),
        `1 ${askedFor(s).single}${askedFor(s).where}`,
        `2 ${askedFor(s).noun}${askedFor(s).where}`,
        nameReadLine({ ...s, criteria: [{ text: 'Is a woman' }] }, 1),
        nameReadLine({ ...s, criteria: [{ text: 'Is a woman' }] }, 3),
      ]),
      widenedLine(there, 'Nobody you know fits all of that.', 3, 1),
    ].filter((l): l is string => !!l);
    for (const l of lines) {
      expect(l).not.toMatch(UNNATURAL);
      expect(l).not.toMatch(WRONG_ARTICLE);
      expect(l).not.toMatch(/undefined|[—–!]/);
    }
    // nothing that names the people names only some of them
    if (!is) expect(wantedOf(spec)).toBe(`people who fit "${said}"`);
    else expect(widenedLine(there, 'x', 3, 0)).toContain(`Nobody you know ${is} in Denver.`);
  });
});

describe('a role that is no clean name of a job', () => {
  const RAW = [
    'founders who are engineer',
    'founder who is an engineer',
    'engineer that build robots',
    'person which hires',
    'people doing sales',
    'someone working on robots',
    'used to be a banker',
    'engineer working at startups',
    'sales and marketing',
    'sales & marketing manager',
    'engineer/designer',
    'engineer, designer',
    'lawyer or doctor',
    'engineer; manager',
    'engineer (backend)',
    'level 3 engineer',
    'L5 engineer',
    'top 10 investor',
    '2027s',
    'really good senior software engineer',
    'vice president of customer success operations manager',
    'designer + engineer',
    'investor | advisor',
    'founder - engineer',
    'engineer with a design background',
    'my manager',
    'not a manager',
    'engineer who knows who hires',
    'engineers are',
    'the best recruiter?',
    'people I know who do banking',
    'bankers they know',
    'engineers I know',
    'anyone who can help me',
    'recruiters for me',
    'investors we met',
    'engineers you know',
    'my investors',
    'our recruiters',
    'no engineers',
    'not any engineers',
    'any engineers I know',
    'all of my recruiters',
    'any',
    'some of the',
    'the best',
    'every one of those',
  ];
  it.each(RAW)('%s', (raw) => {
    expect(nounsOf({ titles: [raw] })).toBeUndefined();
    const asked = { ask: 'the words they typed', positions: [{ role: { titles: [raw] } }] } as QuerySpec;
    const entry = lintSpec({
      ask: 'x',
      positions: [{ role: { families: [raw] } }],
    } as unknown as QuerySpec).spec;
    for (const s of [
      asked,
      { ...asked, positions: [{ role: { titles: [raw, 'lawyer'] } }] },
      { ...asked, positions: [{ role: { titles: [raw], seniority: ['senior'] } }] } as QuerySpec,
      entry,
    ]) {
      const there: QuerySpec = { ...s, places: [{ names: ['Denver'] }] };
      const said = [s, there]
        .flatMap((x) => [
          ...partsOf(x).flatMap((p) => [p.one, p.many]),
          aboutOf(x),
          exactlyOf(x),
          nobodyKnown(x),
          wantedOf(x),
          peopleOf(x),
          askedFor(x).single,
          askedFor(x).noun,
          widenedLine(there, 'Nobody you know fits all of that.', 3, 1),
        ])
        .filter(Boolean)
        .join('\n')
        .toLowerCase();
      for (const bad of [`a ${raw}`, `an ${raw}`, `${raw}s`]) expect(said).not.toContain(bad.toLowerCase());
      expect(said).not.toMatch(/\ban? founders\b|\bwho are|engineer\.|\band \w+ers\b/);
    }
    expect(partsOf(asked)[0]).toMatchObject({ one: 'does that job', unsaid: true });
  });
});

describe('how many, said before the job, is no part of it', () => {
  const WORDS = [
    ...[
      'any',
      'some',
      'all',
      'every',
      'each',
      'few',
      'many',
      'more',
      'most',
      'other',
      'the',
      'these',
      'those',
    ],
    ...['a few', 'all the', 'any other', 'some of the', 'most of these'],
  ];
  it.each(WORDS)('%s engineers', (w) => {
    for (const title of [`${w} engineers`, `${w} engineer`, `${w.toUpperCase()} engineers`]) {
      const spec = { ask: 'x', positions: [{ role: { titles: [title] } }] } as QuerySpec;
      expect(nounsOf(spec.positions![0]!.role!)).toEqual({
        is: 'is an engineer',
        are: 'are engineers',
        person: 'engineer',
        people: 'engineers',
      });
      expect(nobodyKnown(spec)).toMatch(/^The student knows no engineers, /);
      expect(partsOf(spec)[0]!.one).toBe('is an engineer');
      expect(wantedOf(spec)).toBe('engineers');
    }
  });
  it('a longer job keeps all of its own words', () => {
    expect(nounsOf({ titles: ['all the chiefs of staff'] })?.are).toBe('are chiefs of staff');
    expect(nounsOf({ titles: ['any engineers'], seniority: ['senior'] })?.is).toBe('is a senior engineer');
    expect(nounsOf({ titles: ['any data scientists'] })?.is).toBe('is a data scientist');
  });
});

it('"a" and "an" go by the sound', () => {
  const words = [
    'MBA',
    'PhD',
    'SWE',
    'VP',
    'RN',
    'FP&A analyst',
    'hourly worker',
    'university recruiter',
    'urban planner',
    'operator',
    'European lead',
    'union organizer',
  ];
  expect(words.map((w) => withArticle(w).split(' ')[0])).toEqual([
    'an',
    'a',
    'a',
    'a',
    'an',
    'an',
    'an',
    'a',
    'an',
    'an',
    'a',
    'a',
  ]);
});

it('founders who are also something else are not "a founder"', () => {
  const both: RoleSpec = { founder: true, families: ['engineering'] };
  expect(nounsOf(both)).toBeUndefined();
});

it('what a draft is called takes its article by sound too', () => {
  expect(
    ['email message', 'intro ask', 'intro for a friend', 'LinkedIn message', 'first message'].map(
      withArticle,
    ),
  ).toEqual([
    'an email message',
    'an intro ask',
    'an intro for a friend',
    'a LinkedIn message',
    'a first message',
  ]);
});
