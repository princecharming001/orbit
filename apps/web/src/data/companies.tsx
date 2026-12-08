/**
 * Companies to suggest as targets: the ones students aim for most, and any company already in the student's own
 * network (someone there is the best way in). Free text still wins; this just saves the typing.
 */
import { COMPANY_BANK, normalizeCompany } from '@orbit/core';
import { CompanyLogo } from '../components/CompanyLogo';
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

/**
 * Company suggestions for what is typed: the student's own network first ("3 people there"), then the common
 * ones. `taken` are companies already on the list, left out.
 */
export async function suggestCompanies(
  query: string,
  taken: string[] = [],
  limit = 8,
): Promise<Suggestion[]> {
  const q = fold(query);
  if (!q) return [];
  const takenKeys = new Set(taken.map((t) => normalizeCompany(t)));
  const out = new Map<string, Suggestion & { rank: number }>();
  const add = (name: string, sub: string | undefined, rank: number) => {
    const key = normalizeCompany(name);
    if (!key || takenKeys.has(key)) return;
    const f = fold(name);
    const score = f.startsWith(q)
      ? 2
      : f.split(' ').some((w) => w.startsWith(q))
        ? 1
        : f.includes(q)
          ? 0.5
          : 0;
    if (!score) return;
    const cur = out.get(key);
    if (!cur || cur.rank < rank + score)
      out.set(key, { value: name, sub, mark: <Logo name={name} />, rank: rank + score });
  };
  // the network: how many people the student knows at each company
  const people = await db.people.filter((p) => !!p.currentOrganizationRaw && !p.hiddenAt).toArray();
  const counts = new Map<string, { name: string; n: number }>();
  for (const p of people) {
    const key = normalizeCompany(p.currentOrganizationRaw);
    if (!key) continue;
    const c = counts.get(key) ?? { name: p.currentOrganizationRaw!, n: 0 };
    c.n++;
    counts.set(key, c);
  }
  for (const { name, n } of counts.values())
    add(name, `${n} ${n === 1 ? 'person' : 'people'} you know there`, 10 + Math.min(n, 5));
  for (const name of COMMON_COMPANIES) add(name, SECTOR_OF.get(normalizeCompany(name)), 0);
  // startups the app already loaded for company search (Y Combinator), after the bank
  for (const f of await cachedStartups())
    add(f.name, f.ycBatch ? `Startup, YC ${f.ycBatch}` : 'Startup', -0.5);
  return [...out.values()]
    .sort((a, b) => b.rank - a.rank || a.value.length - b.value.length)
    .slice(0, limit)
    .map(({ rank: _r, ...s }) => s);
}
