/**
 * People at one company, looked up on LinkedIn: a recruiter there, someone in the role, and an alum of the student's
 * school. One search each (`<company> recruiter`, `<company> <role>`, `<company> <school>`), and only results whose
 * headline names the company are picked. The target plan's card and the open role in Roles both look this way.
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
    // with an account the server counts LinkedIn searches; this browser's own LinkedIn counts them here
    if (!isServerUser(user.id) && !usesMockConnectors(user.id)) {
      if (budgetLeft(await readBudget(user.id, now), 'search') <= 0) return { finds, stopped: 'limit' };
      await spend(user.id, 'search', now);
    }
    const r = await lookUpLinkedInPeople(user, keywords);
    if (!r.ok) return { finds, stopped: r.reason };
    let took = 0;
    for (const p of r.people) {
      if (took >= per || finds.length >= opts.max) break;
      if ((p.knownPersonId && !opts.known) || seen.has(p.id)) continue;
      if (p.headline && !normalizeCompany(p.headline).includes(norm)) continue;
      seen.add(p.id);
      finds.push({ role, found: p });
      took++;
    }
  }
  return { finds };
}
