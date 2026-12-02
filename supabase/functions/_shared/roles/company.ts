/**
 * Plan 48: a company's open roles, found on demand when a student searches for it by name and Orbit's pool has none.
 *
 * Roles come from the company boards Orbit reads every day (job_boards). A company outside them has nothing in the
 * pool, so a search for it found nothing of its own. Now, in this order:
 *
 *   1. a board Orbit already keeps for the company is read now;
 *   2. else its board is looked for by name on the public, keyless job-board APIs, side by side: Greenhouse
 *      (boards-api.greenhouse.io/v1/boards/<slug>/jobs), Lever (api.lever.co/v0/postings/<slug>), Ashby
 *      (api.ashbyhq.com/posting-api/job-board/<slug>), SmartRecruiters (api.smartrecruiters.com/v1/companies/<slug>/
 *      postings) and Workable (apply.workable.com/api/v3/accounts/<slug>/jobs). Words that may not be a company at all
 *      (a guess) take only a board that names itself so (Greenhouse and SmartRecruiters say the company's name);
 *   3. else, for a company whose site Orbit knows, its careers page (discover.ts: the board it links to, Workday
 *      included);
 *   4. else, for a company with a careers site of its own (core `OWN_CAREERS`: Google, Apple, Meta, Amazon,
 *      Microsoft and the like), a web search kept to that site (Exa, within the student's Exa allowance in budget.ts),
 *      each result's text as the posting. Orbit fetches none of those pages itself.
 *
 * A board found is kept in job_boards, so it joins the pool and is read every day for everyone. Every look is kept in
 * role_company_fetches: one company is not looked for again for COMPANY_CACHE_MS, and a look under way is not started
 * twice. A student may start COMPANY_FETCHES_PER_DAY looks a day (counted in usage_ledger, at no cost). LinkedIn is
 * never asked.
 */
import { type CareersSite, ownCareers } from '../../../../packages/core/src/roles/companies.ts';
import type { BoardService, JobListing, RoleProfile } from '../../../../packages/core/src/roles/types.ts';
import { checkBudget, recordUsage } from '../budget.ts';
import type { Db } from '../db.ts';
import { type ExaResult, type ExaSearchRequest, estimateExaSearchUsd, exaCostUsd } from '../providers/exa.ts';
import type { Services } from '../services.ts';
import { BOARD_COLUMNS, type BoardRow, readBoard, readBoardListings, upsertBoard } from './boards.ts';
import type { RoleSources } from './contracts.ts';
import { discoverCompany, siteOf } from './discover.ts';
import { cleanText, companyKey } from './intake.ts';
import type { BoardRead, ReaderNet } from './readers/http.ts';

/** Looks a student may start a day. */
export const COMPANY_FETCHES_PER_DAY = 12;
/** A company looked for is not looked for again for this long. */
export const COMPANY_CACHE_MS = 6 * 3_600_000;
/** After a look that failed (a site down), this long. */
export const COMPANY_FAILED_MS = 10 * 60_000;
/** A look marked under way for longer than this has died, and may be started again. */
export const COMPANY_STALE_MS = 2 * 60_000;
/** Web results read for one company at most. */
export const WEB_RESULTS = 8;
/** One request of a look, at most. */
const LOOK_TIMEOUT_MS = 8_000;
/** The services probed by name, best first when two answer. */
const PROBED: BoardService[] = ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable'];
/** The services whose answer names the company, so a guess can be checked against it. */
const NAMES_ITSELF: BoardService[] = ['greenhouse', 'smartrecruiters'];

export type FetchRow = {
  company_key: string;
  company_name: string;
  state: 'fetching' | 'found' | 'none' | 'failed';
  via: 'pool' | 'board' | 'web' | null;
  board_id: string | null;
  roles: number;
  started_at: Date | string;
  fetched_at: Date | string | null;
};

/** What Orbit knows of a company before it looks: its key and name, a board, a site, roles open in the pool. */
export interface CompanyKnown {
  key: string;
  name: string;
  own?: CareersSite & { key: string };
  board?: BoardRow & { last_read_at: Date | string | null };
  domain?: string;
  /** open roles at the company in the pool, at any level */
  open: number;
  /** whether these words are a company Orbit knows */
  known: boolean;
}

const ms = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : 0);

/** The board names a company's name may go by on a service ("Jane Street": "janestreet", "jane-street"). */
export function slugsOf(name: string): string[] {
  const words = companyKey(name)
    .replace(/[^a-z0-9 ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return [...new Set([words.join(''), words.join('-')])].filter((t) => t.length >= 2).slice(0, 2);
}

/** What Orbit knows of a company by the name a student typed. */
export async function companyKnown(db: Db, userId: string, typed: string): Promise<CompanyKnown> {
  const own = ownCareers(typed);
  const name = own?.name ?? typed;
  const key = companyKey(name);
  const [pool] = await db.sql<{ open: number; name: string | null }>`
    select count(*)::int as open, max(company_name) as name from orbit_private.jobs
     where company_key = ${key} and closed_at is null and dupe_of is null`;
  const [board] = await db.query<BoardRow & { last_read_at: Date | string | null }>(
    `select ${BOARD_COLUMNS}, last_read_at from orbit_private.job_boards
      where company_key = $1 and status in ('active', 'empty') order by roles_open desc, created_at limit 1`,
    [key],
  );
  const [site] = await db.sql<{ website: string | null; name: string }>`
    select website, name from orbit_private.company_facts where key = ${key} or lower(name) = lower(${name}) limit 1`;
  const [org] = await db.sql<{ domain: string | null; name: string }>`
    select domains[1] as domain, name from orbit.organizations
     where user_id = ${userId}::uuid and lower(name) = lower(${name}) limit 1`;
  const open = Number(pool?.open ?? 0);
  const domain = siteOf(board?.company_domain ?? site?.website ?? org?.domain);
  return {
    key,
    name: pool?.name ?? board?.company_name ?? own?.name ?? site?.name ?? org?.name ?? name,
    ...(own ? { own } : {}),
    ...(board ? { board } : {}),
    ...(domain ? { domain } : {}),
    open,
    known: !!own || open > 0 || !!board || !!site || !!org,
  };
}

/** The look for this company as kept: under way, or answered and still fresh. Undefined when it may be looked for. */
export async function lookKept(db: Db, key: string, now: Date): Promise<FetchRow | undefined> {
  const [row] = await db.sql<FetchRow>`
    select company_key, company_name, state, via, board_id::text as board_id, roles, started_at, fetched_at
      from orbit_private.role_company_fetches where company_key = ${key}`;
  if (!row) return undefined;
  const t = now.getTime();
  if (row.state === 'fetching') return t - ms(row.started_at) < COMPANY_STALE_MS ? row : undefined;
  const fresh = row.state === 'failed' ? COMPANY_FAILED_MS : COMPANY_CACHE_MS;
  return t - ms(row.fetched_at) < fresh ? row : undefined;
}

/** Looks this student started today. */
export async function looksToday(db: Db, userId: string, now: Date): Promise<number> {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [r] = await db.sql<{ n: number }>`
    select count(*)::int as n from orbit.usage_ledger
     where user_id = ${userId}::uuid and provider = 'roles' and operation = 'company_fetch'
       and created_at >= ${day}::timestamptz`;
  return Number(r?.n ?? 0);
}

/**
 * Claim the look for this student and this company: one of the day's looks, and the company marked as being looked
 * for. `capped` when the day's looks are used; `taken` when another look started first. One step under a lock, so two
 * tabs cannot both start one, nor pass the cap together.
 */
export async function claimLook(
  db: Db,
  userId: string,
  c: Pick<CompanyKnown, 'key' | 'name'>,
  now: Date,
): Promise<'ok' | 'capped' | 'taken'> {
  return db.begin(async (tx) => {
    await tx.sql`select pg_advisory_xact_lock(hashtextextended(${`orbit.roles.company:${userId}`}, 0))`;
    if ((await looksToday(tx, userId, now)) >= COMPANY_FETCHES_PER_DAY) return 'capped';
    const stale = new Date(now.getTime() - COMPANY_STALE_MS);
    const claimed = await tx.sql`
      insert into orbit_private.role_company_fetches (company_key, company_name, state, started_at)
      values (${c.key}, ${c.name}, 'fetching', ${now}::timestamptz)
      on conflict (company_key) do update set state = 'fetching', started_at = excluded.started_at,
        company_name = excluded.company_name
        where orbit_private.role_company_fetches.state <> 'fetching'
           or orbit_private.role_company_fetches.started_at < ${stale}::timestamptz
      returning company_key`;
    if (!claimed.length) return 'taken';
    await tx.sql`
      insert into orbit.usage_ledger (user_id, provider, operation, units, cost_usd, created_at)
      values (${userId}::uuid, 'roles', 'company_fetch', 1, 0, ${now}::timestamptz)`;
    return 'ok';
  });
}

/** Look for the company's board by its name on each public board API, side by side; the first that lists roles. */
export async function probeBoards(
  net: ReaderNet,
  c: Pick<CompanyKnown, 'key' | 'name'>,
  o: { guess?: boolean } = {},
): Promise<{ service: BoardService; token: string; read: Extract<BoardRead, { ok: true }> } | undefined> {
  const services = o.guess ? NAMES_ITSELF : PROBED;
  for (const token of slugsOf(c.name)) {
    const found = await Promise.all(
      services.map(async (service) => {
        const row = { id: '', service, token, company_name: o.guess ? null : c.name } as BoardRow;
        const read = await readBoardListings(net, row).catch(() => undefined);
        if (!read?.ok || !read.listings.length) return undefined;
        // whose board it is: a guess is taken only from a board that says it is this company
        const said = read.companyName ?? read.listings[0]?.companyName;
        if (o.guess && (!said || companyKey(said) !== c.key)) return undefined;
        return { service, token, read };
      }),
    );
    const hit = found.find((x) => !!x);
    if (hit) return hit;
  }
  return undefined;
}

/** A posting page's title as a list shows it: "Software Engineer, Intern — Google Careers" is the role alone. */
export function webTitle(raw: string | null | undefined, company: string): string | undefined {
  const t = (raw ?? '')
    .replace(/\s+/g, ' ')
    .replace(
      new RegExp(
        `\\s*[|\\-–—]\\s*(?:careers at |jobs at )?${company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b.*$`,
        'i',
      ),
      '',
    )
    .replace(/\s*[|\-–—]\s*(careers|jobs)\s*$/i, '')
    .trim();
  // a search or landing page's title is no role
  if (/^(jobs?|careers?|search( jobs)?|open roles|job search)$/i.test(t)) return undefined;
  return t.length >= 3 && t.length <= 160 ? t : undefined;
}

/** Where a posting's text says the role is ("Location: Mountain View, CA; New York, NY"). */
function placesOf(text: string): string[] {
  const m = /\b(?:locations?|office|where)\s*:\s*([^\n]{3,160})/i.exec(text);
  return m
    ? m[1]!
        .split(/;|\s\|\s|\s\/\s/)
        .map((x) => x.trim())
        .filter((x) => x.length > 2)
        .slice(0, 6)
    : [];
}

/** One web result as a posting, when it is a posting's own page with words to read. */
export function webListing(x: ExaResult, site: CareersSite): JobListing | undefined {
  if (!site.posting.test(x.url)) return undefined;
  const text = cleanText(x.text ?? undefined);
  const title = webTitle(x.title, site.name);
  if (!text || text.length < 200 || !title) return undefined;
  const url = x.url.replace(/[?#].*$/, '');
  return {
    source: 'posting',
    externalId: url,
    companyName: site.name,
    title,
    locations: placesOf(text),
    url,
    ...(x.publishedDate ? { postedAt: x.publishedDate } : {}),
    text,
    meta: { found: 'company_web' },
  };
}

/** What a student at this level and of these kinds searches a careers site for. */
function webQuery(site: CareersSite, p: RoleProfile): string {
  const level =
    p.level === 'student'
      ? 'internship'
      : p.level === 'new_grad'
        ? 'new grad university graduate'
        : 'entry level early career';
  const kind = p.kinds.find((k) => k.on)?.title ?? '';
  return `${site.name} ${kind} ${level} job posting`.replace(/\s+/g, ' ').trim();
}

/** The company's current postings from a web search kept to its own careers site, within the student's allowance. */
export async function webPostings(
  s: Services,
  userId: string,
  site: CareersSite,
  p: RoleProfile,
): Promise<JobListing[]> {
  if (!s.exa.configured) return [];
  const req: ExaSearchRequest = {
    query: webQuery(site, p),
    type: 'auto',
    numResults: WEB_RESULTS,
    includeDomains: site.domains,
    contents: { text: { maxCharacters: 7000 } },
  };
  const est = estimateExaSearchUsd(req);
  const ok = await checkBudget(
    s.db,
    userId,
    { provider: 'exa', operation: 'roles_company', costUsd: est },
    s.now(),
  );
  if (!ok.ok) return [];
  const r = await s.exa.search(req);
  if (!r.ok) return [];
  await recordUsage(s.db, {
    userId,
    provider: 'exa',
    operation: 'roles_company',
    units: 1,
    costUsd: exaCostUsd(r.value, est),
  });
  const seen = new Set<string>();
  return r.value.results.flatMap((x) => {
    const l = webListing(x, site);
    if (!l || seen.has(l.externalId)) return [];
    seen.add(l.externalId);
    return [l];
  });
}

/**
 * Look for the company's roles now (claimed by the caller) and keep the answer: a board read or found and read, or the
 * postings a web search found. Never throws: a look that fails is kept as failed, and asked again a little later.
 */
export async function lookForCompany(
  s: Services,
  sources: RoleSources,
  c: CompanyKnown,
  profile: RoleProfile,
  userId: string,
  o: { guess?: boolean } = {},
): Promise<FetchRow['state']> {
  const now = s.now();
  const net: ReaderNet = { fetch: s.fetch, now: s.now, sleep: s.sleep, timeoutMs: LOOK_TIMEOUT_MS };
  let state: FetchRow['state'] = 'none';
  let via: FetchRow['via'] = null;
  let boardId: string | null = null;
  let roles = 0;
  try {
    let board = c.board as BoardRow | undefined;
    let read: BoardRead | undefined;
    // a company with a careers site of its own may also have a board Orbit reads
    if (!board && c.own?.board) {
      const b = await upsertBoard(s.db, {
        service: c.own.board.service,
        token: c.own.board.token,
        companyKey: c.key,
        companyName: c.name,
        foundVia: 'name',
      });
      board = { id: b.id, service: c.own.board.service, token: c.own.board.token } as BoardRow;
    }
    if (!board && !c.own) {
      const hit = await probeBoards(net, c, o);
      if (hit) {
        const b = await upsertBoard(s.db, {
          service: hit.service,
          token: hit.token,
          companyKey: c.key,
          companyName: hit.read.companyName ?? c.name,
          foundVia: 'name',
        });
        board = { id: b.id, service: hit.service, token: hit.token, company_name: c.name } as BoardRow;
        read = hit.read;
      }
    }
    if (!board && !c.own && !o.guess && c.domain) {
      const d = await discoverCompany(s.db, net, { key: c.key, name: c.name, domain: c.domain }, now);
      if (d.board)
        board = {
          id: d.board.id,
          service: d.board.service,
          token: d.board.token,
          company_name: c.name,
        } as BoardRow;
    }
    if (board) {
      const [row] = await s.db.query<BoardRow>(
        `select ${BOARD_COLUMNS} from orbit_private.job_boards where id = $1::uuid`,
        [board.id],
      );
      await s.db
        .sql`update orbit_private.job_boards set last_read_at = ${now}::timestamptz where id = ${board.id}::uuid`;
      const out = await readBoard(s.db, net, row ?? board, now, {
        ...(read ? { read } : {}),
        workdayPages: 6,
      });
      boardId = board.id;
      via = 'board';
      roles = out.roles;
      state = out.ok ? (out.roles ? 'found' : 'none') : 'failed';
    } else if (c.own) {
      const listings = await webPostings(s, userId, c.own, profile);
      const kept = listings.length ? await sources.keep(s.db, listings) : [];
      via = 'web';
      roles = kept.length;
      state = kept.length ? 'found' : 'none';
      // a posting found this way and not seen for a month has most likely closed
      await s.db.sql`
        update orbit_private.jobs set closed_at = ${now}::timestamptz
         where company_key = ${c.key} and source = 'posting' and closed_at is null
           and meta->>'found' = 'company_web'
           and last_seen_at < ${new Date(now.getTime() - 30 * 86_400_000)}::timestamptz`;
    }
  } catch {
    state = 'failed';
  }
  await s.db.sql`
    update orbit_private.role_company_fetches
       set state = ${state}, via = ${via}, board_id = ${boardId}::uuid, roles = ${roles}::int,
           fetched_at = ${s.now()}::timestamptz
     where company_key = ${c.key}`;
  return state;
}
