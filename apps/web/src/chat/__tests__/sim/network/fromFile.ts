/**
 * A student's exported network, read from a file outside the repo, as the rows the app would hold after a sync. The
 * files are real people's data: nothing read here is ever printed, and only counts leave the harness (report.ts).
 */
import { readFileSync } from 'node:fs';
import type { Affiliation } from '@orbit/core';
import {
  type FriendCloseness,
  type FriendShare,
  isLinkedInMemberName,
  type Person,
  type PersonSource,
  type RelationshipType,
} from '@orbit/core';
import { schoolIndex } from '../../../../engine/networkSearch/data';
import { mulberry32, type Network, slugOf } from './synthetic';

/** One person of the export; the keys are short because the query that wrote it was. */
interface FilePerson {
  id: string;
  n: string;
  h?: string | null;
  t?: string | null;
  o?: string | null;
  l?: string | null;
  s?: string | null;
  al?: boolean | null;
  src?: string[] | null;
  st?: number | null;
  li?: string | null;
  tags?: string[] | null;
  rel?: string | null;
  self?: boolean | null;
  hid?: boolean | null;
  lk?: boolean | null;
  em?: boolean | null;
  con?: string | null;
}
interface FileAffiliation {
  p: string;
  o: string | null;
  k: string;
  t?: string | null;
  d?: string | null;
  f?: string | null;
  s?: string | null;
  e?: string | null;
  c?: boolean | null;
}

const AT = '2026-12-31T00:00:00.000Z';
const said = (x: string | null | undefined) => x?.trim() || undefined;

/**
 * The people and jobs of an export. The student's own row is left out. People hidden in Orbit keep their row with the
 * hidden mark, as a sync brings them down, so the search leaves them out by its own rule. The school is the one most
 * of the network names, unless the file's own row says it or `school` is given.
 */
export async function loadNetworkFile(
  path: string,
  opts: { school?: string; sample?: number; seed?: number } = {},
): Promise<Network> {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { people: FilePerson[]; aff: FileAffiliation[] };
  const me = raw.people.find((p) => p.self);
  let kept = raw.people.filter((p) => !p.self);
  if (opts.sample && opts.sample < kept.length) kept = sampleOf(kept, opts.sample, opts.seed ?? 1);
  const people = kept.map((p): Person => {
    const parts = p.n.trim().split(/\s+/);
    const slug = p.lk ? slugOf(p.n) || undefined : undefined;
    return {
      id: p.id,
      userId: '',
      displayName: p.n,
      firstName: parts[0] ?? '',
      lastName: parts.slice(1).join(' '),
      nameNormalized: p.n.toLowerCase(),
      emails: p.em ? [`${p.id}@example.com`] : [],
      ...(p.em ? { primaryEmail: `${p.id}@example.com` } : {}),
      headline: said(p.h),
      currentTitle: said(p.t),
      currentOrganizationRaw: said(p.o),
      location: said(p.l),
      school: said(p.s),
      ...(p.al ? { isAlumni: true } : {}),
      ...(slug ? { linkedinSlug: slug, linkedinUrl: `https://www.linkedin.com/in/${slug}` } : {}),
      ...(p.con ? { linkedinConnectedOn: p.con } : {}),
      relationshipType: (p.rel ?? 'unknown') as RelationshipType,
      strength: p.st ?? 0,
      interactionCount: p.li ? 1 : 0,
      ...(p.li ? { lastInteractionAt: p.li } : {}),
      sources: (p.src ?? []) as PersonSource[],
      isHuman: !isLinkedInMemberName(p.n),
      ...(p.hid ? { hiddenAt: AT } : {}),
      tags: p.tags ?? [],
      createdAt: AT,
      updatedAt: AT,
    };
  });
  const ids = new Set(people.map((p) => p.id));
  const affiliations = raw.aff
    .filter((a) => ids.has(a.p))
    .map(
      (a, i): Affiliation => ({
        id: `aff_${i}`,
        userId: '',
        personId: a.p,
        kind: a.k as Affiliation['kind'],
        nameRaw: a.o ?? '',
        title: said(a.t),
        degree: said(a.d),
        field: said(a.f),
        startDate: said(a.s),
        endDate: said(a.e),
        isCurrent: !!a.c,
        source: 'linkedin' as PersonSource,
      }),
    );
  return { people, affiliations, school: opts.school ?? said(me?.s) ?? (await usualSchool(raw.people)) };
}

/** `n` of them at random, the same ones for the same seed. */
function sampleOf<T>(xs: readonly T[], n: number, seed: number): T[] {
  const rnd = mulberry32(seed);
  const all = [...xs];
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [all[i], all[j]] = [all[j]!, all[i]!];
  }
  return all.slice(0, n);
}

/** The school most people in the file name, by the app's own list of schools. */
async function usualSchool(people: readonly FilePerson[]): Promise<string | undefined> {
  const schools = await schoolIndex();
  const count = new Map<string, number>();
  for (const p of people) {
    const s = schools.lookup(p.s ?? '') ?? schools.lookup(p.o ?? '');
    if (s) count.set(s, (count.get(s) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** What a friend shares, from the export, as the server's projection rows. */
export function loadFriendShares(path: string): FriendShare[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as (Omit<FriendShare, 'linkedinSlug'> & {
    hasLinkedin?: boolean;
  })[];
  return raw.map(({ hasLinkedin, ...s }) => ({
    ...s,
    title: s.title ?? null,
    company: s.company ?? null,
    companyDomain: s.companyDomain ?? null,
    school: s.school ?? null,
    isAlumni: !!s.isAlumni,
    closeness: s.closeness as FriendCloseness,
    linkedinSlug: hasLinkedin ? slugOf(s.displayName) || null : null,
  }));
}
