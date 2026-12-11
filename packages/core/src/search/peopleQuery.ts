/**
 * What a people search box was given: a person's name ("Matthew Kwong", "Ellen B"), a company ("stripe"), or a
 * description of people ("math majors at berkeley", "berkeley alums at google", "cs grads 2025", "pm at meta in sf").
 *
 * People-search products split the two the same way: a fast rule-based tagger fills structured slots (school, field of
 * study, degree, class year, role, company, place) from a vocabulary, and only the text it cannot place goes to a
 * slower reader. This is that tagger. It runs as the student types, with no model and no network, so it is a pure
 * function: the school list, the student's companies and the names of their people come in through `ctx`.
 *
 * A name wins when the words could only be one: two or three name-like words with nothing a description is made of
 * ("Stripe Smith" is a person, though Stripe is a company and Smith a college). A single word the student has a person
 * by ("Berkeley", when someone is called Berkeley) is that person.
 */
import { FIELDS, fieldLabel } from './fields';
import { knownSchool } from './schools';
import type { Degree, SchoolSpec } from './spec';

export interface PeopleQueryCtx {
  /** the full school list; without it, well-known short names only (`knownSchool`) */
  schools?: { lookup(text: string): string | undefined };
  /** company names the student has people at, and well-known ones: "stripe" alone is a company */
  companies?: readonly string[];
  /** the names of the student's people: a word that is one of them is a name */
  names?: readonly string[];
}

export interface QuerySchool {
  /** canonical, as the school list names it */
  name: string;
  /** as typed, tidied: "Berkeley", "UC Berkeley", "MIT" */
  said: string;
}

export interface PeopleQuery {
  kind: 'name' | 'company' | 'description' | 'empty';
  schools: QuerySchool[];
  /** field keys (fields.ts) */
  fields: string[];
  degrees: Degree[];
  gradFrom?: number;
  gradTo?: number;
  /** "students", "undergrads", "go to": still in school */
  students: boolean;
  /** "alums", "grads", "alumni" */
  alumni: boolean;
  /** the word that named who they are, as said back: "majors", "grads", "alumni", "students" */
  noun?: string;
  /** as typed, tidied ("Google", "Jane Street") */
  companies: string[];
  /** "ex-Google", "former Stripe": the company is a past job */
  past: boolean;
  /** role words as typed, in the plural they are said back in ("engineers", "PMs") */
  roles: string[];
  places: string[];
  /** the text without its school, field, degree and year words: the role, company and place part, for a role reader */
  rest: string;
  /** words nothing here explains */
  unread: string[];
}

type Tag = 'edu' | 'role' | 'company' | 'place' | 'filler';

interface Tok {
  raw: string;
  low: string;
  tag?: Tag;
}

const DEGREE_WORDS: [RegExp, Degree, boolean][] = [
  // [word, degree, sure alone]
  [/^mbas?$/, 'mba', true],
  [/^(?:ph\.?d\.?s?|doctoral|doctorates?)$/, 'phd', true],
  [/^(?:masters|master's|meng|msc|m\.s\.?|ms)$/, 'masters', false],
  [/^(?:bachelors|bachelor's|bsc|b\.s\.?|bs|b\.a\.?|ba|undergrads?|undergraduates?)$/, 'undergrad', false],
];
const SURE_SHORT = /^(?:masters|master's|meng|bachelors|bachelor's|undergrads?|undergraduates?)$/;

/** Words that say who someone is by school: the noun they are said back with. */
const EDU_NOUNS: [RegExp, string, 'alumni' | 'students' | 'majors'][] = [
  [/^(?:alums?|alumni|alumnae|alumnus|alumna)$/, 'alumni', 'alumni'],
  [/^(?:grads?|graduates)$/, 'grads', 'alumni'],
  [/^students?$/, 'students', 'students'],
  [/^(?:majors?|majoring|majored)$/, 'majors', 'majors'],
  [/^minors?$/, 'minors', 'majors'],
];

/** Verbs that put a school or a field after them: "went to Berkeley", "studied math", "majored in econ". */
const SCHOOL_VERBS = /^(?:went|go|goes|going|attend|attends|attended|attending|graduated)$/;
const STUDY_VERBS = /^(?:studied|studying|study|studies|majored|majoring|degree|degrees)$/;

/** Role words, singular, with the plural said back where it is not just an "s". */
const ROLES: [string, string?][] = [
  ['software engineer'],
  ['engineering manager'],
  ['product manager'],
  ['product designer'],
  ['data scientist'],
  ['ml engineer'],
  ['venture capitalist'],
  ['account executive'],
  ['engineer'],
  ['swe', 'SWEs'],
  ['developer'],
  ['dev'],
  ['programmer'],
  ['pm', 'PMs'],
  ['apm', 'APMs'],
  ['designer'],
  ['recruiter'],
  ['founder'],
  ['cofounder', 'co-founders'],
  ['co-founder'],
  ['investor'],
  ['vc', 'VCs'],
  ['angel'],
  ['analyst'],
  ['consultant'],
  ['banker'],
  ['researcher'],
  ['scientist'],
  ['professor'],
  ['intern'],
  ['lawyer'],
  ['attorney'],
  ['marketer'],
  ['salesperson', 'salespeople'],
  ['ceo', 'CEOs'],
  ['cto', 'CTOs'],
  ['cfo', 'CFOs'],
  ['coo', 'COOs'],
  ['executive'],
  ['exec'],
  ['manager'],
  ['director'],
  ['vp', 'VPs'],
  ['partner'],
  ['associate'],
  ['teacher'],
  ['doctor'],
  ['physician'],
  ['nurse'],
  ['trader'],
  ['quant'],
  ['writer'],
  ['journalist'],
  ['operator'],
  ['advisor'],
  ['postdoc'],
];

interface RoleForm {
  words: string[];
  said: string;
}
const ROLE_FORMS: RoleForm[] = ROLES.flatMap(([one, many]) => {
  const plural = many ?? (/(?:s|sh|ch|x)$/.test(one) ? `${one}es` : `${one}s`);
  const said = many ?? plural;
  return [
    { words: plural.toLowerCase().split(' '), said },
    { words: one.split(' '), said },
  ];
}).sort((a, b) => b.words.length - a.words.length);

/** Words that join and fill: never a name, a school or a company on their own. */
const FILLER = new Set(
  "a an the all any every everyone anyone anybody people person folks who whom that which are is was were do does did i know my me our in at from of to for with and or & , + @ show find list get give see search look me some someone currently current now recent recently based near around who's that's working work works worked kids".split(
    ' ',
  ),
);
/** Words that end a company or a place after "at" or "in". */
const STOP = new Set(['in', 'at', 'from', 'who', 'that', 'and', ',', '@', 'based', 'with', 'class', 'near']);

/** Single words that are a school's short name and something else as often (a colour, a food, a surname). */
const AMBIGUOUS_SCHOOL = new Set([
  'brown',
  'rice',
  'smith',
  'howard',
  'temple',
  'citadel',
  'chapman',
  'drew',
  'union',
  'regis',
  'loyola',
  'cal',
  'ut',
  'bu',
  'gt',
  'uw',
]);

/** Short names said in capitals. */
const ACRONYMS = new Set(
  'mit nyu usc ucb ucla uci ucr ucsd ucsb ucsc asu unc umd uva uw ut bu gt byu rit rpi wpi ucf fiu fsu lsu tcu smu uga psu cmu lse ucl eth nus ubc uiuc sjsu tamu jhu uc hbs gsb upenn'.split(
    ' ',
  ),
);
const ACRONYM_FIX: Record<string, string> = { upenn: 'UPenn', uchicago: 'UChicago', umich: 'UMich' };

const FIELD_PHRASES = FIELDS.flatMap((f) => f.said.map((s) => ({ f, words: s.split(' ') }))).sort(
  (a, b) => b.words.length - a.words.length,
);

const NAME_LIKE = /^[\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*){0,3}$/u;

const cap = (w: string) => (w ? w[0]!.toUpperCase() + w.slice(1) : w);

/** A school as typed, in the capitals people write it in: "berkeley" is Berkeley, "uc berkeley" UC Berkeley. */
function saySchool(raw: string[]): string {
  if (raw.some((w) => /[A-Z]/.test(w))) return raw.join(' ');
  return raw
    .map(
      (w) =>
        ACRONYM_FIX[w] ?? (ACRONYMS.has(w) ? w.toUpperCase() : /^(?:of|and|at|the)$/.test(w) ? w : cap(w)),
    )
    .join(' ');
}

/** A company or a place as typed, with capitals when it was typed without: "jane street" is Jane Street. */
function sayName(raw: string[], short = false): string {
  const t = raw.join(' ');
  if (/[A-Z]/.test(t)) return t;
  if (short && t.length <= 3 && !t.includes(' ')) return t.toUpperCase();
  return raw.map(cap).join(' ');
}

function tokenize(text: string): Tok[] {
  return (
    text
      .replace(/@/g, ' @ ')
      .replace(/,/g, ' , ')
      .replace(/[?!;:]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      // a full stop ends the word, but "B.S." and "Ph.D." keep theirs
      .map((r) => (/^(?:[a-z]{1,2}\.){2,}$/i.test(r) ? r : r.replace(/\.+$/, '')))
      .filter(Boolean)
      .map((raw) => ({ raw, low: raw.toLowerCase() }))
  );
}

/** Reads a people search box's text into a name, a company or a description with its slots. */
export function readPeopleQuery(text: string, ctx: PeopleQueryCtx = {}): PeopleQuery {
  const t = text.trim().replace(/\s+/g, ' ');
  const out: PeopleQuery = {
    kind: 'empty',
    schools: [],
    fields: [],
    degrees: [],
    students: false,
    alumni: false,
    companies: [],
    past: false,
    roles: [],
    places: [],
    rest: '',
    unread: [],
  };
  if (!t || /^(https?:\/\/|www\.)/i.test(t)) return out;
  const toks = tokenize(t);
  const lookupSchool = (s: string) => {
    if (FILLER.has(s) || STOP.has(s)) return undefined;
    return ctx.schools?.lookup(s) ?? knownSchool(s);
  };
  const free = (i: number) => i >= 0 && i < toks.length && !toks[i]!.tag;
  const low = (i: number) => toks[i]?.low ?? '';
  const words = (from: number, n: number) => toks.slice(from, from + n).map((x) => x.low);
  const mark = (from: number, n: number, tag: Tag) => {
    for (let k = from; k < from + n; k++) toks[k]!.tag = tag;
  };
  const isRoleAt = (i: number) =>
    ROLE_FORMS.find((r) => r.words.every((w, k) => free(i + k) && low(i + k) === w));
  const isFieldAt = (i: number) =>
    FIELD_PHRASES.find((p) => p.words.every((w, k) => free(i + k) && low(i + k) === w));
  const degreeOf = (w: string) => DEGREE_WORDS.find(([re]) => re.test(w));

  // ---- the name check: a few name-like words with nothing a description is made of ----
  const vocab = (w: string) =>
    FILLER.has(w) ||
    STOP.has(w) ||
    /\d/.test(w) ||
    !!degreeOf(w) ||
    EDU_NOUNS.some(([re]) => re.test(w)) ||
    SCHOOL_VERBS.test(w) ||
    STUDY_VERBS.test(w) ||
    /^(?:ex-.*|former|formerly|ex)$/.test(w);
  const hasVocab =
    toks.some((x) => vocab(x.low)) ||
    toks.some((_, i) => !!isRoleAt(i)) ||
    toks.some((_, i) => {
      const f = isFieldAt(i);
      return !!f && !f.f.loose;
    });
  const nameLike = NAME_LIKE.test(t) && !hasVocab;
  const lowT = t.toLowerCase();
  const isPersonName =
    !!ctx.names?.length &&
    ctx.names.some((n) => {
      const ln = n.trim().toLowerCase();
      if (!ln) return false;
      if (ln === lowT) return true;
      // one word: the first or last word of someone's name ("Berkeley" when someone is Berkeley Hall)
      return !lowT.includes(' ') && ln.split(/\s+/).some((w) => w === lowT);
    });
  const fold = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9&]+/g, ' ')
      .trim();
  const companyWhole = ctx.companies?.find((c) => fold(c) === fold(t));
  if (nameLike || isPersonName) {
    const school = lookupSchool(lowT);
    if (isPersonName) return { ...out, kind: 'name', rest: t };
    // a lone "Brown" or "Rice" is someone's name before it is a school
    if (school && !AMBIGUOUS_SCHOOL.has(lowT)) {
      return {
        ...out,
        kind: 'description',
        schools: [{ name: school, said: saySchool(toks.map((x) => x.raw)) }],
        noun: 'alumni',
      };
    }
    if (companyWhole) return { ...out, kind: 'company', companies: [companyWhole], rest: t };
    return { ...out, kind: 'name', rest: t };
  }

  // ---- class year ----
  let yearAt = -1;
  let yearCue = false;
  for (let i = 0; i < toks.length; i++) {
    const w = low(i);
    const two = /^['’](\d{2})$/.exec(w);
    if (two) {
      out.gradFrom = out.gradTo = 2000 + Number(two[1]);
      mark(i, 1, 'edu');
      yearCue = true;
      continue;
    }
    if ((w === 'class' && low(i + 1) === 'of') || w === 'c/o') {
      const at = w === 'class' ? i + 2 : i + 1;
      const y = /^['’]?(\d{2}|\d{4})$/.exec(low(at));
      if (y) {
        const n = Number(y[1]);
        out.gradFrom = out.gradTo = n < 100 ? 2000 + n : n;
        mark(i, at - i + 1, 'edu');
        yearCue = true;
      }
      continue;
    }
    if (/^(?:19[5-9]\d|20[0-4]\d)$/.test(w) && yearAt < 0 && free(i)) yearAt = i;
  }

  // ---- fields of study ----
  for (let i = 0; i < toks.length; i++) {
    const hit = isFieldAt(i);
    if (!hit) continue;
    const n = hit.words.length;
    const next = low(i + n);
    const prev = low(i - 1);
    const prev2 = low(i - 2);
    const nounNext = EDU_NOUNS.some(([re]) => re.test(next)) || !!degreeOf(next);
    const verbBefore =
      STUDY_VERBS.test(prev) ||
      (prev === 'in' &&
        (STUDY_VERBS.test(prev2) || !!degreeOf(prev2) || EDU_NOUNS.some(([re]) => re.test(prev2))));
    // "physics teacher", "cs professor": a kind of work, said with its subject
    const roleNext = !!isRoleAt(i + n);
    if (hit.f.loose ? !(nounNext || verbBefore) : roleNext && !nounNext) continue;
    if (!out.fields.includes(hit.f.key)) out.fields.push(hit.f.key);
    mark(i, n, 'edu');
    if (verbBefore) {
      mark(i - 1, 1, 'edu');
      // "studied in", not "PhD in": the degree is read below
      if (prev === 'in' && !degreeOf(prev2)) mark(i - 2, 1, 'edu');
    }
    i += n - 1;
  }

  // ---- degrees ----
  for (let i = 0; i < toks.length; i++) {
    if (!free(i)) continue;
    const d = degreeOf(low(i));
    if (!d) continue;
    const [, degree, sure] = d;
    const near =
      low(i + 1) === 'in' ||
      toks[i + 1]?.tag === 'edu' ||
      toks[i - 1]?.tag === 'edu' ||
      EDU_NOUNS.some(([re]) => re.test(low(i + 1)));
    if (!sure && !SURE_SHORT.test(low(i)) && !near) continue;
    if (!out.degrees.includes(degree)) out.degrees.push(degree);
    if (/^undergrad/.test(low(i))) out.students = true;
    mark(i, 1, 'edu');
    // "PhD in physics" (the field read above took "in" when it was there)
    if (low(i + 1) === 'in' && free(i + 1) && toks[i + 2]?.tag === 'edu') mark(i + 1, 1, 'edu');
  }

  // ---- who they are by school: alums, grads, students, majors ----
  for (let i = 0; i < toks.length; i++) {
    if (!free(i)) continue;
    const e = EDU_NOUNS.find(([re]) => re.test(low(i)));
    if (!e) continue;
    const [, said, kind] = e;
    if (kind === 'alumni') out.alumni = true;
    if (kind === 'students') out.students = true;
    out.noun ??= said;
    mark(i, 1, 'edu');
    // "alumni of Stanford", "majoring in econ"
    if ((low(i + 1) === 'of' || low(i + 1) === 'from' || low(i + 1) === 'in') && free(i + 1))
      toks[i + 1]!.tag = 'filler';
  }
  if (!out.noun && out.fields.length) out.noun = 'majors';

  // ---- roles ----
  for (let i = 0; i < toks.length; i++) {
    const r = isRoleAt(i);
    if (!r) continue;
    if (!out.roles.includes(r.said)) out.roles.push(r.said);
    mark(i, r.words.length, 'role');
    i += r.words.length - 1;
  }

  // ---- schools ----
  const eduSoFar = () =>
    out.fields.length > 0 ||
    out.degrees.length > 0 ||
    out.alumni ||
    out.students ||
    out.gradFrom !== undefined ||
    yearCue;
  for (let i = 0; i < toks.length; i++) {
    if (!free(i)) continue;
    for (let n = Math.min(5, toks.length - i); n >= 1; n--) {
      const span = toks.slice(i, i + n);
      if (span.some((x, k) => !free(i + k) || FILLER.has(x.low) || STOP.has(x.low))) continue;
      const said = words(i, n).join(' ');
      const school = lookupSchool(said);
      if (!school) continue;
      const prev = low(i - 1);
      const viaVerb = prev === 'to' && SCHOOL_VERBS.test(low(i - 2));
      const prep = prev === 'at' || prev === '@' || prev === 'from' || prev === 'of' || viaVerb;
      // "brown", "rice": a school only when the words around it say so
      if (n === 1 && AMBIGUOUS_SCHOOL.has(said) && !(prep || eduSoFar())) continue;
      // "engineers at Berkeley": where they work, unless they are also said to be students or alumni
      if ((prev === 'at' || prev === '@') && out.roles.length && !eduSoFar()) continue;
      out.schools.push({ name: school, said: saySchool(span.map((x) => x.raw)) });
      mark(i, n, 'edu');
      if (prep) mark(i - 1, 1, 'edu');
      if (viaVerb) {
        mark(i - 2, 1, 'edu');
        if (/^(?:go|goes|going|attend|attends|attending)$/.test(low(i - 2))) out.students = true;
      }
      i += n - 1;
      break;
    }
  }
  // "studied at", "went to": the verb with its school
  for (let i = 0; i < toks.length; i++)
    if (free(i) && (SCHOOL_VERBS.test(low(i)) || STUDY_VERBS.test(low(i))) && out.schools.length)
      toks[i]!.tag = 'edu';

  // the year, now that it is clear the words are about school
  if (yearAt >= 0 && free(yearAt) && (eduSoFar() || out.schools.length)) {
    const y = Number(low(yearAt));
    const before = low(yearAt - 1);
    if (before === 'since' || before === 'after') out.gradFrom = before === 'after' ? y + 1 : y;
    else if (before === 'before') out.gradTo = y - 1;
    else out.gradFrom = out.gradTo = y;
    mark(yearAt, 1, 'edu');
    if (/^(?:since|after|before|in)$/.test(before) && free(yearAt - 1)) mark(yearAt - 1, 1, 'edu');
  }

  // ---- companies: "at X", "@ X", "ex-X", "former X", or a company the student knows ----
  for (let i = 0; i < toks.length; i++) {
    const w = low(i);
    if (!free(i)) continue;
    const ex = /^ex-(.+)$/.exec(toks[i]!.raw);
    if (ex?.[1]) {
      out.companies.push(sayName([ex[1]]));
      out.past = true;
      mark(i, 1, 'company');
      continue;
    }
    if (w === 'former' || w === 'formerly' || w === 'ex') {
      out.past = true;
      toks[i]!.tag = 'filler';
      continue;
    }
    if (w !== 'at' && w !== '@') continue;
    let j = i + 1;
    while (j < toks.length && free(j) && !STOP.has(low(j)) && j - i <= 4) j++;
    if (j === i + 1 || /^(?:my|the|a|an|work|home|least|all)$/.test(low(i + 1))) continue;
    out.companies.push(sayName(toks.slice(i + 1, j).map((x) => x.raw)));
    toks[i]!.tag = 'filler';
    mark(i + 1, j - i - 1, 'company');
    i = j - 1;
  }
  if (ctx.companies?.length) {
    const hay = (from: number, n: number) => toks.slice(from, from + n);
    for (let i = 0; i < toks.length; i++)
      for (let n = Math.min(4, toks.length - i); n >= 1; n--) {
        const span = hay(i, n);
        if (span.some((_, k) => !free(i + k))) continue;
        const said = fold(span.map((x) => x.low).join(' '));
        if (said.length < 3) continue;
        const known = ctx.companies.find((c) => fold(c) === said);
        if (!known) continue;
        out.companies.push(known);
        mark(i, n, 'company');
        i += n - 1;
        break;
      }
  }

  // ---- places: "in SF", "based in New York" ----
  for (let i = 0; i < toks.length; i++) {
    const w = low(i);
    if (!free(i) && toks[i]!.tag !== 'filler') continue;
    if (w !== 'in' && w !== 'near' && w !== 'around') continue;
    let j = i + 1;
    while (j < toks.length && free(j) && !STOP.has(low(j)) && j - i <= 4) j++;
    if (j === i + 1 || /^(?:my|the|a|an)$/.test(low(i + 1))) continue;
    out.places.push(
      sayName(
        toks.slice(i + 1, j).map((x) => x.raw),
        true,
      ),
    );
    toks[i]!.tag = 'filler';
    mark(i + 1, j - i - 1, 'place');
    i = j - 1;
  }

  for (const x of toks) if (!x.tag && FILLER.has(x.low)) x.tag = 'filler';
  out.unread = toks.filter((x) => !x.tag).map((x) => x.raw);
  // the rest, without joining words left hanging at either end ("at" once "Berkeley" is gone)
  const rest = toks.filter((x) => x.tag !== 'edu').map((x) => x.raw);
  const lead = (w: string | undefined) => !!w && /^(?:,|and|or|of|who|that|with|are|is|&)$/i.test(w);
  const tail = (w: string | undefined) => !!w && /^(?:,|and|or|at|from|of|in|who|that|with|@|&)$/i.test(w);
  while (lead(rest[0])) rest.shift();
  while (tail(rest.at(-1))) rest.pop();
  out.rest = rest.join(' ').replace(/\s+,/g, ',');

  const described =
    eduSoFar() ||
    out.schools.length > 0 ||
    out.roles.length > 0 ||
    out.places.length > 0 ||
    out.companies.length > 0;
  out.kind = described ? 'description' : 'name';
  if (out.kind === 'name') out.rest = t;
  return out;
}

/** Whether a reading names anything about school: a school, a field, a degree, a class year, students or alumni. */
export function asksAboutSchool(q: PeopleQuery): boolean {
  return (
    q.schools.length > 0 ||
    q.fields.length > 0 ||
    q.degrees.length > 0 ||
    q.gradFrom !== undefined ||
    q.gradTo !== undefined ||
    q.students
  );
}

/**
 * The school block a search runs: the schools named (any school when none is), the fields, degrees and class years.
 * Undefined when the words name nothing about school, or only "alumni" (whose school is the student's own).
 */
export function schoolSpecOf(q: PeopleQuery, year = new Date().getFullYear()): SchoolSpec | undefined {
  if (!asksAboutSchool(q)) return undefined;
  const s: SchoolSpec = { names: [...new Set(q.schools.map((x) => x.name))] };
  if (q.fields.length) s.fields = [...q.fields];
  if (q.degrees.length) s.degree = [...q.degrees];
  if (q.gradFrom !== undefined) s.gradFrom = q.gradFrom;
  if (q.gradTo !== undefined) s.gradTo = q.gradTo;
  // still in school: they finish this year or later
  if (q.students && s.gradFrom === undefined && s.gradTo === undefined) s.gradFrom = year;
  return s;
}

const DEGREE_NOUN: Record<Degree, string> = {
  mba: 'MBAs',
  phd: 'PhDs',
  masters: "master's students",
  undergrad: 'undergrads',
  high_school: 'high schoolers',
};

const list = (xs: string[], joiner = 'or') =>
  xs.length > 1 ? `${xs.slice(0, -1).join(', ')} ${joiner} ${xs.at(-1)}` : (xs[0] ?? '');

/**
 * A description said back in a few words, as a group of people: "Berkeley math majors", "Berkeley alumni at Google",
 * "CS grads, class of 2025", "PMs at Meta in SF". Empty for a name or a company.
 */
export function sayPeopleQuery(q: PeopleQuery, year = new Date().getFullYear()): string {
  if (q.kind !== 'description') return '';
  const school = list(q.schools.map((s) => s.said));
  const field = list(q.fields.map(fieldLabel), 'and');
  const roles = list(q.roles);
  const degree = q.degrees.length ? list(q.degrees.map((d) => DEGREE_NOUN[d])) : '';
  const eduNoun =
    degree ||
    (q.noun === 'majors' && !q.fields.length ? '' : q.noun) ||
    (q.students || (q.gradFrom ?? 0) > year
      ? 'students'
      : q.fields.length
        ? 'majors'
        : q.schools.length || q.alumni
          ? 'alumni'
          : '');
  const said = q.noun !== undefined || !!degree;
  // "Stanford engineers": a role names the group when no school word did
  const noun = roles && !said ? roles : eduNoun;
  let out = [school, field, noun].filter(Boolean).join(' ');
  if (roles && said) out = `${out}, ${roles}`;
  if (!out) out = roles || 'people';
  if (q.companies.length) out += ` ${q.past ? 'formerly at' : 'at'} ${list(q.companies)}`;
  if (q.places.length) out += ` in ${list(q.places)}`;
  const { gradFrom: from, gradTo: to } = q;
  if (from !== undefined && from === to) out += `, class of ${from}`;
  else if (from !== undefined && to !== undefined) out += `, class of ${from} to ${to}`;
  else if (from !== undefined) out += `, class of ${from} or later`;
  else if (to !== undefined) out += `, class of ${to} or earlier`;
  return out;
}

/** The empty answer to a description: "No Berkeley math majors in your people yet". */
export function noOneLine(q: PeopleQuery, year?: number): string {
  const said = sayPeopleQuery(q, year);
  return said ? `No ${said} in your people yet` : '';
}
