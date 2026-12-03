/**
 * The choices Orbit suggests in its free-text fields: recruiting cycles, roles, industries and cities students aim
 * for. Each is still free text; these are the common answers, so the student does not have to invent the words and
 * Orbit's drafts and advice can know the cycle they are in.
 */
import { yearLabel } from '@orbit/core';
import type { Suggestion } from '../ui/Suggest';

/** The graduating class of the school year `now` falls in: from August it is next year's class. */
export function academicYear(now = new Date()): number {
  return now.getMonth() >= 7 ? now.getFullYear() + 1 : now.getFullYear();
}

/**
 * Recruiting cycles for the date, most fitting first. Applications for a summer open the fall before, so from June the
 * summer to go for is next year's, and until the end of May it is this one's. Someone in the class that graduates this
 * school year (or already graduated) is looking for full-time work, so those come first for them; for everyone else the
 * internships do.
 */
export function cycleOptions(now = new Date(), gradYear?: number): Suggestion[] {
  const y = now.getFullYear();
  const month = now.getMonth();
  const summer = month <= 4 ? y : y + 1;
  const grad = academicYear(now);
  const internships: Suggestion[] = [
    {
      value: `Summer ${summer} internship`,
      sub:
        month <= 4
          ? 'Many programs are still taking applications'
          : 'Applications mostly open the fall before',
    },
    { value: `Summer ${summer + 1} internship`, sub: 'Sophomore and early programs' },
  ];
  const fullTime: Suggestion[] = [
    { value: `Full-time ${grad} new grad`, sub: 'Graduating this year, or just graduated' },
    { value: `Full-time ${grad + 1} new grad`, sub: 'Graduating next year' },
  ];
  const finishing = gradYear !== undefined && gradYear <= grad;
  const offCycle: Suggestion[] =
    month >= 7
      ? [
          { value: `Spring ${y + 1} internship`, sub: 'Off-cycle, fewer applicants' },
          { value: `Fall ${y + 1} internship`, sub: 'Off-cycle, fewer applicants' },
        ]
      : [
          { value: `Fall ${y} internship`, sub: 'Off-cycle, fewer applicants' },
          { value: `Spring ${y + 1} internship`, sub: 'Off-cycle, fewer applicants' },
        ];
  return [
    ...(finishing ? [...fullTime, ...internships] : [...internships, ...fullTime]),
    ...offCycle,
    { value: `Summer ${summer} research`, sub: 'Labs, REUs and research assistant roles' },
    { value: `${summer} externship or insight week`, sub: 'First- and second-year programs' },
    { value: `Summer ${summer} MBA internship`, sub: 'Between years of an MBA' },
    { value: 'PhD or grad school applications', sub: 'Advisors, labs and recommenders' },
    { value: 'Not recruiting, building my network', sub: 'Coffee chats without a deadline' },
  ];
}

/** The cycle a profile starts with: what fits the date and the student's year, never a fixed "next summer". */
export function defaultCycle(now = new Date(), gradYear?: number): string {
  return cycleOptions(now, gradYear)[0]!.value;
}

/** Words a recruiting cycle is written in: a season, a kind of role, a year, or "not recruiting". */
const CYCLE_WORDS =
  /\b(summer|fall|autumn|spring|winter|intern(ship)?s?|full[- ]?time|new[- ]?grad|co-?op|research|extern(ship)?|insight|mba|phd|grad(uate)?( school)?|network(ing)?|recruit(ing)?|off-?cycle|20\d\d)\b/i;

/**
 * A gentle word when the recruiting cycle does not read like one ("banana"); nothing for an empty box or a cycle in
 * any usual wording. It never blocks saving: the student knows their own cycle.
 */
export function cycleProblem(text: string): string | undefined {
  const t = text.trim();
  if (!t || CYCLE_WORDS.test(t)) return undefined;
  return 'That does not look like a recruiting cycle. Something like Summer 2027 internship works best.';
}

/**
 * The graduation years to choose from: the two just gone (recent graduates), the school year's class, and the years
 * ahead for the program. With the degree known the years ahead fit it (four for a bachelor's, two for a master's or an
 * MBA, six for a PhD); with it unknown they cover a longer program too. A year already saved stays on the list.
 */
export function gradYearChoices(now: Date, degree: string | undefined, saved?: number): number[] {
  const first = academicYear(now);
  const d = degree ?? '';
  const ahead = /PHD/i.test(d) ? 6 : /\b(MBA|MS|MENG)\b/i.test(d) ? 2 : d ? 4 : 6;
  const years = Array.from({ length: ahead + 2 }, (_, i) => first - 2 + i);
  if (saved && !years.includes(saved)) years.push(saved);
  return years.sort((x, y) => x - y);
}

/** What a graduation year means for the student today: "graduated", "senior", "junior", "grad program" and so on. */
export function yearChoiceLabel(year: number, degree: string | undefined, now: Date): string {
  const first = academicYear(now);
  const gone = year < now.getFullYear() || (year === now.getFullYear() && now.getMonth() >= 5);
  if (gone) return 'graduated';
  // a bachelor's takes four years: a later year with no degree known is a longer program
  if (!degree && year - first >= 4) return 'grad program';
  return yearLabel(year, degree, now);
}

export const ROLE_OPTIONS = [
  'Software Engineer',
  'Software Engineering Intern',
  'Product Manager',
  'Associate Product Manager',
  'Data Scientist',
  'Machine Learning Engineer',
  'AI Research Scientist',
  'Investment Banking Analyst',
  'Management Consultant',
  'Business Analyst',
  'Product Designer',
  'UX Researcher',
  'Quantitative Trader',
  'Quantitative Researcher',
  'Private Equity Analyst',
  'Venture Capital Analyst',
  'Growth Marketing',
  'Product Marketing Manager',
  'Operations Analyst',
  'Strategy and Operations',
  'Chief of Staff',
  'Founder',
  'Research Assistant',
  'Hardware Engineer',
  'Security Engineer',
  'Site Reliability Engineer',
  'Solutions Engineer',
  'Sales Development Representative',
  'Account Executive',
  'Financial Analyst',
  'Equity Research Analyst',
  'Wealth Management Analyst',
  'Policy Analyst',
  'Mechanical Engineer',
  'Electrical Engineer',
  'Biomedical Engineer',
  'Clinical Research Coordinator',
  'Teacher or Education',
];

export const INDUSTRY_OPTIONS = [
  'Technology',
  'Artificial intelligence',
  'Fintech',
  'Investment banking',
  'Private equity',
  'Venture capital',
  'Hedge funds and trading',
  'Management consulting',
  'Healthcare and biotech',
  'Pharmaceuticals',
  'Medical devices',
  'Consumer products',
  'E-commerce and retail',
  'Media and entertainment',
  'Gaming',
  'Climate and energy',
  'Aerospace and defense',
  'Automotive and mobility',
  'Robotics',
  'Semiconductors',
  'Cybersecurity',
  'Developer tools and infrastructure',
  'Enterprise software',
  'Real estate',
  'Government and public policy',
  'Nonprofit and social impact',
  'Education',
  'Law',
  'Sports',
  'Fashion',
  'Food and beverage',
  'Travel and hospitality',
  'Telecommunications',
  'Startups (early stage)',
];

export const LOCATION_OPTIONS = [
  'San Francisco Bay Area',
  'New York City',
  'Seattle',
  'Los Angeles',
  'Boston',
  'Chicago',
  'Austin',
  'Washington, DC',
  'Denver',
  'Atlanta',
  'Dallas',
  'Houston',
  'Miami',
  'Philadelphia',
  'San Diego',
  'Minneapolis',
  'Pittsburgh',
  'Raleigh-Durham',
  'Salt Lake City',
  'Portland',
  'Phoenix',
  'Toronto',
  'Vancouver',
  'London',
  'Dublin',
  'Berlin',
  'Paris',
  'Amsterdam',
  'Zurich',
  'Singapore',
  'Hong Kong',
  'Tokyo',
  'Sydney',
  'Bangalore',
  'Remote',
  'Open to anywhere',
];

/** Suggestions from a fixed list, prefix matches first; for comma-separated fields the last item is what is typed. */
export function suggestFrom(options: readonly string[], query: string, limit = 8): Suggestion[] {
  const q = query.toLowerCase().trim();
  if (!q) return options.slice(0, limit).map((value) => ({ value }));
  const starts = options.filter((o) => o.toLowerCase().startsWith(q));
  const words = options.filter(
    (o) =>
      !starts.includes(o) &&
      o
        .toLowerCase()
        .split(/[\s,-]+/)
        .some((w) => w.startsWith(q)),
  );
  const inside = options.filter(
    (o) => !starts.includes(o) && !words.includes(o) && o.toLowerCase().includes(q),
  );
  return [...starts, ...words, ...inside].slice(0, limit).map((value) => ({ value }));
}

/** A field holding a comma-separated list: suggestions for the item being typed, picked into that spot. */
export function listField(options: readonly string[]) {
  const split = (v: string) => {
    const parts = v.split(',');
    const last = parts.pop() ?? '';
    return { head: parts.map((p) => p.trim()).filter(Boolean), last: last.trim() };
  };
  return {
    suggest: (v: string) => {
      const { head, last } = split(v);
      const rest = options.filter((o) => !head.some((h) => h.toLowerCase() === o.toLowerCase()));
      return suggestFrom(rest, last);
    },
    /** the value once `picked` replaces the item being typed */
    pick: (v: string, picked: string) => {
      const { head } = split(v);
      return [...head, picked].join(', ');
    },
  };
}

/** Common majors, for the Majors field's suggestions (anything else can be typed). */
export const MAJOR_OPTIONS = [
  'Computer Science',
  'Data Science',
  'Electrical Engineering',
  'Electrical Engineering and Computer Science',
  'Mechanical Engineering',
  'Bioengineering',
  'Chemical Engineering',
  'Civil Engineering',
  'Industrial Engineering',
  'Mathematics',
  'Applied Mathematics',
  'Statistics',
  'Physics',
  'Chemistry',
  'Biology',
  'Molecular and Cell Biology',
  'Neuroscience',
  'Cognitive Science',
  'Economics',
  'Business Administration',
  'Finance',
  'Accounting',
  'Marketing',
  'Information Systems',
  'Operations Research',
  'Political Science',
  'Public Policy',
  'International Relations',
  'Psychology',
  'Sociology',
  'History',
  'Philosophy',
  'English',
  'Communications',
  'Journalism',
  'Design',
  'Architecture',
  'Media Studies',
  'Environmental Science',
  'Public Health',
  'Nursing',
  'Pre-Med',
  'Pre-Law',
] as const;

/**
 * Cities for the places a student would work (Roles' Where): the common US and international hubs, so typing a
 * few letters offers the city. Anything else can still be typed.
 */
export const CITY_OPTIONS = [
  'New York, NY',
  'San Francisco, CA',
  'San Francisco Bay Area',
  'Palo Alto, CA',
  'Mountain View, CA',
  'Menlo Park, CA',
  'Sunnyvale, CA',
  'San Jose, CA',
  'Oakland, CA',
  'Berkeley, CA',
  'Redwood City, CA',
  'South San Francisco, CA',
  'Los Angeles, CA',
  'Santa Monica, CA',
  'Irvine, CA',
  'San Diego, CA',
  'Sacramento, CA',
  'Seattle, WA',
  'Bellevue, WA',
  'Redmond, WA',
  'Portland, OR',
  'Boston, MA',
  'Cambridge, MA',
  'Chicago, IL',
  'Austin, TX',
  'Dallas, TX',
  'Houston, TX',
  'San Antonio, TX',
  'Washington, DC',
  'Arlington, VA',
  'Reston, VA',
  'McLean, VA',
  'Baltimore, MD',
  'Philadelphia, PA',
  'Pittsburgh, PA',
  'Atlanta, GA',
  'Miami, FL',
  'Tampa, FL',
  'Orlando, FL',
  'Jacksonville, FL',
  'Charlotte, NC',
  'Raleigh, NC',
  'Durham, NC',
  'Nashville, TN',
  'Denver, CO',
  'Boulder, CO',
  'Salt Lake City, UT',
  'Lehi, UT',
  'Phoenix, AZ',
  'Scottsdale, AZ',
  'Las Vegas, NV',
  'Minneapolis, MN',
  'Detroit, MI',
  'Ann Arbor, MI',
  'Columbus, OH',
  'Cleveland, OH',
  'Cincinnati, OH',
  'Indianapolis, IN',
  'St. Louis, MO',
  'Kansas City, MO',
  'Madison, WI',
  'Milwaukee, WI',
  'New Haven, CT',
  'Stamford, CT',
  'Hartford, CT',
  'Jersey City, NJ',
  'Newark, NJ',
  'Princeton, NJ',
  'Hoboken, NJ',
  'Providence, RI',
  'Albany, NY',
  'Buffalo, NY',
  'Rochester, NY',
  'New Orleans, LA',
  'Honolulu, HI',
  'Anchorage, AK',
  'Boise, ID',
  'Omaha, NE',
  'Des Moines, IA',
  'Toronto',
  'Montreal',
  'Vancouver',
  'Ottawa',
  'Waterloo',
  'Calgary',
  'Mexico City',
  'São Paulo',
  'London',
  'Dublin',
  'Edinburgh',
  'Manchester',
  'Cambridge, UK',
  'Oxford',
  'Paris',
  'Berlin',
  'Munich',
  'Hamburg',
  'Frankfurt',
  'Amsterdam',
  'Rotterdam',
  'Brussels',
  'Luxembourg',
  'Zurich',
  'Geneva',
  'Vienna',
  'Copenhagen',
  'Stockholm',
  'Oslo',
  'Helsinki',
  'Madrid',
  'Barcelona',
  'Lisbon',
  'Milan',
  'Rome',
  'Warsaw',
  'Prague',
  'Tel Aviv',
  'Dubai',
  'Abu Dhabi',
  'Riyadh',
  'Bangalore',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
  'Singapore',
  'Hong Kong',
  'Shanghai',
  'Beijing',
  'Shenzhen',
  'Taipei',
  'Seoul',
  'Tokyo',
  'Osaka',
  'Sydney',
  'Melbourne',
  'Auckland',
  'Remote, US',
  'Remote, anywhere',
];

/** Kinds of role a student might look for (Roles' kinds): the suggestions as they type; anything can be added. */
export const ROLE_KIND_OPTIONS = [
  ...new Set([
    'Software engineer',
    'Frontend engineer',
    'Backend engineer',
    'Full stack engineer',
    'Mobile engineer',
    'iOS engineer',
    'Android engineer',
    'Machine learning engineer',
    'AI engineer',
    'Data engineer',
    'Data scientist',
    'Data analyst',
    'Business intelligence analyst',
    'Research scientist',
    'Research engineer',
    'Quantitative researcher',
    'Quantitative trader',
    'Quantitative developer',
    'Product manager',
    'Associate product manager',
    'Technical product manager',
    'Product analyst',
    'Product operations',
    'Product designer',
    'UX designer',
    'UX researcher',
    'User researcher',
    'Visual designer',
    'Brand designer',
    'Product marketing manager',
    'Growth marketing',
    'Marketing analyst',
    'Content marketing',
    'Social media marketing',
    'Business analyst',
    'Business operations',
    'Strategy and operations',
    'Operations analyst',
    'Supply chain analyst',
    'Program manager',
    'Project manager',
    'Chief of staff',
    'Management consultant',
    'Strategy consultant',
    'Technology consultant',
    'Product consultant',
    'Investment banking analyst',
    'Private equity analyst',
    'Venture capital analyst',
    'Venture investment analyst',
    'Equity research analyst',
    'Financial analyst',
    'FP&A analyst',
    'Corporate finance',
    'Accounting',
    'Risk analyst',
    'Credit analyst',
    'Wealth management analyst',
    'Sales development representative',
    'Account executive',
    'Solutions engineer',
    'Sales engineer',
    'Customer success',
    'Partnerships',
    'Business development',
    'Site reliability engineer',
    'DevOps engineer',
    'Security engineer',
    'Hardware engineer',
    'Electrical engineer',
    'Mechanical engineer',
    'Biomedical engineer',
    'Chemical engineer',
    'Civil engineer',
    'Robotics engineer',
    'Embedded software engineer',
    'Clinical research coordinator',
    'Research assistant',
    'Policy analyst',
    'Legal analyst',
    'Recruiting coordinator',
    'People operations',
    'Technical writer',
  ]),
];
