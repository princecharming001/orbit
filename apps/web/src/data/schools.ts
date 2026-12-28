/**
 * The school field's suggestions: every active degree-granting US college (IPEDS) and universities elsewhere, with
 * the names students use ("UMich", "Cal", "Georgia Tech"). Built by scripts/schools/build.py into schools.json, which
 * is loaded the first time someone types in the field.
 */
import type { Suggestion } from '../ui/Suggest';

/** [name, domain, where, aliases joined by |, kind: 1 US four-year, 2 US two-year, 3 outside the US] */
type Row = [string, string, string, string, number];

export interface School {
  name: string;
  domain: string;
  where: string;
  aliases: string[];
  kind: 1 | 2 | 3;
}

let loaded: Promise<School[]> | undefined;

export function loadSchools(): Promise<School[]> {
  loaded ??= import('./schools.json').then((m) =>
    (m.default as Row[]).map(([name, domain, where, aliases, kind]) => ({
      name,
      domain,
      where,
      aliases: aliases ? aliases.split('|') : [],
      kind: kind as 1 | 2 | 3,
    })),
  );
  return loaded;
}

export const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The schools students most often mean when they type a few letters: the largest, and the ones most recruited from.
 * The list has no enrolment figures, so this is the size ranking, by the exact name in schools.json (a test checks every
 * one is there). TOP schools rank above BIG ones, and both above a school with a better-looking name that few students
 * go to (a junior college called "Northeastern", a Baptist college called "Boston").
 */
export const TOP_SCHOOLS = [
  'University of Michigan - Ann Arbor',
  'Michigan State University',
  'Boston University',
  'Northeastern University',
  'Rutgers University, New Brunswick',
  'Cornell University',
  'Harvard University',
  'Stanford University',
  'Massachusetts Institute of Technology',
  'Yale University',
  'Princeton University',
  'Columbia University',
  'University of Pennsylvania',
  'Brown University',
  'Dartmouth College',
  'Duke University',
  'Northwestern University',
  'University of Chicago',
  'New York University',
  'University of California, Berkeley',
  'University of California, Los Angeles',
  'University of Southern California',
  'Carnegie Mellon University',
  'Georgia Institute of Technology',
  'The University of Texas at Austin',
  'University of Illinois Urbana-Champaign',
  'University of Virginia, Charlottesville',
  'University of North Carolina at Chapel Hill',
  'University of Wisconsin - Madison',
  'University of Florida',
  'Ohio State University - Columbus',
  'Texas A&M University - College Station',
  'Purdue University',
  'University of Washington',
  'University of Maryland, College Park',
  'Arizona State University',
  'University of California, San Diego',
  'University of California, Davis',
  'University of California, Santa Barbara',
  'University of California, Irvine',
  'Boston College',
  'Georgetown University',
  'Vanderbilt University',
  'Washington University, Saint Louis',
  'Emory University',
  'University of Notre Dame',
  'Johns Hopkins University',
  'Rice University',
  'California Institute of Technology',
  'Tufts University',
  'University of Minnesota, Twin Cities',
  'Indiana University - Bloomington',
  'University of Georgia',
  'Virginia Tech',
  'University of Colorado at Boulder',
  'University of Pittsburgh',
  'University of Oxford',
  'University of Cambridge',
];

export const BIG_SCHOOLS = [
  'Syracuse University',
  'University of Miami',
  'Wake Forest University',
  'University of Rochester',
  'Case Western Reserve University',
  'Brandeis University',
  'Lehigh University',
  'Villanova University',
  'Fordham University',
  'University of Arizona',
  'Florida State University',
  'Clemson University',
  'Auburn University',
  'The University of Alabama',
  'Texas Tech University',
  'Baylor University',
  'Southern Methodist University',
  'Tulane University',
  'University of Illinois Chicago',
  'CUNY Baruch College',
  'CUNY Hunter College',
  'Miami University of Ohio',
  'Babson College',
  'Bentley University',
  'Michigan Technological University',
  'Central Michigan University',
  'Eastern Michigan University',
  'University of Massachusetts Boston',
  'Northeastern Illinois University',
  'Rutgers University, Newark',
  'Rutgers University, Camden',
];

const SIZE_BONUS = new Map<string, number>([
  ...TOP_SCHOOLS.map((n) => [n, 36] as const),
  ...BIG_SCHOOLS.map((n) => [n, 26] as const),
]);

/** Names of offices and online arms that are never the school a student means: ranked down. */
const NOT_A_CAMPUS =
  /\b(system (office|administration)|district office|central office|administration|online)\b/i;

/** The part of a web domain that names the school: "mail.cornell.edu" and "newbrunswick.rutgers.edu" both end in it. */
export function schoolOrgDomain(domain: string): string {
  const parts = domain.toLowerCase().replace(/^.*@/, '').split('.').filter(Boolean);
  // "ox.ac.uk", "unsw.edu.au": the second-level label belongs to the country
  const take = parts.length > 2 && ['ac', 'edu', 'co'].includes(parts[parts.length - 2]!) ? 3 : 2;
  return parts.slice(-take).join('.');
}

/** How much more a school ranks for being the one the student is probably at: its size, and the email they typed. */
function standing(s: School, emailDomain: string | undefined): number {
  let bonus = SIZE_BONUS.get(s.name) ?? 0;
  if (NOT_A_CAMPUS.test(s.name)) bonus -= 15;
  // the school their own email belongs to comes first (umich.edu: Ann Arbor, not Dearborn)
  if (emailDomain && s.domain && schoolOrgDomain(s.domain) === emailDomain) bonus += 60;
  return bonus;
}

/** How well a school matches what was typed: 0 for no match; higher is better. */
export function schoolScore(s: School, query: string): number {
  const q = fold(query);
  if (!q) return 0;
  const name = fold(s.name);
  let best = 0;
  const consider = (text: string, weight: number) => {
    if (!text) return;
    if (text === q) best = Math.max(best, 100 * weight);
    else if (text.startsWith(q))
      best = Math.max(best, (80 - Math.min(20, text.length - q.length) / 4) * weight);
    else if (text.split(' ').some((w) => w.startsWith(q))) best = Math.max(best, 60 * weight);
    else if (q.split(' ').every((w) => text.includes(w))) best = Math.max(best, 40 * weight);
    else if (text.includes(q)) best = Math.max(best, 30 * weight);
  };
  consider(name, 1);
  for (const a of s.aliases) consider(fold(a), 1.05);
  // "berkeley.edu", "umich" typed as a domain
  consider(s.domain.replace(/\.(edu|ac\.uk|edu\.[a-z]+)$/, ''), 0.9);
  if (!best) return 0;
  // the big schools first among equal matches: US four-year, then two-year, then abroad
  return best + (s.kind === 1 ? 3 : s.kind === 2 ? 1 : 0) + (name.includes('university') ? 1 : 0);
}

/**
 * Schools matching what was typed, the likeliest first: the match itself, then how big the school is, then (with
 * `email`, the address typed above the field) the school that address belongs to.
 */
export async function suggestSchools(
  query: string,
  limit = 8,
  opts: { email?: string } = {},
): Promise<Suggestion[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const all = await loadSchools();
  const host = emailHost(opts.email ?? '');
  const emailDomain = host.includes('.') ? schoolOrgDomain(host) : undefined;
  const scored: { s: School; score: number }[] = [];
  for (const s of all) {
    const score = schoolScore(s, q);
    if (score > 0) scored.push({ s, score: score + standing(s, emailDomain) });
  }
  scored.sort((a, b) => b.score - a.score || a.s.name.length - b.s.name.length);
  return scored.slice(0, limit).map(({ s }) => ({ value: s.name, sub: s.where }));
}

/** The host of an email address in lower case ("umich.edu" for jpark@umich.edu), or '' when there is none. */
export function emailHost(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 0
    ? ''
    : email
        .slice(at + 1)
        .trim()
        .toLowerCase();
}

/**
 * Whether the school email domain on a form moves along when the student changes school. It does unless they wrote it
 * themselves: an empty box, the domain of the school they had (`schoolHad`), or the one their email implies all came
 * from Orbit, so they follow the school. Anything else was typed, and stays.
 */
export function domainFollowsSchool(
  current: string | undefined,
  email: string,
  schoolHad: string | undefined,
): boolean {
  const d = current?.trim().toLowerCase();
  return !d || d === schoolHad?.toLowerCase() || d === emailHost(email);
}

/** The school's web domain, for the email domain Orbit uses to spot alumni. */
export async function schoolDomainFor(name: string): Promise<string | undefined> {
  const all = await loadSchools();
  return all.find((s) => s.name === name)?.domain || undefined;
}

/**
 * The school a school email belongs to ("UC Berkeley" for apolakala@berkeley.edu), or undefined for an address that is
 * not a school's or a domain more than one school could be. The campus whose own domain is the school's is preferred
 * (umich.edu: Ann Arbor, not Dearborn), then the bigger one.
 */
export async function schoolForEmail(email: string): Promise<string | undefined> {
  const host = emailHost(email);
  if (!/\.edu$/.test(host)) return undefined;
  const org = schoolOrgDomain(host);
  const all = (await loadSchools()).filter(
    (s) => s.domain && schoolOrgDomain(s.domain) === org && !NOT_A_CAMPUS.test(s.name),
  );
  const exact = all.filter((s) => s.domain.toLowerCase() === org);
  const pick = (exact.length ? exact : all).sort(
    (a, b) => (SIZE_BONUS.get(b.name) ?? 0) - (SIZE_BONUS.get(a.name) ?? 0),
  );
  return pick[0]?.name;
}

/** Where a school is, as the list writes it ("Ithaca, NY"), for the time zone a student at it has. */
export async function schoolPlaceFor(name: string): Promise<string | undefined> {
  const all = await loadSchools();
  return all.find((s) => s.name === name)?.where || undefined;
}

/**
 * A school's web domain by the name someone wrote, from the full list: its name, or a name students use for it that
 * belongs to that school alone (a logo for a school the short list in core does not know).
 */
export function findSchoolDomain(name: string): Promise<string | undefined> {
  const q = fold(name).replace(/^the /, '');
  if (!q) return Promise.resolve(undefined);
  let answer = domainAnswers.get(q);
  if (!answer) {
    answer = domainIndex().then(({ byName, byAlias }) => byName.get(q) ?? byAlias.get(q) ?? undefined);
    domainAnswers.set(q, answer);
  }
  return answer;
}

/** Answers by cleaned name: every logo tile for the same company asks once. */
const domainAnswers = new Map<string, Promise<string | undefined>>();
let indexed: Promise<{ byName: Map<string, string>; byAlias: Map<string, string | null> }> | undefined;

/**
 * The school list keyed for findSchoolDomain, built once: cleaned name to domain (the first school of that name, as
 * the list is ordered), and alias to domain, or null when the alias belongs to more than one school.
 */
function domainIndex() {
  indexed ??= loadSchools().then((all) => {
    const byName = new Map<string, string>();
    const aliasOwner = new Map<string, School | null>();
    for (const s of all) {
      if (!s.domain) continue;
      const n = fold(s.name).replace(/^the /, '');
      if (!byName.has(n)) byName.set(n, s.domain);
      for (const a of s.aliases) {
        const k = fold(a);
        const owner = aliasOwner.get(k);
        if (owner === undefined) aliasOwner.set(k, s);
        else if (owner !== s) aliasOwner.set(k, null);
      }
    }
    const byAlias = new Map<string, string | null>();
    for (const [k, owner] of aliasOwner) byAlias.set(k, owner ? owner.domain : null);
    return { byName, byAlias };
  });
  return indexed;
}
