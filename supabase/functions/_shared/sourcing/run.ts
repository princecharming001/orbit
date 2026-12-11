/**
 * Sourcing as a service (§6): the request and the goal become a SourcingGoal, sourcePeople runs with the real
 * providers (Unipile, Apollo, Exa, Semantic Scholar), Haiku fit (keyword rule without a key), reach from the warm-path
 * ranker on the user's own graph, and responsiveness from core's responsePrior; the ranked rows are stored in
 * orbit.recommendations. "Add" turns chosen rows into people with a pipeline chat at `identified` and queues their
 * dossier.
 */

import Anthropic from '@anthropic-ai/sdk';
import { responsePrior } from '@orbit/core/recommend/score';
import type {
  SourceAddResponse,
  SourcedCandidate,
  SourceSearchRequest,
  SourceSearchResponse,
} from '@orbit/core/server/api';
import { normalizeEmail } from '@orbit/core/text/normalize';
import { GOAL_KINDS, type Person } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { bestReach, createPerson, loadGraph, resolvePersonRef, type UserGraph } from '../paths/find.ts';
import { cleanLinkedInUrl, linkedInSlugOf } from '../providers/unipileResearch';
import { createParallelSearch, createSerperSearch } from '../providers/webSearch';
import { claudeDep, sqlBudget } from '../research/bind.ts';
import { engineWeb, gatedWeb } from '../research/engineWeb';
import { norm, normOrg } from '../research/guards';
import { claudeWeb, exaWeb, GATHER_MODEL, sqlSharedCache, type WebSource } from '../research/web';
import { firstNameOf } from '../rows.ts';
import type { Services } from '../services.ts';
import { offeredOf, sourcesFor } from '../sources/states.ts';
import { switchGate } from '../switches.ts';
import {
  dnsMx,
  domainsOf,
  EMAIL_DEADLINE_MS,
  fillEmails,
  isCompanyDomain,
  isEvidence,
  type KnownAddress,
  type LookupNote,
  orgDomainsOf,
  ownSiteDomain,
  withDeadline,
} from './email';
import { indexKnown, type KnownRow, matchKnown } from './known';
import { cachedTemplate, domainTemplate, emailLookup } from './lookup';
import {
  ADD_LOOKUPS,
  ASKED_LOOKUPS,
  asksForEmails,
  emailToolsFor,
  findEmailFor,
  keepEmail,
} from './ondemand';
import { tidyFilters } from './people';
import { activeLinkedIn, photoAfterSave } from './photos';
import {
  type Candidate,
  LOOKUP_CONCURRENCY,
  mapLimit,
  type RecommendationRow,
  type SourceName,
  type SourcingGoal,
  sourcePeople,
} from './search';
import {
  bridgeUse,
  connectionsByOrg,
  headlineOrgs,
  orgsOf,
  type StudentContext,
  schoolIn,
  siteDomain,
  studentFromResume,
  WARM_SCORE,
  type WarmContact,
  warmthOf,
  workDomain,
} from './warmth';

const strs = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim())
    : [];
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The goal row (when given) overlaid with the request's purpose, query and filters. */
export function sourcingGoal(
  req: SourceSearchRequest,
  goal?: {
    id: string;
    kind: string;
    title: string;
    targets: Record<string, unknown>;
    criteria: Record<string, unknown>;
  },
): SourcingGoal {
  const f = req.filters ?? {};
  const t = goal?.targets ?? {};
  const c = goal?.criteria ?? {};
  const roles = f.titles?.length ? f.titles : strs(t.roles);
  const orgs = f.organizations?.length ? f.organizations : strs(t.organizations);
  const keywords = f.keywords?.length ? f.keywords : strs(c.keywords);
  const location = f.locations?.[0] ?? strs(t.geographies)[0];
  const query = str(req.query);
  const criteria = [
    ...(query ? [query] : []),
    ...strs(c.criteria),
    ...roles,
    ...(str(c.sector) ? [str(c.sector)!] : []),
    ...strs(c.skills),
  ].slice(0, 8);
  return {
    id: goal?.id ?? null,
    kind: req.purpose,
    title: goal?.title ?? query ?? req.purpose,
    criteria,
    orgs,
    domains: strs(c.domains),
    roles,
    skills: strs(c.skills),
    keywords: keywords.length ? keywords : query ? [query] : [],
    sector: str(c.sector),
    stage: str(c.stage),
    location,
    seniorities: f.seniority?.length ? f.seniority : strs(c.seniority),
    employeeRanges: strs(c.employee_ranges ?? c.employeeRanges),
    pastCompanies: strs(c.past_companies ?? c.pastCompanies),
    topic: query ?? str(c.topic),
    school: f.schools?.[0] ?? strs(t.schools)[0],
    ...(req.criteria?.length
      ? { checks: req.criteria.slice(0, 6).map((k) => ({ text: k.text, need: k.need ?? 'must' })) }
      : {}),
    ...(req.peopleOnly ? { peopleOnly: true } : {}),
    // a people search keeps its filters as they were set: they build its queries and are checked on each person
    ...(req.peopleOnly
      ? {
          filters: tidyFilters({
            titles: f.titles,
            seniority: f.seniority,
            currentOrgs: f.currentOrganizations ?? (f.everOrganizations ? [] : f.organizations),
            everOrgs: f.everOrganizations,
            schools: f.schools,
            places: f.locations,
            keywords: f.keywords,
            roleNeed: f.needs?.role,
            placesNeed: f.needs?.locations,
            everOrgsNeed: f.needs?.everOrganizations,
            keywordsNeed: f.needs?.keywords,
          }),
        }
      : {}),
  };
}

const toSourced = (id: string, r: RecommendationRow): SourcedCandidate => {
  const c = r.candidate;
  return {
    id,
    name: c.name,
    ...(c.title ? { title: c.title } : {}),
    ...(c.org ? { org: c.org } : {}),
    ...(c.location ? { location: c.location } : {}),
    ...(c.linkedinUrl ? { linkedinUrl: c.linkedinUrl } : {}),
    ...(c.email ? { email: c.email } : {}),
    ...(c.url ? { url: c.url } : {}),
    ...(c.evidence?.length ? { evidence: c.evidence.slice(0, 4) } : {}),
    ...(c.email && c.emailConfidence ? { emailConfidence: c.emailConfidence } : {}),
    ...(c.email
      ? {}
      : { emailStatus: c.emailLookedUp ? ('not found' as const) : ('not looked up' as const) }),
    ...(c.warmth ? { tier: c.warmth.tier } : {}),
    ...(c.warmth?.why ? { why: c.warmth.why } : {}),
    ...(c.warmth?.bridge ? { bridge: c.warmth.bridge } : {}),
    ...(c.warmth?.weak ? { bridgeWeak: true } : {}),
    ...(c.headline ? { headline: c.headline.slice(0, 300) } : {}),
    ...(c.schools?.length ? { schools: c.schools.slice(0, 4) } : {}),
    ...(c.history?.length
      ? {
          pastOrgs: [
            ...new Set(c.history.filter((j) => !j.current && j.org && j.org !== c.org).map((j) => j.org!)),
          ].slice(0, 5),
        }
      : {}),
    source: (c.sources[0] ?? 'exa') as SourceName,
    rank: r.rank,
    fit: r.fit,
    reach: r.reach,
    responsiveness: r.responsiveness,
    reasons: r.reasons,
    ...(r.person_id ? { knownPersonId: r.person_id } : {}),
    ...(c.photoUrl ? { photoUrl: c.photoUrl } : {}),
    ...(c.networkDistance ? { degree: c.networkDistance } : {}),
    ...(c.checks?.length ? { checks: c.checks } : {}),
  };
};

export async function runSourcing(
  s: Services,
  userId: string,
  req: SourceSearchRequest,
): Promise<SourceSearchResponse> {
  if (!GOAL_KINDS.includes(req.purpose)) throw new HttpError(400, 'bad_request', 'unknown purpose');
  const db = s.db;
  const now = s.now();
  type GoalRow = {
    id: string;
    kind: string;
    title: string;
    targets: Record<string, unknown>;
    criteria: Record<string, unknown>;
  };
  // the goal, the student and their LinkedIn account are independent reads: one round trip, not three
  const [goalRows, [u], [acct]] = await Promise.all([
    req.goalId
      ? db.sql<GoalRow>`
          select id, kind, title, targets, criteria from orbit.goals
           where id = ${req.goalId}::uuid and user_id = ${userId}::uuid and deleted_at is null`
      : Promise.resolve([] as GoalRow[]),
    db.sql<{
      first_name: string | null;
      full_name: string | null;
      email: string;
      school: string | null;
      majors: string[];
      current_org: string | null;
      grad_year: number | null;
    }>`
      select first_name, full_name, email, school, majors, current_org, grad_year from orbit.users
       where id = ${userId}::uuid`,
    db.sql<{ external_account_id: string | null }>`
      select external_account_id from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin' and status = 'active'`,
  ]);
  const goal: GoalRow | undefined = goalRows[0];
  if (req.goalId && !goal) throw new HttpError(404, 'not_found', 'no such goal');
  // one load of the student's graph, however many lookups ask for it at once (they now run side by side, and the
  // old `graph ??= await loadGraph(...)` started a load for each caller that arrived before the first finished)
  let graph: Promise<UserGraph> | undefined;
  // plan 43 §3.2: the graph leaves out the optional sources out of use, and the people only they know
  const src = await sourcesFor(db, userId, offeredOf(s.env));
  const g = () => (graph ??= loadGraph(db, userId, now, { sources: src }));
  const known = new Map<string, { personId: string; score?: number } | null>();
  const knownOf = async (c: Candidate) => {
    if (known.has(c.key)) return known.get(c.key)!;
    let id = await resolvePersonRef(db, userId, {
      name: '',
      linkedinUrl: c.linkedinUrl,
      memberId: c.memberId,
    });
    if (!id && c.email) {
      const [p] = await db.sql<{ person_id: string }>`
        select person_id from orbit.person_identities
         where user_id = ${userId}::uuid and kind = 'email' and value_norm = ${normalizeEmail(c.email)}`;
      id = p?.person_id ?? null;
    }
    if (!id && c.org) {
      const [p] = await db.sql<{ id: string }>`
        select id from orbit.people where user_id = ${userId}::uuid and not is_self and deleted_at is null
           and lower(display_name) = lower(${c.name}) and lower(coalesce(org_raw, '')) = lower(${c.org}) limit 1`;
      id = p?.id ?? null;
    }
    const v = id ? { personId: id, score: (await g()).people.get(id)?.score } : null;
    known.set(c.key, v);
    return v;
  };
  const user = { school: u?.school ?? '', majors: u?.majors ?? [] };
  // the student's context (résumé, contacts' addresses, warm people) loads while the providers search: nothing in the
  // search itself needs it, only ranking, which waits for it (`ready`) before the first use
  const sGoal = sourcingGoal(req, goal);
  const ctxP = warmContext(db, userId, u, req.homeCity, g).then((c) => {
    // the ask's own org → domain pairs come first; the student's contacts teach the rest
    sGoal.orgs?.forEach((o, i) => {
      const d = sGoal.domains?.[i];
      if (d) c.orgDomains.set(norm(o), d.toLowerCase());
    });
    return c;
  });
  // a failure is thrown where it is awaited below, never as an unhandled rejection while the search runs
  ctxP.catch(() => undefined);
  let ctx!: WarmCtx;
  // how many people each way in was given for, in this search (warmth.ts MAX_BRIDGE_USES)
  const bridgeUses = new Map<string, number>();
  const ready = async () => {
    ctx ??= await ctxP;
  };
  const slugOf = (c: Candidate) => linkedInSlugOf(cleanLinkedInUrl(c.linkedinUrl)) ?? undefined;
  const uniq = (xs: (string | undefined | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
  // every candidate against the student's people in one query, instead of two or three per candidate
  const knownBatch = async (todo: Candidate[]) => {
    if (!todo.length) return;
    const slugs = uniq(todo.map((c) => slugOf(c)?.toLowerCase()));
    const members = uniq(todo.map((c) => c.memberId));
    const emails = uniq(todo.map((c) => (c.email ? normalizeEmail(c.email) : undefined)));
    const names = uniq(todo.map((c) => c.name.trim().toLowerCase()));
    const rows = await db.sql<KnownRow>`
      select p.id, p.display_name, p.org_raw, p.headline, p.primary_email, p.linkedin_slug, p.linkedin_member_id,
             coalesce((select array_agg(i.value_norm) from orbit.person_identities i
                        where i.person_id = p.id and i.kind = 'email'), '{}') as emails,
             coalesce((select array_agg(i.value_norm) from orbit.person_identities i
                        where i.person_id = p.id and i.kind in ('linkedin_slug', 'linkedin_member')), '{}') as linkedin_ids
        from orbit.people p
       where p.user_id = ${userId}::uuid and p.deleted_at is null and not p.is_self
         and orbit.person_in_use(p.sources, p.source_account, ${src.hidden}::text[])
         and (lower(p.linkedin_slug) = any(${slugs}::text[]) or p.linkedin_member_id = any(${members}::text[])
           or lower(p.primary_email) = any(${emails}::text[]) or lower(p.display_name) = any(${names}::text[])
           or exists (select 1 from orbit.person_identities i where i.person_id = p.id
                       and ((i.kind = 'email' and i.value_norm = any(${emails}::text[]))
                         or (i.kind in ('linkedin_slug', 'linkedin_member')
                             and i.value_norm = any(${[...slugs, ...members]}::text[])))))
       order by p.merged_into is null desc, p.id`;
    const idx = indexKnown(rows);
    const gr = rows.length ? await g() : undefined;
    for (const c of todo) {
      const hit = matchKnown(idx, c, {
        slug: slugOf(c),
        email: c.email ? normalizeEmail(c.email) : undefined,
        orgDomain: orgDomainsOf(c, ctx.orgDomains)[0],
      });
      known.set(c.key, hit ? { personId: hit.id, score: gr?.people.get(hit.id)?.score } : null);
    }
  };
  // the domain of a candidate's company from the company facts Orbit already holds (YC, LinkedIn pages), so a
  // LinkedIn-only candidate at a known startup can get an address too
  const domainBatch = async (todo: Candidate[]) => {
    const keys = uniq(todo.flatMap((c) => orgsOf(c)).flatMap((o) => [norm(o), normOrg(o)])).filter(
      (k) => k.length >= 2 && !ctx.orgDomains.has(k),
    );
    if (!keys.length) return;
    const facts = await db.sql<{ key: string; website: string }>`
      select distinct on (key) key, website from orbit_private.company_facts
       where website is not null and not coalesce(ambiguous_name, false) and key = any(${keys.slice(0, 300)}::text[])
       order by key, (source = 'linkedin') desc`;
    for (const f of facts) {
      const d = siteDomain(f.website);
      if (d) ctx.orgDomains.set(f.key, d);
    }
  };
  const mx = dnsMx(s.fetch);
  const year = now.getUTCFullYear();
  const budget = sqlBudget(db, s.now);
  const cache = sqlSharedCache(db, () => now.getTime());
  // emails on demand (plan 35 C3): the search itself spends nothing on them. It reads the addresses pages gave, the
  // patterns the student's own mail teaches and the company patterns already cached; the paid lookup (a 1st-degree
  // connection's contact email, else Enrow or Icypeas, else Hunter, else Apollo, then Hunter's domain search) runs
  // here only for the best three when the ask wanted emails, and otherwise when the student adds someone or asks
  // to email them (ondemand.ts). Nothing is verified until a message is about to go (send.ts).
  const wantsEmails = asksForEmails(req);
  const emailDeps = {
    userId,
    unipile: s.unipile,
    unipileAccountId: acct?.external_account_id ?? undefined,
    hunter: s.hunter,
    enrow: s.enrow,
    icypeas: s.icypeas,
    apollo: s.apollo,
    budget,
    cache,
  };
  const paidLookup = emailLookup({
    ...emailDeps,
    // the page they were found on only when it is their company's own site, never a news or directory page's
    domainOf: (c) => orgDomainsOf(c, ctx.orgDomains)[0] ?? ownSiteDomain(c),
  });
  // "looked up" is said only of a lookup that really answered: one cut short by a timeout or a cap leaves the
  // person as not looked up, so the student can ask again instead of reading "not found"
  const lookup = async (c: Candidate) => {
    const note: LookupNote = {};
    const found = await paidLookup(c, note);
    if (found || !note.unchecked) c.emailLookedUp = true;
    return found;
  };
  const template = domainTemplate(emailDeps);
  const cached = cachedTemplate(cache);
  const emailsFor = async (cands: Candidate[]) => {
    // the domains each was found at, kept on the stored row for a lookup later
    for (const c of cands) if (c.entity === 'person') c.domains = domainsOf(c, ctx.orgDomains).slice(0, 4);
    await fillEmails(cands, {
      known: ctx.known,
      orgDomains: ctx.orgDomains,
      template: cached,
      maxVerifies: 0,
    });
    if (!wantsEmails) return;
    const top = cands.filter((c) => c.entity === 'person').slice(0, ASKED_LOOKUPS);
    const todo = top.filter((c) => !c.email && !c.lastNameObfuscated);
    await fillEmails(todo, {
      known: ctx.known,
      orgDomains: ctx.orgDomains,
      mx,
      lookup,
      maxLookups: ASKED_LOOKUPS,
      template,
      maxVerifies: 0,
    });
  };
  const result = await sourcePeople(
    {
      unipile: s.unipile,
      apollo: s.apollo,
      exa: s.exa,
      semanticScholar: s.semanticScholar,
      claude: s.claude.configured ? claudeDep(s.claude, userId) : undefined,
      web: webSourcesFor(s),
      fetch: s.fetch,
      budget,
      cache,
      clock: () => now.getTime(),
      knownPerson: knownOf,
      reachOf: async (c) => {
        const k = await knownOf(c);
        return k ? bestReach(await g(), k.personId, req.purpose, now) : null;
      },
      responsiveness: (c) =>
        responsePrior(
          {
            // the school by any of its names, beside a word that says they studied or teach there
            isAlumni: !!schoolIn(
              norm([c.title, c.org, c.headline].filter(Boolean).join(' ')),
              user.school || undefined,
            ),
            currentTitle: c.title,
            headline: c.headline,
          } as Person,
          user,
        ),
      prefetch: async (cands) => {
        await ready();
        const todo = cands.filter((c) => !known.has(c.key));
        await domainBatch(todo);
        await knownBatch(todo);
      },
      // asked best fit first: the people who fit best get a way in, and one person is the way to a few at most
      warmthOf: (c, known) =>
        bridgeUse(
          warmthOf(c, {
            student: ctx.student,
            known,
            warm: ctx.warm,
            connections: ctx.connections,
            really: ctx.really,
            uses: bridgeUses,
            domains: [workDomain(c.email), ...orgDomainsOf(c, ctx.orgDomains)].filter(
              (d): d is string => !!d,
            ),
            year,
          }),
          bridgeUses,
        ),
      fillEmails: async (cands) => {
        await ready();
        return withDeadline(emailsFor(cands), EMAIL_DEADLINE_MS);
      },
      inPipeline: async (c) => {
        const k = await knownOf(c);
        if (!k || !goal) return false;
        const [x] = await db.sql`
          select 1 from orbit.chats where user_id = ${userId}::uuid and person_id = ${k.personId}::uuid
             and goal_id = ${goal.id}::uuid and archived_at is null limit 1`;
        return !!x;
      },
    },
    {
      userId,
      goal: sGoal,
      user: {
        firstName: u?.first_name ?? u?.full_name?.split(/\s+/)[0] ?? 'the user',
        school: u?.school ?? undefined,
      },
      unipileAccountId: acct?.external_account_id ?? undefined,
      limit: Math.max(1, Math.min(50, req.limit ?? 25)),
    },
  );
  // the context's own failure surfaces here, as it did when it was loaded first
  await ready();
  // one line per search: how long each stage took and which providers failed (an Apollo plan without search
  // access answered 403 on every search, unseen, until plan 39 put it here); no names, no query text
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      fn: 'sourcing',
      kind: req.purpose,
      status: 'ok',
      duration_ms: result.timings.total,
      timings: result.timings,
      results: result.results.length,
      provider_errors: result.errors.map((e) => e.slice(0, 120)),
      unconfigured: result.unconfigured,
      relaxed: result.relaxed,
    }),
  );
  // the rows are saved a few at a time (they used to be one round trip after another), in the ranked order
  const results: SourcedCandidate[] = await mapLimit(result.results, LOOKUP_CONCURRENCY, async (r) => {
    const [row] = await db.sql<{ id: string }>`
      insert into orbit.recommendations (user_id, goal_id, person_id, candidate, source, external_id, rank, fit, reach,
                                         responsiveness, reasons, status, batch_id)
      values (${userId}::uuid, ${r.goal_id}::uuid, ${r.person_id}::uuid, ${r.candidate}::jsonb, ${r.source},
              ${r.external_id}, ${r.rank}::real, ${r.fit}::real, ${r.reach}::real, ${r.responsiveness}::real,
              ${r.reasons}::text[], 'new', ${result.batchId}::uuid)
      returning id`;
    return toSourced(row!.id, r);
  });
  return {
    batchId: result.batchId,
    results,
    unconfigured: result.unconfigured,
    relaxed: result.relaxed,
    ...(result.assumedPlace ? { assumedPlace: result.assumedPlace } : {}),
    ...(result.notes.length ? { notes: result.notes } : {}),
    ...(limitsOf(result.errors).length ? { limits: limitsOf(result.errors) } : {}),
  };
}

/** Which sources a search could not ask because today's allowance of them is used up. */
export function limitsOf(errors: string[]): ('web' | 'linkedin')[] {
  const out: ('web' | 'linkedin')[] = [];
  if (errors.some((e) => /^(exa|web): budget_exceeded/.test(e))) out.push('web');
  if (errors.some((e) => /^unipile: daily search cap reached/.test(e))) out.push('linkedin');
  return out;
}

/**
 * POST /source/add: one person per recommendation, and one chat at `identified` with the goal unless the student only
 * saved them (`pipeline: false`): saving to People puts nobody on the pipeline. Someone who already has an open chat
 * keeps it, and its id is returned either way.
 */
export async function addSourced(
  s: Services,
  userId: string,
  ids: unknown,
  opts: { pipeline?: boolean } = {},
): Promise<SourceAddResponse> {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 50 ||
    !ids.every((x) => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x))
  )
    throw new HttpError(400, 'bad_request', 'recommendationIds must be 1–50 ids');
  const db = s.db;
  const now = s.now();
  const out: SourceAddResponse['people'] = [];
  type Rec = {
    id: string;
    goal_id: string | null;
    person_id: string | null;
    candidate: Candidate;
    source: string;
  };
  const recs: Rec[] = [];
  for (const id of ids as string[]) {
    const [rec] = await db.sql<Rec>`
      select id, goal_id, person_id, candidate, source from orbit.recommendations
       where id = ${id}::uuid and user_id = ${userId}::uuid`;
    if (!rec) throw new HttpError(404, 'not_found', 'no such recommendation');
    recs.push(rec);
  }
  // the student chose them: now their address is worth looking up (plan 35 C3), free sources first, a few at once
  const needs = recs.filter((r) => !r.candidate.email && !r.candidate.emailLookedUp).slice(0, ADD_LOOKUPS);
  if (needs.length) {
    const [acct] = await db.sql<{ external_account_id: string | null }>`
      select external_account_id from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'linkedin' and status = 'active'`;
    const tools = emailToolsFor(s, userId, acct?.external_account_id ?? undefined);
    await withDeadline(
      Promise.all(
        needs.map(async (r) => {
          const note: LookupNote = {};
          const found = await findEmailFor(s, userId, r.candidate, { tools, note }).catch(() => {
            note.unchecked = true;
            return undefined;
          });
          // a lookup that could not ask a source is not a miss: the row stays "not looked up" for a later try
          if (!found && note.unchecked) return;
          r.candidate = found
            ? { ...r.candidate, email: found.email, emailConfidence: found.confidence, emailLookedUp: true }
            : { ...r.candidate, emailLookedUp: true };
          await db.sql`update orbit.recommendations set candidate = ${r.candidate}::jsonb where id = ${r.id}::uuid`;
        }),
      ).then(() => undefined),
      EMAIL_DEADLINE_MS,
    );
  }
  /** the student's LinkedIn account id (null: not linked), looked up once for the photo jobs */
  let linkedin: string | null | undefined;
  for (const rec of recs) {
    const c = rec.candidate;
    const personId =
      rec.person_id ??
      (await knownPersonFor(db, userId, c)) ??
      (await createPerson(
        db,
        userId,
        {
          name: c.name,
          linkedinUrl: cleanLinkedInUrl(c.linkedinUrl),
          memberId: c.memberId,
          headline: c.headline,
          org: c.org,
          title: c.title,
          email: c.email,
          location: c.location,
        },
        rec.source.split('+')[0] ?? 'sourcing',
      ));
    const chatId =
      opts.pipeline === false
        ? (
            await db.sql<{ id: string }>`
              select id from orbit.chats
               where user_id = ${userId}::uuid and person_id = ${personId}::uuid and archived_at is null
               order by created_at limit 1`
          )[0]?.id
        : await ensureChat(db, userId, personId, rec.goal_id, now);
    // saved with no card: the student's own add all the same, so their People list shows them ('manual' among the
    // sources, as for someone added by hand)
    if (opts.pipeline === false)
      await db.sql`
        update orbit.people set sources = array_append(sources, 'manual'), updated_at = now()
         where id = ${personId}::uuid and user_id = ${userId}::uuid and not ('manual' = any(sources))`;
    // what the page said about them becomes the person's facts (plan 31), the research a first message is written
    // from; the same line is never written twice
    for (const text of (c.evidence ?? []).slice(0, 4))
      await db.sql`
        insert into orbit.facts (user_id, person_id, type, text, source_table, source_id, confidence)
        select ${userId}::uuid, ${personId}::uuid, 'sourced', ${text}, 'recommendations', ${rec.id}::uuid, 0.7
         where not exists (select 1 from orbit.facts where person_id = ${personId}::uuid and text = ${text} and deleted_at is null)`;
    // how it was found goes with it: a built or guessed address is verified before the first message (send.ts)
    if (c.email)
      await keepEmail(
        db,
        userId,
        personId,
        { email: c.email, confidence: c.emailConfidence ?? 'page' },
        { fresh: !rec.person_id },
      );
    // an address Orbit built rather than read is said so on the person, so a draft to it is sent knowingly
    const how =
      c.email && c.emailConfidence === 'guess'
        ? `Email ${c.email} is a guess from the usual first.last pattern, not confirmed`
        : c.email && c.emailConfidence === 'pattern'
          ? `Email ${c.email} follows the address pattern their company uses`
          : c.email && c.emailConfidence === 'verified'
            ? `Email ${c.email} is verified`
            : undefined;
    if (how)
      await db.sql`
        insert into orbit.facts (user_id, person_id, type, text, source_table, source_id, confidence)
        select ${userId}::uuid, ${personId}::uuid, 'sourced', ${how}, 'recommendations', ${rec.id}::uuid,
               ${c.emailConfidence === 'guess' ? 0.3 : c.emailConfidence === 'verified' ? 0.9 : 0.6}
         where not exists (select 1 from orbit.facts where person_id = ${personId}::uuid and text = ${how} and deleted_at is null)`;
    await db.sql`
      update orbit.recommendations set status = 'added', person_id = ${personId}::uuid where id = ${rec.id}::uuid`;
    // their photo: the one the search listed when it keeps, else one read of their LinkedIn profile in the background
    // through the student's own account (photos.ts); nothing is queued without a linked LinkedIn
    linkedin ??= (await activeLinkedIn(db, userId).catch(() => undefined)) ?? null;
    await photoAfterSave(db, s.queue, userId, personId, c, now, linkedin);
    // no research is queued here: research on a person starts only when the student asks for it on their page
    // (docs/plan/20, the founder's decision: no automatic or background research)
    const [p] = await db.sql<{ display_name: string; first_name: string | null }>`
      select display_name, first_name from orbit.people where id = ${personId}::uuid`;
    out.push({
      id: personId,
      displayName: p?.display_name ?? firstNameOf({ display_name: c.name }),
      ...(chatId ? { chatId } : {}),
    });
  }
  return { people: out };
}

/**
 * The student's own person a chosen candidate already is, or null: by LinkedIn profile, by email, else by name
 * together with where they work (known.ts, the rule a search uses to say "you know them"). A name on its own never
 * joins two people: a classmate David Kim with no address is not the investor David Kim, and the investor's address,
 * chat and facts must not land on the classmate. With no match the candidate becomes a new person.
 */
export async function knownPersonFor(db: Db, userId: string, c: Candidate): Promise<string | null> {
  const byProfile = await resolvePersonRef(db, userId, {
    name: '',
    linkedinUrl: c.linkedinUrl,
    memberId: c.memberId,
  });
  if (byProfile) return byProfile;
  const email = c.email ? normalizeEmail(c.email) : null;
  const name = c.name.trim().toLowerCase();
  if (!email && !name) return null;
  const rows = await db.sql<KnownRow>`
    select p.id, p.display_name, p.org_raw, p.headline, p.primary_email, p.linkedin_slug, p.linkedin_member_id,
           coalesce((select array_agg(i.value_norm) from orbit.person_identities i
                      where i.person_id = p.id and i.kind = 'email'), '{}') as emails,
           '{}'::text[] as linkedin_ids
      from orbit.people p
     where p.user_id = ${userId}::uuid and p.deleted_at is null and p.merged_into is null and not p.is_self
       and (lower(p.display_name) = ${name} or lower(p.primary_email) = ${email}
         or exists (select 1 from orbit.person_identities i
                     where i.person_id = p.id and i.kind = 'email' and i.value_norm = ${email}))
     order by p.id limit 50`;
  const hit = matchKnown(indexKnown(rows), c, {
    email: email ?? undefined,
    orgDomain: c.domains?.[0],
  });
  return hit?.id ?? null;
}

/**
 * The open chat for a person and goal, or a new one at `identified`. `o`: where a new one came from and why, for a
 * caller other than sourcing (Comments adds the author of a post the student wrote to or heard from).
 */
export async function ensureChat(
  db: Db,
  userId: string,
  personId: string,
  goalId: string | null,
  now: Date,
  o: { source?: 'recommendation' | 'manual' | 'detected'; reason?: string } = {},
): Promise<string> {
  const [c] = await db.sql<{ id: string }>`
    select id from orbit.chats
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and archived_at is null
       and goal_id is not distinct from ${goalId}::uuid
     order by created_at limit 1`;
  if (c) return c.id;
  const [row] = await db.sql<{ id: string }>`
    insert into orbit.chats (user_id, person_id, goal_id, stage, stage_entered_at, data)
    values (${userId}::uuid, ${personId}::uuid, ${goalId}::uuid, 'identified', ${now}::timestamptz,
            ${{ source: o.source ?? 'recommendation', goalTags: [], bumpCount: 0, priority: 2 }}::jsonb)
    returning id`;
  await db.sql`
    insert into orbit.stage_events (user_id, chat_id, from_stage, to_stage, status, actor, reason, decided_at)
    values (${userId}::uuid, ${row!.id}::uuid, null, 'identified', 'applied', 'user', ${o.reason ?? 'added from sourcing'},
            ${now}::timestamptz)`;
  return row!.id;
}

/**
 * Where sourcing reads the public web (plan 31): Serper, then Parallel, when their keys are set (a search costs a
 * tenth of Claude's, pages are plain fetches; plan 34 B5), then Exa, then Claude's own search, all through the shared
 * research cache. Tests hand in their own sources.
 */
export function webSourcesFor(s: Services): WebSource[] {
  if (s.web) return s.web;
  const cache = sqlSharedCache(s.db, () => s.now().getTime());
  const out: WebSource[] = [];
  const gate = switchGate(s.db, 'web_search');
  const engine = { fetch: s.fetch, timeoutMs: 10_000, maxRetries: 1, gate };
  for (const e of [
    createSerperSearch({ ...engine, apiKey: s.env.serperKey }),
    createParallelSearch({ ...engine, apiKey: s.env.parallelKey }),
  ])
    if (e.configured) out.push(engineWeb(e, cache, s.fetch));
  if (s.exa.configured) out.push(exaWeb(s.exa, cache));
  const client =
    s.anthropic ??
    (s.env.anthropicKey
      ? new Anthropic({ apiKey: s.env.anthropicKey, fetch: s.fetch, maxRetries: 1 })
      : undefined);
  if (client)
    out.push(
      gatedWeb(claudeWeb(client, cache, { model: GATHER_MODEL }), [gate, switchGate(s.db, 'anthropic')]),
    );
  return out;
}

/** What the warmth tiers and the email finder read, loaded once per search. */
interface WarmCtx {
  student: StudentContext;
  warm: WarmContact[];
  known: KnownAddress[];
  /** normalized org name → the work domain most of the student's contacts there use */
  orgDomains: Map<string, string>;
  /** everyone the student really knows who has a company, by that company (warmth.ts) */
  connections: Map<string, WarmContact[]>;
  /** the people the student really knows (reallyKnownIds): the only ones a way in may start with */
  really: Set<string>;
}

/**
 * The people the student really knows, by core's rule (scoring/known.ts reallyKnows) on what the server has: in the
 * warm-connector pool (a conversation, a meeting, an introduction, the student said they are close, posts both ways,
 * worked together), an accepted LinkedIn connection or one in their export, or a reply (the tie score's reciprocity:
 * messages both ways). Saved, on the pipeline, being warmed up, or a request still waiting is none of these.
 */
export function reallyKnownIds(
  people: Iterable<{ id: string; connector?: boolean; reciprocity?: number; hidden?: boolean }>,
  connected: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  for (const p of people) {
    if (p.hidden) continue;
    if (p.connector || connected.has(p.id) || (p.reciprocity ?? 0) > 0) out.add(p.id);
  }
  return out;
}

async function warmContext(
  db: Db,
  userId: string,
  u: { school: string | null; current_org: string | null; grad_year: number | null } | undefined,
  homeCity: string | undefined,
  graph: () => Promise<UserGraph>,
): Promise<WarmCtx> {
  // the résumé, the contacts' addresses and the graph are independent reads: all at once
  const [[resume], emails, gr, heads, linked] = await Promise.all([
    db.sql<{ parsed: Record<string, unknown> | null }>`
      select parsed from orbit.uploads
       where user_id = ${userId}::uuid and kind = 'resume' and is_current order by created_at desc limit 1`,
    db.sql<{
      id: string;
      display_name: string;
      org_raw: string | null;
      email: string;
      email_confidence: string | null;
    }>`
      select id, display_name, org_raw, primary_email as email, email_confidence from orbit.people
       where user_id = ${userId}::uuid and primary_email is not null and deleted_at is null and not is_self
       limit 5000`,
    graph(),
    // where each connection works when only their headline says ("Investor at Nexus"), for a way in through them
    db.sql<{ id: string; headline: string }>`
      select id, headline from orbit.people
       where user_id = ${userId}::uuid and org_raw is null and headline is not null and deleted_at is null
         and not is_self and merged_into is null
       limit 20000`,
    // connected on LinkedIn (an accepted request, or the student's export): a request still waiting is not
    db.sql<{ id: string }>`
      select id from orbit.people
       where user_id = ${userId}::uuid and deleted_at is null and not is_self and merged_into is null
         and (linkedin_connected_on is not null or 'linkedin_csv' = any(sources))
       limit 50000`,
  ]);
  const really = reallyKnownIds(gr.people.values(), new Set(linked.map((r) => r.id)));
  const student = studentFromResume(resume?.parsed, {
    school: u?.school,
    currentOrg: u?.current_org,
    gradYear: u?.grad_year,
    homeCity: typeof homeCity === 'string' ? homeCity.slice(0, 80) : undefined,
  });
  // what teaches a company's pattern and domain: addresses from the student's mail and contacts, verified ones and
  // ones read on a page. An address Orbit built or guessed is left out, or it would confirm its own pattern
  const real = emails.filter((e) => isEvidence(e.email_confidence));
  const known = real.map((e) => ({ name: e.display_name, email: e.email }));
  const emailOf = new Map(emails.map((e) => [e.id, e.email]));
  // the domain most contacts at an org use, when it is the org's: one contact's university or personal domain is
  // not where their colleagues get mail (`isCompanyDomain`)
  const tally = new Map<string, { org: string; domains: Map<string, number> }>();
  for (const e of real) {
    const d = workDomain(e.email);
    if (!d || !e.org_raw) continue;
    const k = norm(e.org_raw);
    const t = tally.get(k) ?? { org: e.org_raw, domains: new Map<string, number>() };
    t.domains.set(d, (t.domains.get(d) ?? 0) + 1);
    tally.set(k, t);
  }
  const orgDomains = new Map<string, string>();
  for (const [k, t] of tally) {
    const best = [...t.domains]
      .sort((a, b) => b[1] - a[1])
      .find(([d, count]) => isCompanyDomain(d, t.org, { count }));
    if (best) orgDomains.set(k, best[0]);
  }
  // a high score alone is not knowing them (a warm-up, a request waiting): only someone the student really knows
  const warm: WarmContact[] = [...gr.people.values()]
    .filter((p) => p.score >= WARM_SCORE && !p.hidden && !p.doNotContact && really.has(p.id))
    .sort((a, b) => b.score - a.score)
    .map((p) => ({
      personId: p.id,
      name: p.displayName,
      score: p.score,
      org: p.org,
      email: emailOf.get(p.id),
    }));
  const headOrg = new Map<string, string>();
  for (const h of heads) {
    const [o] = headlineOrgs(h.headline);
    if (o) headOrg.set(h.id, o);
  }
  const connections = connectionsByOrg(
    [...gr.people.values()]
      .filter((p) => !p.hidden && !p.doNotContact && p.id !== gr.selfId && really.has(p.id))
      .map((p) => ({
        personId: p.id,
        name: p.displayName,
        score: p.score,
        org: p.org ?? headOrg.get(p.id),
        email: emailOf.get(p.id),
      }))
      .filter((p) => !!p.org),
  );
  return { student, warm, known, orgDomains, connections, really };
}
