/**
 * Plan 48: a posting read by rule, once per text and shared by every student, and each student matched against it in
 * code. No model call per student, and none per posting when the posting has the sections most do.
 *
 *   postingSections   the posting's own lists, by their headings ("Requirements", "Minimum qualifications", "What you
 *                     bring", "Nice to have", "Responsibilities", "What you'll do"), each line as it is written. Board
 *                     texts keep one line per list item (the readers turn `</li>` into a new line), with or without a
 *                     bullet mark. A heading may sit on its own line or lead its line ("Requirements: Python, SQL").
 *   requirementsOf    the requirements the score reads, from those lines: the skills each line names (one requirement
 *                     a skill, or one for all of them when the line accepts any one), the years asked, a degree, and
 *                     what the posting says of citizenship, clearance, sponsorship and graduation dates
 *   lineMet           whether the student's profile shows one line: a skill it names (with the skill words' synonyms
 *                     and what a skill implies), their degree and field, the years, or the words of their own lines
 *   answersFromPosting  the fixed answers the score's formula reads (`fitOf`), from those requirements and the parts the
 *                     estimate reads (the kind of experience, the education, the level); nothing is made up
 *
 * The posting's words are shown as it says them; only a long dash is made plain punctuation.
 */
import {
  type EstimateJob,
  estimateFit,
  type IdfTable,
  profileCreditOf,
  profileWordsOf,
  studyFits,
  workWords,
} from './estimate';
import { capsFor, FIT_WEIGHTS } from './fit';
import { roleLevel, yearsAsked } from './level';
import { levelAnswerOf } from './profileLevel';
import { knownSkill } from './skills';
import { skillKeyName, skillsNamedIn } from './skillWords';
import type {
  EducationAnswer,
  ExperienceAnswer,
  FitAnswers,
  Job,
  JobRequirement,
  LevelAnswer,
  PostingContent,
  PostingSections,
  RoleProfile,
  SkillAnswer,
} from './types';

/** Lines kept a list at most, and characters a line. */
export const POSTING_LIMITS = { ask: 16, nice: 10, work: 12, line: 400, intro: 700, full: 6000 } as const;

/**
 * What a heading leads: a list the posting asks for (`ask`; `ask2` for a heading that only sometimes does, such as
 * "Who you are", read only when the posting has no plainer one), one nice to have, the work, the role in prose, or
 * the rest.
 */
type Kind = 'ask' | 'ask2' | 'nice' | 'work' | 'role' | 'other';

/** Headings by what they lead. Read on the heading's own words, lower case, its trailing colon and note taken off. */
const HEADS: [Kind, RegExp][] = [
  [
    'nice',
    /^(preferred|bonus|nice[- ]to[- ]ha(ve|ves)|pluses|plus|extra credit|good to have|desired|desirable|it'?s a plus|even better|ideally|you might also have|we'?d love it if|additional qualifications|optional)\b/,
  ],
  [
    'ask',
    /^(requirements?|qualifications?|minimum|basic qualifications|required|what you('ll)? (need|bring|have)|what you will (need|bring)|what we('re)? look(ing)? for|what we('re)? seeking|what we require|must[- ]haves?|the ideal candidate|ideal candidate|key qualifications|what it takes|who we('re)? looking for|candidate requirements|job requirements|you should have|you will have|you bring|knowledge,? skills|skills (and|&) (experience|qualifications)|experience (and|&) (skills|qualifications)|education (and|&) experience)\b/,
  ],
  [
    'ask2',
    /^(who you are|about you|you have|you are|you might be|you may be|you('ll)? (be|thrive)|skills|your (background|experience|skills|profile|qualifications)|we('d)? (love|want) to hear from you|is this you|what makes you|experience|education|eligibility|what we value)\b/,
  ],
  [
    'work',
    /^(responsibilities|key responsibilities|core responsibilities|what you('ll)? (do|be doing|work on|own|achieve|get to do)|what you will (do|be doing|work on)|in this role|your role|role responsibilities|day[- ]to[- ]day|duties|job duties|essential (duties|functions)|your impact|the impact you('ll)? have|the impact you will have|you will|you('ll)? get to|what the job involves|the work|problems you('ll)? work on|how you('ll)? contribute|as an? .{0,40} you will)/,
  ],
  [
    'role',
    /^(about the (team (\+|and|&) )?(role|position|job|opportunity)|the role|role (overview|summary|description)|position (overview|summary|description)|overview|the opportunity|job (description|summary)|summary|the position)\b/,
  ],
  [
    'other',
    /^(benefits|perks|what we offer|about|who we are|equal|eeo|our (values|culture|mission|team|commitment)|why (join|us|work)|how to apply|to apply|the team|accommodation|privacy|disclaimer|additional information|applicant|in-office|life at|working at|compensation|pay|salary|base (pay|salary)|the (base )?(pay|salary)|hourly rate|stipend|location|work location|zone \d|referral|other notices|compliance|diversity|join us|team overview)\b/,
  ],
];

/** A line of prose about the list rather than a line of it ("We're looking for someone who meets ..."). */
const PROSE =
  /^(we('re| are| want| look| believe| value)?|if you|our|please|note|to be considered|candidates who|you don't need|don't meet|even if|at [A-Z]\w*,)\b/i;

/** A list mark at the start of a line: a dash, a bullet, a number. */
const BULLET = /^\s*(?:[-*•·▪●◦‣–]|\d{1,2}[.)])\s+/;
const NICE_LINE =
  /^(nice to have|preferred|bonus|a plus|plus:)|\b(is|are|would be) (a )?(plus|bonus|nice to have)\b|\(preferred\)|\bpreferred\.?$/i;

const plainQuotes = (s: string) => s.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');

/** The heading a line is, when it is one: what it leads, and what follows it on the same line. */
function headingOf(raw: string): { kind: Kind; rest: string } | undefined {
  const line = plainQuotes(raw.trim())
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*\*(.+?)\*\*/, '$1');
  if (!line || BULLET.test(raw)) return undefined;
  // "Requirements: Python and SQL", "Location: New York"
  const inline = /^([^:]{2,60}):\s*(.*)$/.exec(line);
  const head = (inline ? inline[1]! : line)
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/[*:]+$/, '')
    .trim();
  const words = head.split(/\s+/).length;
  if (words > (inline ? 8 : 9) || /[.!?]$/.test(head)) return undefined;
  // a whole sentence ending in a colon leads a list but names none ("This can translate to:"): not a heading
  const lower = head.toLowerCase();
  for (const [kind, re] of HEADS) if (re.test(lower)) return { kind, rest: inline ? inline[2]!.trim() : '' };
  return undefined;
}

/** A posting's long dash as plain punctuation: "Agency — You learn" as "Agency: You learn", "$54—$60" as "$54 to $60". */
export function plainDashes(line: string): string {
  return line
    .replace(/(\d)\s*—\s*(?=[$\d])/g, '$1 to ')
    .replace(/^([^—]{1,60}?)\s+—\s+/, (_, a: string) => (a.split(/\s+/).length <= 6 ? `${a}: ` : `${a}, `))
    .replace(/\s*—\s*/g, ', ');
}

const clip = (s: string, n: number) => {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const end = cut.lastIndexOf(' ');
  return `${(end > n * 0.6 ? cut.slice(0, end) : cut).replace(/[,;:]$/, '')}...`;
};

/** One list line as shown: its mark taken off, its spaces folded, long dashes plain, cut on a word. */
function itemOf(raw: string): string {
  return clip(plainDashes(raw.replace(BULLET, '').replace(/\s+/g, ' ').trim()), POSTING_LIMITS.line);
}

/** A paragraph's sentences, for a list written as one ("You have two years of Python. You know SQL."). */
const sentences = (p: string) =>
  p
    .split(/(?<=[.;!?])\s+(?=[A-Z])/)
    .map((x) => x.trim())
    .filter((x) => x.length > 8);

/** The posting's sections, read by rule from its text. */
export function postingSections(text: string | undefined | null): PostingSections {
  const out: PostingSections = { v: 1, ask: [], nice: [], work: [] };
  const lines = (text ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  // the lines under each heading, in order; lines before the first heading are under none
  const blocks: { kind?: Kind; lines: { text: string; bulleted: boolean }[] }[] = [{ lines: [] }];
  for (const line of lines) {
    const h = headingOf(line);
    if (h) {
      blocks.push({ kind: h.kind, lines: h.rest ? [{ text: h.rest, bulleted: false }] : [] });
      continue;
    }
    blocks[blocks.length - 1]!.lines.push({ text: line, bulleted: BULLET.test(line) });
  }
  // "Who you are" lists what the posting asks only when it has no plainer heading for it ("Minimum requirements")
  const plain = blocks.some((b) => b.kind === 'ask');
  for (const b of blocks) {
    const kind = b.kind === 'ask2' && !plain ? 'ask' : b.kind;
    if (kind !== 'ask' && kind !== 'nice' && kind !== 'work') continue;
    // a list with marks: the lines without one are prose about it
    const marked = b.lines.some((l) => l.bulleted);
    for (const l of b.lines) {
      if (marked && !l.bulleted && l.text.length > 90) continue;
      if (!l.bulleted && PROSE.test(plainQuotes(l.text))) continue;
      // a paragraph: a list of sentences where the posting asks, a description where it says the work
      const items =
        l.text.length > 260 && !l.bulleted
          ? kind === 'work'
            ? []
            : sentences(l.text).slice(0, 6)
          : [l.text];
      for (const item of items) {
        const shown = itemOf(item);
        // a line that only leads a list ("Key responsibilities include:", "This can translate to:")
        if (shown.length < 3 || (/:$/.test(shown) && !l.bulleted)) continue;
        const into = kind === 'ask' && NICE_LINE.test(shown) ? 'nice' : kind;
        if (!out[into].includes(shown)) out[into].push(shown);
      }
    }
  }
  out.ask = out.ask.slice(0, POSTING_LIMITS.ask);
  out.nice = out.nice.slice(0, POSTING_LIMITS.nice);
  out.work = out.work.slice(0, POSTING_LIMITS.work);
  // the first paragraph about the role: under its own heading, else under the work, else before any heading
  const para = (kinds: (Kind | undefined)[]) =>
    blocks
      .filter((b) => kinds.includes(b.kind))
      .flatMap((b) => b.lines)
      .find((l) => !l.bulleted && l.text.length >= 80)?.text;
  const intro =
    para(['role']) ??
    para(['work']) ??
    para([undefined]) ??
    lines.find((l) => l.length >= 80 && !BULLET.test(l));
  if (intro) out.intro = clip(plainDashes(intro), POSTING_LIMITS.intro);
  if (!out.ask.length && !out.nice.length && !out.work.length && lines.length)
    out.full = clip(lines.map(plainDashes).join('\n'), POSTING_LIMITS.full);
  return out;
}

/** Whether the posting has lists Orbit can match a student against without a model. */
export const hasSections = (s: PostingSections | undefined | null): boolean =>
  !!s && s.ask.length + s.nice.length > 0;

// ---- the requirements the score reads -----------------------------------------------------------------------------

/** Traits a resume line cannot show: never a requirement (as the close read always left them out). */
const SOFT =
  /\b(communicat\w*|collaborat\w*|teamwork|team player|interpersonal|curious|curiosity|ownership|self[- ]starter|detail[- ]oriented|attention to detail|fast learner|learn(ing)? (quickly|new)|ability to learn|passion\w*|growth mindset|problem[- ]solving|critical thinking|adaptab\w*|proactive|motivated|work ethic|sense of humou?r|humble|humility|empath\w*)\b/i;

/** Where and when the work is (a city, travel, the dates of a term): asked of everyone, not shown by a resume. */
const WHERE_WHEN =
  /\b(based in|relocat\w*|on[- ]?site|in[- ]office|travel|commut\w*|work from|available|availability|ability to (participate|commit|start|work (full|on))|start date|full[- ]time (internship|role)|time zone|authori[sz]ed to work|work authori[sz]ation)\b/i;

/** A line that accepts any one of the things it names. */
const ANY_OF = /\b(or|such as|e\.g\.?|like|one of|any of|similar|equivalent|for example|including)\b|\//i;

const STUDY =
  /\b(degree|bachelor'?s?|master'?s?|ph\.?\s?d|doctorate|undergraduate|graduate student|major(ing)?|pursuing|studying|enrolled|coursework|B\.?S\.?|B\.?A\.?|M\.?S\.?|MBA)\b/;
const CITIZEN = /\b(u\.?s\.? citizen(ship)?|citizen(ship)? (is )?required|must be a citizen)\b/i;
const CLEARANCE = /\b(security clearance|clearance (is )?required|active (secret|ts\/sci))\b/i;
const NO_SPONSOR =
  /\b(not|unable to|cannot|can't|no|without)\b[^.]{0,40}\bsponsor(ship)?\b|\bsponsorship (is )?not (available|offered)/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Products whose name makes "AI tools" a specific requirement and not a general one (as the close read held it). */
const AI_PRODUCT =
  /\b(cursor|copilot|claude|chatgpt|gpt|gemini|openai|v0|lovable|midjourney|langchain|hugging ?face|llama|bedrock|vertex)\b/i;
/** "Proficiency with AI tools", "uses AI coding agents daily": general use of AI tools, which no resume line shows. */
const GENERAL_AI =
  /\bAI[- ]?(?:powered |assisted |coding |productivity )?(?:tools?|tooling|assistants?|agents?|workflows?)\b|\bleverag\w+ AI\b|\buse of AI\b/i;

/** The years a line asks for: "3+ years of corporate finance ... experience", "2+ years in software". */
export function yearsOfLine(line: string): number | undefined {
  const n =
    yearsAsked(line) ??
    Number(
      /\b(\d{1,2})\s*(?:\+|plus|or more)?\s*(?:(?:-|–|to)\s*\d{1,2}\s*)?\+?\s*years?\b/i.exec(line)?.[1],
    );
  return n && n > 0 && n <= 25 ? n : undefined;
}

/** The skills a line names, by name: general use of AI tools is not one. */
function skillsOfLine(line: string): string[] {
  const general = GENERAL_AI.test(line) && !AI_PRODUCT.test(line);
  const out = [...skillsNamedIn(line).keys()]
    .map(skillKeyName)
    .filter((n) => !!n && !(general && /^(artificial intelligence|ai)$/i.test(n)));
  // the languages whose names are also words, as a posting writes them: "Go" and "R" in capitals, mid-line
  for (const [name, re] of SHORT_NAMES)
    if (re.test(line) && !out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name);
  return out;
}

/** "Experience with Go or Python", "Python or R": capitals, not at the start of a line, not "Go-to" or "R&D". */
const SHORT_NAMES: [string, RegExp][] = [
  ['Go', /(?<=\S\s+|[(,/]\s*)Go\b(?![-'’])/],
  ['R', /(?<=\S\s+|[(,/]\s*)R\b(?![&.'’-])/],
];

/** "graduating between December 2026 and June 2027", "2027 graduates": the window, as YYYY-MM. */
export function graduationWindow(line: string): { gradFrom?: string; gradTo?: string } | undefined {
  if (!/\bgraduat|\bclass of\b/i.test(line)) return undefined;
  const at = [
    ...line.matchAll(
      /\b(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+|(spring|summer|fall|autumn|winter)\s+)?(20\d\d)\b/gi,
    ),
  ];
  if (!at.length) return undefined;
  const ym = (m: RegExpMatchArray, end: boolean) => {
    const year = m[3]!;
    const month = m[1]
      ? MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)) + 1
      : m[2]
        ? { spring: 5, summer: 8, fall: 12, autumn: 12, winter: 12 }[m[2].toLowerCase()]!
        : end
          ? 12
          : 1;
    return `${year}-${String(month).padStart(2, '0')}`;
  };
  return { gradFrom: ym(at[0]!, false), gradTo: ym(at[at.length - 1]!, true) };
}

/**
 * The requirements one line gives the score: eligibility, a degree, the years asked, the skills it names; a line that
 * names no skill and asks for a kind of work is one requirement in its own words, shown by the student's lines.
 */
function requirementsOfLine(line: string, need: 'must' | 'nice'): JobRequirement[] {
  const quote = line;
  const out: JobRequirement[] = [];
  const grad = graduationWindow(line);
  if (grad)
    out.push({
      kind: 'eligibility',
      need,
      name: 'Graduation window',
      quote,
      eligibility: 'graduation_window',
      ...grad,
    });
  if (CLEARANCE.test(line))
    out.push({ kind: 'eligibility', need, name: 'Security clearance', quote, eligibility: 'clearance' });
  else if (CITIZEN.test(line))
    out.push({ kind: 'eligibility', need, name: 'US citizenship', quote, eligibility: 'citizenship' });
  if (NO_SPONSOR.test(line))
    out.push({
      kind: 'eligibility',
      need,
      name: 'No visa sponsorship',
      quote,
      eligibility: 'no_sponsorship',
    });
  if (out.length) return out;
  if (STUDY.test(line)) {
    const degree =
      /\bph\.?\s?d\b|\bdoctora/i.test(line) && !/\bbachelor|\bmaster|\bB\.?S\b|\bM\.?S\b/i.test(line)
        ? 'phd'
        : /\bmaster/i.test(line) && !/\bbachelor|\bB\.?S\b|\bundergrad/i.test(line)
          ? 'master'
          : /\bbachelor|\bB\.?S\b|\bB\.?A\b|\bundergrad|\bdegree\b/i.test(line)
            ? 'bachelor'
            : undefined;
    return [{ kind: 'education', need, name: clip(line, 80), quote, ...(degree ? { degree } : {}) }];
  }
  const years = yearsOfLine(line);
  const named = skillsOfLine(line);
  if (years) out.push({ kind: 'experience', need, name: `${years}+ years`, quote, years });
  if (named.length) {
    if (ANY_OF.test(line) || named.length === 1)
      out.push({
        kind: 'skill',
        need,
        name: named.slice(0, 6).join(' or '),
        quote,
        named: named.every(knownSkill),
      });
    else
      for (const n of named.slice(0, 4))
        out.push({ kind: 'skill', need, name: n, quote, named: knownSkill(n) });
    return out;
  }
  if (years || SOFT.test(line) || GENERAL_AI.test(line) || WHERE_WHEN.test(line)) return out;
  // a kind of work, in its own words: shown by the student's lines that do it
  const words = workWords(line);
  if (words.length >= 2) out.push({ kind: 'skill', need, name: clip(line, 80), quote, named: false });
  return out;
}

/** At most this many requirements for the score, the posting's must-haves first. */
export const MAX_POSTING_REQUIREMENTS = 14;

/**
 * What stands in for a posting's requirements when it has no lists and no read of them: the skills its text names,
 * the ones named twice or more as asked for, and the years it asks. Never kept as the posting's requirements.
 */
export function requirementsOfText(text: string): JobRequirement[] {
  const out: JobRequirement[] = [];
  const lines = text.split('\n').map((l) => l.trim());
  // the posting's own line that says it
  const lineOf = (re: (l: string) => boolean) => clip(plainDashes(lines.find(re) ?? ''), 200);
  const years = yearsAsked(text);
  if (years)
    out.push({
      kind: 'experience',
      need: 'must',
      name: `${years}+ years`,
      quote: lineOf((l) => yearsAsked(l) === years) || `${years}+ years`,
      years,
    });
  const named = [...skillsNamedIn(text).entries()]
    .filter(([k]) => !!skillKeyName(k))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  for (const [k, n] of named) {
    const name = skillKeyName(k);
    const quote = lineOf((l) => skillsNamedIn(l).has(k)) || name;
    out.push({ kind: 'skill', need: n >= 2 ? 'must' : 'nice', name, quote, named: knownSkill(name) });
  }
  return out;
}

/** The requirements the score reads from a posting's sections: what it asks for, then what is nice to have. */
export function requirementsOfSections(s: PostingSections): JobRequirement[] {
  const out: JobRequirement[] = [];
  for (const [list, need] of [
    [s.ask, 'must'],
    [s.nice, 'nice'],
  ] as const)
    for (const line of list) for (const r of requirementsOfLine(line, need)) out.push(r);
  // one requirement for each thing, the must first
  const seen = new Set<string>();
  return out
    .filter((r) => {
      const k = `${r.kind}|${r.name.toLowerCase()}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, MAX_POSTING_REQUIREMENTS);
}

// ---- one line against the student ------------------------------------------------------------------------------------

/** Whether the student's profile shows one line of a posting (no model). Eligibility they did not say is not shown. */
export function lineMet(profile: RoleProfile, line: string): boolean {
  const grad = graduationWindow(line);
  if (grad) {
    const g = profile.graduation;
    return !!g && (!grad.gradFrom || g >= grad.gradFrom) && (!grad.gradTo || g <= grad.gradTo);
  }
  if (CLEARANCE.test(line)) return false;
  if (CITIZEN.test(line)) return profile.eligibility.usCitizen === true;
  if (NO_SPONSOR.test(line)) return profile.eligibility.needsSponsorship === false;
  const named = skillsOfLine(line);
  const years = yearsOfLine(line);
  if (STUDY.test(line) && !named.length) return studyFits(profile, line);
  if (years && !named.length) return (profile.fullTimeMonths ?? 0) >= years * 12;
  if (named.length) {
    const shown = named.filter((n) => profileCreditOf(profile, n) > 0).length;
    const enough = ANY_OF.test(line) ? shown >= 1 : shown >= Math.ceil(named.length / 2);
    return enough && (!years || (profile.fullTimeMonths ?? 0) >= years * 12 || profile.level === 'student');
  }
  // a kind of work in the posting's words: most of its words are in the student's own lines
  const want = [...new Set(workWords(line))];
  if (want.length < 2) return false;
  const have = profileWordsOf(profile);
  const hit = want.filter((w) => have.work.has(w) || have.project.has(w)).length;
  return hit >= 2 && hit / want.length >= 0.6;
}

/** What the open role shows of a posting for one student: its lists, each line met or not, in its own words. */
export function postingContentOf(s: PostingSections, profile?: RoleProfile): PostingContent {
  const mark = (text: string) => (profile && lineMet(profile, text) ? { text, met: true } : { text });
  return {
    ask: s.ask.map(mark),
    nice: s.nice.map(mark),
    work: [...s.work],
    ...(s.intro ? { intro: s.intro } : {}),
    ...(s.full ? { full: s.full } : {}),
  };
}

/** The reason above the lists, from the facts: "Matches 4 of 6 listed requirements". */
export function postingReason(p: PostingContent | undefined): string | undefined {
  const asked = p?.ask.length ? p.ask : p?.nice;
  if (!asked?.length) return undefined;
  const met = asked.filter((l) => l.met).length;
  const what = p?.ask.length ? 'listed requirements' : 'things it lists as nice to have';
  return `Matches ${met} of ${asked.length} ${what}`;
}

// ---- the answers the score reads -------------------------------------------------------------------------------------

/** The nearest fixed answer to a part's value. */
function nearest<T extends string>(value: number, table: Record<T, number | undefined>): T {
  let best: T | undefined;
  let gap = Infinity;
  for (const [k, v] of Object.entries(table) as [T, number | undefined][]) {
    if (v === undefined) continue;
    const d = Math.abs(v - value);
    if (d < gap) {
      gap = d;
      best = k;
    }
  }
  return best!;
}

/**
 * A skill's credit (`profileCreditOf`) as the answer the formula reads: shown in work (by name 1, by the words of a
 * job line 0.8), in a project or course (0.75, or 0.6 by words), only listed (0.35), or not shown.
 */
export function skillAnswerOf(credit: number): SkillAnswer {
  if (credit >= 0.8) return 'work';
  if (credit >= 0.55) return 'project';
  if (credit > 0) return 'listed';
  return 'none';
}

export interface PostingRead {
  job: EstimateJob & Pick<Job, 'places'> & Partial<Pick<Job, 'level' | 'remote' | 'sponsorship'>>;
  /** the posting's text */
  text?: string;
  requirements: JobRequirement[];
  profile: RoleProfile;
  idf?: IdfTable;
  /** the reason line, when the caller has the posting's lines matched */
  reason?: string;
}

/**
 * The answers for one student and one posting, in code: each skill the requirements name, by where the student shows
 * it; the kind of experience, the education and the level as the estimate reads them, as the nearest fixed answer;
 * the caps from the requirements. No quote is invented: the answers carry none.
 */
export function answersFromPosting(r: PostingRead): FitAnswers {
  const { profile } = r;
  const skills: FitAnswers['skills'] = r.requirements
    .filter((q) => q.kind === 'skill')
    .map((q) => ({
      name: q.name,
      need: q.need,
      answer: skillAnswerOf(profileCreditOf(profile, q.name)),
      posting: q.quote,
    }));
  const level = r.job.level ?? roleLevel(r.job.title, r.text);
  const est = estimateFit({ ...r.job, ...(level ? { level } : {}) }, r.text ?? '', profile, {
    requirements: r.requirements.length ? r.requirements : undefined,
    idf: r.idf,
  });
  const experience: ExperienceAnswer = nearest(est.parts.experience ?? 0, FIT_WEIGHTS.experience);
  const education: EducationAnswer =
    est.parts.education === undefined ? 'unsaid' : nearest(est.parts.education, FIT_WEIGHTS.education);
  // a level the student ticked themselves is one they are looking at, whatever their dates say (as the estimate reads it)
  const levelAnswer: LevelAnswer =
    level && profile.wants.levels.includes(level)
      ? 'at'
      : (levelAnswerOf(profile.level, level) ?? nearest(est.parts.level ?? 0, FIT_WEIGHTS.level));
  return {
    skills,
    experience: { answer: experience },
    education: { answer: education },
    level: { answer: levelAnswer },
    caps: capsFor(r.requirements, profile, { ...r.job, ...(level ? { level } : {}) }),
    reason: r.reason ?? '',
    gaps: [],
  };
}
