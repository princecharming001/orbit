/**
 * Companies to suggest as targets: the ones students aim for most, and any company already in the student's own
 * network (someone there is the best way in). Free text still wins; this just saves the typing.
 */
import {
  COMPANY_BANK,
  isPlaceholderCompany,
  looksLikeSchool,
  normalizeCompany,
  schoolDomain,
} from '@orbit/core';
import { CompanyLogo } from '../components/CompanyLogo';
import { peopleNow } from '../db/rows';
import { db } from '../db/schema';
import type { Suggestion } from '../ui/Suggest';

/** Every company in the bank, one name each (the bank holds the names, their sectors and web addresses). */
export const COMMON_COMPANIES: readonly string[] = COMPANY_BANK.map((c) => c.name);

const SECTOR_OF = new Map(COMPANY_BANK.map((c) => [normalizeCompany(c.name), c.sector]));

/**
 * Names that are also everyday words. They are suggested while typing, but a question that merely contains the
 * word ("a king of the hill", "wired for sound") is not read as the company.
 */
const EVERYDAY = new Set(
  [
    'Circle',
    'Sky',
    'Stash',
    'Wing',
    'Sentry',
    'Temporal',
    'Stone',
    'Citizens',
    'Ethos',
    'Kernel',
    'King',
    'Progressive',
    'Sanity',
    'Fortune',
    'Wired',
    'Equinox',
    'Endeavor',
    'Loom',
    'Converse',
    'Carrier',
    'Coherent',
    'Hopper',
    'Gong',
    'Heirloom',
    'Vertex',
    'Draper',
    'Headway',
    'Pika',
    'Ola',
  ].map((n) => normalizeCompany(n)),
);

/** The bank for reading a typed question: the names that are not everyday words. */
export const SENTENCE_COMPANIES: readonly string[] = COMMON_COMPANIES.filter(
  (n) => !EVERYDAY.has(normalizeCompany(n)),
);

const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The company's logo beside its suggestion: the same tile as everywhere else, initials when there is none. */
function Logo({ name }: { name: string }) {
  return <CompanyLogo name={name} size={20} decorative />;
}

/** The startup list company search saved on this device, if any. Never fetched here: a suggestion must be instant. */
async function cachedStartups(): Promise<{ name: string; ycBatch?: string }[]> {
  try {
    const row = await db.searchCache.get('companyFacts');
    const facts = (row?.value as { facts?: { name?: unknown; ycBatch?: unknown }[] } | undefined)?.facts;
    if (!Array.isArray(facts)) return [];
    return facts
      .filter((f) => typeof f?.name === 'string' && f.name)
      .map((f) => ({
        name: f.name as string,
        ycBatch: typeof f.ycBatch === 'string' ? f.ycBatch : undefined,
      }));
  } catch {
    return [];
  }
}

/** Works with a school's name in it, or its web address, without being the school: a lab, a hospital. */
const NOT_THE_SCHOOL = /\b(labs?|laborator(?:y|ies)|health|healthcare|hospitals?|medicine|medical)\b/i;

/** A place people study at rather than a company to get into. The bank's own employers ("Allen Institute") are not. */
export function isSchool(name: string): boolean {
  const sector = SECTOR_OF.get(normalizeCompany(name));
  if ((sector && sector !== 'Education') || NOT_THE_SCHOOL.test(name)) return false;
  return looksLikeSchool(name) || !!schoolDomain(name);
}

/** One key for every way of writing a place: a school by its web address ("Berkeley" is "UC Berkeley"). */
export const placeKey = (name: string): string =>
  (isSchool(name) && schoolDomain(name)) || normalizeCompany(name);

/**
 * Company suggestions for what is typed: the student's own network first ("3 people there"), then the common
 * ones. `taken` are companies already on the list, left out. `oneSchool` gives a school one row however people write
 * it, for a field that only names the place; a search filter keeps each spelling, since it matches on it.
 */
export async function suggestCompanies(
  query: string,
  taken: string[] = [],
  limit = 8,
  oneSchool = false,
): Promise<Suggestion[]> {
  const q = fold(query);
  if (!q) return [];
  const takenKeys = new Set(taken.map((t) => normalizeCompany(t)));
  const out = new Map<string, Suggestion & { rank: number }>();
  const scoreOf = (name: string) => {
    const f = fold(name);
    if (f.startsWith(q)) return 2;
    if (f.split(' ').some((w) => w.startsWith(q))) return 1;
    return f.includes(q) ? 0.5 : 0;
  };
  // `spellings`: the other ways people write it, any of which may be what is being typed
  const add = (name: string, sub: string | undefined, rank: number, spellings: string[] = [name]) => {
    const key = oneSchool ? placeKey(name) : normalizeCompany(name);
    if (!key || takenKeys.has(normalizeCompany(name))) return;
    const score = Math.max(...spellings.map(scoreOf));
    if (!score) return;
    const cur = out.get(key);
    if (!cur || cur.rank < rank + score)
      out.set(key, { value: name, sub, mark: <Logo name={name} />, rank: rank + score });
  };
  const known = await networkCompanies();
  for (const { name, n, spellings } of oneSchool ? onePerPlace(known) : known.values())
    add(name, `${n} ${n === 1 ? 'person' : 'people'} you know there`, 10 + Math.min(n, 5), spellings);
  for (const name of COMMON_COMPANIES) add(name, SECTOR_OF.get(normalizeCompany(name)), 0);
  // startups the app already loaded for company search (Y Combinator), after the bank
  for (const f of await cachedStartups())
    add(f.name, f.ycBatch ? `Startup, YC ${f.ycBatch}` : 'Startup', -0.5);
  return [...out.values()]
    .sort((a, b) => b.rank - a.rank || a.value.length - b.value.length)
    .slice(0, limit)
    .map(({ rank: _r, ...s }) => s);
}

/**
 * The companies the student knows most people at: what a company field opens on before anything is typed. Classmates
 * would fill it with schools, and "Stealth" is nowhere to be introduced to, so neither is offered until it is typed.
 */
export async function topCompanies(limit = 6): Promise<Suggestion[]> {
  return [...(await networkCompanies()).values()]
    .filter((c) => !isSchool(c.name) && !isPlaceholderCompany(c.name))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name, n }) => ({
      value: name,
      sub: `${n} ${n === 1 ? 'person' : 'people'} you know there`,
      mark: <Logo name={name} />,
    }));
}

interface AtPlace {
  name: string;
  n: number;
  spellings?: string[];
}
type AtCompany = Map<string, AtPlace>;

/** The same counts with each school once, under the name most people there use. */
function onePerPlace(counts: AtCompany): AtPlace[] {
  const out = new Map<string, AtPlace & { spellings: string[] }>();
  for (const c of [...counts.values()].sort((a, b) => b.n - a.n)) {
    const key = placeKey(c.name);
    const at = out.get(key);
    if (at) {
      at.n += c.n;
      at.spellings.push(c.name);
    } else out.set(key, { name: c.name, n: c.n, spellings: [c.name] });
  }
  return [...out.values()];
}

let counted: { byId: unknown; counts: AtCompany } | undefined;

/** The student's people, from memory; everyone in this browser before it is known whose it is. */
async function everyoneHere() {
  const who = (await db.kv.get('currentUserId'))?.value;
  if (typeof who === 'string') return peopleNow(who);
  const list = await db.people.toArray();
  return { list, byId: list as unknown };
}

/** The companies in the student's network, with how many people they know at each. */
async function networkCompanies(): Promise<AtCompany> {
  // asked for on every letter typed: counted once per state of the network, from the people in memory
  const { list, byId } = await everyoneHere();
  if (counted && counted.byId === byId) return counted.counts;
  const counts: AtCompany = new Map();
  for (const p of list) {
    if (!p.currentOrganizationRaw || p.hiddenAt) continue;
    const key = normalizeCompany(p.currentOrganizationRaw);
    if (!key) continue;
    const c = counts.get(key) ?? { name: p.currentOrganizationRaw!, n: 0 };
    c.n++;
    counts.set(key, c);
  }
  counted = { byId, counts };
  return counts;
}

const BANK_NAME = new Map(COMMON_COMPANIES.map((n) => [normalizeCompany(n), n]));
const SENTENCE_KEYS = SENTENCE_COMPANIES.map((n) => ({ name: n, f: fold(n) }))
  .filter((c) => c.f.length >= 3)
  .sort((a, b) => b.f.length - a.f.length);
/** Words after "at" that start no company's name: "at the", "at any". */
const NOT_A_NAME = new Set([
  'the',
  'a',
  'an',
  'my',
  'any',
  'some',
  'all',
  'our',
  'least',
  'one',
  'this',
  'that',
]);

/** What stands after the last "@" or "at": "PM @ Str" is "Str". */
const afterAt = (text: string): string | undefined => {
  const tail = /(?:^.*@|^.*\bat\s)\s*(\S.*)$/is.exec(text)?.[1]?.trim();
  return tail && !NOT_A_NAME.has(fold(tail).split(' ')[0]!) ? tail : undefined;
};

/**
 * The well-known company a sentence names in full: "PM @ Stripe", "someone on the Stripe payments team". An everyday
 * word is a company only right after "@" or "at" ("a designer at Loom", never "a loom").
 */
export function companyNamed(text: string): string | undefined {
  const words = fold(afterAt(text) ?? '').split(' ');
  for (let n = Math.min(4, words.length); n > 0; n--) {
    const hit = BANK_NAME.get(normalizeCompany(words.slice(0, n).join(' ')));
    if (hit) return hit;
  }
  const hay = ` ${fold(text)} `;
  return SENTENCE_KEYS.find((c) => hay.includes(` ${c.f} `))?.name;
}

/**
 * Companies to offer for a sentence still being written: the one it names, then those the words after "@" or "at"
 * could be the start of ("PM @ str" offers Stripe). Nothing when it points at no company.
 */
export async function companiesWritten(text: string, limit = 3): Promise<string[]> {
  const out = new Map<string, string>();
  const add = (name: string) => {
    const k = normalizeCompany(name);
    if (k && !out.has(k)) out.set(k, BANK_NAME.get(k) ?? name);
  };
  const named = companyNamed(text);
  if (named) add(named);
  const tail = afterAt(text);
  const q = tail ? fold(tail) : '';
  // the last word of a name written in full is no longer a start: "Stripe" is not an offer of "Stripe Atlas"
  if (q && q.split(' ').length <= 4 && !(named && normalizeCompany(named) === normalizeCompany(tail!)))
    for (const s of await suggestCompanies(tail!, [], 12)) if (fold(s.value).startsWith(q)) add(s.value);
  return [...out.values()].slice(0, limit);
}
