/**
 * Plan 47: the fit estimated from the listing, so every listed role has a number before (or without) a close read.
 *
 * No model and no network: it runs on the server for thousands of roles when a list is made, and the same code runs
 * in the browser's demo. It gives the same score for the same role and profile every time, on the same scale of 100,
 * from the same five parts with the same shares as the close read (`fit.ts`: skills 35, experience 25, education 15,
 * level 10, goals 15) and the same caps from facts (`capsFor`). What differs is where each part comes from:
 *
 *   skills      the skills the posting names (its stored requirements when it has been read once for anyone, else the
 *               skills found by name in its title, team and text) against where the student shows each: in a job
 *               line, in a project or course, or only in the skills list (the close read's own three weights)
 *   experience  whether the student has held this kind of role (the title's family and words, `rank.ts`), and how
 *               close their job and project lines are to the posting's words: a small TF-IDF cosine over stemmed
 *               words, with the IDF table of the open roles when the caller has one
 *   education   the degree and field the listing or posting names against the student's; left out when it names none
 *   level       the listing's level against the student's (`levelAnswerOf`); when the listing does not say, what an
 *               unlabelled role usually turns out to be for someone at that level
 *   goals       the kind of work and the place the student is after (`goalsOf`), exactly as the close read has it
 *
 * An estimate is never as sure as a read, and says so in two ways. It is pulled toward the middle by how little the
 * listing gives it to go on (`shrink`), and it has a ceiling: 85 at most, 65 for a listing that says little (a title
 * and a place, no text). It carries `estimated: true`, no answers and no quotes, and the close read replaces it.
 *
 * Adding a skill the posting names never lowers an estimate (the property test in estimate.test.ts).
 *
 * In the spirit of the open-source matchers this was checked against (Resume-Matcher, Apache-2.0, scores keyword
 * overlap, skills, title, sections and dates): keyword overlap is the cosine here, skills and title are parts of
 * their own. No code or data is taken from it.
 */
import { readTitle, type TitleFamily } from '../search/titles';
import { bandOf, capsFor, FIT_WEIGHTS, goalsOf } from './fit';
import { yearsAsked } from './level';
import { levelAnswerOf } from './profileLevel';
import { roleTitleWords } from './rank';
import { skillShownIn, splitSkillList } from './skills';
import { skillKey, skillsByLine, skillsNamedIn, withImplied } from './skillWords';
import type { DegreeKind, Fit, FitParts, Job, JobRequirement, ProfileLevel, RoleProfile } from './types';

/**
 * Every number the estimate uses beyond `FIT_WEIGHTS`. How they were set (2026-11-30): the part shares and the three
 * skill weights are the close read's own. The rest were fitted by hand against the close read's scores on the Roles
 * bench (supabase/tests/fixtures/roles: nine made-up people against fourteen real postings) and checked against
 * aggregates of the live reads (the mean of each part, and what the model answers for a role whose listing gives no
 * level): `unsaidLevel` is the mean level answer for unlabelled roles, `shrink.mid` the mean score, and `cosFull`
 * the cosine at which a job line and a posting are about the same work.
 */
export const ESTIMATE_WEIGHTS = {
  /** a posting names many tools in passing: the skills part is measured against at most this much weight of them */
  skillsCounted: 8,
  /** how much one skill the posting names counts: in the title or named twice, and named once */
  named: { strong: 2, once: 1 },
  /** a kind of work the posting asks for ("user research") that the student's lines do, by their words */
  byWords: { work: 0.8, project: 0.6 },
  /** the cosine at which the student's lines and the posting are about the same work */
  cosFull: 0.22,
  experience: {
    /** a job of the same family: this much, rising to 1 with the title's words and the lines' closeness */
    sameFamily: 0.6,
    /** a job of a family near it (an analyst for a data role): this much, rising to "related" the same way */
    nearFamily: 0.45,
    /** no job of the family or one near it: the title's words and the lines' closeness, up to "related" */
    related: 0.6,
    /** projects and courses only, up to "projects" */
    projects: 0.35,
  },
  education: {
    fits: 1,
    /** a field of the same group ("statistics" for "computer science"); a little more when it says "or related" */
    related: 0.6,
    orRelated: 0.1,
    /** a student role (it asks who is studying) for someone who has finished */
    notStudying: 0.2,
    /** another field, or none on the profile */
    other: 0.25,
    unknownField: 0.5,
    /** asks for a higher degree than the student has or is working toward */
    degreeShort: 0.15,
  },
  /** the level part when the listing gives no level, by the student's level */
  unsaidLevel: { student: 0.2, new_grad: 0.45, early: 0.7, mid: 0.85, senior: 0.7 } satisfies Record<
    ProfileLevel,
    number
  >,
  /** the estimate is `mid + (raw - mid) x confidence`; confidence rises with what the listing gives to go on */
  shrink: { mid: 45, least: 0.5, perSignal: 0.07 },
  /** the most an estimate may be, and the most for a listing that says little */
  ceiling: { top: 85, thin: 65 },
  /** fewer words of text than this, with fewer than two skills named and no requirements: the listing says little */
  thinWords: 60,
} as const;

// ---- words -----------------------------------------------------------------------------------------------------------

/** Words that say nothing about the work: English's small words, and what every posting says. */
const STOP = new Set(
  `a about above across after again against all also am an and any are as at be because been before being below
between both but by can could did do does doing down during each either else etc ever every few for from further had
has have having he her here hers him his how however i if in into is it its itself just like many may me might more
most much must my need no nor not now of off on once one only onto or other our ours out over own per same she should
so some such than that the their theirs them then there these they this those through to too under until up upon us
very via was we were what when where which while who whom why will with within without would you your yours
ability able apply applicant applicants applying based benefit benefits best candidate candidates career careers
company companies compensation day days employee employees employer employment equal etc experience experienced
including include includes join looking opportunity opportunities people person plus position positions preferred
qualification qualifications required requirement requirements responsibilities responsibility role roles salary
skill skills strong team teams work working year years world help make new well great good high across using use
used want love mission culture value values grow growth excellent proven track record related relevant minimum
preferred degree bachelor bachelors master masters phd currently pursuing enrolled graduate graduating graduation
student students university college summer fall spring winter intern interns internship internships program
ensure provide support within various multiple key part time full location office remote hybrid range pay base
status veteran disability gender race religion national origin orientation identity accommodation accommodations
protected law laws opportunity inc llc us usa united states`
    .split(/\s+/)
    .filter(Boolean),
);

/** Words of one job said differently, as `rank.ts` folds them in a title. */
const SAME: Record<string, string> = {
  engineering: 'engineer',
  engineers: 'engineer',
  developer: 'engineer',
  developers: 'engineer',
  development: 'develop',
  analytics: 'analyst',
  analysis: 'analyst',
  analyses: 'analyst',
  analyze: 'analyst',
  analyzed: 'analyst',
  analyzing: 'analyst',
  management: 'manage',
  manager: 'manage',
  managers: 'manage',
  designers: 'design',
  designer: 'design',
  scientists: 'scientist',
  science: 'scientist',
  modelling: 'model',
  modeled: 'model',
  modelled: 'model',
  financial: 'finance',
  marketing: 'market',
  researcher: 'research',
  researchers: 'research',
  statistical: 'statistic',
  statistics: 'statistic',
  databases: 'database',
};

const stems = new Map<string, string>();

/** One form for a word: its known other spelling, else its plural, "-ing" and "-ed" taken off. */
export function stemWord(raw: string): string {
  const w = raw.toLowerCase();
  const hit = stems.get(w);
  if (hit !== undefined) return hit;
  const out = stemOf(w);
  if (stems.size > 50_000) stems.clear();
  stems.set(w, out);
  return out;
}

function stemOf(w: string): string {
  const same = SAME[w];
  if (same) return same;
  let s = w;
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
  else if (s.length > 4 && s.endsWith('s') && !/(ss|us|is)$/.test(s)) s = s.slice(0, -1);
  if (s.length > 6 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 5 && s.endsWith('ed')) s = s.slice(0, -2);
  // "running" → "run", "shipped" → "ship"
  if (s !== w && s.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(s) && !/(ll|ss|ff|zz)$/.test(s))
    s = s.slice(0, -1);
  return SAME[s] ?? s;
}

/** The words of a text that say something about the work, one form each, in order (repeats kept). */
export function workWords(text: string | undefined | null): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9+#]*(?:[.'-][a-z0-9+#]+)*/g)) {
    const raw = m[0].replace(/'s$/, '');
    if (raw.length < 2 || STOP.has(raw)) continue;
    const w = stemWord(raw);
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(w);
  }
  return out;
}

function counted(words: string[], into = new Map<string, number>(), by = 1): Map<string, number> {
  for (const w of words) into.set(w, (into.get(w) ?? 0) + by);
  return into;
}

/** How rare each word is among the open roles: `n` roles, and for each word how many name it. */
export interface IdfTable {
  n: number;
  df: Record<string, number>;
}

/**
 * Words that are in a large share of postings whatever the job, for when no table of the open roles is at hand: they
 * count for less. Every other word counts fully.
 */
const COMMON: Record<string, number> = Object.fromEntries(
  `data product software customer business design system develop build manage project technical tool process
solution service platform problem learn communication collaborate partner lead drive deliver create improve
understand quality impact performance environment industry technology application operation engineer analyst
research market sale client user report plan strategy test code program finance model`
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => [w, 0.45]),
);
Object.setPrototypeOf(COMMON, null);

/** 0 to 1: how much a word tells one role from another. */
export function idfOf(word: string, table?: IdfTable): number {
  if (table && table.n > 0) {
    const df = Object.hasOwn(table.df, word) ? Number(table.df[word]) || 0 : 0;
    return Math.max(0.05, Math.log((table.n + 1) / (df + 1)) / Math.log(table.n + 1));
  }
  return COMMON[word] ?? 1;
}

/** The length of a bag of words as the cosine measures it. */
function normOf(b: ReadonlyMap<string, number>, table?: IdfTable): number {
  let n = 0;
  for (const [w, tf] of b) {
    const x = (1 + Math.log(tf)) * idfOf(w, table);
    n += x * x;
  }
  return n;
}

/** A profile's lines are read against thousands of roles: their length is worked out once for each table. */
const norms = new WeakMap<object, Map<IdfTable | undefined, number>>();

/** The cosine of two bags of words, each word weighted by how often it is said and how rare it is. 0 to 1. */
export function cosineOf(
  a: Iterable<[string, number]>,
  b: ReadonlyMap<string, number>,
  table?: IdfTable,
): number {
  if (!b.size) return 0;
  let dot = 0;
  let na = 0;
  for (const [w, tf] of a) {
    const wa = (1 + Math.log(tf)) * idfOf(w, table);
    na += wa * wa;
    const tb = b.get(w);
    if (tb) dot += wa * (1 + Math.log(tb)) * idfOf(w, table);
  }
  let kept = norms.get(b);
  if (!kept) norms.set(b, (kept = new Map()));
  let nb = kept.get(table);
  if (nb === undefined) kept.set(table, (nb = normOf(b, table)));
  if (!na || !nb) return 0;
  return Math.min(1, dot / Math.sqrt(na * nb));
}

// ---- what a listing gives ----------------------------------------------------------------------------------------------

/**
 * The fields of study a posting or a profile names, by key: the words that name it (any case), the short forms that
 * name it (in capitals only: "CS" is a field, "cs" is not), and the group it belongs to.
 */
const FIELDS: [string, RegExp, RegExp | undefined, string][] = [
  [
    'computer science',
    /\bcomputer science\b|\bcomp(?:uter)? sci\b|\bcomputing\b/i,
    /\bCS\b|\bEECS\b/,
    'quant',
  ],
  ['software engineering', /\bsoftware engineering\b/i, undefined, 'quant'],
  ['computer engineering', /\bcomputer engineering\b/i, undefined, 'quant'],
  ['electrical engineering', /\belectrical(?: and computer)? engineering\b/i, /\bEE\b|\bECE\b/, 'quant'],
  ['data science', /\bdata science\b/i, undefined, 'quant'],
  ['mathematics', /\bmath(?:ematics|s)?\b/i, undefined, 'quant'],
  ['statistics', /\bstatistics\b|\bbiostatistics\b/i, undefined, 'quant'],
  ['physics', /\bphysics\b/i, undefined, 'quant'],
  ['operations research', /\boperations research\b|\bindustrial engineering\b/i, undefined, 'quant'],
  [
    'information systems',
    /\binformation (?:systems|science|technology)\b|\binformatics\b/i,
    undefined,
    'quant',
  ],
  ['engineering', /\bengineering\b/i, undefined, 'quant'],
  [
    'mechanical engineering',
    /\bmechanical engineering\b|\baerospace\b|\bmechatronics\b/i,
    undefined,
    'build',
  ],
  ['civil engineering', /\bcivil engineering\b|\bstructural engineering\b/i, undefined, 'build'],
  ['materials science', /\bmaterials science\b|\bchemical engineering\b/i, undefined, 'build'],
  ['finance', /\bfinance\b/i, undefined, 'business'],
  ['economics', /\beconomics\b/i, undefined, 'business'],
  ['accounting', /\baccounting\b|\baccountancy\b/i, undefined, 'business'],
  ['business', /\bbusiness\b|\bmanagement\b|\bcommerce\b/i, undefined, 'business'],
  ['marketing', /\bmarketing\b/i, undefined, 'business'],
  ['design', /\bdesign\b|\bhuman[- ]computer interaction\b|\bfine arts?\b/i, /\bHCI\b/, 'design'],
  [
    'biology',
    /\bbiolog(?:y|ical)\b|\bbiochemistry\b|\bneuroscience\b|\bbioengineering\b|\bbiomedical\b/i,
    undefined,
    'life',
  ],
  ['chemistry', /\bchemistry\b/i, undefined, 'life'],
  ['psychology', /\bpsychology\b|\bcognitive science\b/i, undefined, 'social'],
  [
    'political science',
    /\bpolitical science\b|\bpublic policy\b|\binternational relations\b/i,
    undefined,
    'social',
  ],
  ['communications', /\bcommunications\b|\bjournalism\b|\benglish\b|\bliberal arts\b/i, undefined, 'social'],
];
const FIELD_GROUP = new Map(FIELDS.map(([k, , , g]) => [k, g]));

/** The fields of study a text names ("engineering" alone only when no kind of it is named). */
export function fieldsNamedIn(text: string | undefined | null): string[] {
  if (!text) return [];
  const out = FIELDS.filter(([, re, caps]) => re.test(text) || !!caps?.test(text)).map(([k]) => k);
  const specific = out.some((k) => k !== 'engineering' && /engineering|computer science/.test(k));
  return specific ? out.filter((k) => k !== 'engineering') : out;
}

/** A sentence that is about a degree or a field of study: only there is "design" or "finance" a field asked for. */
const ABOUT_STUDY =
  /\b(?:degree|bachelor['’]?s?|master['’]?s|ph\.?\s?d|doctorate|undergraduate|major(?:ing)?|pursuing|studying|field of study|coursework|enrolled|diploma)\b|\b(?:BS|BA|MS|B\.S\.|B\.A\.|M\.S\.)(?=[\s,/])/;

/** The fields of study a posting asks for: the fields named in its sentences about a degree. */
export function fieldsAskedIn(text: string | undefined | null): string[] {
  if (!text) return [];
  const about = text
    .split(/[\n•]+|(?<=[.;!?])\s+/)
    .filter((line) => ABOUT_STUDY.test(line))
    .join('\n');
  return fieldsNamedIn(about);
}

const DEGREE_RANK: Record<DegreeKind, number> = {
  high_school: 0,
  associate: 1,
  bachelor: 2,
  master: 3,
  mba: 3,
  jd: 4,
  md: 4,
  phd: 5,
};

/** A degree as a listing writes it ("Bachelor's", "MS", "Ph.D.") as the kind it is. */
export function degreeNamed(raw: string): DegreeKind | undefined {
  const t = raw.toLowerCase();
  if (/\bph\.?\s?d\b|\bdoctora(?:l|te)\b/.test(t)) return 'phd';
  if (/\bmba\b/.test(t)) return 'mba';
  if (/\bjuris doctor\b|^\s*j\.?d\.?\s*$/.test(t)) return 'jd';
  if (/\bmedical degree\b|^\s*m\.?d\.?\s*$/.test(t)) return 'md';
  if (/\bmaster['’]?s?\b|\bm\.?s\.?c?\b|\bm\.?eng\b|\bgraduate degree\b/.test(t)) return 'master';
  if (/\bbachelor['’]?s?\b|\bb\.?s\.?c?\b|\bb\.?a\.?\b|\bundergraduate\b|\bb\.?eng\b/.test(t))
    return 'bachelor';
  if (/\bassociate['’]?s?\b/.test(t)) return 'associate';
  if (/\bhigh school\b|\bged\b/.test(t)) return 'high_school';
  return undefined;
}

const ASKS_BACHELOR =
  /\bbachelor['’]?s?\b|\bundergraduate (?:degree|student)|\bundergraduates?\b|\b(?:BS|BA|B\.S\.|B\.A\.)(?=[\s,/])/;
const ASKS_MASTER =
  /\bmaster['’]s\b|\bmasters\b|\bmaster of \w+|\bgraduate degree\b|\b(?:MS|M\.S\.|MBA|MEng)(?=[\s,/])/;
const ASKS_PHD = /\bPh\.?\s?D\b|\bdoctora(?:l|te)\b/i;

/** The lowest degree a posting's text asks for: a doctorate only when it names no lower degree beside it. */
function degreeAsked(text: string): DegreeKind | undefined {
  if (ASKS_BACHELOR.test(text) || /\bbachelor/i.test(text)) return 'bachelor';
  if (ASKS_MASTER.test(text)) return 'master';
  if (ASKS_PHD.test(text)) return 'phd';
  return undefined;
}

/**
 * What a listing gives the estimate, small enough to keep beside the role (`orbit_private.jobs.features`) so a list
 * of thousands is estimated without reading a posting's text again.
 */
export interface JobFeatures {
  v: 1;
  /**
   * the skills the posting names, by key, each with its weight (2: in the title or asked for; 1: a bonus, or named
   * in what the person will do). Skills it accepts any one of ("Python, Java or C++") are one entry, joined by "|".
   */
  skills: [string, number][];
  /** its words that say something about the work, with how often, the most said first; the title's count more */
  tokens: [string, number][];
  /** how many words it says about the work and what it asks (what it says of the company and its benefits left out) */
  words: number;
  /** the fields of study it names */
  fields?: string[];
  /** the lowest degree it asks for */
  degree?: DegreeKind;
  /** it says "or a related field" */
  relatedField?: boolean;
  /** the fewest years of experience it asks for */
  years?: number;
}

export const FEATURE_TOKENS = 48;
export const FEATURE_SKILLS = 16;

/** A heading over what the posting asks of a candidate. */
const ASKS =
  /^(?:(?:minimum|basic|required|preferred|desired|additional|key|job|technical)\s+)*(?:requirements?|qualifications?|skills)\b|^(?:who you are|about you|what you(?:['’]ll| will)? (?:need|bring|have)|what we(?:['’]re| are)? (?:look(?:ing)? for|require|value)|you (?:have|are|might be a fit|may be a fit|should have)|must[- ]haves?|nice[- ]to[- ]haves?|bonus(?: points)?|preferred|required|we(?:['’]re| are) looking for|(?:the )?ideal candidate|what makes you a (?:great |good )?fit|experience (?:and|&) skills|your (?:background|experience|profile|skills))/i;
/** One that is a bonus, not a must. */
const NICE = /preferred|nice[- ]to[- ]haves?|bonus|desired|additional|plus\b/i;
/** A heading over what the person will do. */
const DOES =
  /^(?:what you(?:['’]ll| will) (?:do|be doing|work on|own)|(?:key |core |main |your )?responsibilities|(?:about )?the role|about the (?:job|position|team|opportunity)|the (?:impact|opportunity)|your impact|in this role|day[- ]to[- ]day|problems you['’]ll work on|role overview|job description|overview)/i;
/** A heading over anything else: the company, pay, benefits, how to apply, the legal lines. */
const OTHER =
  /^(?:about (?:us|the company|[A-Z][\w.&-]*)$|who we are|benefits|perks|compensation|salary|pay\b|base pay|total rewards|what we offer|why (?:join|work)|our (?:commitment|values|culture|mission|benefits|company)|equal (?:employment )?opportunity|eeo|compliance|life at|how to apply|to apply|application|referral|other notices|privacy|legal|diversity|accommodations?|working at|additional information|zone \d|a world[- ]changing company|location|notice|disclaimer)/i;

type Section = 'asks' | 'nice' | 'does' | 'other';

/**
 * A posting's lines by what they are about: what it asks (and what is a bonus), what the person will do, and the
 * rest. A heading is a short line with no full stop that is not a bullet; a posting with no such headings is all
 * about the work.
 */
function sections(text: string): Record<Section, string> & { headed: boolean } {
  const out: Record<Section, string[]> = { asks: [], nice: [], does: [], other: [] };
  let at: Section = 'does';
  let headed = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const short = t.length <= 70 && !/^[-•*·\d]/.test(t) && !/[.!?]$/.test(t) && t.split(/\s+/).length <= 9;
    if (short) {
      const next: Section | undefined = ASKS.test(t)
        ? NICE.test(t)
          ? 'nice'
          : 'asks'
        : DOES.test(t)
          ? 'does'
          : OTHER.test(t)
            ? 'other'
            : undefined;
      if (next) {
        at = next;
        if (next === 'asks' || next === 'nice') headed = true;
        continue;
      }
    }
    out[at].push(t);
  }
  return {
    asks: out.asks.join('\n'),
    nice: out.nice.join('\n'),
    does: out.does.join('\n'),
    other: out.other.join('\n'),
    headed,
  };
}

/**
 * Names every posting has somewhere and no posting asks for by them: "recruiting" in how it hires, "data science" in
 * what the team is called. They count only where the posting lists what it asks.
 */
const IN_PASSING = new Set(['recruiting', 'data science', 'accounting', 'unity']);
/** "AI" is in every posting now, and using AI tools is no skill a resume line shows: it counts only in the title. */
const TITLE_ONLY = new Set(['artificial intelligence']);
/** A line that offers a choice: "Python, Java or C++", "tools such as Figma or Sketch", "SQL and/or Python". */
const CHOICE = /\bor\b|\bsuch as\b|\be\.g\b|\blike\b|\bincluding\b|\bone of\b/i;

/** What one listing gives: the skills and words of its title, team and text. */
export function jobFeaturesOf(
  job: Pick<Job, 'title'> & Partial<Pick<Job, 'team' | 'companyName'>>,
  text?: string | null,
): JobFeatures {
  const body = (text ?? '').slice(0, 12_000);
  const part = sections(body);
  const head = `${job.title}\n${job.team ?? ''}`;
  const skills = new Map<string, number>();
  const seen = new Map<string, number>();
  // the company's own name is not a skill it asks for ("Notion", "Datadog", "Snowflake")
  const own = job.companyName ? skillKey(job.companyName) : '';
  const add = (
    from: string,
    weight: number,
    o: { passing?: boolean; title?: boolean; choices?: boolean } = {},
  ) => {
    const lines = o.choices ? from.split('\n') : [];
    const byLine = new Map<number, Set<string>>();
    for (const { line, key: k } of skillsByLine(from)) {
      if (k === own || (!o.title && TITLE_ONLY.has(k)) || (o.passing === false && IN_PASSING.has(k)))
        continue;
      seen.set(k, (seen.get(k) ?? 0) + 1);
      const at = o.choices ? line : 0;
      const set = byLine.get(at) ?? new Set<string>();
      set.add(k);
      byLine.set(at, set);
    }
    for (const [at, named] of byLine) {
      // skills the line accepts any one of are one thing asked
      const keys =
        o.choices && named.size > 1 && CHOICE.test(lines[at] ?? '')
          ? [[...named].sort().join('|')]
          : [...named];
      for (const k of keys) if ((skills.get(k) ?? 0) < weight) skills.set(k, weight);
    }
  };
  add(part.does, 1, { passing: false });
  add(part.nice, 1, { choices: true });
  add(part.asks, 2, { choices: true });
  add(head, 2, { title: true });
  // a posting with no heading over what it asks: a skill it names twice is one it cares about
  if (!part.headed) for (const [k, n] of seen) if (n >= 2 && skills.has(k)) skills.set(k, 2);
  // a skill that is part of a choice is not also asked for on its own
  const chosen = new Set([...skills.keys()].filter((k) => k.includes('|')).flatMap((k) => k.split('|')));
  for (const k of chosen) skills.delete(k);
  const count = (k: string) => Math.max(...k.split('|').map((x) => seen.get(x) ?? 0));
  const work = `${part.asks}\n${part.nice}\n${part.does}`;
  const tokens = counted(workWords(work));
  counted(workWords(head), tokens, 3);
  const asked = part.headed ? `${part.asks}\n${part.nice}` : work;
  const fields = fieldsAskedIn(`${job.title}\n${asked}`);
  const degree = degreeAsked(`${job.title}\n${asked}`);
  const years = yearsAsked(asked);
  const f: JobFeatures = {
    v: 1,
    skills: [...skills.entries()]
      .sort((a, b) => b[1] - a[1] || count(b[0]) - count(a[0]) || (a[0] < b[0] ? -1 : 1))
      .slice(0, FEATURE_SKILLS),
    tokens: [...tokens.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, FEATURE_TOKENS),
    words: work.split(/\s+/).filter(Boolean).length,
  };
  if (fields.length) f.fields = fields.slice(0, 6);
  if (degree) f.degree = degree;
  if (
    /\bor (?:a |an |other )?(?:related|similar|equivalent|relevant)\b|\brelated (?:technical |quantitative )?(?:field|discipline|major)/i.test(
      asked,
    )
  )
    f.relatedField = true;
  if (years !== undefined && years > 0) f.years = years;
  return f;
}

/** Features as stored, checked: anything else (an older shape, a broken row) is left out and read again from the title. */
export function asJobFeatures(raw: unknown): JobFeatures | undefined {
  const f = raw as Partial<JobFeatures> | null | undefined;
  if (!f || typeof f !== 'object' || f.v !== 1 || !Array.isArray(f.skills) || !Array.isArray(f.tokens))
    return undefined;
  return f as JobFeatures;
}

// ---- what a profile gives ----------------------------------------------------------------------------------------------

interface ProfileDigest {
  /** skill key → the weight of the strongest place the student shows it (work 1, project 0.75, listed 0.35) */
  credit: Map<string, number>;
  work: Map<string, number>;
  project: Map<string, number>;
  workWords: Set<string>;
  projectWords: Set<string>;
  /** the lines themselves, for a skill asked for by a name the lists above do not know */
  workText: string;
  projectText: string;
  /** the families of the jobs held, and each job's title */
  families: Set<TitleFamily>;
  titles: string[];
  field?: string;
  fieldGroup?: string;
}

const digests = new WeakMap<object, ProfileDigest>();

function digestOf(p: RoleProfile): ProfileDigest {
  const hit = digests.get(p);
  if (hit) return hit;
  const W = FIT_WEIGHTS.skill;
  const credit = new Map<string, number>();
  const give = (keys: Iterable<string>, w: number) => {
    for (const k of withImplied(keys)) if ((credit.get(k) ?? 0) < w) credit.set(k, w);
  };
  const workText = (p.experience ?? []).map((e) => e.text ?? '').join('\n');
  const projectText = [
    ...(p.projects ?? []).map((x) => `${x.title ?? ''}. ${x.text ?? ''}`),
    (p.courses ?? []).join(', '),
  ].join('\n');
  const listed = (p.skills ?? []).map((s) => skillKey(s.name)).filter(Boolean);
  give(listed, W.listed);
  give(skillsNamedIn(projectText).keys(), W.project);
  give(skillsNamedIn(workText).keys(), W.work);
  // the student's own skills, and the short names a line may use as words ("Go", "R", "C"), are read from the lines
  // by `skills.ts`'s rule: "built a service in Go" shows Go in work
  for (const name of [...(p.skills ?? []).map((s) => s.name), 'Go', 'R', 'C']) {
    if (skillShownIn(workText, name)) give([skillKey(name)], W.work);
    else if (skillShownIn(projectText, name)) give([skillKey(name)], W.project);
  }
  // a skill the reading found used in a line ("read", with its line) is shown where that line is
  for (const s of p.skills ?? []) {
    if (!s.line) continue;
    const k = skillKey(s.name);
    if (workText.includes(s.line)) give([k], W.work);
    else if (projectText.includes(s.line)) give([k], W.project);
  }
  const families = new Set<TitleFamily>();
  for (const e of p.experience ?? []) {
    if (e.family) families.add(e.family);
    for (const f of readTitle(e.title).families) if (f !== 'student') families.add(f);
  }
  const field = fieldsNamedIn(p.field ?? '')[0];
  const work = counted(workWords(`${(p.experience ?? []).map((e) => e.title).join('\n')}\n${workText}`));
  const project = counted(workWords(projectText));
  const d: ProfileDigest = {
    credit,
    work,
    project,
    workWords: new Set(work.keys()),
    projectWords: new Set(project.keys()),
    workText,
    projectText,
    families,
    titles: (p.experience ?? []).map((e) => e.title).filter(Boolean),
    ...(field ? { field, fieldGroup: FIELD_GROUP.get(field) } : {}),
  };
  digests.set(p, d);
  return d;
}

// ---- the parts -----------------------------------------------------------------------------------------------------------

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** The alternatives a requirement accepts ("Python or R", "Figma/Sketch", "design tools (Figma, Canva)"). */
function alternatives(name: string): string[] {
  const inner = /\(([^)]*)\)/.exec(name)?.[1];
  const outer = name.replace(/\([^)]*\)/g, ' ');
  return [...new Set([outer, ...(inner ? [inner] : [])].flatMap(splitSkillList))];
}

/** How well the student shows one thing the posting asks for, 0 to 1: by its name, else by the words of their lines. */
function creditFor(d: ProfileDigest, name: string): number {
  let best = 0;
  for (const alt of alternatives(name)) {
    best = Math.max(best, d.credit.get(skillKey(alt)) ?? 0);
    if (best >= 1) return 1;
    // a tool the lists do not know, named in the student's own lines
    if (skillShownIn(d.workText, alt)) return 1;
    if (skillShownIn(d.projectText, alt)) best = Math.max(best, FIT_WEIGHTS.skill.project);
    const words = [...new Set(workWords(alt))];
    if (words.length < 2) continue;
    if (words.every((w) => d.workWords.has(w))) best = Math.max(best, ESTIMATE_WEIGHTS.byWords.work);
    else if (words.every((w) => d.workWords.has(w) || d.projectWords.has(w)))
      best = Math.max(best, ESTIMATE_WEIGHTS.byWords.project);
  }
  return best;
}

interface SkillsRead {
  /** undefined: the posting names no skill */
  part?: number;
  /** the share of must-haves shown nowhere; only when the requirements are known */
  missingMust: number;
  named: number;
}

function skillsPart(d: ProfileDigest, f: JobFeatures, reqs: JobRequirement[] | undefined): SkillsRead {
  const asked = reqs?.filter((r) => r.kind === 'skill') ?? [];
  if (asked.length) {
    let total = 0;
    let got = 0;
    let musts = 0;
    let missing = 0;
    for (const r of asked) {
      const w = FIT_WEIGHTS.need[r.need] ?? 1;
      const c = creditFor(d, r.name);
      total += w;
      got += w * c;
      if (r.need === 'must') {
        musts++;
        if (c === 0) missing++;
      }
    }
    return { part: got / total, missingMust: musts ? missing / musts : 0, named: asked.length };
  }
  if (!f.skills.length) return { missingMust: 0, named: 0 };
  let total = 0;
  let got = 0;
  for (const [key, weight] of f.skills) {
    const w = weight >= 2 ? ESTIMATE_WEIGHTS.named.strong : ESTIMATE_WEIGHTS.named.once;
    total += w;
    // "python|java|c++": any one of them counts
    got += w * Math.max(...key.split('|').map((k) => d.credit.get(k) ?? 0));
  }
  // a posting that names a dozen tools in passing is not asking for all of them
  return {
    part: clamp(got / Math.min(total, ESTIMATE_WEIGHTS.skillsCounted), 0, 1),
    missingMust: 0,
    named: f.skills.length,
  };
}

/** 0 to 1: the share of the role's title words found in one of the student's own job titles, the best of them. */
function titleShare(jobTitle: string, titles: string[]): number {
  const want = roleTitleWords(jobTitle);
  if (!want.size) return 0;
  let best = 0;
  for (const t of titles) {
    const have = roleTitleWords(t);
    let hit = 0;
    for (const w of want) if (have.has(w)) hit++;
    best = Math.max(best, hit / want.size);
  }
  return best;
}

/**
 * Kinds of work that are near each other: someone who has done one has done something related to the other. Each
 * family lists the families whose jobs count as related experience for a role of it (what the close read calls
 * "related": an analyst for a data role, an engineer for a product role).
 */
const NEAR: Partial<Record<TitleFamily, TitleFamily[]>> = {
  engineering: ['data_ml', 'product', 'research'],
  data_ml: [
    'engineering',
    'research',
    'product',
    'finance',
    'consulting',
    'operations',
    'investing',
    'banking',
  ],
  research: [
    'data_ml',
    'engineering',
    'consulting',
    'life_sciences',
    'education_academia',
    'policy_government',
  ],
  product: [
    'engineering',
    'data_ml',
    'design',
    'research',
    'consulting',
    'growth',
    'marketing',
    'operations',
  ],
  design: ['product', 'creator', 'marketing', 'media'],
  finance: ['investing', 'banking', 'consulting', 'data_ml', 'operations', 'research'],
  investing: ['finance', 'banking', 'consulting'],
  banking: ['finance', 'investing', 'consulting'],
  consulting: ['finance', 'research', 'data_ml', 'product', 'operations', 'investing', 'banking'],
  operations: ['consulting', 'finance', 'product', 'customer', 'growth', 'sales'],
  marketing: ['growth', 'sales', 'media', 'creator', 'product', 'design'],
  growth: ['marketing', 'sales', 'product', 'data_ml'],
  sales: ['customer', 'marketing', 'growth', 'operations'],
  customer: ['sales', 'operations'],
  people_recruiting: ['operations', 'customer'],
  legal: ['policy_government'],
  policy_government: ['legal', 'research', 'consulting'],
  life_sciences: ['research', 'healthcare'],
  healthcare: ['life_sciences'],
  media: ['marketing', 'creator'],
  creator: ['media', 'marketing', 'design'],
};

function experiencePart(
  d: ProfileDigest,
  job: Pick<Job, 'title'> & Partial<Pick<Job, 'family'>>,
  f: JobFeatures,
  table: IdfTable | undefined,
  similarity: number | undefined,
): number {
  const E = ESTIMATE_WEIGHTS.experience;
  const close = (lines: ReadonlyMap<string, number>) =>
    lines.size ? clamp(cosineOf(f.tokens, lines, table) / ESTIMATE_WEIGHTS.cosFull, 0, 1) : 0;
  const title = titleShare(job.title, d.titles);
  // an embedding's cosine, when the caller has one, stands beside the words' (never needed)
  const work = Math.max(close(d.work), d.work.size ? clamp(similarity ?? 0, 0, 1) : 0);
  const project = close(d.project);
  const family = job.family ?? readTitle(job.title).families.find((x) => x !== 'student');
  const same = !!family && d.families.has(family);
  const near = !!family && !same && (NEAR[family] ?? []).some((x) => d.families.has(x));
  const closeness = Math.max(title, work);
  const held = same
    ? E.sameFamily + (1 - E.sameFamily) * closeness
    : near
      ? E.nearFamily + (E.related - E.nearFamily) * closeness
      : E.related * closeness;
  return clamp(Math.max(held, E.projects * project), 0, 1);
}

function educationPart(
  p: RoleProfile,
  d: ProfileDigest,
  job: Partial<Pick<Job, 'degrees' | 'level'>>,
  f: JobFeatures,
  reqs: JobRequirement[] | undefined,
): number | undefined {
  const V = ESTIMATE_WEIGHTS.education;
  const asked = reqs?.filter((r) => r.kind === 'education') ?? [];
  const degrees: DegreeKind[] = [];
  let fields: string[] = [];
  let related = !!f.relatedField;
  if (asked.length) {
    for (const r of asked) {
      if (r.degree) degrees.push(r.degree);
      fields.push(...fieldsNamedIn(`${r.name} ${r.quote}`));
      if (/\brelated|similar|equivalent\b/i.test(`${r.name} ${r.quote}`)) related = true;
    }
  } else {
    for (const raw of job.degrees ?? []) {
      const k = degreeNamed(raw);
      if (k) degrees.push(k);
    }
    if (!degrees.length && f.degree) degrees.push(f.degree);
    fields = f.fields ?? [];
  }
  fields = [...new Set(fields)];
  if (!degrees.length && !fields.length) return undefined;
  const studying = p.level === 'student' || p.level === 'new_grad';
  // an internship asks for someone who is studying: the year does not fit whoever has finished
  if (job.level === 'intern' && !studying) return V.notStudying;
  const have = p.degree ? DEGREE_RANK[p.degree] : studying ? DEGREE_RANK.bachelor : -1;
  // the lowest degree the listing accepts
  const lowest = degrees.length ? Math.min(...degrees.map((k) => DEGREE_RANK[k])) : undefined;
  if (lowest !== undefined && lowest > have && lowest > DEGREE_RANK.bachelor) return V.degreeShort;
  if (!fields.length) return lowest !== undefined && have >= lowest ? V.fits : V.unknownField;
  if (!d.field) return V.unknownField;
  if (fields.includes(d.field)) return V.fits;
  if (fields.some((k) => FIELD_GROUP.get(k) === d.fieldGroup))
    return related ? V.related + V.orRelated : V.related;
  return V.other;
}

function levelPart(p: Pick<RoleProfile, 'level' | 'wants'>, job: Partial<Pick<Job, 'level'>>): number {
  const answer = levelAnswerOf(p.level, job.level);
  if (answer) {
    // a level the student ticked themselves is one they are looking at, whatever their dates say
    if (job.level && p.wants?.levels?.includes(job.level)) return FIT_WEIGHTS.level.at;
    return FIT_WEIGHTS.level[answer];
  }
  return ESTIMATE_WEIGHTS.unsaidLevel[p.level] ?? 0.5;
}

// ---- the estimate ----------------------------------------------------------------------------------------------------

/**
 * The two facts a listing states plainly enough to cap a score before anyone has read it closely, as the
 * requirements `capsFor` reads: the years of experience it asks for, and a doctorate when its title says so.
 */
function listedRequirements(job: Pick<Job, 'title'>, f: JobFeatures): JobRequirement[] {
  const out: JobRequirement[] = [];
  if (f.years)
    out.push({ kind: 'experience', need: 'must', name: `${f.years}+ years`, quote: '', years: f.years });
  if (/\bph\.?\s?d\b|\bdoctoral\b/i.test(job.title))
    out.push({ kind: 'education', need: 'must', name: 'PhD', quote: job.title, degree: 'phd' });
  return out;
}

const PART_KEYS = ['skills', 'experience', 'education', 'level', 'goals'] as const;

export interface EstimateOptions {
  /** the requirements read from the posting, when it has been read closely once (for anyone) */
  requirements?: JobRequirement[] | null;
  /** how rare each word is among the open roles; a built-in default when absent */
  idf?: IdfTable;
  /**
   * 0 to 1: how close the student's lines and the posting are by an embedding, when the caller has one. Optional and
   * off by default everywhere: the estimate is whole without it.
   */
  similarity?: number;
}

export type EstimateJob = Pick<Job, 'title' | 'places'> &
  Partial<Pick<Job, 'team' | 'family' | 'level' | 'remote' | 'sponsorship' | 'degrees' | 'companyName'>>;

/**
 * The fit of one role for one student, estimated from the listing: `source` is the role's stored features, or its
 * posting's text, or nothing (the title and the listing's own fields are then all there is).
 */
export function estimateFit(
  job: EstimateJob,
  source: JobFeatures | string | null | undefined,
  profile: RoleProfile,
  o: EstimateOptions = {},
): Fit {
  const f =
    (typeof source === 'string' ? undefined : asJobFeatures(source)) ??
    jobFeaturesOf(job, typeof source === 'string' ? source : undefined);
  const reqs = o.requirements?.length ? o.requirements : undefined;
  const d = digestOf(profile);
  const skills = skillsPart(d, f, reqs);
  const parts: FitParts = {};
  if (skills.part !== undefined) parts.skills = skills.part;
  parts.experience = experiencePart(d, job, f, o.idf, o.similarity);
  const education = educationPart(profile, d, job, f, reqs);
  if (education !== undefined) parts.education = clamp(education, 0, 1);
  parts.level = levelPart(profile, job);
  const goals = goalsOf(job, profile);
  if (goals !== undefined) parts.goals = clamp(goals, 0, 1);

  const present = PART_KEYS.filter((k) => parts[k] !== undefined);
  const share = present.reduce((s, k) => s + FIT_WEIGHTS.parts[k], 0);
  const weights: FitParts = {};
  let sum = 0;
  for (const k of present) {
    const w = FIT_WEIGHTS.parts[k] / share;
    weights[k] = w;
    sum += w * parts[k]!;
  }
  const exact = Math.round(sum * 1e9) / 1e9;
  const raw = clamp(Math.round(100 * exact - FIT_WEIGHTS.missingMust * skills.missingMust), 0, 100);

  // how much the listing gives to go on: the less, the nearer the middle the estimate stays
  const S = ESTIMATE_WEIGHTS.shrink;
  const signals =
    (reqs ? 4 : 0) +
    Math.min(3, skills.named) +
    (f.words >= 200 ? 2 : f.words >= ESTIMATE_WEIGHTS.thinWords ? 1 : 0) +
    (job.level ? 1 : 0) +
    (job.family ? 1 : 0);
  const confidence = clamp(S.least + S.perSignal * signals, S.least, 1);
  const thin = !reqs && f.words < ESTIMATE_WEIGHTS.thinWords && skills.named < 2;
  const ceiling = thin ? ESTIMATE_WEIGHTS.ceiling.thin : ESTIMATE_WEIGHTS.ceiling.top;
  let score = Math.min(ceiling, Math.round(S.mid + (raw - S.mid) * confidence));
  const caps = capsFor(reqs ?? listedRequirements(job, f), profile, job);
  for (const c of caps) score = Math.min(score, FIT_WEIGHTS.caps[c.kind] ?? 100);
  score = clamp(score, 0, 100);
  return { score, raw, parts, weights, caps, band: bandOf(score), scale: 100, estimated: true };
}

/** Each role's estimate, for a list: the profile is read once. */
export function estimateAll<T extends EstimateJob>(
  jobs: { job: T; features?: unknown; requirements?: JobRequirement[] | null }[],
  profile: RoleProfile,
  o: Pick<EstimateOptions, 'idf'> = {},
): Fit[] {
  return jobs.map((j) =>
    estimateFit(j.job, asJobFeatures(j.features), profile, { requirements: j.requirements, idf: o.idf }),
  );
}

// ---- plan 48: one line of a posting against the student, in code ----------------------------------------------------------

/**
 * How well the student shows one thing a posting asks for, 0 to 1, as the estimate reads it: a skill by its name (in
 * a job line 1, a project or course 0.75, the skills list 0.35, and the skills a name implies), else a kind of work by
 * the words of their lines. Alternatives ("Python or R") count when any one is shown.
 */
export function profileCreditOf(profile: RoleProfile, name: string): number {
  return creditFor(digestOf(profile), name);
}

/** The words of the student's job lines, and of their projects and courses, one form each (`workWords`). */
export function profileWordsOf(profile: RoleProfile): {
  work: ReadonlySet<string>;
  project: ReadonlySet<string>;
} {
  const d = digestOf(profile);
  return { work: d.workWords, project: d.projectWords };
}

/**
 * Whether the student's degree and field fit a line about study: a degree at least the one asked (one they are still
 * working toward counts), and the field named, or one of its group when the line says "or related". A line that names
 * no field asks only for the degree.
 */
export function studyFits(profile: RoleProfile, line: string): boolean {
  const d = digestOf(profile);
  const studying = profile.level === 'student' || profile.level === 'new_grad';
  const asked = degreeAsked(line);
  const have = profile.degree ? DEGREE_RANK[profile.degree] : studying ? DEGREE_RANK.bachelor : -1;
  if (asked && DEGREE_RANK[asked] > have) return false;
  const fields = fieldsNamedIn(line);
  if (!fields.length) return have >= 0;
  if (!d.field) return false;
  if (fields.includes(d.field)) return true;
  return /\b(?:related|similar|equivalent|quantitative|technical)\b/i.test(line)
    ? fields.some((k) => FIELD_GROUP.get(k) === d.fieldGroup)
    : false;
}
