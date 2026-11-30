/**
 * People at one company, looked up on LinkedIn. Two looks share the same rules (each search is counted against the
 * day's searches where this browser's own LinkedIn makes it, and only results whose headline names the company are
 * picked):
 *
 *   linkedInEmployeesAt   one search for the company: whoever works there (the open role's default look)
 *   linkedInPeopleAt      three searches, one kind of person each: a recruiter (`<company> recruiter`), someone in the
 *                         role (`<company> <role>`), an alum of the student's school (`<company> <school>`). The
 *                         target plan's card looks this way, and so does Search again in the open role.
 */
import { normalizeCompany, type User } from '@orbit/core';
import { usesMockConnectors } from '../integrations/connectorsMock';
import { isServerUser } from '../integrations/orbitApi';
import { budgetLeft, readBudget, spend } from './enrichment/store';
import { type FoundView, lookUpLinkedInPeople } from './linkedinSearch';

/** Why someone was picked: which of the three searches found them. */
export type FindRole = 'recruiter' | 'team' | 'alum';

export interface CompanyFind {
  role: FindRole;
  found: FoundView;
}

/** Why a look stopped early: today's searches are spent, LinkedIn is not connected, or it did not answer. */
export type FindStop = 'limit' | 'not_connected' | 'unavailable';

/** One counted search: the people it found, or why there are none to read. */
async function search(
  user: Pick<User, 'id'>,
  keywords: string,
  now: Date,
): Promise<{ ok: true; people: FoundView[] } | { ok: false; reason: FindStop }> {
  // with an account the server counts LinkedIn searches; this browser's own LinkedIn counts them here
  if (!isServerUser(user.id) && !usesMockConnectors(user.id)) {
    if (budgetLeft(await readBudget(user.id, now), 'search') <= 0) return { ok: false, reason: 'limit' };
    await spend(user.id, 'search', now);
  }
  return lookUpLinkedInPeople(user, keywords);
}

/** A result is at the company when its headline names it (a result with no headline is given the benefit). */
const worksAt = (p: FoundView, norm: string) => !p.headline || normalizeCompany(p.headline).includes(norm);

/** Whoever works at the company, from one search for its name: up to `max` people, in LinkedIn's own order. */
export async function linkedInEmployeesAt(
  user: Pick<User, 'id'>,
  company: string,
  opts: { max: number; now?: Date },
): Promise<{ found: FoundView[]; stopped?: FindStop }> {
  const r = await search(user, company, opts.now ?? new Date());
  if (!r.ok) return { found: [], stopped: r.reason };
  const norm = normalizeCompany(company);
  return { found: r.people.filter((p) => worksAt(p, norm)).slice(0, opts.max) };
}

export async function linkedInPeopleAt(
  user: Pick<User, 'id' | 'school'>,
  company: string,
  opts: {
    /** the role the posting names: the team search looks for it */
    role?: string;
    /** the most people to pick in all */
    max: number;
    /** the most to pick from one search (one by default) */
    perSearch?: number;
    /** searches not to run: that kind of person is found already */
    skip?: ReadonlySet<string>;
    /** result ids not to pick */
    seen?: Iterable<string>;
    /** also pick people Orbit already has (left out by default) */
    known?: boolean;
    now?: Date;
  },
): Promise<{ finds: CompanyFind[]; stopped?: FindStop }> {
  const now = opts.now ?? new Date();
  const per = opts.perSearch ?? 1;
  const queries: [FindRole, string][] = [
    ['recruiter', `${company} recruiter`],
    ['team', opts.role ? `${company} ${opts.role}` : company],
    ...(user.school ? ([['alum', `${company} ${user.school}`]] as [FindRole, string][]) : []),
  ];
  const norm = normalizeCompany(company);
  const seen = new Set(opts.seen ?? []);
  const finds: CompanyFind[] = [];
  for (const [role, keywords] of queries) {
    if (opts.skip?.has(role) || finds.length >= opts.max) continue;
    const r = await search(user, keywords, now);
    if (!r.ok) return { finds, stopped: r.reason };
    let took = 0;
    for (const p of r.people) {
      if (took >= per || finds.length >= opts.max) break;
      if ((p.knownPersonId && !opts.known) || seen.has(p.id) || !worksAt(p, norm)) continue;
      seen.add(p.id);
      finds.push({ role, found: p });
      took++;
    }
  }
  return { finds };
}
