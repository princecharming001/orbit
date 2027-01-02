/**
 * The people an ask is after, as a sentence says them: "a data scientist or a lawyer", "chiefs of staff", "people in
 * marketing". Everything a role asks for is in the words, or there are none: a word Orbit cannot make a natural noun of
 * ("tech", "support staff"), or a list too long to read, is said as "fits that", never as less than was asked.
 */
import {
  type RoleSpec,
  readTitle,
  type SearchSeniority,
  singularTitle,
  type TitleFamily,
} from '@orbit/core/search';
import { FAMILY_LABELS } from '../peopleSearch';

/** Kinds of work whose label does not read right in a sentence ("people in customer"). */
const SAID: Partial<Record<TitleFamily, string>> = {
  legal: 'law',
  people_recruiting: 'recruiting',
  customer: 'customer success',
  military: 'the military',
};
/** Kinds of work named by the people in them: "founders", never "people in founders". */
export const PEOPLE_WORDS: ReadonlySet<TitleFamily> = new Set(['founder', 'executive', 'student', 'creator']);

/** A kind of work in plain words, as it reads mid-sentence ("recruiting"), never its internal key. */
export const familyWords = (f: TitleFamily) =>
  SAID[f] ?? FAMILY_LABELS[f].replace(/^./, (c) => c.toLowerCase());

/** One person and several: "a lawyer", "lawyers"; or where they are: "in marketing" for both. */
interface Noun {
  one: string;
  many: string;
  /** reads after "works" or "is", and after "person" */
  in?: 'works' | 'is';
}

/** What a role asks for, said of one person, of several, and as the people themselves. */
export interface Nouns {
  /** "is a lawyer", "works in marketing" */
  is: string;
  /** "are lawyers", "work in marketing" */
  are: string;
  /** "lawyer", "person in marketing" */
  person: string;
  /** "lawyers", "people in marketing" */
  people: string;
}

// ---------- words ----------

/** Short forms as they are written, whatever case they were typed in. */
const SHORT: Record<string, string> = Object.fromEntries(
  (
    'VP SVP EVP CEO CTO COO CFO CPO CMO CIO CISO CHRO PM TPM APM SWE SDE SRE MLE SDR BDR AE CSM GP LP MD RN EMT TA RA PI ' +
    'DJ MTS HR UX UI ML AI QA IT CS EE EECS PR VC PE IB MBA JD LLM EMBA MPH MFA EA GC NLP GTM SEO BD CPA CFA FP&A M&A R&D S&T PhD DevOps'
  )
    .split(' ')
    .map((w) => [w.toLowerCase(), w]),
);
Object.setPrototypeOf(SHORT, null);
/** Said as a word, not letter by letter. */
const SPOKEN = new Set(['SWE', 'CISO', 'EMBA']);

/** "a" or "an", by how the next word sounds: "an MBA", "a UX researcher", "a user researcher", "an hourly worker". */
export function withArticle(s: string): string {
  const w = /^[\p{L}\p{N}&]+/u.exec(s)?.[0] ?? '';
  const spelled = /^[A-Z&]{1,5}$/.test(w) && !SPOKEN.has(w);
  const vowel = spelled
    ? /^[AEFHILMNORSX]/.test(w)
    : /^(?:hon(?:or|est)|hour|heir)/i.test(w) ||
      (/^[aeiou]/i.test(w) && !/^(?:eu|uni(?![nm])|us[eua]|uti|ur[aeiou]|one\b|once)/i.test(w));
  return `${vowel ? 'an' : 'a'} ${s}`;
}

function pluralWord(w: string): string {
  if (/(?:^|[a-z])(?:man|woman)$/i.test(w) && !/human$/i.test(w)) return w.replace(/an$/i, 'en');
  if (/person$/i.test(w)) return w.replace(/person$/i, 'people');
  if (/[^aeiou]y$/.test(w)) return w.replace(/y$/, 'ies');
  return /(?:ch|sh|s|x|z)$/.test(w) ? `${w}es` : `${w}s`;
}

/** Words for a person at work that no ending gives away. */
const PERSON = new Set(
  (
    'vp svp evp ceo cto coo cfo cpo cmo cio ciso chro pm tpm apm swe sde sre mle sdr bdr ae csm gp lp md rn emt ta ra pi dj ' +
    'phd cpa cfa accountant consultant assistant attendant student agent president resident superintendent correspondent ' +
    'adjunct associate graduate candidate delegate advocate analyst intern partner principal fellow rep representative ' +
    'coach chef nurse pilot architect clerk guard sergeant captain marine judge dean professor scout angel athlete model ' +
    'host barista chair counsel cofounder co-founder founder alum grad major veteran dev attorney secretary ambassador ' +
    'surgeon scholar poet realtor expert pro lead executive freshman sophomore junior upperclassman underclassman trader ' +
    'technician physician musician librarian mathematician politician statistician dietitian electrician historian ' +
    'theologian comedian veterinarian clinician trustee employee volunteer person salesperson chairman chairwoman ' +
    'chairperson congressman congresswoman spokesperson cameraman tradesperson businessman businesswoman hygienist ' +
    'paralegal creative strategist quant generalist investigator entrepreneur'
  ).split(' '),
);
/** Words with the ending of a job that are none, or none by themselves. */
const NO_PERSON = new Set(
  (
    'career computer power water customer user paper center frontier cyber summer winter other minor order labor sector ' +
    'interior exterior senior behavior consumer number member matter computer newsletter later never under over after ' +
    'former super offer cancer weather color motor tumor error floor outdoor indoor door poor favor harbor ' +
    'server router semiconductor reactor hyper layer checklist career higher lower better'
  ).split(' '),
);
const isPerson = (w: string) => {
  const k = w.toLowerCase();
  return PERSON.has(k) || (!NO_PERSON.has(k) && k.length > 4 && /(?:er|or|ist|eer)$/.test(k));
};

/** A word that leads something, and needs to be told what: "a head of people", never "a head". */
const NEEDS_OF = /^(?:head|chief|member|officer|assistant to)$/i;
/** A lead of these is someone to sell to, not a person who leads. */
const LEAD_OF_ANOTHER_KIND = /\b(?:sales|marketing qualified|warm|hot|cold)\s+lead$/i;
const DANGLING = /\b(?:of|in|at|for|to|from|with|and|or|the|a|an)$/i;

/** A degree asked for by its name alone. */
const DEGREE: Record<string, string> = {
  mba: 'MBA',
  emba: 'EMBA',
  jd: 'JD',
  llm: 'LLM',
  mph: 'MPH',
  mfa: 'MFA',
};
Object.setPrototypeOf(DEGREE, null);

const regular = (s: string): Noun => ({ one: withArticle(s), many: pluralOf(s) });

/** Several of a job: its own noun changes, the one before "of" ("chiefs of staff"), else the last. */
function pluralOf(s: string): string {
  const m = /^(.+?)( (?:of|to|in|at|for) .+)$/i.exec(s);
  const [head, rest] = m ? [m[1]!, m[2]!] : [s, ''];
  return `${head.replace(/\S+$/, pluralWord)}${rest}`;
}

/** One to four plain words, with no list, number or punctuation in them ("member of technical staff"). */
const PLAIN_WORDS = /^\p{L}[\p{L}'’-]*(?: \p{L}[\p{L}'’-]*){0,3}$/u;
/** A word that makes it a sentence or a list, not a job: "founders who are engineers", "someone working on robots". */
const NOT_A_NAME =
  /\b(?:who|whom|whose|that|which|are|is|am|was|were|be|been|being|do|does|did|doing|done|have|has|had|having|work|works|worked|working|used|use|uses|using|know|knows|make|makes|making|build|builds|building|run|runs|running|i|me|my|mine|we|us|our|you|your|they|them|their|not|and|or|nor|but|with|without|from|into|on|about|than|like)\b/i;

/** How many, or which ones, said before the job and no part of it: "any engineers", "all of the recruiters". */
const HOW_MANY =
  /^(?:(?:any|some|all|every|each|few|many|more|most|other|another|several|both|the|these|those|a|an)(?: of)? )+/i;
/** What would turn the ask around, or is not about the job at all: never said as if it were. */
const NOT_ITS_START = /^(?:no|my|our|your|his|her|its|of|any|some|all|every|each)\b/i;

/** A job in the student's words as a noun; undefined when it does not make one. */
function titleNoun(said: string): Noun | undefined {
  const spaced = said.trim().replace(/\s+/g, ' ');
  const bare = spaced.replace(HOW_MANY, '');
  const t = (bare === spaced ? spaced : singularTitle(bare))
    .split(' ')
    .map((w) => SHORT[w.toLowerCase()] ?? w)
    .join(' ');
  const lower = t.toLowerCase();
  const year = /^class of ['’]?((?:20|19)?\d\d)s?$/.exec(lower)?.[1];
  if (year) {
    const at = `in the class of ${year.length === 2 ? `20${year}` : year}`;
    return { one: at, many: at, in: 'is' };
  }
  // whatever a role was read as, only a clean name of a job is ever put after "a" or made plural
  if (!PLAIN_WORDS.test(t) || NOT_A_NAME.test(t) || NOT_ITS_START.test(t) || DANGLING.test(t))
    return undefined;
  // "finance people" is a field, not a job title
  const field = /^(.+) (?:people|folks|person)$/i.exec(t)?.[1];
  const level = (field ?? t).toLowerCase();
  if (level === 'junior' || level === 'senior' || level === 'mid-level')
    return { one: `in a ${level} role`, many: `in ${level} roles`, in: 'works' };
  if (field && !DANGLING.test(field)) return { one: `in ${field}`, many: `in ${field}`, in: 'works' };
  // a class year, which core writes out as "senior student"
  const klass = /^(.*\b)?(freshman|sophomore|junior|senior|upperclassman|underclassman) student$/i.exec(t);
  if (klass) return regular(`${klass[1] ?? ''}${klass[2]}`);
  const degree = DEGREE[lower];
  if (degree)
    return { one: `${withArticle(degree)} student or graduate`, many: `${degree} students or graduates` };
  const head = /^(.+?) (?:of|to|in|at|for) .+$/i.exec(t)?.[1];
  const word = (head ?? t).split(' ').at(-1)!;
  if (LEAD_OF_ANOTHER_KIND.test(t)) return undefined;
  if (NEEDS_OF.test(word) ? !head : !isPerson(word) || (lower === 'lead' && !head)) return undefined;
  return regular(t);
}

// ---------- kinds of work ----------

const NOUN_OF: Partial<Record<TitleFamily, string>> = {
  product: 'PM',
  engineering: 'engineer',
  investing: 'investor',
  design: 'designer',
  banking: 'banker',
  consulting: 'consultant',
  people_recruiting: 'recruiter',
  legal: 'lawyer',
  research: 'researcher',
  founder: 'founder',
  executive: 'executive',
  student: 'student',
  creator: 'creator',
};

/** Everyone in a kind of work: "a recruiter", "in finance". */
function familyNoun(f: TitleFamily): Noun {
  const person = NOUN_OF[f];
  const at = `in ${familyWords(f)}`;
  return person ? regular(person) : { one: at, many: at, in: 'works' };
}

// ---------- levels ----------

/** The ask names a level, or several, beside the kind of work or alone ("senior engineers", "VPs"). */
export const hasLevel = (role: RoleSpec): boolean => !!role.seniority?.length || !!role.seniorityAtLeast;

/** The kind of work before "manager" or "intern": "legal intern", not "law intern". */
const WORK_BEFORE: Partial<Record<TitleFamily, string>> = {
  data_ml: 'data',
  legal: 'legal',
  policy_government: 'policy',
};
/** Work whose managers and leads go by other names: a "product manager" is a PM, a "sales lead" is a prospect. */
const NO_MANAGER: ReadonlySet<TitleFamily> = new Set([
  'product',
  'banking',
  'investing',
  'legal',
  'military',
]);
const NO_LEAD: ReadonlySet<TitleFamily> = new Set(['sales', 'banking', 'investing', 'legal', 'military']);
/** A level said before a job: "a senior engineer". */
const LEVEL_BEFORE: Partial<Record<SearchSeniority, string>> = {
  entry: 'junior',
  mid: 'mid-level',
  senior: 'senior',
};

/** Several levels that have one name together. */
const levelSet = (levels: readonly SearchSeniority[]) => [...levels].sort().join();
const EXECUTIVES = levelSet(['vp', 'c_level']);
const LEADERS = levelSet(['director_head', 'vp', 'c_level']);

/** Levels with no work beside them: "a director or a VP", "interns"; undefined when one has no name. */
function levelsAlone(levels: readonly SearchSeniority[]): Noun[] | undefined {
  if (levelSet(levels) === EXECUTIVES) return [regular('executive')];
  const out = levels.map((level): Noun | undefined => {
    const before = LEVEL_BEFORE[level];
    if (before) return { one: `in a ${before} role`, many: `in ${before} roles`, in: 'works' };
    if (level === 'intern' || level === 'student' || level === 'manager') return regular(level);
    if (level === 'director_head')
      return levels.length > 1
        ? regular('director')
        : { one: 'a director or head', many: 'directors or heads' };
    if (level === 'vp') return regular('VP');
    return level === 'c_level' ? regular('C-level executive') : undefined;
  });
  return out.every((n): n is Noun => !!n) ? out : undefined;
}

/** One level of one job as people say it; undefined when there is no natural way to. */
function levelNoun(
  levels: readonly SearchSeniority[],
  job: { title?: string; family?: TitleFamily },
): Noun | undefined {
  const { title, family } = job;
  if (family && !PEOPLE_WORDS.has(family)) {
    const short = WORK_BEFORE[family] ?? familyWords(family);
    if (levelSet(levels) === LEADERS && !NO_LEAD.has(family)) return regular(`${short} leader`);
    if (levelSet(levels) === EXECUTIVES)
      return { one: `an executive in ${familyWords(family)}`, many: `executives in ${familyWords(family)}` };
  }
  const [level, more] = levels;
  if (!level || more) return undefined;
  const before = LEVEL_BEFORE[level];
  if (title) {
    const plain = titleNoun(title);
    if (!plain || plain.in) return undefined;
    if (readTitle(title).seniority === level || (level === 'manager' && /\bmanager$/i.test(title)))
      return plain;
    return before ? regular(`${before} ${plain.one.replace(/^an? /, '')}`) : undefined;
  }
  if (!family || PEOPLE_WORDS.has(family)) return undefined;
  const work = familyWords(family);
  const short = WORK_BEFORE[family] ?? work;
  const person = NOUN_OF[family];
  switch (level) {
    case 'intern':
      return regular(`${short} intern`);
    case 'entry':
    case 'mid':
    case 'senior':
      return person
        ? regular(`${before} ${person}`)
        : { one: `in a ${before} ${short} role`, many: `in ${before} ${short} roles`, in: 'works' };
    case 'staff_lead':
      if (family === 'engineering') return regular('staff or lead engineer');
      return NO_LEAD.has(family) ? undefined : regular(`${short} lead`);
    case 'manager':
      return NO_MANAGER.has(family) ? undefined : regular(`${short} manager`);
    case 'director_head':
      return { one: `a director or head of ${work}`, many: `directors or heads of ${work}` };
    case 'vp':
      return regular(`VP of ${work}`);
    case 'c_level':
      return { one: `a C-level executive in ${work}`, many: `C-level executives in ${work}` };
    default:
      return undefined;
  }
}

// ---------- a role ----------

/** More jobs than this are not read out one by one. */
const JOBS_SAID = 3;

/** The role asks for something at all. */
export const asksWork = (r: RoleSpec | undefined): r is RoleSpec =>
  !!r && !!(r.founder || r.titles?.length || r.families?.length || hasLevel(r));

/**
 * The jobs a role asks for, any of them enough; undefined when some of it has no words. A kind of work beside titles
 * is a job of its own only when it was asked for whole (`broad`); otherwise it says where the titles belong.
 */
function jobsOf(role: RoleSpec): Noun[] | undefined {
  const titles = role.titles ?? [];
  const families = (role.families ?? []).filter(() => !titles.length || role.broad);
  if (hasLevel(role)) {
    if (role.seniorityAtLeast || role.founder || families.length + titles.length > 1) return undefined;
    const levels = role.seniority!;
    if (!titles.length && !families.length) return levelsAlone(levels);
    const one = levelNoun(levels, { title: titles[0], family: families[0] });
    return one && [one];
  }
  const work = [...families.map(familyNoun), ...titles.map(titleNoun)];
  // "technical founders" are both at once, which no list of jobs says
  if (role.founder && work.length && !role.either) return undefined;
  const all = role.founder ? [regular('founder'), ...work] : work;
  return all.length && all.every((n): n is Noun => !!n) ? all : undefined;
}

/** "a lawyer", "a director or a VP", "a founder, an engineer or a designer". */
const orJoin = (xs: string[]) =>
  xs.length < 3 ? xs.join(' or ') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`;

/** Everything a role asks for in words; undefined when words cannot say all of it. */
export function nounsOf(role: RoleSpec): Nouns | undefined {
  const jobs = jobsOf(role)?.filter((n, i, all) => all.findIndex((m) => m.one === n.one) === i);
  if (!jobs?.length || jobs.length > JOBS_SAID) return undefined;
  const works = jobs.every((n) => n.in === 'works');
  const people = (n: Noun) => (n.in ? `people ${n.many}` : n.many);
  const person = (n: Noun) => (n.in ? `person ${n.one}` : n.one.replace(/^an? /, ''));
  return {
    is: `${works ? 'works' : 'is'} ${orJoin(jobs.map((n) => n.one))}`,
    are: `${works ? 'work' : 'are'} ${orJoin(jobs.map((n) => n.many))}`,
    person: orJoin(jobs.map(person)),
    people: orJoin(jobs.map(people)),
  };
}

/**
 * The people of a role as a count says them, one and several: "engineering manager", "people in marketing". What no
 * noun says is still said: "engineers at that level", "people in that work", never just "engineers" or "people".
 */
export function roleWords(role: RoleSpec | undefined): { one: string; many: string } {
  if (!asksWork(role)) return { one: 'person', many: 'people' };
  const all = nounsOf(role);
  if (all) return { one: all.person, many: all.people };
  const { seniority: _s, seniorityAtLeast: _a, ...rest } = role;
  if (!hasLevel(role)) return { one: 'person in that work', many: 'people in that work' };
  const work = asksWork(rest) ? nounsOf(rest) : undefined;
  return {
    one: `${work?.person ?? 'person'} at that level`,
    many: `${work?.people ?? 'people'} at that level`,
  };
}
