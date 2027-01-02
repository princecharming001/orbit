/**
 * What the Map's search box understands beyond a name or a company (plan: Map UX audit MP-05, MP-12): "software
 * engineer at Stripe", "Cornell alumni at Figma", "product manager", "recruiter" read as a search for people in the
 * student's own network, and a misspelt name or company ("Zra Fischer") answered with "Did you mean Zara Fischer?".
 *
 * Nothing here is a new reader. The sentence goes through the rules reader the chat and Find people already use
 * (chat/agent/searchCompile `compileSearch`) and runs on the same engine (core/search `runSpec` over the same
 * documents as network search), with no model and no LinkedIn lookups: the Map's box answers as the student types, so
 * it never waits on either.
 */
import type { Organization, Person, User } from '@orbit/core';
import { hasRealName, normalizeCompany } from '@orbit/core';
import {
  lintSpec,
  noOneLine,
  type PeopleQuery,
  type QuerySpec,
  readPeopleQuery,
  runSpec,
  type SchoolIndex,
  sayPeopleQuery,
  schoolSpecOf,
  type TitleFamily,
} from '@orbit/core/search';
import { compileSearch } from '../chat/agent/searchCompile';
import { COMMON_COMPANIES, SENTENCE_COMPANIES } from '../data/companies';
import { loadWorld } from './networkSearch/docs';
import { FAMILY_LABELS } from './peopleSearch';

/** A sentence the Map reads as a search for people. */
export interface MapAsk {
  spec: QuerySpec;
  /** how it was read, in a few words: "Berkeley math majors", "engineers at Stripe", "Cornell alumni at Figma" */
  reading: string;
  /** the answer when no one matches, when the reading is a group of people: "No Berkeley math majors in your people yet" */
  empty?: string;
  /** the school as said ("Berkeley"), when one was named: "4 went to Berkeley, but their major is not on file" */
  school?: string;
}

/** A family as a person would say it ("recruiting", not "recruiting and people"). */
const SAID: Partial<Record<TitleFamily, string>> = { people_recruiting: 'recruiting' };
const FAMILY_WORDS_OF = (f: TitleFamily) =>
  SAID[f] ?? (FAMILY_LABELS[f] ?? f.replace(/_/g, ' ')).toLowerCase();

/** Several of a job: "data scientists". A field's own name ("sales", "growth") has no plural. */
const pluralOf = (title: string) => (/(?:s|growth|legal|healthcare)$/i.test(title) ? title : `${title}s`);

/** A level asked for with no kind of work beside it, as a student says it. */
const LEVEL_SAID: Record<string, string> = {
  director_head: 'directors',
  vp: 'VPs',
  c_level: 'executives',
  entry: 'people starting out',
  mid: 'mid level people',
  senior: 'senior people',
  staff_lead: 'leads',
};

/** The words a reading is said in, from what the spec asks. */
export function readingOf(spec: QuerySpec): string {
  // "Cornell alumni, engineering at Stripe in New York": who they are, what they do and where
  const who: string[] = [];
  for (const s of spec.schools ?? []) who.push(`${s.names.join(' or ')} alumni`);
  if (spec.relationship?.alumOfMySchool) who.push('alumni of your school');
  const what: string[] = [];
  for (const p of spec.positions ?? []) {
    // a job named by its title is said as that, not as the kind of work it is in
    const jobs = p.role?.titles?.length
      ? p.role.titles.filter((t) => t !== 'founder').map(pluralOf)
      : !p.role?.families?.length
        ? (p.role?.seniority ?? []).map((l) => LEVEL_SAID[l] ?? pluralOf(l.replace(/_/g, ' ')))
        : p.role.families.map((f) =>
            p.role?.seniority?.length
              ? `${FAMILY_WORDS_OF(f)} ${p.role.seniority.map((l) => pluralOf(l.replace(/_/g, ' '))).join(' or ')}`
              : FAMILY_WORDS_OF(f),
          );
    const role = [p.role?.founder ? 'founders' : '', ...jobs].filter(Boolean).join(' or ');
    const at = p.company?.names?.length ? `at ${p.company.names.map(tidyCompany).join(' or ')}` : '';
    // a company with no role: "people at Stripe"
    what.push(
      [role || (at && !who.length ? 'people' : ''), at, p.company?.yc ? 'YC' : ''].filter(Boolean).join(' '),
    );
  }
  let out = who.join(', ');
  for (const w of what.filter(Boolean))
    out = out ? (w.startsWith('at ') ? `${out} ${w}` : `${out}, ${w}`) : w;
  // "in sf" is SF
  const place = (n: string) => (n.length <= 3 ? n.toUpperCase() : n);
  for (const pl of spec.places ?? [])
    out = [out, `in ${pl.names.map(place).join(' or ')}`].filter(Boolean).join(' ');
  // words people must say about themselves: "astronaut at Stripe" reads as "astronaut at Stripe"
  const words = spec.keywords?.terms.map((w) => w.replace(/"/g, '')).join(', ');
  if (words) {
    const stripe = out.match(/^(people )?(at .*)$/);
    out = stripe ? `${words} ${stripe[2]}` : [out, words].filter(Boolean).join(', ');
  }
  return out;
}

/** The squashed form two company names are compared in: letters and digits only, one space between words. */
const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9&]+/g, ' ')
    .trim();

/**
 * "Stripe engineers", "Google PMs": the company is named without "at". The longest of the student's own companies
 * (and well-known ones) that stands as whole words in the sentence.
 */
function companyNamedIn(text: string, known: readonly string[]): string | undefined {
  const hay = ` ${fold(text)} `;
  let best: string | undefined;
  for (const name of known) {
    const n = fold(normalizeCompany(name) || name);
    if (n.length < 3 || !hay.includes(` ${n} `)) continue;
    if (!best || n.length > fold(best).length) best = name;
  }
  return best;
}

/** Words before "at Stripe" that name no role and narrow nothing: "people at Stripe", "who works at Stripe". */
const FILLER = new Set(
  'a an the all any every everyone anyone anybody people person persons folks staff team teams employee employees who whom that works work worked working working are is do does i know my me our contacts connections friends others other some someone'.split(
    ' ',
  ),
);

/**
 * A word the rules do not know before "at Stripe" ("astronaut at Stripe") is a word the people must say about
 * themselves, so the search finds nobody rather than listing everyone at Stripe.
 */
function unreadWordsBeforeAt(t: string, spec: QuerySpec): string[] {
  const at = t.search(/\s+at\s+/i);
  if (at <= 0) return [];
  if (spec.positions?.some((p) => p.role?.families?.length || p.role?.titles?.length || p.role?.founder))
    return [];
  if (spec.schools?.length || spec.relationship?.alumOfMySchool || spec.keywords?.terms.length) return [];
  return t
    .slice(0, at)
    .toLowerCase()
    .split(/[^a-z0-9+#&.-]+/)
    .filter((w) => w.length > 1 && !FILLER.has(w) && !/^(alum|alums|alumni|alumnae)$/.test(w));
}

/** The rules reader's reading of a sentence with no school in it: a role, a company, a place, alumni. */
function readRoles(t: string, companies: readonly string[]): QuerySpec | undefined {
  const spec = compileSearch(t, { any: true });
  if (!spec) return undefined;
  const wantsAlumni = /\b(alum|alums|alumni|alumnae)\b/i.test(t);
  // "alumni at Figma": the student's own school, when the sentence names none
  if (wantsAlumni && !spec.schools?.length && !spec.relationship?.alumOfMySchool)
    spec.relationship = { ...spec.relationship, alumOfMySchool: true };
  // a company named without "at"
  const named = spec.positions?.some((p) => p.company?.names?.length || p.company?.yc)
    ? undefined
    : companyNamedIn(t, [...companies, ...SENTENCE_COMPANIES]);
  if (named) {
    const [first, ...rest] = spec.positions ?? [];
    spec.positions = [{ ...first, company: { ...first?.company, names: [named] } }, ...rest];
  }
  const unread = unreadWordsBeforeAt(t, spec);
  // quoted: the search engine keeps an unquoted word as a ranking hint when the sentence also names a company
  if (unread.length) spec.keywords = { terms: [`"${unread.join(' ')}"`], need: 'must' };
  return spec;
}

/** What the student can pass so the box reads more: the full school list (else well-known short names only). */
export interface MapReadOpts {
  schools?: Pick<SchoolIndex, 'lookup'>;
}

/**
 * Whether `text` reads as a search for people ("math majors at berkeley", "software engineer at Stripe", "Cornell
 * alumni at Figma", "cs grads 2025", "recruiter"), and as which. Undefined for a name, a company, a link or anything the
 * rules cannot read. `companies`: the student's own companies, so "Stripe engineers" finds the company without an "at".
 *
 * The school part (school, field of study, degree, class year) is read by core `readPeopleQuery`; the rest of the
 * sentence (a role, a company, a place) by the chat's rules reader, as before.
 */
export function parseMapQuery(
  text: string,
  companies: readonly string[] = [],
  opts: MapReadOpts = {},
): MapAsk | undefined {
  const t = text.trim().replace(/\s+/g, ' ');
  if (t.length < 2 || /^(https?:\/\/|www\.)/i.test(t)) return undefined;
  const read = readPeopleQuery(t, {
    schools: opts.schools,
    companies: [...companies, ...SENTENCE_COMPANIES],
  });
  const school = read.kind === 'description' ? schoolSpecOf(read) : undefined;
  // every word explained: the reading says them back as a group of people ("alumni" alone is the student's own
  // school's, which the rules reader says better)
  const whole = read.kind === 'description' && !read.unread.length && !(read.alumni && !read.schools.length);
  const said = whole ? sayPeopleQuery(read) : '';
  const schoolSaid = read.schools.length ? read.schools.map((x) => x.said).join(' or ') : undefined;
  if (school) {
    const rest = read.rest ? readRoles(read.rest, companies) : undefined;
    const spec: QuerySpec = { ...rest, ask: t, schools: [school] };
    // "alumni" beside a named school is that school's alumni, not the student's own
    if (spec.relationship?.alumOfMySchool) {
      const { alumOfMySchool: _, ...relationship } = spec.relationship;
      if (Object.keys(relationship).length) spec.relationship = relationship;
      else delete spec.relationship;
    }
    const eduOnly: PeopleQuery = { ...read, roles: [], companies: [], places: [], past: false };
    const reading = said || [sayPeopleQuery(eduOnly), rest ? readingOf(rest) : ''].filter(Boolean).join(', ');
    return {
      spec,
      reading,
      ...(said ? { empty: noOneLine(read) } : {}),
      ...(schoolSaid ? { school: schoolSaid } : {}),
    };
  }
  if (t.length < 3) return undefined;
  const spec = readRoles(t, companies);
  if (!spec) return undefined;
  const reading = said || readingOf(spec);
  if (!reading) return undefined;
  const empty = said
    ? noOneLine(read)
    : spec.relationship?.alumOfMySchool
      ? `No ${reading} in your people yet`
      : '';
  return { spec, reading, ...(empty ? { empty } : {}) };
}

/**
 * The people a school search could not settle, in a line: "4 people went to Berkeley, but their major is not on
 * file." With no school named ("CS grads"), what is on file is a school.
 */
export function unsureLine(n: number, school: string | undefined, missing = 'major'): string {
  const who = n === 1 ? '1 person' : `${n} people`;
  const are = / and /.test(missing) ? 'are' : 'is';
  return school
    ? `${who} went to ${school}, but their ${missing} ${are} not on file.`
    : `${who} ${n === 1 ? 'has' : 'have'} a school on file, but not their ${missing}.`;
}

/** The most people one search lists. */
export const MAP_FOUND_MAX = 60;

export interface MapFound {
  /** best match first */
  ids: string[];
  /**
   * people who fit the school asked but whose major or class year is not on file ("went to Berkeley, major unknown"):
   * never listed as matches, only counted and offered
   */
  unsure?: string[];
  /** what is not on file for them: "major", "class year", "major and class year" */
  missing?: string;
}

/**
 * The people in the student's network a Map search matches: those the engine is sure of or finds likely from what they
 * say about themselves; people it could only guess at are left out. `visible`: only people the map draws.
 */
export async function findMapPeople(
  user: Pick<User, 'id' | 'school'>,
  ask: MapAsk,
  visible?: ReadonlySet<string>,
): Promise<MapFound> {
  const linted = lintSpec(ask.spec, { router: true });
  if (linted.error) return { ids: [] };
  const world = await loadWorld(user);
  world.ctx.noJudge = true;
  const result = runSpec(linted.spec, world.docs, world.ctx, {});
  const shown = result.rows.filter((r) => !visible || visible.has(r.id));
  const ids = shown.filter((r) => r.band === 'strong' || r.band === 'likely').map((r) => r.id);
  // a school matched and only a detail of it is unknown: every unknown must check is a school's missing detail
  const unsureRows = shown.filter(
    (r) =>
      r.band === 'unchecked' &&
      r.partial &&
      r.checks.every(
        (c) => c.need !== 'must' || c.answer !== 'unknown' || (c.key.startsWith('school:') && c.missing),
      ),
  );
  const missing = unsureRows[0]?.checks.find((c) => c.key.startsWith('school:') && c.missing)?.missing;
  return {
    ids: ids.slice(0, MAP_FOUND_MAX),
    ...(unsureRows.length ? { unsure: unsureRows.map((r) => r.id).slice(0, MAP_FOUND_MAX), missing } : {}),
  };
}

/** Edit distance with a swap of two neighbouring letters counted as one change ("Stirpe" is one off "Stripe"). */
export function editDistance(a: string, b: string, max = 3): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = a.length;
  const n = b.length;
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, prev2[j - 2]! + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[n]!;
}

export interface Guess {
  kind: 'person' | 'company';
  id: string;
  label: string;
}

/** How many letters may differ for a word of this length: short words give no room to guess. */
const room = (len: number) => (len < 4 ? 0 : len < 8 ? 1 : 2);

/**
 * "Did you mean Zara Fischer?": the people and companies a misspelling is one or two letters from, nearest first, at
 * most `limit`. Only people with a real name; a single word is compared with each name's own words too ("Fischr").
 * Nothing for something that is no misspelling of anything the student has.
 */
export function didYouMean(
  query: string,
  people: readonly Person[],
  orgs: readonly Organization[],
  limit = 3,
): Guess[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (q.length < 4) return [];
  const qOrg = normalizeCompany(query);
  const one = !q.includes(' ');
  const found: (Guess & { d: number; tie: number })[] = [];
  const near = (a: string, b: string) => {
    const r = room(Math.min(a.length, b.length));
    if (!r) return undefined;
    const d = editDistance(a, b, r);
    return d >= 1 && d <= r ? d : undefined;
  };
  for (const p of people) {
    if (!p.isHuman || p.hiddenAt || !hasRealName(p)) continue;
    const name = p.displayName.toLowerCase();
    let d = near(q, name);
    if (d === undefined && one) {
      for (const w of name.split(/\s+/)) {
        const dw = near(q, w);
        if (dw !== undefined && (d === undefined || dw < d)) d = dw;
      }
    }
    if (d !== undefined) found.push({ kind: 'person', id: p.id, label: p.displayName, d, tie: p.strength });
  }
  const seen = new Set<string>();
  for (const o of orgs) {
    if (!o.nameNormalized || seen.has(o.nameNormalized)) continue;
    seen.add(o.nameNormalized);
    const d = qOrg ? near(qOrg, o.nameNormalized) : undefined;
    if (d !== undefined) found.push({ kind: 'company', id: o.id, label: o.name, d, tie: 0 });
  }
  found.sort((a, b) => a.d - b.d || b.tie - a.tie || a.label.localeCompare(b.label));
  return found.slice(0, limit).map(({ d: _d, tie: _t, ...g }) => g);
}

/** A company as typed, in the well-known spelling when the app knows it ("airbnb" is "Airbnb"), else with capitals. */
export function tidyCompany(q: string): string {
  const t = q.trim().replace(/\s+/g, ' ');
  const n = normalizeCompany(t);
  const known = n ? COMMON_COMPANIES.find((c) => normalizeCompany(c) === n) : undefined;
  if (known) return known;
  return t === t.toLowerCase() ? t.replace(/\b([a-z])/g, (m) => m.toUpperCase()) : t;
}

/** Words that mark a company's name: "Bain Capital", "Acme Labs". */
const COMPANY_WORDS =
  /\b(inc|llc|ltd|corp|corporation|co|company|labs?|capital|group|partners|ventures|bank|technologies|systems|software|health|bio|therapeutics|university|institute|fund|holdings|studios?|networks?|consulting|advisors|associates|foundation|ai|io|hq)\b/i;

/** Whether `q` is the name of a company the app knows, or says it is one ("Zzqx Corp"). */
export function looksLikeCompany(q: string): boolean {
  const t = q.trim();
  if (!t) return false;
  if (COMPANY_WORDS.test(t)) return true;
  const n = normalizeCompany(t);
  if (COMMON_COMPANIES.some((c) => normalizeCompany(c) === n)) return true;
  // one word, or more than three, is not a person's name
  const words = t.split(/\s+/);
  return words.length < 2 || words.length > 3;
}

/**
 * Whether a miss reads as a person ("Peter Thiel": two or three words that look like a name) or a company ("Airbnb").
 * The student typed it into a box that takes both, so the answer says it the way they meant it.
 */
export function missKind(q: string): 'person' | 'company' {
  if (looksLikeCompany(q)) return 'company';
  return /^[\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*){1,2}$/u.test(q.trim()) ? 'person' : 'company';
}
