/**
 * Plan 44 §5: a search is a job, not one long request.
 *
 *   startSearch  filter, rank by the fit estimated from each listing, list the top 60 as to be read (at most two a
 *                company, the best two; `held` says which companies have more), answer at once with what is already
 *                read and the rest with their estimates. Three full searches a day per student; after that the stored
 *                results, with a note. A change of wants only (places, kinds, chips, eligibility) is not a full
 *                search: it re-filters and re-ranks, and rows read against the same evidence are scored again in
 *                code, with no model call.
 *   more         reads the next 10 closely (five model calls of two, side by side) and returns them. With
 *                `deps.background` (production) it answers at once and reads after the answer: each call returns every
 *                row read so far, `done: false` until none is left. A search that was replaced (a newer one, or the
 *                profile's evidence changed) answers 404 `search_replaced`, an id that never was 404 `not_found`: the
 *                browser then asks /roles/search once, which gives the search to follow.
 *   list         what is stored, free: the matches (with `rest`, also the roles not read closely yet), or Saved,
 *                which keeps roles that have since closed (`job.closedAt`). With `filter` (plan 47), also more open
 *                roles that pass what the student is filtering by (a place by metro, a level, kinds, remote, a
 *                company), each listed with its estimate and no model call, so a filter leaves a long list.
 *   scoreOne     one posting by link or pasted text, scored now; `{problem}` when there is no profile yet
 *   readOne      one listed role that only has an estimate, read closely now because the student opened it
 *   act          save, dismiss with a reason, applied, interviewing; watch a company
 *   topup        the nightly job: at most 20 new roles read for one student's current profile
 *
 * Every row has a number (plan 47): the close read's score once it is read, until then the fit estimated from the
 * listing (`fit.estimated`). When the model is off or a limit is reached the estimates stay, with a note. Listing
 * roles costs no model call; only close reads count against the day's limit.
 */

import type { IdfTable } from '../../../../packages/core/src/roles/estimate.ts';
import { placeIn } from '../../../../packages/core/src/roles/place.ts';
import type {
  DismissReason,
  JobListing,
  MatchStatus,
  RoleMatch,
  RoleProfile,
  RolesActResponse,
  RolesCompanyRequest,
  RolesCompanyResponse,
  RolesCoverage,
  RolesHeld,
  RolesListFilter,
  RolesListResponse,
  RolesScoreRequest,
  RolesScoreResponse,
  RolesSearchResponse,
} from '../../../../packages/core/src/roles/types.ts';
import { normalizeCompany } from '../../../../packages/core/src/text/normalize.ts';
import { sha256Hex } from '../crypto.ts';
import type { Db } from '../db.ts';
import { badRequest, HttpError } from '../http.ts';
import type { Services } from '../services.ts';
import {
  capPerCompany,
  filterRoles,
  jobOf,
  jobsById,
  LIST_SIZE,
  linkedinAccess,
  linkedinRoles,
  listMatches,
  netOf,
  rankByEstimate,
  warmCompanies,
} from './candidates.ts';
import { claimLook, companyKnown, lookForCompany, lookKept } from './company.ts';
import { loadIdf, rolePlacesReady } from './features.ts';
import { confirmedProfile, plain, type StoredProfile } from './profile.ts';
import {
  BACKGROUND_TIMEOUTS,
  CLAIM_MS,
  claimRows,
  LIMIT_NOTE,
  MATCH_COLUMNS,
  type MatchRow,
  matchOf,
  NOT_READ_NOTE,
  READS_PER_DAY,
  type RolesDeps,
  readRows,
  readsToday,
  refit,
  roughFitOf,
  withSections,
} from './score.ts';

export const SEARCHES_PER_DAY = 3;
export const MORE_SIZE = 10;
export const TOPUP_SIZE = 20;
/** How many more roles one filtered listing adds (plan 47): free, each with its estimate. */
export const MORE_LIST_SIZE = 60;
export const SEARCHES_USED_NOTE =
  'You have run three searches today. These are your latest results, and more are read tonight.';
/** What /roles/more says of a search that a newer one replaced; the browser asks /roles/search once and follows it. */
export const SEARCH_REPLACED = 'That search was replaced by a newer one.';
export const NO_PROFILE = 'Read your resume or LinkedIn profile first, so Orbit has something to match.';

type SearchRow = {
  id: string;
  evidence_hash: string;
  wants_hash: string;
  status: 'reading' | 'done' | 'failed' | 'dropped';
  listed: number;
  read: number;
  sources: { full?: boolean; linkedin?: boolean; held?: RolesHeld[] };
  /** set when a background read could read nothing: the browser stops asking until the next search */
  error?: string | null;
  created_at: Date | string;
};

const dayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

async function needProfile(db: Db, userId: string): Promise<StoredProfile> {
  const p = await confirmedProfile(db, userId);
  if (!p) throw new HttpError(409, 'no_profile', NO_PROFILE);
  return p;
}

async function latestSearch(db: Db, userId: string): Promise<SearchRow | undefined> {
  const [r] = await db.sql<SearchRow>`
    select id::text as id, evidence_hash, wants_hash, status, listed, read, sources, error, created_at
      from orbit.role_searches where user_id = ${userId}::uuid order by created_at desc, id desc limit 1`;
  return r;
}

export async function coverageOf(db: Db, linkedin: boolean): Promise<RolesCoverage> {
  const [r] = await db.sql<{ boards: number; roles: number; simplify: boolean }>`
    select (select count(*)::int from orbit_private.job_boards where status = 'active') as boards,
           (select count(*)::int from orbit_private.jobs where closed_at is null and dupe_of is null
                                                          and source <> 'linkedin') as roles,
           exists (select 1 from orbit_private.jobs where source = 'simplify' and closed_at is null) as simplify`;
  return { boards: r?.boards ?? 0, roles: r?.roles ?? 0, linkedin, simplify: !!r?.simplify };
}

/** Rows of the student's, with their roles, in the order asked. */
async function matchesWhere(
  db: Db,
  userId: string,
  where: {
    searchId?: string;
    /** with searchId: also the rows of no search (a posting scored on its own) */
    loose?: boolean;
    read?: boolean;
    statuses?: MatchStatus[];
    evidenceHash?: string;
    open?: boolean;
  },
): Promise<{ row: MatchRow; closed: boolean }[]> {
  const rows = await db.query<MatchRow & { closed: boolean }>(
    `select ${MATCH_COLUMNS}, j.closed_at is not null as closed
       from orbit.role_matches m join orbit_private.jobs j on j.id = m.job_id
      where m.user_id = $1::uuid
        and ($2::uuid is null or m.search_id = $2::uuid or ($7::boolean and m.search_id is null))
        and (not $3::boolean or (m.state = 'read' and m.evidence_hash = $4))
        and (cardinality($5::text[]) = 0 or m.status = any($5::text[]))
        and (cardinality($5::text[]) > 0 or m.status <> 'dismissed')
        and (not $6::boolean or j.closed_at is null)
      order by m.fit desc nulls last, m.rank desc, m.id
      limit 500`,
    [
      userId,
      where.searchId ?? null,
      where.read ?? false,
      where.evidenceHash ?? '',
      where.statuses ?? [],
      where.open ?? false,
      where.loose ?? false,
    ],
  );
  return rows.map((row) => ({ row, closed: row.closed }));
}

async function withJobs(
  db: Db,
  rows: { row: MatchRow }[],
  current: { evidenceHash: string; profile?: StoredProfile['profile'] },
): Promise<RoleMatch[]> {
  const jobs = new Map(
    (
      await jobsById(
        db,
        rows.map((r) => r.row.job_id),
      )
    ).map((j) => [j.id, j]),
  );
  // a row not read closely gets its fit estimated from what the role keeps (its features, its requirements)
  const unread = rows.filter((r) => r.row.state !== 'read' || r.row.evidence_hash !== current.evidenceHash);
  const idf = unread.length ? await idfOf(db) : undefined;
  // a role the worker has not read the features of yet (new, or from before plan 47): from its text, when kept
  const bare = unread.map((r) => r.row.job_id).filter((id) => jobs.get(id) && !jobs.get(id)!.features);
  const texts = new Map(
    bare.length
      ? (
          await db.sql<{ id: string; text: string | null }>`
            select id::text as id, text from orbit_private.jobs
             where id = any(${bare}::uuid[]) and text is not null`
        ).map((r) => [r.id, r.text])
      : [],
  );
  return rows.flatMap(({ row }) => {
    const j = jobs.get(row.job_id);
    return j
      ? [
          matchOf(row, jobOf(j), current, {
            features: j.features,
            text: texts.get(j.id) ?? undefined,
            requirements: j.requirements,
            idf,
          }),
        ]
      : [];
  });
}

/** The open roles' IDF table for the estimate, when the worker has made one; never a reason to fail a request. */
const idfOf = (db: Db): Promise<IdfTable | undefined> => loadIdf(db).catch(() => undefined);

/**
 * The roles of a search not read closely (still to be read, or the model left them out twice), each with its fit
 * estimated from the listing and the parts Orbit can read without the model (`roughFit`, for older browsers). With
 * `texts` the rough parts read the posting's text where Orbit keeps it (when the search is over); without, the title
 * alone (while it is being read, so a poll does not load sixty postings).
 */
async function restOf(
  db: Db,
  userId: string,
  searchId: string,
  stored: StoredProfile,
  o: { texts?: boolean } = { texts: true },
): Promise<RoleMatch[]> {
  const rows = (await matchesWhere(db, userId, { searchId, open: true })).filter(
    (r) => r.row.state === 'to_read' || r.row.state === 'failed',
  );
  if (!rows.length) return [];
  const matches = await withJobs(db, rows, { evidenceHash: stored.evidenceHash, profile: stored.profile });
  if (!o.texts) return matches;
  // skills by word are read from the posting's text where Orbit already keeps it (nothing is fetched for this)
  const texts = new Map(
    (
      await db.sql<{ id: string; text: string | null }>`
        select id::text as id, text from orbit_private.jobs
         where id = any(${rows.map((r) => r.row.job_id)}::uuid[])`
    ).map((r) => [r.id, r.text]),
  );
  return matches.map((m) =>
    m.state === 'read'
      ? m
      : { ...m, roughFit: roughFitOf(m.job, stored.profile, texts.get(m.job.id) ?? undefined) },
  );
}

async function counts(db: Db, searchId: string, evidenceHash: string) {
  // the open roles of the search: one taken down since it was listed has left the table, so it is neither listed,
  // read nor left to read (it is never claimed)
  const [c] = await db.sql<{ listed: number; read: number; left: number }>`
    select count(*)::int as listed,
           count(*) filter (where m.state = 'read' and m.evidence_hash = ${evidenceHash})::int as read,
           count(*) filter (where m.state = 'to_read' and m.status <> 'dismissed')::int as left
      from orbit.role_matches m join orbit_private.jobs j on j.id = m.job_id
     where m.search_id = ${searchId}::uuid and j.closed_at is null`;
  return c ?? { listed: 0, read: 0, left: 0 };
}

async function respond(
  s: Services,
  userId: string,
  search: SearchRow,
  stored: StoredProfile,
  extra: {
    matches?: RoleMatch[];
    note?: string;
    /** stop here: answer `done`, with the roles not read closely as rough rows */
    over?: boolean;
  } = {},
): Promise<RolesSearchResponse> {
  const c = await counts(s.db, search.id, stored.evidenceHash);
  const done = c.left === 0;
  if (done && search.status === 'reading')
    await s.db.sql`update orbit.role_searches set status = 'done', read = ${c.read}::int
                    where id = ${search.id}::uuid and status = 'reading'`;
  else await s.db.sql`update orbit.role_searches set read = ${c.read}::int where id = ${search.id}::uuid`;
  let matches = extra.matches;
  let note = extra.note;
  if (!matches) {
    matches = await withJobs(
      s.db,
      await matchesWhere(s.db, userId, {
        searchId: search.id,
        read: true,
        evidenceHash: stored.evidenceHash,
        open: true,
      }),
      { evidenceHash: stored.evidenceHash, profile: stored.profile },
    );
    // the roles not read closely come too, each with its estimate, so every listed role has a number from the first
    // answer on. When the search is over for now (nothing left to read, or it stopped) the line says so. Plan 48:
    // reading needs no model, so the model being off no longer ends a search.
    const over = done || !!extra.over;
    const rough = await restOf(s.db, userId, search.id, stored, { texts: over });
    matches = [...matches, ...rough];
    if (rough.length && extra.over) note ??= NOT_READ_NOTE;
  }
  return {
    searchId: search.id,
    matches,
    listed: c.listed,
    read: c.read,
    done: done || !!extra.over,
    coverage: await coverageOf(s.db, !!search.sources?.linkedin),
    ...(note ? { note } : {}),
    ...(search.sources?.held?.length ? { held: search.sources.held } : {}),
  };
}

/** The companies the student asked for by name: the two-a-company cap does not hold their roles back. */
const namedCompanies = (p: RoleProfile): Set<string> =>
  new Set((p.wants.companies ?? []).map((c) => normalizeCompany(c)).filter(Boolean));

/** POST /roles/search (§5). */
export async function startSearch(
  s: Services,
  deps: RolesDeps,
  userId: string,
  req: { fresh?: boolean } = {},
): Promise<RolesSearchResponse> {
  rolePlacesReady();
  const stored = await needProfile(s.db, userId);
  const now = s.now();
  const latest = await latestSearch(s.db, userId);
  const sameDay = latest && new Date(latest.created_at).getTime() >= dayStart(now).getTime();
  if (
    !req.fresh &&
    latest &&
    latest.status !== 'dropped' &&
    latest.evidence_hash === stored.evidenceHash &&
    latest.wants_hash === stored.wantsHash &&
    sameDay
  )
    return respond(s, userId, latest, stored);
  const full = !latest || latest.evidence_hash !== stored.evidenceHash || !!req.fresh;
  if (full) {
    const [c] = await s.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.role_searches
       where user_id = ${userId}::uuid and created_at >= ${dayStart(now)}::timestamptz
         and coalesce((sources->>'full')::boolean, false)`;
    if ((c?.n ?? 0) >= SEARCHES_PER_DAY && latest)
      return respond(s, userId, latest, stored, {
        note: SEARCHES_USED_NOTE,
        // the latest search is for other evidence (the profile changed after today's third): nothing of it can be
        // read against this profile, so the browser is told to stop and not to ask for more
        ...(latest.evidence_hash !== stored.evidenceHash || latest.status === 'dropped'
          ? { over: true }
          : {}),
      });
  } else await refit(s.db, userId, stored);
  const profile = stored.profile;
  const linkedin = await linkedinRoles(s, deps.sources, userId, profile).catch(() => ({
    ids: [] as string[],
    account: false,
    searched: 0,
  }));
  const rows = await filterRoles(s.db, userId, profile, { include: linkedin.ids });
  // ranked by the fit estimated from each listing (no model), then at most two a company, the best two
  const { listed: ranked, held } = capPerCompany(
    rankByEstimate(rows, profile, await warmCompanies(s.db, userId), now, await idfOf(s.db)),
    LIST_SIZE,
    namedCompanies(profile),
  );
  // a search still being read for an older profile is dropped: its rows never appear for the new one
  await s.db.sql`update orbit.role_searches set status = 'dropped'
                  where user_id = ${userId}::uuid and status = 'reading'`;
  const [search] = await s.db.sql<SearchRow>`
    insert into orbit.role_searches (user_id, evidence_hash, wants_hash, status, listed, sources, created_at)
    values (${userId}::uuid, ${stored.evidenceHash}, ${stored.wantsHash}, 'reading', ${ranked.length}::int,
            ${{ full, linkedin: linkedin.account, linkedinSearched: linkedin.searched, held }}::jsonb,
            ${now}::timestamptz)
    returning id::text as id, evidence_hash, wants_hash, status, listed, read, sources, error, created_at`;
  await listMatches(s.db, userId, search!.id, ranked, stored.evidenceHash);
  return respond(s, userId, search!, stored);
}

/** POST /roles/more: the next 10 read closely. */
export async function more(
  s: Services,
  deps: RolesDeps,
  userId: string,
  searchId: string,
): Promise<RolesSearchResponse> {
  rolePlacesReady();
  const [search] = await s.db.sql<SearchRow>`
    select id::text as id, evidence_hash, wants_hash, status, listed, read, sources, error, created_at
      from orbit.role_searches where id = ${searchId}::uuid and user_id = ${userId}::uuid`;
  if (!search) throw new HttpError(404, 'not_found', 'no such search');
  const stored = await needProfile(s.db, userId);
  // a newer search took its place, or the profile it was for has other evidence now: not this search any more
  if (search.status === 'dropped' || search.evidence_hash !== stored.evidenceHash)
    throw new HttpError(404, 'search_replaced', SEARCH_REPLACED);
  const coverage = await coverageOf(s.db, !!search.sources?.linkedin);
  const now = s.now();
  const used = await readsToday(s.db, userId, now);
  if (used >= READS_PER_DAY) {
    const rough = await restOf(s.db, userId, searchId, stored);
    const c = await counts(s.db, searchId, stored.evidenceHash);
    return {
      searchId,
      matches: rough,
      listed: c.listed,
      read: c.read,
      done: true,
      coverage,
      note: LIMIT_NOTE,
      ...(search.sources?.held?.length ? { held: search.sources.held } : {}),
    };
  }
  const n = Math.min(MORE_SIZE, READS_PER_DAY - used);
  if (deps.background) {
    // read after answering: the browser asks again in a few seconds and gets what is read by then
    const [busy] = await s.db.sql<{ n: number }>`
      select count(*)::int as n from orbit.role_matches
       where search_id = ${searchId}::uuid and state = 'to_read' and read_at > ${new Date(now.getTime() - CLAIM_MS)}::timestamptz`;
    // the last background read could read nothing: what is read, the rest with their rough parts, and why
    if (search.error && !busy?.n)
      return respond(s, userId, search, stored, { note: search.error, over: true });
    if (!busy?.n) {
      const rows = await claimRows(s.db, userId, { searchId, n, now });
      if (rows.length)
        deps.background(
          readRows(s, deps, userId, stored, rows, BACKGROUND_TIMEOUTS)
            .then(async (out) => {
              // nothing could be read: stop asking until the next search, the rows keep their rough parts
              if (!out.read.length && out.unread.length)
                await s.db.sql`update orbit.role_searches set error = ${out.note ?? NOT_READ_NOTE}
                                where id = ${searchId}::uuid`;
            })
            .catch(() => undefined),
        );
    }
    return respond(s, userId, search, stored);
  }
  const rows = await claimRows(s.db, userId, { searchId, n, now });
  const out = await readRows(s, deps, userId, stored, rows);
  const res = await respond(s, userId, search, stored, {
    matches: [...out.read, ...out.unread],
    ...(out.note ? { note: out.note } : {}),
  });
  // rows the model could not read now are left to read later: the browser stops asking until the next visit
  return out.unread.length ? { ...res, done: true } : res;
}

/** POST /roles/list: stored matches, or Saved. Free. */
export async function list(
  s: Services,
  userId: string,
  view: 'matches' | 'saved' = 'matches',
  o: {
    /** also the latest search's roles not read closely yet, each with its estimate */ rest?: boolean;
    /** also more open roles that pass this filter, each with its estimate (plan 47) */ filter?: RolesListFilter;
  } = {},
): Promise<RolesListResponse> {
  rolePlacesReady();
  const stored = await confirmedProfile(s.db, userId);
  const latest = await latestSearch(s.db, userId);
  const coverage = latest ? await coverageOf(s.db, !!latest.sources?.linkedin) : undefined;
  if (!stored) return { matches: [], ...(latest ? { searchId: latest.id } : {}) };
  const rows =
    view === 'saved'
      ? await matchesWhere(s.db, userId, { statuses: ['saved', 'applied', 'interviewing'] })
      : // the latest search's rows (what it no longer lists stays out), and postings scored on their own
        await matchesWhere(s.db, userId, {
          ...(latest ? { searchId: latest.id, loose: true } : {}),
          read: true,
          evidenceHash: stored.evidenceHash,
          open: true,
        });
  const matches = await withJobs(s.db, rows, { evidenceHash: stored.evidenceHash, profile: stored.profile });
  // only of a search for this profile's evidence: rows listed for an older profile are not this profile's roles
  if (
    view === 'matches' &&
    o.rest &&
    latest &&
    latest.status !== 'dropped' &&
    latest.evidence_hash === stored.evidenceHash
  ) {
    const have = new Set(matches.map((m) => m.id));
    for (const m of await restOf(s.db, userId, latest.id, stored)) if (!have.has(m.id)) matches.push(m);
  }
  const current = !!latest && latest.status !== 'dropped' && latest.evidence_hash === stored.evidenceHash;
  let more: string[] | undefined;
  if (view === 'matches' && o.filter && current) {
    const listed = await listMore(s, userId, stored, o.filter);
    const have = new Map(matches.map((m, i) => [m.id, i]));
    for (const m of listed) if (!have.has(m.id)) matches.push(m);
    more = listed.map((m) => m.id);
  }
  return {
    matches,
    ...(latest ? { searchId: latest.id } : {}),
    ...(coverage ? { coverage } : {}),
    profileAt: stored.updatedAt,
    ...(current && latest?.sources?.held?.length ? { held: latest.sources.held } : {}),
    ...(more ? { more } : {}),
  };
}

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * Plan 47: more open roles that pass what the student is filtering by, beyond the ones the search listed. The filter
 * is laid over the profile's own wants (a place by metro, one level, some of the ticked kinds, remote only, one
 * company), the roles are ranked by the fit estimated against the profile as it is, the best are kept (at most two a
 * company unless one is named, none under the least fit asked for) and listed as the student's rows, to be read
 * closely only when one is opened. No model call, so a filter such as San Francisco leaves a long list for free.
 */
async function listMore(
  s: Services,
  userId: string,
  stored: StoredProfile,
  f: RolesListFilter,
): Promise<RoleMatch[]> {
  const base = stored.profile;
  const company = f.company ? normalizeCompany(f.company) : '';
  const picked = f.kinds?.length ? base.kinds.filter((k) => k.on && f.kinds!.includes(k.title)) : [];
  const laid: RoleProfile = {
    ...base,
    kinds: picked.length ? picked : base.kinds,
    wants: {
      ...base.wants,
      ...(f.level ? { levels: [f.level] } : {}),
      ...(f.place ? { places: [f.place], remote: false } : {}),
      ...(f.remote ? { places: [], remote: true } : {}),
      ...(company ? { companies: [f.company!] } : {}),
    },
  };
  const q = words(f.query ?? '');
  const rows = (await filterRoles(s.db, userId, laid)).filter((r) => {
    // as the browser's own filter reads them: a place filter keeps only roles in that place, remote only remote ones
    if (f.remote && r.remote !== 'remote') return false;
    if (f.place && !placeIn(r.places ?? [], [f.place]) && !(r.remote === 'remote' && /remote/i.test(f.place)))
      return false;
    if (q.length) {
      const hay = `${r.title} ${r.company_name} ${r.team ?? ''} ${(r.places ?? []).join(' ')}`.toLowerCase();
      if (!q.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const floor = Math.max(0, Math.min(100, Math.round(Number(f.minFit ?? 0)) || 0));
  const ranked = rankByEstimate(
    rows,
    base,
    await warmCompanies(s.db, userId),
    s.now(),
    await idfOf(s.db),
  ).filter((r) => r.estimate.score >= floor);
  const { listed } = capPerCompany(ranked, MORE_LIST_SIZE, company ? new Set([company]) : new Set());
  if (!listed.length) return [];
  // the student's rows now (so one can be opened, saved or dismissed), in no search: none is read until it is opened
  await listMatches(s.db, userId, null, listed, stored.evidenceHash);
  const got = await s.db.query<MatchRow>(
    `select ${MATCH_COLUMNS} from orbit.role_matches m
      where m.user_id = $1::uuid and m.job_id = any($2::uuid[]) and m.status <> 'dismissed'`,
    [userId, listed.map((r) => r.id)],
  );
  const order = new Map(listed.map((r, i) => [r.id, i]));
  got.sort((a, b) => (order.get(a.job_id) ?? 0) - (order.get(b.job_id) ?? 0));
  return withJobs(
    s.db,
    got.map((row) => ({ row })),
    { evidenceHash: stored.evidenceHash, profile: stored.profile },
  );
}

/**
 * POST /roles/score with `matchId`: one listed role the student opened. A role that only has an estimate is read
 * closely now (in code, plan 48); one already read comes as it is. Either way with the posting's own lists, each line
 * marked when the student's profile shows it. The estimate stays when the day's close reads are used, the role has
 * closed, or the search is reading it just now.
 */
export async function readOne(
  s: Services,
  deps: RolesDeps,
  userId: string,
  matchId: string,
): Promise<RolesScoreResponse> {
  rolePlacesReady();
  const stored = await confirmedProfile(s.db, userId);
  if (!stored) return { problem: NO_PROFILE };
  const find = () =>
    s.db.query<MatchRow>(
      `select ${MATCH_COLUMNS} from orbit.role_matches m where m.id = $1::uuid and m.user_id = $2::uuid`,
      [matchId, userId],
    );
  let [row] = await find();
  const [jr] = row ? await jobsById(s.db, [row.job_id]) : [];
  if (!row || !jr) throw new HttpError(404, 'not_found', 'no such role');
  const current = { evidenceHash: stored.evidenceHash, profile: stored.profile };
  await withSections(s.db, [jr]);
  const asListed = async () =>
    matchOf(row!, jobOf(jr), current, {
      features: jr.features,
      requirements: jr.requirements,
      idf: await idfOf(s.db),
      sections: jr.sections,
    });
  if (row.state === 'read' && row.evidence_hash === stored.evidenceHash) return { match: await asListed() };
  const now = s.now();
  if (jr.closed_at || (await readsToday(s.db, userId, now)) >= READS_PER_DAY)
    return { match: await asListed() };
  // a row for an older profile, or one left out of a read: this profile's row to read
  if (row.evidence_hash !== stored.evidenceHash || row.state !== 'to_read') {
    await listMatches(
      s.db,
      userId,
      row.search_id,
      [{ id: row.job_id, rank: Number(row.rank) }],
      stored.evidenceHash,
    );
    [row] = await find();
    if (!row) throw new HttpError(404, 'not_found', 'no such role');
  }
  const claimed = await claimRows(s.db, userId, { ids: [row.id], n: 1, now });
  // the search is reading it just now: its answer brings the score
  if (!claimed.length) return { match: await asListed() };
  const out = await readRows(s, deps, userId, stored, claimed);
  return { match: out.read[0] ?? out.unread[0] ?? (await asListed()) };
}

/** POST /roles/score: one posting by link or by its pasted text, scored now. */
export async function scoreOne(
  s: Services,
  deps: RolesDeps,
  userId: string,
  req: RolesScoreRequest,
): Promise<RolesScoreResponse> {
  rolePlacesReady();
  // no profile yet is not an error: the posting card says so and links to Roles
  const stored = await confirmedProfile(s.db, userId);
  if (!stored) return { problem: NO_PROFILE };
  let listing: JobListing;
  const pasted = req.text?.trim();
  if (pasted) {
    const firstLine =
      pasted
        .split('\n')
        .find((l) => l.trim())
        ?.trim() ?? 'A pasted posting';
    listing = {
      source: 'posting',
      externalId: `pasted:${(await sha256Hex(pasted)).slice(0, 24)}`,
      companyName: plain(req.company ?? '', 120) || 'Unknown company',
      title: plain(req.title ?? '', 160) || plain(firstLine, 160),
      locations: [],
      url: req.url?.trim() || '',
      text: pasted.slice(0, 20_000),
    };
  } else if (req.url?.trim()) {
    const access = await linkedinAccess(s, userId).catch(() => undefined);
    const read = await deps.sources.readUrl(netOf(s), req.url.trim(), access).catch(() => ({
      problem: 'Orbit cannot read this site. Paste the posting’s text.',
    }));
    if ('problem' in read) return { problem: plain(read.problem, 200) };
    listing = read;
  } else throw badRequest('url or text is required');
  const [job] = await deps.sources.keep(s.db, [listing]);
  if (!job) return { problem: 'Orbit could not keep this posting. Paste its text.' };
  await listMatches(s.db, userId, null, [{ id: job.id, rank: 0 }], stored.evidenceHash);
  const [row] = await s.db.query<MatchRow>(
    `select ${MATCH_COLUMNS} from orbit.role_matches m where m.user_id = $1::uuid and m.job_id = $2::uuid`,
    [userId, job.id],
  );
  if (!row) return { problem: 'Orbit could not keep this posting. Paste its text.' };
  const current = { evidenceHash: stored.evidenceHash, profile: stored.profile };
  if (
    (row.state === 'read' && row.evidence_hash === stored.evidenceHash) ||
    (await readsToday(s.db, userId, s.now())) >= READS_PER_DAY
  ) {
    const [jr] = await withSections(s.db, await jobsById(s.db, [job.id]));
    return { match: matchOf(row, job, current, { sections: jr?.sections }) };
  }
  const out = await readRows(s, deps, userId, stored, [row]);
  return { match: out.read[0] ?? out.unread[0] ?? matchOf(row, job, current) };
}

// ---- plan 48: one company's roles, by name ---------------------------------------------------------------------------

/** Roles of one company a student's search for it lists at most. */
export const COMPANY_LIST_SIZE = 40;

/**
 * The student's roles at one company: every open role there at the levels they search, any kind and any place (they
 * asked for the company by name), ranked by the fit estimated from each listing, listed as their rows in no search.
 * No model call; opening one reads it closely.
 */
async function listCompany(
  s: Services,
  userId: string,
  stored: StoredProfile,
  key: string,
): Promise<RoleMatch[]> {
  const base = stored.profile;
  const laid: RoleProfile = {
    ...base,
    kinds: [],
    wants: { ...base.wants, places: [], notPlaces: [], remote: false, companies: [key] },
  };
  const rows = await filterRoles(s.db, userId, laid);
  const listed = rankByEstimate(
    rows,
    base,
    await warmCompanies(s.db, userId),
    s.now(),
    await idfOf(s.db),
  ).slice(0, COMPANY_LIST_SIZE);
  if (!listed.length) return [];
  await listMatches(s.db, userId, null, listed, stored.evidenceHash);
  const got = await s.db.query<MatchRow>(
    `select ${MATCH_COLUMNS} from orbit.role_matches m
      where m.user_id = $1::uuid and m.job_id = any($2::uuid[]) and m.status <> 'dismissed'`,
    [userId, listed.map((r) => r.id)],
  );
  const order = new Map(listed.map((r, i) => [r.id, i]));
  got.sort((a, b) => (order.get(a.job_id) ?? 0) - (order.get(b.job_id) ?? 0));
  return withJobs(
    s.db,
    got.map((row) => ({ row })),
    { evidenceHash: stored.evidenceHash, profile: stored.profile },
  );
}

/**
 * POST /roles/company (plan 48): one company's open roles for the student, by the name they searched for. What the
 * pool has is listed at once. A company with nothing in the pool is looked for on demand (company.ts: its board by
 * name, its careers page, or its own careers site), unless it was looked for lately or the student's looks for the day
 * are used; in production the look runs after the answer (`fetching`), and the browser asks again.
 */
export async function companyRoles(
  s: Services,
  deps: RolesDeps,
  userId: string,
  req: RolesCompanyRequest,
): Promise<RolesCompanyResponse> {
  rolePlacesReady();
  const stored = await needProfile(s.db, userId);
  const typed = plain(req.company ?? '', 120);
  if (typed.length < 2 || !normalizeCompany(typed).trim()) throw badRequest('company is required');
  const now = s.now();
  let c = await companyKnown(s.db, userId, typed);
  let capped = false;
  const fetching = (): RolesCompanyResponse => ({
    company: c.name,
    state: 'fetching',
    known: c.known,
    matches: [],
    open: 0,
  });
  if (!c.open) {
    const kept = await lookKept(s.db, c.key, now);
    if (kept?.state === 'fetching') return fetching();
    if (!kept) {
      const claim = await claimLook(s.db, userId, c, now);
      if (claim === 'taken') return fetching();
      if (claim === 'capped') capped = true;
      else {
        // words Orbit does not know as a company take only a board that names itself so
        const look = lookForCompany(s, deps.sources, c, stored.profile, userId, {
          guess: req.guess === true && !c.known,
        });
        if (deps.background) {
          deps.background(look.catch(() => undefined));
          return fetching();
        }
        await look;
        c = await companyKnown(s.db, userId, typed);
      }
    }
  }
  const look = await lookKept(s.db, c.key, now);
  const matches = await listCompany(s, userId, stored, c.key);
  const latest = await latestSearch(s.db, userId);
  return {
    company: c.name,
    state: 'ready',
    known: c.known || matches.length > 0,
    matches,
    open: c.open,
    ...(latest && latest.status !== 'dropped' ? { searchId: latest.id } : {}),
    ...(capped ? { capped: true } : {}),
    ...(look?.state === 'found' && (look.via === 'board' || look.via === 'web') ? { via: look.via } : {}),
  };
}

const STATUSES: readonly MatchStatus[] = ['new', 'saved', 'dismissed', 'applied', 'interviewing'];
const REASONS: readonly DismissReason[] = ['kind', 'level', 'place', 'company', 'other'];

/** POST /roles/act. */
export async function act(
  s: Services,
  userId: string,
  b: Record<string, unknown>,
): Promise<RolesActResponse> {
  if (b.watch && typeof b.watch === 'object') {
    const w = b.watch as { companyName?: unknown; on?: unknown };
    const name = typeof w.companyName === 'string' ? plain(w.companyName, 120) : '';
    const key = normalizeCompany(name);
    if (!key || typeof w.on !== 'boolean') throw badRequest('watch is {companyName, on}');
    if (w.on)
      await s.db.sql`
        insert into orbit.role_watches (user_id, company_key, company_name) values (${userId}::uuid, ${key}, ${name})
        on conflict (user_id, company_key) do update set company_name = excluded.company_name`;
    else
      await s.db.sql`delete from orbit.role_watches where user_id = ${userId}::uuid and company_key = ${key}`;
    const rows = await s.db.sql<{ company_name: string }>`
      select company_name from orbit.role_watches where user_id = ${userId}::uuid order by created_at, company_key`;
    return { watching: rows.map((r) => r.company_name) };
  }
  const id = typeof b.matchId === 'string' ? b.matchId : '';
  const status = b.status as MatchStatus;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !STATUSES.includes(status))
    throw badRequest('matchId and status are required');
  const reason =
    status === 'dismissed'
      ? REASONS.includes(b.dismissReason as DismissReason)
        ? (b.dismissReason as DismissReason)
        : 'other'
      : null;
  const [row] = await s.db.query<MatchRow>(
    `update orbit.role_matches m set status = $3, dismiss_reason = $4, seen_at = coalesce(seen_at, $5::timestamptz)
      where m.id = $1::uuid and m.user_id = $2::uuid
      returning ${MATCH_COLUMNS}`,
    [id, userId, status, reason, s.now()],
  );
  if (!row) throw new HttpError(404, 'not_found', 'no such role');
  rolePlacesReady();
  const stored = await confirmedProfile(s.db, userId);
  const [job] = await jobsById(s.db, [row.job_id]);
  // a row not read closely keeps its estimate and rough parts after it is saved
  return {
    match: matchOf(
      row,
      jobOf(job!),
      stored ? { evidenceHash: stored.evidenceHash, profile: stored.profile } : undefined,
      { features: job!.features, requirements: job!.requirements },
    ),
  };
}

/**
 * roles.topup (§5, last paragraph): at most 20 roles the student has no row for yet, for their current profile,
 * ranked as a search ranks them and read closely now.
 */
export async function topup(
  s: Services,
  deps: RolesDeps,
  userId: string,
): Promise<{ listed: number; read: number; note?: string }> {
  rolePlacesReady();
  const stored = await confirmedProfile(s.db, userId);
  if (!stored) return { listed: 0, read: 0 };
  const now = s.now();
  const left = READS_PER_DAY - (await readsToday(s.db, userId, now));
  if (left <= 0) return { listed: 0, read: 0, note: LIMIT_NOTE };
  const rows = await filterRoles(s.db, userId, stored.profile, { onlyNew: true });
  const { listed: ranked } = capPerCompany(
    rankByEstimate(rows, stored.profile, await warmCompanies(s.db, userId), now, await idfOf(s.db)),
    Math.min(TOPUP_SIZE, left),
    namedCompanies(stored.profile),
  );
  if (!ranked.length) return { listed: 0, read: 0 };
  const latest = await latestSearch(s.db, userId);
  const searchId = latest && latest.evidence_hash === stored.evidenceHash ? latest.id : null;
  await listMatches(s.db, userId, searchId, ranked, stored.evidenceHash);
  const ids = (
    await s.db.sql<{ id: string }>`
      select id::text as id from orbit.role_matches
       where user_id = ${userId}::uuid and job_id = any(${ranked.map((r) => r.id)}::uuid[])`
  ).map((r) => r.id);
  const claimed = await claimRows(s.db, userId, { ids, n: TOPUP_SIZE, now });
  const out = await readRows(s, deps, userId, stored, claimed);
  return { listed: ranked.length, read: out.read.length, ...(out.note ? { note: out.note } : {}) };
}
