/**
 * Schools in free text (plan 32 §5.4). The school list (apps/web schools.json: every US degree-granting college plus
 * universities elsewhere, with the names students use) is passed in; this module builds a lookup strict enough for
 * headlines, where a wrong school is worse than none: "IIT Madras" is not Indiana Institute of Technology, "Tech" is
 * not Arkansas Tech, "Brooklyn Tech" is not Brooklyn College.
 *
 * Rules: a name or nickname that two schools share goes to neither (unless an override below decides); a nickname of
 * three letters or fewer counts only when it is a well-known one; common words ("State", "Western") never count alone.
 * The base name of a multi-campus system ("University of Michigan") goes to the campus students mean.
 */

export interface SchoolRow {
  name: string;
  aliases: string[];
  /** 1 US four-year, 2 US two-year, 3 outside the US */
  kind: 1 | 2 | 3;
  domain?: string;
}

export interface SchoolIndex {
  /** the canonical school a name refers to, when it surely refers to one */
  lookup(text: string): string | undefined;
  /** every name that refers to a canonical school, for query expansion and display */
  namesOf(canonical: string): string[];
  size: number;
}

export function foldSchoolText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[’'`.]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

/** Short names students use that surely mean one school. Keys are folded. */
const OVERRIDES: Record<string, string> = {
  mit: 'Massachusetts Institute of Technology',
  cmu: 'Carnegie Mellon University',
  nyu: 'New York University',
  usc: 'University of Southern California',
  ucb: 'University of California, Berkeley',
  cal: 'University of California, Berkeley',
  'uc berkeley': 'University of California, Berkeley',
  haas: 'University of California, Berkeley',
  'berkeley haas': 'University of California, Berkeley',
  'berkeley met': 'University of California, Berkeley',
  'uc berkeley met': 'University of California, Berkeley',
  ucla: 'University of California, Los Angeles',
  uci: 'University of California, Irvine',
  ucr: 'University of California, Riverside',
  ucsd: 'University of California, San Diego',
  ucsb: 'University of California, Santa Barbara',
  ucsc: 'University of California, Santa Cruz',
  'uc davis': 'University of California, Davis',
  asu: 'Arizona State University',
  unc: 'University of North Carolina at Chapel Hill',
  umd: 'University of Maryland, College Park',
  uva: 'University of Virginia, Charlottesville',
  uw: 'University of Washington',
  ut: 'The University of Texas at Austin',
  utd: 'The University of Texas at Dallas',
  'ut austin': 'The University of Texas at Austin',
  bu: 'Boston University',
  gt: 'Georgia Institute of Technology',
  'georgia tech': 'Georgia Institute of Technology',
  byu: 'Brigham Young University',
  rit: 'Rochester Institute of Technology',
  rpi: 'Rensselaer Polytechnic Institute',
  wpi: 'Worcester Polytechnic Institute',
  ucf: 'University of Central Florida',
  fiu: 'Florida International University',
  fsu: 'Florida State University',
  lsu: 'Louisiana State University',
  tcu: 'Texas Christian University',
  smu: 'Southern Methodist University',
  uga: 'University of Georgia',
  psu: 'Pennsylvania State University',
  'penn state': 'Pennsylvania State University',
  upenn: 'University of Pennsylvania',
  penn: 'University of Pennsylvania',
  wharton: 'University of Pennsylvania',
  columbia: 'Columbia University',
  northeastern: 'Northeastern University',
  'michigan ross': 'University of Michigan - Ann Arbor',
  umich: 'University of Michigan - Ann Arbor',
  kellogg: 'Northwestern University',
  'stanford gsb': 'Stanford University',
  hbs: 'Harvard University',
  'harvard business school': 'Harvard University',
  'harvard college': 'Harvard University',
  tuck: 'Dartmouth College',
  fuqua: 'Duke University',
  'mit sloan': 'Massachusetts Institute of Technology',
  rutgers: 'Rutgers University, New Brunswick',
  'rutgers university': 'Rutgers University, New Brunswick',
  lse: 'London School of Economics and Political Science, University of London',
  ucl: 'University College London, University of London',
  eth: 'ETHZ - ETH Zurich',
  'eth zurich': 'ETHZ - ETH Zurich',
  nus: 'National University of Singapore',
  ubc: 'University of British Columbia',
  uoft: 'University of Toronto',
  'u of t': 'University of Toronto',
  waterloo: 'University of Waterloo',
  uwaterloo: 'University of Waterloo',
  oxford: 'University of Oxford',
  cambridge: 'University of Cambridge',
  caltech: 'California Institute of Technology',
  'cal poly': 'California Polytechnic State University, San Luis Obispo',
  'cal poly slo': 'California Polytechnic State University, San Luis Obispo',
  'nc state': 'North Carolina State University',
  'ohio state': 'Ohio State University - Columbus',
  'michigan state': 'Michigan State University',
  'iowa state': 'Iowa State University',
  'arizona state': 'Arizona State University',
  'texas a and m': 'Texas A&M University - College Station',
  tamu: 'Texas A&M University - College Station',
  'virginia tech': 'Virginia Tech',
  uiuc: 'University of Illinois Urbana-Champaign',
  sjsu: 'San Jose State University',
  'stony brook': 'Stony Brook University',
  'de anza': 'De Anza College',
  csuf: 'California State University, Fullerton',
  csula: 'California State University, Los Angeles',
  uncc: 'University of North Carolina at Charlotte',
  uconn: 'University of Connecticut',
  mizzou: 'University of Missouri',
  uic: 'University of Illinois Chicago',
  utk: 'The University of Tennessee, Knoxville',
  unr: 'University of Nevada, Reno',
  sfsu: 'San Francisco State University',
  'texas tech': 'Texas Tech University',
  'montana state': 'Montana State University - Bozeman',
  'buffalo state': 'SUNY Buffalo State University',
  'penn state behrend': 'Pennsylvania State University, Penn State Erie-Behrend College',
  'penn state erie': 'Pennsylvania State University, Penn State Erie-Behrend College',
  'miami university': 'Miami University of Ohio',
  'miami of ohio': 'Miami University of Ohio',
};

/**
 * University systems: several schools under one name, each told apart by its campus. A campus is written many ways
 * ("UC San Diego", "University of California San Diego", "University of California at San Diego") and the list has only
 * some of them, so every way is made from the two halves: any name of the system, then the campus. All folded.
 */
const SYSTEMS: {
  /** how the list writes the system at the start of a school's name */
  names: string[];
  /** how people write it */
  short: string[];
  /** the campus the system's name alone means, as people say it ("University of Texas" is Austin) */
  main?: string;
  /** schools of the system the list does not name by it, and the campus each is */
  also?: Record<string, string>;
}[] = [
  { names: ['university of california'], short: ['uc', 'u c'] },
  {
    names: ['california state university'],
    short: ['csu', 'cal state', 'cal state university', 'california state'],
  },
  {
    names: ['california polytechnic state university', 'california state polytechnic university'],
    short: ['cal poly'],
  },
  {
    names: [
      'state university of new york college of technology',
      'state university of new york college',
      'state university of new york',
      'suny college of agriculture and technology',
      'suny college of technology',
      'suny college',
      'suny',
    ],
    short: ['suny', 'state university of new york'],
    also: {
      'Binghamton University': 'binghamton',
      'Stony Brook University': 'stony brook',
      'University at Albany': 'albany',
      'University at Buffalo': 'buffalo',
    },
  },
  { names: ['cuny'], short: ['cuny', 'city university of new york'] },
  {
    names: ['university of texas'],
    short: ['ut', 'u t', 'u of texas'],
    main: 'The University of Texas at Austin',
  },
  { names: ['texas a and m university'], short: ['texas a and m', 'tamu', 'a and m'] },
  {
    names: ['pennsylvania state university penn state', 'pennsylvania state university'],
    short: ['penn state', 'penn state university', 'psu'],
    main: 'Pennsylvania State University',
    also: { 'Pennsylvania State University': 'university park' },
  },
  {
    names: ['university of illinois'],
    short: ['ui', 'u of i', 'u of illinois'],
    main: 'University of Illinois Urbana-Champaign',
  },
  {
    names: ['university of michigan'],
    short: ['um', 'u m', 'umich', 'u of m', 'u of michigan'],
    main: 'University of Michigan - Ann Arbor',
  },
  {
    names: ['university of massachusetts'],
    short: ['umass', 'u mass'],
    main: 'University of Massachusetts at Amherst',
  },
  {
    names: ['university of north carolina'],
    short: ['unc'],
    main: 'University of North Carolina at Chapel Hill',
  },
  {
    names: ['university of maryland'],
    short: ['umd', 'um', 'u of maryland'],
    main: 'University of Maryland, College Park',
  },
  {
    names: ['university of wisconsin'],
    short: ['uw', 'u of wisconsin'],
    main: 'University of Wisconsin - Madison',
  },
  { names: ['university of washington'], short: ['uw', 'u of washington'] },
  {
    names: ['university of colorado'],
    short: ['cu', 'uc', 'u of colorado'],
    main: 'University of Colorado at Boulder',
  },
  { names: ['colorado state university'], short: ['csu', 'colorado state'] },
  {
    names: ['university of minnesota'],
    short: ['umn', 'u of minnesota'],
    main: 'University of Minnesota, Twin Cities',
  },
  {
    names: ['university of tennessee'],
    short: ['ut', 'utk', 'u of tennessee'],
    main: 'The University of Tennessee, Knoxville',
  },
  { names: ['indiana university'], short: ['iu'], main: 'Indiana University - Bloomington' },
  { names: ['purdue university'], short: ['purdue'] },
  { names: ['rutgers university'], short: ['rutgers'] },
  { names: ['ohio state university'], short: ['ohio state', 'osu'] },
  { names: ['louisiana state university'], short: ['lsu', 'louisiana state'] },
  {
    names: ['university of nebraska'],
    short: ['u of nebraska'],
    main: 'University of Nebraska, Lincoln',
  },
  { names: ['university of nevada'], short: ['u of nevada'] },
  { names: ['university of missouri'], short: ['um', 'mizzou', 'u of missouri'] },
  { names: ['university of houston'], short: ['uh', 'u of houston'] },
  { names: ['university of hawaii'], short: ['uh', 'u of hawaii'], main: 'University of Hawaii at Manoa' },
  { names: ['university of alabama'], short: ['ua', 'bama'] },
  { names: ['university of arkansas'], short: ['ua', 'uark', 'u of arkansas'] },
  { names: ['university of alaska'], short: ['ua', 'u of alaska'] },
  { names: ['university of south carolina'], short: ['usc', 'uofsc'] },
  { names: ['university of pittsburgh'], short: ['pitt'] },
  { names: ['university of connecticut'], short: ['uconn'] },
  { names: ['university of cincinnati'], short: ['uc'] },
  { names: ['montana state university'], short: ['msu', 'montana state'] },
];

/** "Empire State" is New York and "California State" is a whole system: neither is one school. */
const PLACE_STATE = new Set(['empire', 'california']);

/** "Columbus State" is what students of the Georgia university and of the Ohio community college both say. */
const TWO_SCHOOLS = new Set(['columbus state']);

/** What follows a system's name when it is an office, or a school of its own kind rather than a campus. */
const NOT_A_CAMPUS =
  /^(?:of|for|and|in|system|central|chancellors|office|administration|college of|school of|health|medical branch|md anderson)\b|\b(?:system|office|flex)\b/;

/** The words a system's names start with, so a school is only held against the systems it may be in. */
const startOf = (folded: string) => folded.split(' ', folded.startsWith('university of ') ? 3 : 1).join(' ');
const SYSTEMS_BY_START = new Map<string, Set<(typeof SYSTEMS)[number]>>();
for (const system of SYSTEMS)
  for (const n of system.names) {
    const at = SYSTEMS_BY_START.get(startOf(n));
    if (at) at.add(system);
    else SYSTEMS_BY_START.set(startOf(n), new Set([system]));
  }
const ALSO = new Map(
  SYSTEMS.flatMap((system) =>
    Object.entries(system.also ?? {}).map(([name, campus]) => [name, { system, campus }] as const),
  ),
);

/** The campus a folded school name names within a system ("university of california at san diego": "san diego"). */
function campusOf(folded: string, system: (typeof SYSTEMS)[number]): string | undefined {
  const name = system.names.find((n) => folded.startsWith(`${n} `));
  if (!name) return undefined;
  const campus = folded
    .slice(name.length + 1)
    .replace(/^at /, '')
    .replace(/ (?:campus|college|university|medical center)$/, '');
  return campus && !NOT_A_CAMPUS.test(campus) && campus.split(' ').length <= 3 ? campus : undefined;
}

/** Every way a campus of a system is written: each name of the system, then the campus. */
function campusForms(campus: string, system: (typeof SYSTEMS)[number]): string[] {
  const towns = [campus];
  if (campus === 'los angeles') towns.push('la');
  if (campus.startsWith('saint ')) towns.push(campus.replace(/^saint /, 'st '));
  return [...system.names.filter((n) => !n.includes(' college')), ...system.short].flatMap((head) =>
    towns.flatMap((town) => [`${head} ${town}`, `${head} at ${town}`]),
  );
}

/** Words too common to name a school by themselves. Folded. */
const GENERIC = new Set(
  'tech state western eastern northern southern central northeast northwest southeast southwest trinity union national american christian community city metropolitan pacific atlantic mount the mount saint st inc wesleyan university college institute school academy polytechnic global international international school grad graduate alumni scholar honors'.split(
    ' ',
  ),
);

/** Cities a school's nickname may share ("Boston", "Miami"): never a school by themselves. Folded. */
const CITY_WORDS = new Set([
  'boston',
  'new york',
  'nyc',
  'chicago',
  'phoenix',
  'miami',
  'denver',
  'houston',
  'dallas',
  'austin',
  'atlanta',
  'seattle',
  'portland',
  'san francisco',
  'sf',
  'los angeles',
  'la',
  'philadelphia',
  'detroit',
  'baltimore',
  'nashville',
  'memphis',
  'louisville',
  'pittsburgh',
  'cleveland',
  'columbus',
  'cincinnati',
  'toledo',
  'dayton',
  'akron',
  'tulsa',
  'omaha',
  'richmond',
  'rochester',
  'hartford',
  'charlotte',
  'orlando',
  'tampa',
  'san diego',
  'san jose',
  'sacramento',
  'las vegas',
  'salt lake city',
  'minneapolis',
  'st louis',
  'kansas city',
  'indianapolis',
  'milwaukee',
  'buffalo',
  'albany',
  'london',
  'paris',
  'toronto',
  'montreal',
  'vancouver',
  'sydney',
  'melbourne',
  'singapore',
  'hong kong',
  'dubai',
  'berlin',
  'munich',
  'delhi',
  'new delhi',
  'mumbai',
  'bangalore',
  'bengaluru',
  'washington',
  'dc',
  'oakland',
  'brooklyn',
  'manhattan',
  'palo alto',
  'menlo park',
  'mountain view',
]);

/** "Indian Institute of Technology, Delhi" also reads as "IIT Delhi"; "National Institute of Technology, Trichy" as "NIT Trichy". */
function acronymForms(name: string): string[] {
  const m = /^([A-Z][\w]*(?:\s+(?:of|and|for|&)?\s*[A-Z][\w]*)+)\s*[,–-]\s*(.+)$/.exec(name);
  if (!m) return [];
  const initials = m[1]!
    .split(/\s+/)
    .filter((w) => /^[A-Z]/.test(w))
    .map((w) => w[0])
    .join('');
  if (initials.length < 3) return [];
  return [`${initials} ${m[2]}`];
}

export function buildSchoolIndex(rows: readonly SchoolRow[]): SchoolIndex {
  const steps = schoolIndexSteps(rows);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The same index a school at a time: a page may put it down at every `yield` and answer the student in between. */
export function* schoolIndexSteps(rows: readonly SchoolRow[]): Generator<undefined, SchoolIndex> {
  const exact = new Map<string, string>();
  const claims = new Map<string, Set<string>>();
  const names = new Map<string, Set<string>>();
  const known = new Set(rows.map((r) => r.name));
  const campuses = new Map<string, Set<string>>();
  const states = new Map<string, Set<string>>();
  const note = (to: Map<string, Set<string>>, key: string, school: string) => {
    const set = to.get(key);
    if (set) set.add(school);
    else to.set(key, new Set([school]));
  };
  const claim = (key: string, school: string) => {
    if (!key) return;
    let set = claims.get(key);
    if (!set) claims.set(key, (set = new Set()));
    set.add(school);
  };
  for (const r of rows) {
    yield;
    const folded = [r.name, ...r.aliases].map(foldSchoolText);
    exact.set(folded[0]!, r.name);
    names.set(r.name, new Set([r.name, ...r.aliases]));
    for (const a of folded.slice(1)) claim(a, r.name);
    for (const a of acronymForms(r.name)) {
      claim(foldSchoolText(a), r.name);
      names.get(r.name)!.add(a);
    }
    // "Stanford University" -> "Stanford" when its site is stanford.edu: the short name students use. The domain
    // check keeps "Boston University" from claiming "Boston" (bu.edu) and NYU from claiming "New York"
    // ("University of Miami" is left alone: "University of X" names a place far more often than a nickname does)
    const short = /^(?:the\s+)?([a-z][\w'-]+)\s+(?:university|college)$/i.exec(r.name);
    const stem = r.domain
      ?.toLowerCase()
      .replace(/^www\./, '')
      .split('.')[0];
    const word = short?.[1]?.toLowerCase();
    if (word && stem && word === stem && !GENERIC.has(word)) claim(foldSchoolText(word), r.name);
    // "University of Minnesota, Twin Cities" -> "University of Minnesota", "Northeastern University Oakland" -> no
    const base = /^(.+?)\s*(?:,|\s[-–]\s)\s*\S.*$/.exec(r.name)?.[1];
    if (base && r.kind === 1) claim(`base:${foldSchoolText(base)}`, r.name);
    if (r.kind !== 1) continue;
    // "San Diego State University" -> "San Diego State"
    const state = /^(.+) state university$/.exec(folded[0]!)?.[1];
    if (state && !GENERIC.has(state) && !PLACE_STATE.has(state)) note(states, `${state} state`, r.name);
    const also = ALSO.get(r.name);
    const systems = new Set(folded.flatMap((n) => [...(SYSTEMS_BY_START.get(startOf(n)) ?? [])]));
    if (also) systems.add(also.system);
    for (const system of systems) {
      const found = new Set(folded.map((n) => campusOf(n, system)));
      if (also?.system === system) found.add(also.campus);
      found.delete(undefined);
      for (const campus of found) {
        for (const form of campusForms(campus!, system)) note(campuses, form, r.name);
        // "Fresno State", "Long Beach State"
        if (system.names[0] === 'california state university') note(campuses, `${campus} state`, r.name);
      }
      // "UCSF", "CSULB": the system and the campus in initials, when the school's site is called that
      const site = /^(?:www\.)?([a-z]{4,5})\.edu$/i.exec(r.domain ?? '')?.[1]?.toLowerCase();
      if (found.size && site && system.short.some((x) => x.length <= 4 && site.startsWith(x)))
        note(campuses, site, r.name);
    }
  }
  const map = new Map<string, string>(exact);
  for (const [key, set] of claims) {
    if (key.startsWith('base:')) continue;
    if (map.has(key) || set.size !== 1) continue;
    if (GENERIC.has(key) || CITY_WORDS.has(key)) continue;
    // a three-letter-or-shorter nickname is too easy to collide with ("GCC", "CCS", "GHC")
    if (key.replace(/\s/g, '').length <= 3) continue;
    map.set(key, [...set][0]!);
  }
  // "Washington State" is the university before it is the community college of that name
  for (const [key, set] of states) {
    const rivals = [...(claims.get(key) ?? [])].filter(
      (c) => !set.has(c) && !/\b(?:community|technical) college\b/i.test(c),
    );
    if (set.size === 1 && !rivals.length && !TWO_SCHOOLS.has(key)) map.set(key, [...set][0]!);
  }
  // a campus by any name of its system: only where the list's own names are silent, and only when one school fits
  for (const [key, set] of campuses) {
    if (map.has(key) || set.size !== 1) continue;
    const school = [...set][0]!;
    if ([...(claims.get(key) ?? [])].every((c) => c === school)) map.set(key, school);
  }
  for (const { names: full, short, main } of SYSTEMS)
    if (main && known.has(main))
      for (const key of [...full, ...short.filter((x) => x.length > 3)])
        if (!map.has(key)) map.set(key, main);
  // a multi-campus base name goes to the campus with the most names students use, when one clearly leads
  const bases = new Map<string, string[]>();
  for (const [key, set] of claims) if (key.startsWith('base:')) bases.set(key.slice(5), [...set]);
  for (const [base, campuses] of bases) {
    if (map.has(base) || GENERIC.has(base)) continue;
    const ranked = campuses.map((c) => ({ c, n: names.get(c)?.size ?? 0 })).sort((a, b) => b.n - a.n);
    if (ranked.length === 1 || ranked[0]!.n >= ranked[1]!.n + 2) map.set(base, ranked[0]!.c);
  }
  for (const [k, v] of Object.entries(OVERRIDES)) if (known.has(v)) map.set(k, v);
  for (const [k, v] of map) names.get(v)?.add(k);

  return {
    lookup(text: string) {
      const k = foldSchoolText(text);
      if (!k) return undefined;
      const hit = map.get(k) ?? map.get(k.replace(/^university of california /, 'uc '));
      if (hit) return hit;
      // "UC Berkeley College of Engineering", "Stanford Graduate School of Business": the school, then a unit of it
      const unit =
        /^(.+?)\s+(?:college|school|graduate school|grad school|department|dept|faculty|division)\s+(?:of|for)\b/.exec(
          k,
        );
      return unit
        ? (map.get(unit[1]!) ?? map.get(unit[1]!.replace(/^university of california /, 'uc ')))
        : undefined;
    },
    namesOf(canonical: string) {
      return [...(names.get(canonical) ?? [])];
    },
    size: map.size,
  };
}

/**
 * Well-known schools by the one word students say, for a reader that runs before the full school list has loaded
 * (the Map's box answers as the student types). The full list (`buildSchoolIndex`) knows every one of these too.
 */
const WELL_KNOWN: Record<string, string> = {
  berkeley: 'University of California, Berkeley',
  stanford: 'Stanford University',
  harvard: 'Harvard University',
  yale: 'Yale University',
  princeton: 'Princeton University',
  duke: 'Duke University',
  cornell: 'Cornell University',
  northwestern: 'Northwestern University',
  georgetown: 'Georgetown University',
  dartmouth: 'Dartmouth College',
  uchicago: 'University of Chicago',
  'university of chicago': 'University of Chicago',
  michigan: 'University of Michigan - Ann Arbor',
  'university of michigan': 'University of Michigan - Ann Arbor',
  vanderbilt: 'Vanderbilt University',
  tufts: 'Tufts University',
  emory: 'Emory University',
  'johns hopkins': 'Johns Hopkins University',
  jhu: 'Johns Hopkins University',
  purdue: 'Purdue University',
  brown: 'Brown University',
  rice: 'Rice University',
  'notre dame': 'University of Notre Dame',
  illinois: 'University of Illinois Urbana-Champaign',
  'university of washington': 'University of Washington',
};

/** The University of California campuses, which the one-word names above cannot cover ("UC San Diego"). */
const UC_CAMPUS =
  /^(?:uc|university of california)(?: at)? (berkeley|davis|irvine|los angeles|merced|riverside|san diego|san francisco|santa barbara|santa cruz)$/;

/** The school a well-known short name surely means ("berkeley", "UCLA", "Georgia Tech"), without the full list. */
export function knownSchool(text: string): string | undefined {
  const k = foldSchoolText(text);
  const campus = UC_CAMPUS.exec(k)?.[1];
  return (
    OVERRIDES[k] ??
    WELL_KNOWN[k] ??
    (campus && `University of California, ${campus.replace(/\b[a-z]/g, (c) => c.toUpperCase())}`)
  );
}

/** A name written out as a school's: "University of Miami", "Boston College", "UC Davis", "Ohio State", "Georgia Tech". */
const SCHOOL_WORDS = /\b(?:university|college|polytechnic|school of|institute of technology)\b|\bacademy$/;
const SCHOOL_FORMS =
  /^(?:uc|ut|uw|um|umass|unc|cu|iu|suny|cuny|csu|cal|iit|nit) [a-z]|[a-z] (?:state|tech|school)$/;
/** An organization with a school's word in its name that is an employer: nobody studies there. */
const NOT_A_SCHOOL =
  /\b(?:college board|hospitals?|health|healthcare|medical center|credit union|press|bookstore|foundation|club)\b/;
/**
 * Short names that mean the school wherever they stand. The list has thousands of others that are also a company
 * ("Mercer", "Emerson", "Kellogg", "Columbia", and a misspelling that reads "Pfizer"), so a name not here settles
 * nothing by itself.
 */
const SURELY_SCHOOLS = new Set(
  `berkeley|stanford|harvard|yale|princeton|cornell|dartmouth|georgetown|vanderbilt|caltech|purdue|rutgers|tufts|upenn|wharton
uchicago|umich|michigan|northwestern|northeastern|duke|jhu|johns hopkins|notre dame|carnegie mellon|uiuc|umass|uconn|mizzou|uoft
uwaterloo|stony brook|boston u|u of t|u of m|u of michigan|u penn|case western|holy cross|william and mary|texas a and m|tamu
berkeley haas|berkeley met|michigan ross|stanford gsb|mit sloan|eth zurich|byu|oxford|cambridge|de anza|cal poly|cooper union`.split(
    /[|\n]/,
  ),
);

/**
 * Whether the words beside a title surely name a school, with nothing else known of the person. Only asked of a name
 * the list knows or one that is written out as a school's.
 */
export function surelySchool(text: string, known: boolean): boolean {
  const k = foldSchoolText(text);
  if (NOT_A_SCHOOL.test(k)) return false;
  if (SCHOOL_WORDS.test(k)) return true;
  if (!known) return false;
  // "UCLA", "MIT", "SJSU": initials, as the school writes them
  if (
    /^[a-z]{3,6}$/.test(k) &&
    (k in OVERRIDES ? k.length <= 4 : /^[A-Z.]+$/.test(text.trim()) && /^u|u$|^cs/.test(k))
  )
    return k !== 'tuck' && k !== 'haas' && k !== 'penn';
  return SCHOOL_FORMS.test(k) || SURELY_SCHOOLS.has(k);
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [OVERRIDES, WELL_KNOWN]) Object.setPrototypeOf(table, null);
