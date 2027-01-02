/**
 * Made-up small student networks, the same every time for a seed. Nobody here is real: names are drawn from a list of
 * ordinary first and last names, startups are invented, and only a handful of famous employers are real company names.
 *
 * The shape follows small student networks as they are: about a fifth are email or calendar contacts with a name and
 * nothing else, about half of the rest are students, and the remainder work, mostly as software engineers. Titles and
 * companies are read from the headline by the same function the import uses (`roleFromHeadline`), so a headline such
 * as "Incoming SWE Intern @ Google" leaves the person with no current job, as it does for a real import.
 */
import {
  type Affiliation,
  type FriendCloseness,
  type FriendShare,
  type Person,
  type PersonSource,
  roleFromHeadline,
} from '@orbit/core';
import type { CompanyFact } from '@orbit/core/search';
import { orgKey } from '@orbit/core/search';

/** One network, ready to put in the database; `userId` is filled in when it is seeded. */
export interface Network {
  people: Person[];
  affiliations: Affiliation[];
  /** the student's own school, as setup would have it */
  school?: string;
}

/** Deterministic PRNG, the one the demo seed uses (packages/core/src/demo/seed.ts). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Weighted<T> = readonly (readonly [T, number])[];

const words = (s: string) => s.split('|');

function tools(rnd: () => number) {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const weighted = <T>(xs: Weighted<T>): T => {
    let r = rnd() * xs.reduce((s, [, w]) => s + w, 0);
    for (const [x, w] of xs) {
      r -= w;
      if (r <= 0) return x;
    }
    return xs[xs.length - 1]![0];
  };
  return { pick, weighted, chance: (p: number) => rnd() < p };
}

const FIRST = words(
  'Ada|Ben|Carla|Dev|Elena|Farid|Grace|Hugo|Ines|Jonah|Kira|Leo|Mina|Noor|Omar|Petra|Quinn|Rosa|Samir|Tessa|Uma|Victor|Wren|Yusuf|Zoe|Aiden|Bianca|Caleb|Dina|Ethan|Freya|Gavin|Hana|Ivan|Jade|Kofi|Lena|Marco|Nadia|Oscar|Pia|Rahul|Sofia|Theo|Vera|Will|Ximena|Yara|Zane|Anjali',
);
const LAST = words(
  'Abbott|Barros|Castell|Dorsey|Ekholm|Farrow|Gupta|Hollis|Ibarra|Jansen|Kwan|Lindqvist|Marlow|Nakata|Okoye|Pruitt|Quill|Rahimi|Sorell|Tran|Ueda|Vance|Whitlock|Thornbury|Yates|Zeller|Amin|Birch|Calloway|Duarte|Emery|Fontaine|Greer|Haddad|Iyer|Jung|Kessler|Velasko|Mercado|Novik',
);

/** The student's own school, and the others their friends are at. */
export const HOME_SCHOOL = 'Cornell University';
const HOME_SPELLED: Weighted<string> = [
  ['Cornell University', 5],
  ['Cornell', 4],
];
const OTHER_SCHOOLS = words(
  'UC Berkeley|Stanford University|University of Michigan|Georgia Tech|UCLA|Purdue University|NYU|University of Washington|UC San Diego|Carnegie Mellon University|UT Austin|Northeastern University|San Jose State University|De Anza College|University of Waterloo',
);

/** Companies nobody has a fact on: most small startups in a student's network. */
const STARTUPS = words(
  'Tavlorn|Brindlekit|Quenzo Robotics|Marrowby|Oskelle|Fennimar|Dovetrail AI|Plinthora|Cobblemint|Ravelstone Bio|Nimbrel|Haldwick|Suncairn Energy|Peltra Health|Gristmoor|Loomwyck|Ostrava Loop|Vexaline|Tindrel AI|Parsnipp|Wickerfin|Almondry|Corvane|Juniperly|Bluffwell|Kestrivo|Mossgate|Zephyrine Labs|Yondermark|Errandry|Sablecove|Thistlepay|Umbrant|Graywick Bio|Larkenfeld|Fathomly AI',
);
/** Invented YC companies, with the few facts Orbit would hold on them. */
const YC_STARTUPS = words('Tallowick|Nestorine|Quibbleton|Harrowgate AI|Pemberlight');

export const SYNTHETIC_FACTS: CompanyFact[] = YC_STARTUPS.map((name, i) => ({
  key: orgKey(name),
  name,
  source: 'yc',
  ycBatch: ['W24', 'S24', 'F24', 'W25', 'S25'][i],
  ycStatus: 'Active',
  ycStage: 'Early',
  teamSize: [4, 12, 7, 30, 9][i],
  industries: [['Fintech'], ['B2B'], ['Healthcare'], ['Artificial Intelligence'], ['Climate']][i],
}));

const FAMOUS: Weighted<string> = [
  ['Amazon', 4],
  ['Google', 4],
  ['NVIDIA', 3],
  ['Meta', 2],
  ['Apple', 2],
  ['Microsoft', 2],
  ['Stripe', 1],
  ['Databricks', 1],
];
/** Ordinary employers, neither famous nor startups. */
const PLAIN_FIRMS = words(
  'Halvorsen Logistics|Meridian Dental Group|Oakline Insurance|Northbrook Hospital|Calder Foods|Trestle Media|Pinecrest Realty|Stonebridge Manufacturing|Ridgeway Consulting|Fairmont Bank|Lakeshore School District|Arden Semiconductor|Coastline Energy|Westerly Airlines',
);
const FUNDS = words('Larchmont Ventures|Copperline Capital Partners|Bramble Ventures');

const MAJORS: Weighted<string> = [
  ['CS', 20],
  ['Computer Science', 18],
  ['Data Science', 17],
  ['EECS', 8],
  ['Computer Engineering', 5],
  ['Economics', 6],
  ['Business Administration', 6],
  ['Mechanical Engineering', 5],
  ['Cognitive Science', 3],
  ['Biology', 4],
  ['Applied Math', 4],
  ['Statistics', 4],
  ['Psychology', 2],
  ['Industrial Design', 1],
];
const CLUBS = words(
  'Robotics Club|Entrepreneurship Society|Women in Computing|Consulting Club|Hackathon Organizer|Student Government|Debate Team|Open Source Club',
);
/** Headlines that say nothing about a job: an import reads the line and no search can tell what they do. */
const VAGUE = words(
  'Always learning|Building things that matter|Curious about everything|Dream big, start small|Open to opportunities|Making a difference|Lifelong learner|Problem solver|Exploring what is next|Passionate about people',
);
const INTERESTS = words(
  'AI/ML|AI Agents|AI/ML|Machine Learning|AI for Healthcare|Full-Stack Development|Cybersecurity|Embedded Systems|Product|Quant|Backend|Computer Vision|Sustainability',
);

const BAY = words(
  'San Francisco, California, United States|San Francisco Bay Area|Berkeley, California, United States|San Jose, California, United States|Palo Alto, California, United States|Mountain View, California, United States|Fremont, California, United States',
);
const ELSEWHERE = words(
  'New York, New York, United States|Ithaca, New York, United States|Seattle, Washington, United States|Austin, Texas, United States|Boston, Massachusetts, United States|Los Angeles, California, United States|Chicago, Illinois, United States|Toronto, Ontario, Canada|Bengaluru, Karnataka, India|London, England, United Kingdom|United States|Atlanta, Georgia, United States',
);

type Kind =
  | 'student'
  | 'engineer'
  | 'founder'
  | 'researcher'
  | 'data'
  | 'recruiter'
  | 'product'
  | 'investor'
  | 'designer'
  | 'consultant'
  | 'other'
  | 'vague';

/** What the people with a headline do. Investors, recruiters and product managers are one or two in a hundred. */
const KINDS: Weighted<Kind> = [
  ['student', 51],
  ['engineer', 9],
  ['founder', 7],
  ['researcher', 4],
  ['data', 2],
  ['recruiter', 1.2],
  ['product', 0.6],
  ['investor', 1.2],
  ['designer', 0.8],
  ['consultant', 0.6],
  ['other', 11],
  ['vague', 12],
];

type Tools = ReturnType<typeof tools>;

/** Where someone with a job works: a famous company now and then, else a startup or an ordinary firm. */
function employer({ weighted, pick }: Tools, famous = 8, startup = 48): string {
  const where = weighted<'famous' | 'startup' | 'yc' | 'plain'>([
    ['famous', famous],
    ['startup', startup],
    ['yc', 2],
    ['plain', 36],
  ]);
  if (where === 'famous') return weighted(FAMOUS);
  if (where === 'startup') return pick(STARTUPS);
  return where === 'yc' ? pick(YC_STARTUPS) : pick(PLAIN_FIRMS);
}

function studentHeadline(t: Tools): { headline: string; school: string } {
  const { pick, weighted, chance } = t;
  const home = chance(0.17);
  const school = home ? weighted(HOME_SPELLED) : pick(OTHER_SCHOOLS);
  const major = weighted(MAJORS);
  const year = pick(['26', '27', '28', '29']);
  const form = weighted<string>([
    [`${major} @ ${school}`, 26],
    [`${major} Student at ${school}`, 16],
    [`Student at ${school}`, 18],
    [`${major} @ ${school} | ${pick(INTERESTS)}`, 24],
    [`${major} at ${school} | ${pick(CLUBS)}`, 8],
    [`${major} '${year} @ ${school} | Incoming SWE Intern @ ${weighted(FAMOUS)}`, 3],
    [`SWE Intern @ ${employer(t, 12)} | ${major} @ ${school}`, 5],
    [`Incoming Software Engineer Intern @ ${pick(STARTUPS)} | ${major} @ ${school}`, 2],
    [`Seeking Summer 2027 Internships | ${major} @ ${school}`, 5],
    [`Undergraduate Researcher @ ${school} | ${major}`, 3],
    [`Aspiring ${pick(['Software Engineer', 'Data Scientist', 'Product Manager'])} | ${school}`, 3],
  ]);
  return { headline: form, school };
}

function workHeadline(kind: Exclude<Kind, 'student'>, t: Tools): string {
  const { pick, weighted, chance } = t;
  const at = (title: string, org: string) => `${title} ${chance(0.5) ? 'at' : '@'} ${org}`;
  switch (kind) {
    case 'engineer': {
      const title = weighted<string>([
        ['Software Engineer', 46],
        ['Senior Software Engineer', 10],
        ['SWE', 8],
        ['Machine Learning Engineer', 7],
        ['AI Engineer', 5],
        ['Backend Engineer', 4],
        ['Founding Engineer', 5],
        ['Hardware Engineer', 5],
        ['Engineering Manager', 3],
        ['Full Stack Developer', 7],
      ]);
      // plenty of people name the job and never the company
      if (chance(0.3)) return chance(0.5) ? title : `${title} | ${pick(INTERESTS)}`;
      return title === 'Founding Engineer' ? at(title, pick(STARTUPS)) : at(title, employer(t));
    }
    case 'founder': {
      const title = pick(['Founder', 'Co-Founder', 'Founder & CEO', 'Co-founder & CTO', 'CEO & Co-Founder']);
      if (chance(0.12)) return `${title} | Building in stealth`;
      const org = chance(0.1) ? pick(YC_STARTUPS) : pick(STARTUPS);
      return `${at(title, org)}${chance(0.25) ? ` | ${pick(INTERESTS)}` : ''}`;
    }
    case 'researcher':
      return at(
        pick([
          'PhD Student',
          'Research Assistant',
          'Assistant Professor',
          'Postdoctoral Researcher',
          'Professor',
        ]),
        chance(0.4) ? weighted(HOME_SPELLED) : pick(OTHER_SCHOOLS),
      );
    case 'data':
      return at(pick(['Data Scientist', 'Data Analyst', 'Senior Data Scientist']), employer(t));
    case 'recruiter':
      return at(
        pick([
          'Technical Recruiter',
          'Talent Acquisition Partner',
          'University Recruiting',
          'Talent Sourcer',
        ]),
        employer(t, 45, 25),
      );
    case 'product':
      return at(pick(['Product Manager', 'Senior PM', 'Associate Product Manager']), employer(t, 30, 40));
    case 'investor':
      return at(pick(['Investor', 'Venture Partner', 'Principal', 'Angel Investor']), pick(FUNDS));
    case 'designer':
      return at(pick(['Product Designer', 'UX Designer', 'Graphic Designer']), employer(t, 10));
    case 'consultant':
      return at(
        pick(['Consultant', 'Associate Consultant', 'Strategy Consultant']),
        pick(['Deloitte', 'Accenture', 'Ridgeway Consulting']),
      );
    case 'vague':
      return pick(VAGUE);
    case 'other': {
      const title = pick(
        words(
          'Marketing Coordinator|Registered Nurse|High School Teacher|Accountant|Account Executive|Operations Manager|Mechanical Engineer|Financial Analyst|Attorney|Executive Assistant|Real Estate Agent|Community Organizer|Photographer|Program Manager|Sales Associate|Pharmacist',
        ),
      );
      return chance(0.35) ? title : at(title, pick(PLAIN_FIRMS));
    }
  }
}

const AT = '2026-12-20T12:00:00.000Z';
const DAY = 86_400_000;
const dayBefore = (days: number) => new Date(Date.parse(AT) - days * DAY).toISOString();

/** A LinkedIn handle from a name, the same for the same name everywhere, so a friend's row for someone joins theirs. */
export const slugOf = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** A current job as the import writes it, from the title and company read off the headline. */
export function jobOf(p: Person): Affiliation | undefined {
  if (!p.currentOrganizationRaw) return undefined;
  return {
    id: `aff_${p.id}`,
    userId: p.userId,
    personId: p.id,
    kind: 'employment',
    nameRaw: p.currentOrganizationRaw,
    title: p.currentTitle,
    isCurrent: true,
    source: 'linkedin' as PersonSource,
  };
}

/** A student's whole network: `size` people, the same for the same seed. */
export function makeNetwork(opts: { size: number; seed: number }): Network {
  const rnd = mulberry32(opts.seed);
  const t = tools(rnd);
  const { pick, weighted, chance } = t;
  const people: Person[] = [];
  const used = new Set<string>();
  for (let i = 0; i < opts.size; i++) {
    const first = pick(FIRST);
    let last = pick(LAST);
    // two people are never called the same: a second family name sets them apart
    while (used.has(`${first} ${last}`)) last = `${last.split('-')[0]}-${pick(LAST)}`;
    const name = `${first} ${last}`;
    used.add(name);
    const blank = chance(0.19);
    const kind = weighted(KINDS);
    const student = !blank && kind === 'student' ? studentHeadline(t) : undefined;
    const headline = blank
      ? undefined
      : (student?.headline ?? workHeadline(kind as Exclude<Kind, 'student'>, t));
    const role = roleFromHeadline(headline);
    const onLinkedin = !blank;
    const mailed = blank || chance(0.08);
    // nearly everyone is a weak tie; a handful are people the student talks to
    const close = chance(0.02);
    const strength = close ? 0.4 + rnd() * 0.45 : blank ? 0.02 + rnd() * 0.1 : 0.1 + rnd() * 0.05;
    const talked = close || (mailed && chance(0.25)) ? dayBefore(Math.floor(rnd() * 400)) : undefined;
    const sources = [
      ...(mailed ? [chance(0.9) ? 'gmail' : 'calendar'] : []),
      ...(onLinkedin ? ['linkedin'] : []),
    ];
    people.push({
      id: `syn_${opts.seed}_${i}`,
      userId: '',
      displayName: name,
      firstName: first,
      lastName: last,
      nameNormalized: name.toLowerCase(),
      emails: mailed ? [`${slugOf(name)}@example.com`] : [],
      ...(mailed ? { primaryEmail: `${slugOf(name)}@example.com` } : {}),
      headline,
      currentTitle: role.title,
      currentOrganizationRaw: role.org,
      ...(onLinkedin && chance(0.97) ? { location: chance(0.5) ? pick(BAY) : pick(ELSEWHERE) } : {}),
      // the school field is filled for few: most imports never read it off the profile
      ...(student && chance(0.2) ? { school: student.school } : {}),
      ...(onLinkedin
        ? {
            linkedinSlug: slugOf(name),
            linkedinUrl: `https://www.linkedin.com/in/${slugOf(name)}`,
            linkedinConnectedOn: dayBefore(Math.floor(rnd() * 900)),
          }
        : {}),
      relationshipType: 'unknown',
      strength,
      interactionCount: talked ? 1 + Math.floor(rnd() * 12) : 0,
      ...(talked ? { lastInteractionAt: talked } : {}),
      sources: sources as PersonSource[],
      isHuman: true,
      tags: [],
      createdAt: AT,
      updatedAt: AT,
    } as Person);
  }
  return { people, affiliations: people.flatMap((p) => jobOf(p) ?? []), school: HOME_SCHOOL };
}

const SENIOR: Weighted<Exclude<Kind, 'student'>> = [
  ['engineer', 30],
  ['founder', 14],
  ['product', 9],
  ['recruiter', 7],
  ['investor', 7],
  ['data', 6],
  ['researcher', 5],
  ['designer', 5],
  ['consultant', 5],
  ['other', 12],
];

/** What one friend with a large, more senior network shares, as the server's projection sends it. */
export function makeFriendShares(opts: { size: number; seed: number }): FriendShare[] {
  const rnd = mulberry32(opts.seed ^ 0x5f3759df);
  const t = tools(rnd);
  const { pick, weighted, chance } = t;
  return Array.from({ length: opts.size }, (_, i) => {
    const student = chance(0.18) ? studentHeadline(t) : undefined;
    const role = roleFromHeadline(student?.headline ?? workHeadline(weighted(SENIOR), t));
    const name = `${pick(FIRST)} ${pick(LAST)}-${pick(LAST)}`;
    const closeness: FriendCloseness = weighted([
      [1, 93],
      [3, 5],
      [2, 2],
    ]);
    return {
      personId: `share_${opts.seed}_${i}`,
      displayName: name,
      title: role.title ?? null,
      company: role.org ?? null,
      companyDomain: null,
      linkedinSlug: slugOf(name),
      school: student && chance(0.6) ? student.school : null,
      isAlumni: !!student && /cornell/i.test(student.school),
      closeness,
    };
  });
}
