/**
 * Plan 44, Roles for you, in the browser (§10): what the student's profile is read from, the calls to the Roles routes,
 * the matches kept in this browser's database, the search read in steps, what the student does with a role, and
 * "Find a way in".
 *
 * - The profile is read from the lines this browser holds: the resume's kept facets (lines the student unticked are
 *   never sent) and the student's own LinkedIn profile. The server reads them into skills and kinds of role; the
 *   student corrects that; the corrected profile is saved and matched. A copy is kept here so the screen opens at once.
 * - A search is a job, not one long request (§5): /roles/search lists the roles to read, then /roles/more reads a few
 *   at a time until it is done. Each step is one short call, well inside the client's 25 seconds. The loop outlives
 *   the page: leaving Roles and coming back finds it still going, or carries on from where the last visit stopped.
 *   In production the server answers /roles/more at once and reads behind the answer, so each answer holds every row
 *   read so far and `done: false` until none is left: the loop waits between asks, keeps rows by id (never twice),
 *   stops on `done`, shows `note`, follows the search that replaced its own (404 `search_replaced`), and when nothing
 *   more is read for a long while it stops asking and shows the rest with their estimates.
 * - Every match is kept in `roleMatches`, so a reload, an offline visit and a chat card show the last matches.
 * - Plan 47: every listed role has a number. A role not read closely comes with the fit estimated from its listing
 *   (`fit.estimated`), which the filters and the order treat as a score; opening one asks the server to read it
 *   closely (`readClosely`). The "For you" list shows at most two roles a company, the best two (`capPerCompany`),
 *   with the rest behind "2 more at Stripe". Places are matched by metro (`rolePlaces.ts`). When the filters leave
 *   few roles, the server is asked for more that pass them (`moreForFilters`), which costs no close read.
 * - The demo student runs on sample roles in the browser (`rolesSim.ts`); a local copy with no Orbit account has no
 *   Roles at all.
 */
import {
  type DismissReason,
  type FitCapFact,
  fitOnHundred,
  type Job,
  type JobLevel,
  levelsFor,
  type MatchStatus,
  normalizeCompany,
  ownCareers,
  type Person,
  type PostingInfo,
  type ProfileLevel,
  type ProfileLines,
  placeIn,
  placeLabel,
  placeLabels,
  type ReachPath,
  type RoleMatch,
  type RoleProfile,
  type RolesCoverage,
  type RolesHeld,
  type RolesListFilter,
  type RolesProfileResponse,
  type TargetPlan,
  TIE_BAND_LABELS,
  tieBand,
  type User,
} from '@orbit/core';
import { audit } from '../db/repo';
import { allPeople } from '../db/rows';
import { db, type RoleMatchRow } from '../db/schema';
import {
  type ApiFailure,
  type ApiResult,
  type ApiRoutes,
  callApi,
  isServerUser,
} from '../integrations/orbitApi';
import { readView, writeView } from '../state/viewState';
import { featureOn } from './features';
import { barsOfScore } from './peopleSearch';
import { currentResumeFacets } from './resume';
import { ensureRolePlaces } from './rolePlaces';
import { profileKey } from './roleProfileKey';
import type { RolesSim, RolesSimState } from './rolesSim';
import { withWhere } from './rolesWhere';
import { ownProfile, readOwnProfile } from './selfProfile';
import { buildTargetPlan } from './targetPlan';
import { addTarget } from './targets';

/** engine/demo DEMO_USER_ID (not imported: demo.ts imports most of the engine) */
const DEMO_ID = 'demo-user';

// ---- where Roles runs ------------------------------------------------------------------------------------------

export type RolesMode = 'server' | 'demo' | 'off';

/** The demo student on sample roles; an Orbit account with the feature on against the server; else nothing. */
export function rolesMode(userId: string | undefined): RolesMode {
  if (!userId || !featureOn('roles', userId)) return 'off';
  if (userId === DEMO_ID) return 'demo';
  return isServerUser(userId) ? 'server' : 'off';
}

type RolesRoute = Extract<keyof ApiRoutes, `/roles/${string}`>;

const sims = new Map<string, Promise<RolesSim>>();
const SIM_KEY = (userId: string) => `roles:demo:${userId}`;

/**
 * The demo student's sample server, its state kept in this browser so a reload finds it as it was. The sample roles
 * are downloaded only here, so nobody with an account of their own fetches them.
 */
function demoSim(userId: string): Promise<RolesSim> {
  let sim = sims.get(userId);
  if (!sim) {
    sim = Promise.all([import('./rolesSim'), import('./rolesSample')]).then(
      ([{ createRolesSim }, { SAMPLE_MORE }]) =>
        createRolesSim({
          // a few at a time, so the table is seen filling in as the server's would
          step: 6,
          // the wider sample: what a filter or "2 more at Stripe" reaches beyond the roles a search lists
          more: SAMPLE_MORE,
          load: async () => (await db.kv.get(SIM_KEY(userId)))?.value as RolesSimState | undefined,
          save: async (s) => {
            await db.kv.put({ key: SIM_KEY(userId), value: s });
          },
        }),
    );
    // a download that failed is asked for again next time
    sim.catch(() => sims.delete(userId));
    sims.set(userId, sim);
  }
  return sim;
}

/** Test hook: forget the demo's sample servers held in memory. */
export function resetRolesForTests(): void {
  sims.clear();
  proposals.clear();
  for (const r of running.values()) r.abort.abort();
  running.clear();
  asked.clear();
  reading.clear();
  tried.clear();
  companiesAsked.clear();
  postingAsked.clear();
  companyPollMs = undefined;
}

const OFF: ApiFailure = {
  ok: false,
  reason: 'off',
  message: 'Roles needs an Orbit account with Roles turned on.',
};

/** One Roles route: the server's, or the demo's sample one. Never throws. */
export async function rolesCall<R extends RolesRoute>(
  userId: string,
  route: R,
  body: ApiRoutes[R][0],
): Promise<ApiResult<ApiRoutes[R][1]>> {
  const mode = rolesMode(userId);
  if (mode === 'off') return OFF;
  if (mode === 'server') return callApi(route, body);
  // the sample server matches places by metro, as the real one does
  await ensureRolePlaces();
  const r = await (await demoSim(userId)).handle(route, body as Record<string, unknown>);
  return r.ok
    ? { ok: true, value: r.value as ApiRoutes[R][1] }
    : { ok: false, reason: 'error', message: r.message, status: r.status, code: r.code };
}

// ---- the profile -----------------------------------------------------------------------------------------------

const PROFILE_KEY = (userId: string) => `roles:profile:${userId}`;
const SEARCH_KEY = (userId: string) => `roles:search:${userId}`;
const WATCH_KEY = (userId: string) => `roles:watching:${userId}`;

/** What this browser keeps of the profile: the one the student confirmed, when, and the note the reading left. */
export interface KeptProfile {
  profile: RoleProfile;
  at: string;
  note?: string;
}

/** Where the student can be read from, and what each holds. */
export interface ProfileSources {
  resume?: { filename: string; lines: number };
  /** connected: LinkedIn is linked; read: Orbit has read the profile; described: some job on it says what they did */
  linkedin?: { connected: boolean; read: boolean; described: boolean };
}

export async function profileSources(userId: string): Promise<ProfileSources> {
  const [resume, facets, own, integrations] = await Promise.all([
    db.resumes
      .where('userId')
      .equals(userId)
      .filter((r) => r.isCurrent)
      .first(),
    currentResumeFacets(userId),
    ownProfile(userId),
    db.integrations.where('userId').equals(userId).toArray(),
  ]);
  const connected =
    userId === DEMO_ID ||
    integrations.some((i) => i.provider === 'linkedin_live' && i.status === 'active') ||
    !!own;
  const usable = facets.filter((f) => ['experience', 'education', 'project', 'skill_group'].includes(f.kind));
  return {
    resume: resume && usable.length ? { filename: resume.filename, lines: usable.length } : undefined,
    linkedin: connected
      ? {
          connected,
          read: !!own,
          described: !!own?.profile.experience.some((x) => !!x.description?.trim()),
        }
      : undefined,
  };
}

const lineSplit = (text: string): string[] =>
  text
    .split(/\n+|(?<=[.;])\s+(?=[A-Z])/)
    .map((l) => l.replace(/^[-•*\s]+/, '').trim())
    .filter(Boolean);

/**
 * The lines the server reads the profile from: the resume's kept facets (an unticked line is never sent) and the
 * LinkedIn profile, as asked. Names, addresses and numbers are not in either: the summary line, which names the
 * student, is left out.
 */
export async function profileLines(
  user: Pick<User, 'id'>,
  use: { resume: boolean; linkedin: boolean },
): Promise<ProfileLines> {
  const out: ProfileLines = {};
  if (use.resume) {
    const facets = await currentResumeFacets(user.id);
    if (facets.length) {
      const ed = facets.filter((f) => f.kind === 'education');
      const courses = ed.flatMap((f) => {
        const m = /courses?:\s*([^.]+)/i.exec(f.text);
        return m ? m[1]!.split(/,\s*/).map((c) => c.trim()) : [];
      });
      out.resume = {
        experience: facets
          .filter((f) => f.kind === 'experience')
          .map((f) => ({
            title: f.title ?? '',
            org: f.organizationName,
            start: f.startDate,
            end: f.endDate,
            lines: lineSplit(f.text),
          }))
          .filter((x) => x.title || x.org),
        education: ed.map((f) => {
          const degree = f.title;
          const field =
            /\b(?:in|of)\s+([A-Z][\w &]+)$/.exec(degree ?? '')?.[1] ??
            degree?.replace(/^(B\.?S\.?|B\.?A\.?|M\.?S\.?)\s+/i, '');
          return {
            school: f.organizationName ?? f.title ?? '',
            degree,
            field: field || undefined,
            end: f.endDate,
            lines: lineSplit(f.text).filter((l) => !/^gpa\b/i.test(l)),
          };
        }),
        projects: facets
          .filter((f) => f.kind === 'project')
          .map((f) => ({ title: f.title, lines: lineSplit(f.text) })),
        skills: facets
          .filter((f) => f.kind === 'skill_group')
          .flatMap((f) => f.text.split(/[,;\n]\s*/))
          .map((s) => s.replace(/^[^:]*:\s*/, '').trim())
          .filter(Boolean),
        courses,
      };
    }
  }
  if (use.linkedin) {
    const p = (await ownProfile(user.id))?.profile;
    if (p)
      out.linkedin = {
        headline: p.headline,
        about: p.about,
        positions: p.experience
          .filter((x) => x.title)
          .map((x) => ({
            title: x.title!,
            org: x.company,
            start: x.start,
            end: x.end,
            description: x.description,
          })),
        schools: p.education.map((e) => ({
          school: e.school,
          degree: e.degree,
          field: e.field,
          start: e.start,
          end: e.end,
        })),
        skills: p.skills ?? [],
        projects: (p.projects ?? []).map((x) => ({ name: x.name, description: x.description })),
      };
  }
  return out;
}

/**
 * Read the student's profile from what they chose, into the profile Orbit proposes. LinkedIn is read first when it
 * has not been yet. Answers the proposal and a note when it read little, or why it could not.
 */
export async function readProfile(
  user: User,
  use: { resume: boolean; linkedin: boolean },
): Promise<{ ok: true; proposed: RoleProfile; note?: string } | { ok: false; message: string }> {
  if (use.linkedin && !(await ownProfile(user.id)))
    await readOwnProfile(user, { force: true }).catch(() => undefined);
  const lines = await profileLines(user, use);
  if (!lines.resume && !lines.linkedin)
    return {
      ok: false,
      message: use.linkedin
        ? 'Orbit could not read your LinkedIn profile just now. Try again, or upload a resume.'
        : 'Orbit found no lines on your resume to read. Upload it again, or tick the lines it read in Settings.',
    };
  const r = await rolesCall(user.id, '/roles/profile', { read: lines });
  if (!r.ok) return { ok: false, message: r.message };
  const proposed = (r.value as RolesProfileResponse).proposed;
  if (!proposed) return { ok: false, message: 'Orbit could not read a profile from that. Try again.' };
  const goals = await db.goals.get(user.id);
  return {
    ok: true,
    proposed: withWhere(withLevels(proposed), goals, user),
    note: (r.value as RolesProfileResponse).note,
  };
}

/**
 * The server leaves `wants.levels` empty to mean "the levels that fit the profile's level". The profile screen shows
 * levels as ticked boxes, so an empty list is filled with those levels here: the student sees which are searched and
 * unticks what they do not want. The search is the same either way.
 */
export function withLevels(p: RoleProfile): RoleProfile {
  return p.wants.levels.length ? p : { ...p, wants: { ...p.wants, levels: levelsFor(p.level) } };
}

export async function keptProfile(userId: string): Promise<KeptProfile | undefined> {
  return (await db.kv.get(PROFILE_KEY(userId)))?.value as KeptProfile | undefined;
}

/**
 * Save the profile the student confirmed and start a search on it. A search still running for the old profile is
 * dropped, and its rows with it: nothing scored for the old profile appears.
 */
export async function saveProfile(
  user: User,
  profile: RoleProfile,
  opts: { note?: string; search?: boolean } = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = await rolesCall(user.id, '/roles/profile', { save: profile });
  if (!r.ok) return { ok: false, message: r.message };
  const saved = withLevels((r.value as RolesProfileResponse).profile ?? profile);
  const before = await keptProfile(user.id);
  await db.kv.put({
    key: PROFILE_KEY(user.id),
    value: {
      profile: saved,
      at: new Date().toISOString(),
      note: opts.note ?? before?.note,
    } satisfies KeptProfile,
  });
  void audit(user.id, before ? 'roles.profile_changed' : 'roles.profile_built', {
    metadata: {
      sources: saved.sources,
      kinds: saved.kinds.filter((k) => k.on).map((k) => k.title),
      skills: saved.skills.length,
      level: saved.level,
    },
  });
  const changed = !before || profileKey(before.profile) !== profileKey(saved);
  // a search for the old profile is dropped with its rows, whether or not a new one starts now
  if (changed && before) await dropSearch(user.id);
  if (opts.search !== false) void runSearch(user, { fresh: changed });
  return { ok: true };
}

/**
 * The profile from the server, kept here (a new browser, or another device changed it). The server answers `profile`
 * only once the student has confirmed one; before that it answers what Orbit proposed, which is never kept as their
 * profile: `proposedProfile` hands it to the review screen.
 */
export async function syncProfile(user: User): Promise<KeptProfile | undefined> {
  const r = await rolesCall(user.id, '/roles/profile', { get: true });
  const kept = await keptProfile(user.id);
  if (!r.ok) return kept;
  const p = (r.value as RolesProfileResponse).profile;
  if (!p) {
    const proposed = (r.value as RolesProfileResponse).proposed;
    if (proposed && !kept) proposals.set(user.id, withLevels(proposed));
    return kept;
  }
  const next: KeptProfile = {
    profile: withLevels(p),
    at: kept?.at ?? new Date().toISOString(),
    note: kept?.note,
  };
  await db.kv.put({ key: PROFILE_KEY(user.id), value: next });
  return next;
}

const proposals = new Map<string, RoleProfile>();

/**
 * What Orbit read for a student who has not confirmed a profile yet (they left before "Find roles"), as the last
 * `syncProfile` found it on the server: the review screen opens on it again, with no second read.
 */
export function proposedProfile(userId: string): RoleProfile | undefined {
  return proposals.get(userId);
}

// ---- the matches kept in this browser ---------------------------------------------------------------------------

/** Where the search stands, kept so a reload or the next visit carries on from it. */
export interface KeptSearch {
  searchId: string;
  listed: number;
  read: number;
  done: boolean;
  coverage?: RolesCoverage;
  note?: string;
  /** when the last answer came */
  at: string;
  /** the profile the search is for */
  profileKey?: string;
  /** companies the search holds roles back for: it lists two a company, the best two (plan 47) */
  held?: RolesHeld[];
}

export async function keptSearch(userId: string): Promise<KeptSearch | undefined> {
  return (await db.kv.get(SEARCH_KEY(userId)))?.value as KeptSearch | undefined;
}

const rowId = (userId: string, matchId: string) => `${userId}:${matchId}`;

/** A row as kept, with the search it came from (a match read for an older profile is not shown in the table). */
export type KeptMatchRow = RoleMatchRow;

/**
 * Keep what the server answered: new rows are added, known ones replaced, the search they came from kept. With
 * `known: 'stay'` a row already kept stays under the search it is kept under (a role listed for a filter, or read
 * closely on its own, that the search also lists). With `known: 'searched'` only a role kept for a search of the
 * student's own (a company named, a filter) stays where it is kept: the server lists those with the search's own
 * roles, and bringing the list up to date must not move them into "For you".
 */
export async function keepMatches(
  userId: string,
  matches: RoleMatch[],
  searchId?: string,
  opts: { known?: 'stay' | 'searched' } = {},
): Promise<void> {
  if (!matches.length) return;
  const ids = matches.map((m) => rowId(userId, m.id));
  const had = await db.roleMatches.bulkGet(ids);
  const at = new Date().toISOString();
  await db.roleMatches.bulkPut(
    matches.map((m, i) => {
      const was = (had[i] as KeptMatchRow | undefined)?.searchId;
      return {
        id: ids[i]!,
        userId,
        match: m,
        keptAt: at,
        // a posting the student scored themselves stays marked as theirs, whatever search lists it later; a role the
        // search lists is the search's, however else it was also listed
        searchId:
          was === PASTED
            ? PASTED
            : opts.known === 'stay' && was
              ? was
              : opts.known === 'searched' && was?.endsWith(MORE_MARK)
                ? was
                : (searchId ?? was),
      };
    }) as KeptMatchRow[],
  );
}

/**
 * The search the roles listed for a filter are kept under: the search's own id with a mark, so the table lists them
 * with the search's roles and the search's bookkeeping (what it listed, what has been taken down) leaves them alone.
 */
const MORE_MARK = '+more';
export const moreOf = (searchId: string) => `${searchId}${MORE_MARK}`;

/** The search a posting the student pasted or linked is kept under (the server lists it with every search). */
export const PASTED = 'pasted';

/** Every match kept for the student, with the search each came from. */
export async function keptMatches(userId: string): Promise<KeptMatchRow[]> {
  const rows = (await db.roleMatches.where('userId').equals(userId).toArray()) as KeptMatchRow[];
  return rows.map(onHundred);
}

/** A row kept before the score went out of 100 reads on the new scale (core's fitOnHundred). */
function onHundred<T extends { match: RoleMatch }>(row: T): T {
  const f = row.match.fit;
  if (!f || f.scale === 100) return row;
  return { ...row, match: { ...row.match, fit: fitOnHundred(f, row.match.answers) } };
}

/** The least fit shown, out of 100: a filter kept from before (out of 10) is read at ten times. */
export function fitFloor(minFit: number): number {
  return minFit > 0 && minFit <= 10 ? (minFit === 1 ? 0 : minFit * 10) : minFit;
}

/** One kept match by its id. */
export async function keptMatch(userId: string, matchId: string): Promise<RoleMatch | undefined> {
  const row = await db.roleMatches.get(rowId(userId, matchId));
  return row ? onHundred(row as KeptMatchRow).match : undefined;
}

/**
 * The roles the table lists: the current search's and the postings the student scored themselves, not dismissed,
 * still open. A role still to be read is left out until it is read, unless the server sent it with its rough parts
 * (`roughFit`: the model is off, a limit is reached, the search stopped): that one is listed, marked "Not read
 * closely yet".
 */
export function tableMatches(rows: KeptMatchRow[], search: KeptSearch | undefined): RoleMatch[] {
  return rows
    .filter(
      (r) =>
        !search ||
        r.searchId === search.searchId ||
        r.searchId === PASTED ||
        r.searchId === moreOf(search.searchId),
    )
    .map((r) => r.match)
    .filter(
      (m) =>
        m.status !== 'dismissed' &&
        !m.job.closedAt &&
        m.state !== 'gone' &&
        (m.state !== 'to_read' || !!m.fit || !!m.roughFit),
    );
}

/** A role kept because the student searched for it (a company named, a filter, a posting pasted), not listed for them. */
const searchedRow = (r: KeptMatchRow, search: KeptSearch | undefined) =>
  r.searchId === PASTED || (!!search && r.searchId === moreOf(search.searchId));

/**
 * "For you" with nothing typed or filtered: the roles the search itself listed. What the student searched for lists
 * with these while they search (`tableMatches`), and goes when they stop; a search never changes this list or its
 * count. Saving a role keeps it (Saved lists every saved role, wherever it was found).
 */
export function forYouMatches(rows: KeptMatchRow[], search: KeptSearch | undefined): RoleMatch[] {
  return tableMatches(
    rows.filter((r) => !searchedRow(r, search)),
    search,
  );
}

/** What Saved lists: saved, applied and interviewing, closed ones too (they say "No longer listed"). */
export function savedMatches(rows: KeptMatchRow[]): RoleMatch[] {
  return rows
    .map((r) => r.match)
    .filter((m) => m.status === 'saved' || m.status === 'applied' || m.status === 'interviewing');
}

/** The table's rows for an older profile go: a new profile's search starts on an empty table. Saved ones stay. */
async function dropSearch(userId: string): Promise<void> {
  cancelSearch(userId);
  const rows = await keptMatches(userId);
  const gone = rows
    .filter((r) => r.match.status === 'new' || r.match.status === 'dismissed')
    .map((r) => r.id);
  await db.roleMatches.bulkDelete(gone);
  await db.kv.delete(SEARCH_KEY(userId));
}

/**
 * A search's answer was being kept when the search was cancelled (a new profile, a newer search): what it just kept
 * goes, so nothing listed for the old one appears. Saved and applied roles stay; the newer search keeps its own.
 */
async function unkeep(userId: string, searchId: string, matches: RoleMatch[]): Promise<void> {
  const ids = matches.map((m) => rowId(userId, m.id));
  const rows = (await db.roleMatches.bulkGet(ids)) as (KeptMatchRow | undefined)[];
  await db.roleMatches.bulkDelete(
    rows
      .filter((r): r is KeptMatchRow => !!r && r.searchId === searchId && r.match.status === 'new')
      .map((r) => r.id),
  );
  const kept = await keptSearch(userId);
  if (kept?.searchId === searchId && !running.has(userId)) await db.kv.delete(SEARCH_KEY(userId));
}

/** The reads on their way that the page starts and does not wait for (a refresh on arriving, more for a filter). */
const onTheirWay = new Set<Promise<unknown>>();
function tracked<T>(p: Promise<T>): Promise<T> {
  onTheirWay.add(p);
  void p.finally(() => onTheirWay.delete(p)).catch(() => {});
  return p;
}

/**
 * Test hook: wait for the reads still on their way. One the page started is not awaited by anything, and its writes
 * would otherwise land after the test is over, in the next test's fresh database (or a closed one).
 */
export async function rolesSettledForTests(): Promise<void> {
  while (onTheirWay.size) await Promise.allSettled([...onTheirWay]);
}

/** Bring the kept copy up to date from the server's stored matches (free): the matches and Saved. */
export function refreshMatches(
  user: Pick<User, 'id'>,
  opts: {
    /** also the roles not read closely yet; by default whenever the kept search is over and none is running */
    rest?: boolean;
  } = {},
): Promise<{ ok: boolean; offline?: boolean }> {
  return tracked(refreshNow(user, opts));
}

async function refreshNow(
  user: Pick<User, 'id'>,
  opts: { rest?: boolean },
): Promise<{ ok: boolean; offline?: boolean }> {
  const search = await keptSearch(user.id);
  // a search that is over: the roles it could not read closely come too, so they stay listed as such
  const rest = opts.rest ?? (!!search?.done && !searchRunning(user.id));
  const [list, saved] = await Promise.all([
    rolesCall(user.id, '/roles/list', rest ? { view: 'matches', rest: true } : { view: 'matches' }),
    rolesCall(user.id, '/roles/list', { view: 'saved' }),
  ]);
  if (!list.ok) return { ok: false, offline: list.reason === 'network' };
  const searchId = list.value.searchId ?? search?.searchId;
  // the server lists what the student searched for with the search's own roles: those stay out of "For you"
  await keepMatches(user.id, list.value.matches, searchId, { known: 'searched' });
  if (saved.ok) await keepMatches(user.id, saved.value.matches);
  // a role taken down since: it leaves the table; Saved keeps it, marked as no longer listed
  const listed = new Set(list.value.matches.map((m) => m.id));
  const rows = await keptMatches(user.id);
  // only when the whole list was asked for (the roles not read closely too): a role missing from it is gone
  const closed = rows.filter(
    (r) =>
      rest &&
      r.searchId === searchId &&
      r.match.status === 'new' &&
      !listed.has(r.match.id) &&
      search?.done &&
      !r.match.job.closedAt,
  );
  if (closed.length)
    await db.roleMatches.bulkPut(
      closed.map((r) => ({ ...r, match: { ...r.match, state: 'gone' as const } })),
    );
  if (searchId && (!search || search.searchId !== searchId))
    await db.kv.put({
      key: SEARCH_KEY(user.id),
      value: {
        searchId,
        listed: list.value.matches.length,
        read: list.value.matches.filter((m) => m.fit && !m.fit.estimated).length,
        done: true,
        coverage: list.value.coverage,
        at: new Date().toISOString(),
        ...(list.value.held?.length ? { held: list.value.held } : {}),
      } satisfies KeptSearch,
    });
  return { ok: true };
}

// ---- the search, read in steps --------------------------------------------------------------------------------

/** What the page shows while a search runs: kept in viewState, so it is there when the student comes back. */
export interface RolesRun {
  phase: 'idle' | 'running';
  run: number;
  error?: string;
  offline?: boolean;
}
export const RUN_KEY = (userId: string) => `roles:run:${userId}`;
const IDLE: RolesRun = { phase: 'idle', run: 0 };

const running = new Map<string, { run: number; abort: AbortController }>();
let runs = 0;

export function searchRunning(userId: string): boolean {
  return running.has(userId);
}

/** Stop the search running for the student (a new profile, or they left for good). Its later answers are dropped. */
export function cancelSearch(userId: string): void {
  const r = running.get(userId);
  if (!r) return;
  r.abort.abort();
  running.delete(userId);
  writeView<RolesRun>(RUN_KEY(userId), (s) => ({ ...s, phase: 'idle' }), IDLE);
}

/**
 * Run the student's search: /roles/search lists what to read (or, with `resume`, the kept search carries on), then
 * /roles/more reads a few at a time until done. Each answer is kept as it comes, so the table fills in. A newer run,
 * or a profile saved meanwhile, makes this one stop and drop what it gets back.
 */
export async function runSearch(
  user: Pick<User, 'id'>,
  opts: { fresh?: boolean; resume?: boolean } = {},
): Promise<{ ok: boolean; message?: string }> {
  const userId = user.id;
  cancelSearch(userId);
  const run = ++runs;
  const abort = new AbortController();
  running.set(userId, { run, abort });
  writeView<RolesRun>(RUN_KEY(userId), { phase: 'running', run }, IDLE);
  const live = () => running.get(userId)?.run === run && !abort.signal.aborted;
  const kept = await keptProfile(userId);
  const key = kept ? profileKey(kept.profile) : undefined;
  const finish = (r: { ok: boolean; message?: string; offline?: boolean }) => {
    if (live()) {
      running.delete(userId);
      writeView<RolesRun>(
        RUN_KEY(userId),
        { phase: 'idle', run, error: r.ok ? undefined : r.message, offline: r.offline },
        IDLE,
      );
    }
    return r;
  };
  try {
    let search = await keptSearch(userId);
    const carryOn =
      opts.resume && search && !search.done && (!search.profileKey || search.profileKey === key);
    if (!carryOn) {
      const r = await rolesCall(userId, '/roles/search', opts.fresh ? { fresh: true } : {});
      if (!live()) return { ok: false };
      if (!r.ok) return finish({ ok: false, message: r.message, offline: r.reason === 'network' });
      search = {
        searchId: r.value.searchId,
        listed: r.value.listed,
        read: r.value.read,
        done: r.value.done,
        coverage: r.value.coverage,
        note: r.value.note,
        at: new Date().toISOString(),
        profileKey: key,
        ...(r.value.held?.length ? { held: r.value.held } : {}),
      };
      await keepMatches(userId, r.value.matches, search.searchId);
      await db.kv.put({ key: SEARCH_KEY(userId), value: search });
      // cancelled while its answer was being kept (the profile changed): the answer is dropped after all
      if (!live()) {
        await unkeep(userId, search.searchId, r.value.matches);
        return { ok: false };
      }
      void audit(userId, 'roles.search_run', {
        metadata: { listed: search.listed, fresh: !!opts.fresh },
      });
    }
    // carrying on a search that had stopped: the line that said so goes, the reading is on again
    if (carryOn && search?.note === STALLED_NOTE) {
      search = { ...search, note: undefined };
      await db.kv.put({ key: SEARCH_KEY(userId), value: search });
    }
    let retried = false;
    let first = true;
    // when one more role was last read: a search that stops growing is not asked about for ever
    let progressAt = now();
    let lastRead = search?.read ?? 0;
    while (search && !search.done) {
      // the server reads in the background and answers with what it has read so far: the next ask waits a beat
      // (never a tight loop); each answer replaces the rows by id
      if (!first) await pause(pauseFor(userId), abort.signal);
      first = false;
      if (!live()) return { ok: false };
      const r = await rolesCall(userId, '/roles/more', { searchId: search.searchId });
      if (!live()) return { ok: false };
      if (!r.ok) {
        // a newer search took this one's place (another tab or device ran one, or the profile changed there), or the
        // server no longer has it: ask once which search to follow. Not a fresh search: that would replace the newer
        // one in turn, and spend one of the day's searches.
        if (r.status === 404 && r.code !== 'not_offered' && !retried) {
          retried = true;
          const s = await rolesCall(userId, '/roles/search', {});
          if (!live()) return { ok: false };
          if (!s.ok) return finish({ ok: false, message: s.message, offline: s.reason === 'network' });
          search = {
            searchId: s.value.searchId,
            listed: s.value.listed,
            read: s.value.read,
            done: s.value.done,
            coverage: s.value.coverage,
            note: s.value.note,
            at: new Date().toISOString(),
            profileKey: key,
            ...(s.value.held?.length ? { held: s.value.held } : {}),
          };
          await keepMatches(userId, s.value.matches, search.searchId);
          await db.kv.put({ key: SEARCH_KEY(userId), value: search });
          if (!live()) {
            await unkeep(userId, search.searchId, s.value.matches);
            return { ok: false };
          }
          progressAt = now();
          lastRead = search.read;
          first = true;
          continue;
        }
        return finish({ ok: false, message: r.message, offline: r.reason === 'network' });
      }
      search = {
        ...search,
        listed: r.value.listed,
        read: r.value.read,
        // done is the server's word alone: a search can end with roles it could not read (they come with the answer)
        done: r.value.done,
        coverage: r.value.coverage ?? search.coverage,
        note: r.value.note ?? search.note,
        at: new Date().toISOString(),
        ...(r.value.held?.length ? { held: r.value.held } : {}),
      };
      await keepMatches(userId, r.value.matches, search.searchId);
      await db.kv.put({ key: SEARCH_KEY(userId), value: search });
      if (search.read > lastRead) {
        lastRead = search.read;
        progressAt = now();
      } else if (!search.done && now() - progressAt >= stallMs()) {
        // nothing more was read for a long while: stop asking. What is read stays; the rest are listed as not read
        // closely yet; the search is left open, so the next visit carries on from here.
        await refreshMatches(user, { rest: true });
        if (!live()) return { ok: false };
        search = { ...search, note: STALLED_NOTE, at: new Date().toISOString() };
        await db.kv.put({ key: SEARCH_KEY(userId), value: search });
        void audit(userId, 'roles.search_stalled', {
          metadata: { listed: search.listed, read: search.read },
        });
        return finish({ ok: true });
      }
    }
    return finish({ ok: true });
  } catch (e) {
    return finish({ ok: false, message: e instanceof Error ? e.message : 'The search stopped. Try again.' });
  }
}

/**
 * How long the loop keeps asking while nothing more is read. The server reads ten roles behind each answer, and a
 * slow one can take a minute; past this the reading has stopped (the model is down, the read died), and asking on
 * would only spin.
 */
export const STALL_MS = 90_000;
export const STALLED_NOTE =
  'Orbit is taking longer than usual to read the rest. They are listed with an estimate for now, and the reading carries on the next time you open Roles.';
let stallOverride: number | undefined;
const stallMs = () => stallOverride ?? STALL_MS;
let now: () => number = () => Date.now();

/** Test hooks: how long without progress before the loop stops, and the clock it measures with. */
export function setRolesStallForTests(ms: number | undefined, clock?: () => number): void {
  stallOverride = ms;
  now = clock ?? (() => Date.now());
}

/** How long the loop waits between /roles/more calls: the server's background read, or the demo filling in. */
let pauseOverride: number | undefined;
export const MORE_PAUSE_MS = 2500;
function pauseFor(userId: string): number {
  if (pauseOverride !== undefined) return pauseOverride;
  if (import.meta.env.MODE === 'test') return 0;
  return rolesMode(userId) === 'demo' ? 350 : MORE_PAUSE_MS;
}

/** Test hook: the wait between /roles/more calls (undefined restores the default). */
export function setRolesPauseForTests(ms: number | undefined): void {
  pauseOverride = ms;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((res) => {
    const t = setTimeout(res, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        res();
      },
      { once: true },
    );
  });
}

/** The run as it stands, read outside React. */
export function rolesRun(userId: string): RolesRun {
  return readView<RolesRun>(RUN_KEY(userId)) ?? IDLE;
}

// ---- what the student does with a role ---------------------------------------------------------------------------

export const DISMISS_REASONS: { value: DismissReason; label: string }[] = [
  { value: 'kind', label: 'Wrong kind of role' },
  { value: 'level', label: 'Wrong level' },
  { value: 'place', label: 'Wrong place' },
  { value: 'company', label: 'Not interested in the company' },
];

/** Save, dismiss with a reason, mark applied or interviewing: kept here at once, then on the server. */
export function actOnMatch(
  user: Pick<User, 'id'>,
  match: RoleMatch,
  status: MatchStatus,
  reason?: DismissReason,
): Promise<{ ok: true; match: RoleMatch } | { ok: false; message: string }> {
  return tracked(actNow(user, match, status, reason));
}

/** The last call to the server per role: the next one waits for it, so two quick presses land in the order pressed. */
const actTurns = new Map<string, Promise<unknown>>();
/** The row as the server last had it, while presses are on their way: what a refusal goes back to. */
const actSettled = new Map<string, KeptMatchRow | undefined>();

async function actNow(
  user: Pick<User, 'id'>,
  match: RoleMatch,
  status: MatchStatus,
  reason?: DismissReason,
): Promise<{ ok: true; match: RoleMatch } | { ok: false; message: string }> {
  const id = rowId(user.id, match.id);
  const before = (await db.roleMatches.get(id)) as KeptMatchRow | undefined;
  const next: RoleMatch = {
    ...match,
    status,
    dismissReason: status === 'dismissed' ? (reason ?? 'other') : undefined,
  };
  await db.roleMatches.put({
    id,
    userId: user.id,
    match: next,
    keptAt: new Date().toISOString(),
    searchId: before?.searchId,
  } as KeptMatchRow);
  if (!actTurns.has(id)) actSettled.set(id, before);
  const turn = (actTurns.get(id) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() =>
      rolesCall(user.id, '/roles/act', {
        matchId: match.id,
        status,
        ...(status === 'dismissed' ? { dismissReason: reason ?? 'other' } : {}),
      }),
    );
  actTurns.set(id, turn);
  let r: Awaited<typeof turn>;
  try {
    r = await turn;
  } finally {
    if (actTurns.get(id) === turn) actTurns.delete(id);
  }
  // pressed again while this was on its way: the row shows the newer press, and this answer must not undo it
  const overtaken = actTurns.has(id);
  if (!r.ok) {
    // put it back as it was: the server did not take it
    const was = actSettled.get(id);
    if (was && !overtaken) await db.roleMatches.put(was);
    return { ok: false, message: r.message };
  }
  const out = r.value.match ?? next;
  const row = {
    id,
    userId: user.id,
    match: out,
    keptAt: new Date().toISOString(),
    searchId: before?.searchId,
  } as KeptMatchRow;
  actSettled.set(id, row);
  if (overtaken) return { ok: true, match: out };
  await db.roleMatches.put(row);
  // the day they said they applied, kept here for "Applied Nov 21"; taken back with the status
  const applied = await appliedOf(user.id, match.id);
  if (status === 'applied' && !applied?.at)
    await db.kv.put({
      key: appliedKey(user.id, match.id),
      value: { ...applied, at: new Date().toISOString() },
    });
  else if (status !== 'applied' && status !== 'interviewing' && applied?.at)
    await db.kv.put({ key: appliedKey(user.id, match.id), value: { ...applied, at: undefined } });
  const meta = { company: match.job.companyName, title: match.job.title, score: match.fit?.score };
  void audit(
    user.id,
    status === 'saved' ? 'roles.saved' : status === 'dismissed' ? 'roles.dismissed' : 'roles.status',
    {
      objectTable: 'roleMatches',
      objectId: match.id,
      metadata: { ...meta, status, ...(status === 'dismissed' ? { reason: reason ?? 'other' } : {}) },
    },
  );
  return { ok: true, match: out };
}

/** The role panel was opened (what the tab is judged on: whether students act on what it lists). */
export function roleOpened(userId: string, match: RoleMatch): void {
  void audit(userId, 'roles.opened', {
    objectTable: 'roleMatches',
    objectId: match.id,
    metadata: { company: match.job.companyName, title: match.job.title, score: match.fit?.score },
  });
}

export async function watching(userId: string): Promise<string[]> {
  return ((await db.kv.get(WATCH_KEY(userId)))?.value as string[] | undefined) ?? [];
}

/** Watch a company: Orbit says when a role there that fits appears. */
export async function watchCompany(
  user: Pick<User, 'id'>,
  companyName: string,
  on: boolean,
): Promise<{ ok: boolean; message?: string }> {
  const r = await rolesCall(user.id, '/roles/act', { watch: { companyName, on } });
  if (!r.ok) return { ok: false, message: r.message };
  const list =
    r.value.watching ??
    (on
      ? [...new Set([...(await watching(user.id)), companyName])]
      : (await watching(user.id)).filter((w) => normalizeCompany(w) !== normalizeCompany(companyName)));
  await db.kv.put({ key: WATCH_KEY(user.id), value: list });
  void audit(user.id, on ? 'roles.watch' : 'roles.unwatch', { metadata: { company: companyName } });
  return { ok: true };
}

/** One posting, by link or pasted text, scored now; kept so its panel opens like any other role. */
export async function scorePosting(
  user: Pick<User, 'id'>,
  input: { url?: string; text?: string },
): Promise<{ ok: true; match: RoleMatch } | { ok: false; message: string; offline?: boolean }> {
  const r = await rolesCall(user.id, '/roles/score', input);
  if (!r.ok) return { ok: false, message: r.message, ...(r.reason === 'network' ? { offline: true } : {}) };
  if (!r.value.match) return { ok: false, message: r.value.problem ?? 'Orbit could not score that posting.' };
  // a role the search already lists stays one of its roles; a new one is marked as pasted, and For you leaves it out
  await keepMatches(user.id, [r.value.match], PASTED, { known: 'stay' });
  void audit(user.id, 'roles.scored', {
    metadata: { company: r.value.match.job.companyName, score: r.value.match.fit?.score },
  });
  return { ok: true, match: r.value.match };
}

// ---- plan 48: a job link in the search box --------------------------------------------------------------------------

/** What a link carries for whoever shared it, not for the posting: left out when two links are compared. */
const TRACKING =
  /^(utm_.*|gh_src|gclid|fbclid|msclkid|dclid|yclid|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|igshid|li_fat_id|ref|ref_?src|referrer|refid|trk|trkinfo|trackingid|src|source|lever-source(\[\])?|lever-origin|ashby_source|ebp|recommendedflavor|alternatechannel|lipi|campaign|medium)$/i;

/**
 * A posting's link in one form, for finding the role it names among the student's: the host without "www", the path
 * without a trailing slash or "/apply", and the query without what tracks who shared it (`utm_source`, Greenhouse's
 * `gh_src`, LinkedIn's `refId` and `trackingId`). A LinkedIn job is its number, whichever of its links it came by.
 * Undefined when it is not a web address.
 */
export function postingUrlKey(raw: string): string | undefined {
  const t = raw.trim();
  if (!t || /\s/.test(t)) return undefined;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return undefined;
  const host = u.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/^job-boards\./, 'boards.');
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // a malformed escape: the path as written
  }
  if (/(^|\.)linkedin\.com$/.test(host)) {
    const id =
      /\/jobs\/view\/(?:[^/]*?-)?(\d{6,})/.exec(path)?.[1] ?? u.searchParams.get('currentJobId') ?? undefined;
    if (id) return `linkedin.com/jobs/view/${id}`;
  }
  path = path
    .replace(/\/(apply|application)\/?$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !TRACKING.test(k))
    .map(([k, v]) => `${k.toLowerCase()}=${v}`)
    .sort();
  return `${host}${path}${params.length ? `?${params.join('&')}` : ''}`;
}

/** The role a posting's link names among the given ones: its listing's link or where it applies, compared by key. */
export function roleAtLink(matches: RoleMatch[], url: string): RoleMatch | undefined {
  const key = postingUrlKey(url);
  if (!key) return undefined;
  const at = (m: RoleMatch) => [m.job.url, m.job.applyUrl].some((u) => !!u && postingUrlKey(u) === key);
  // one the student can act on before one they hid
  return matches.find((m) => at(m) && m.status !== 'dismissed') ?? matches.find(at);
}

// ---- plan 48: a company's roles, found when the search names it -------------------------------------------------------

/** A company key for a name, as the server keeps one ("Stripe, Inc." and "stripe" are "stripe"). */
export const companyKeyOfName = (name: string) => normalizeCompany(name) || name.trim().toLowerCase();

/**
 * The company the search box names, when it names one Orbit knows: the whole query is a company's name (a role's, a
 * target's, one watched, one the student's network works at, or a company with its own careers site). Undefined for
 * a title, a skill or words that are not a company Orbit knows.
 */
export function companyNamed(query: string, known: Iterable<string>): string | undefined {
  const q = query.trim();
  if (!q || q.length < 2 || /^https?:|\//i.test(q) || q.split(/\s+/).length > 4) return undefined;
  const key = companyKeyOfName(q);
  if (!key) return undefined;
  for (const name of known) if (name && companyKeyOfName(name) === key) return name;
  return ownCareers(q)?.name;
}

/** Whether a role is at the company named (by key: "Jane Street" is "Jane Street Capital" only when both say so). */
export const atCompany = (m: RoleMatch, company: string) =>
  companyKeyOfName(m.job.companyName) === companyKeyOfName(company);

/** How long to wait before asking again while a company's roles are looked for, and how many times at most. */
export const COMPANY_POLL_MS = 2500;
const COMPANY_POLLS = 16;
let companyPollMs: number | undefined;
/** Test hook: ask again sooner. */
export function setCompanyPollForTests(ms: number | undefined): void {
  companyPollMs = ms;
}

export type CompanyFetch =
  | {
      ok: true;
      company: string;
      known: boolean;
      /** the roles at the company now kept, by id */
      ids: string[];
      /** open roles there at any level */
      open: number;
      capped?: boolean;
    }
  | { ok: false; offline?: boolean; message: string };

/** companies asked about this visit, by student: answered once, then from the kept rows */
const companiesAsked = new Map<string, Promise<CompanyFetch>>();

/**
 * One company's open roles for the student, from the pool or looked for on demand (POST /roles/company): asked again
 * while the server is still looking, each answer's rows kept under the search so the list shows them. `guess`: the
 * words may not be a company; the server takes only a board that names itself so. Asked once a visit per company.
 */
export function companyRoles(
  user: Pick<User, 'id'>,
  company: string,
  o: { guess?: boolean; onFetching?: () => void } = {},
): Promise<CompanyFetch> {
  const key = `${user.id}|${companyKeyOfName(company)}|${o.guess ? 'g' : 'k'}`;
  const had = companiesAsked.get(key);
  if (had) return had;
  const p = tracked(companyNow(user, company, o)).then((r) => {
    // a failure is asked again on the next search for it
    if (!r.ok) companiesAsked.delete(key);
    return r;
  });
  companiesAsked.set(key, p);
  return p;
}

async function companyNow(
  user: Pick<User, 'id'>,
  company: string,
  o: { guess?: boolean; onFetching?: () => void },
): Promise<CompanyFetch> {
  for (let i = 0; i < COMPANY_POLLS; i++) {
    const r = await rolesCall(user.id, '/roles/company', { company, ...(o.guess ? { guess: true } : {}) });
    if (!r.ok) return { ok: false, message: r.message, ...(r.reason === 'network' ? { offline: true } : {}) };
    const v = r.value;
    const search = await keptSearch(user.id);
    const under = v.searchId ?? search?.searchId;
    if (v.matches.length)
      await keepMatches(user.id, v.matches, under ? moreOf(under) : undefined, { known: 'stay' });
    if (v.state === 'ready') {
      if (v.matches.length || v.via)
        void audit(user.id, 'roles.company', {
          metadata: { company: v.company, found: v.matches.length, via: v.via ?? 'pool' },
        });
      return {
        ok: true,
        company: v.company,
        known: v.known,
        ids: v.matches.map((m) => m.id),
        open: v.open,
        ...(v.capped ? { capped: true } : {}),
      };
    }
    o.onFetching?.();
    await new Promise((res) => setTimeout(res, companyPollMs ?? COMPANY_POLL_MS));
  }
  return { ok: false, message: 'Orbit is still looking. Search again in a minute.' };
}

/** read rows opened this visit whose posting's own lists were asked for */
const postingAsked = new Set<string>();

/**
 * The open role's posting lists (plan 48), for a role read closely before its lists came with it: asked for once a
 * visit (free: `/roles/score` with the id answers a read role as it is, with its lists).
 */
export function postingFor(user: Pick<User, 'id'>, match: RoleMatch): Promise<RoleMatch | undefined> {
  const key = rowId(user.id, match.id);
  if (match.posting || onlyEstimated(match) || postingAsked.has(key)) return Promise.resolve(undefined);
  postingAsked.add(key);
  return tracked(
    (async () => {
      const r = await rolesCall(user.id, '/roles/score', { matchId: match.id });
      if (!r.ok || !r.value.match?.posting) return undefined;
      await keepMatches(user.id, [r.value.match], undefined, { known: 'stay' });
      return r.value.match;
    })(),
  );
}

// ---- plan 47: a close read when a role is opened, and more roles for a filter ---------------------------------------

const reading = new Map<string, Promise<RoleMatch | undefined>>();
/** roles asked to be read closely this visit that came back with their estimate (a limit, the model off): not asked again */
const tried = new Set<string>();

/** Whether a role only has the estimate from its listing, so opening it is worth a close read. */
export function onlyEstimated(m: RoleMatch): boolean {
  return m.state !== 'read' && m.state !== 'gone' && !m.job.closedAt && (!m.fit || !!m.fit.estimated);
}

/**
 * The student opened a role that only has an estimate: ask the server to read that one closely now (`/roles/score`
 * with its id), and keep what comes back, so the number firms up while they look. The server decides whether today's
 * close reads allow it; when they do not the estimate stays, and the role is not asked about again this visit.
 * Answers the match as kept after the call, or undefined when nothing was asked.
 */
export function readClosely(user: Pick<User, 'id'>, match: RoleMatch): Promise<RoleMatch | undefined> {
  const key = rowId(user.id, match.id);
  if (!onlyEstimated(match) || tried.has(key)) return Promise.resolve(undefined);
  const going = reading.get(key);
  if (going) return going;
  const p = (async () => {
    const r = await rolesCall(user.id, '/roles/score', { matchId: match.id });
    if (!r.ok || !r.value.match) {
      // the role is not the server's any more (a new profile, a search replaced): nothing to keep
      tried.add(key);
      return undefined;
    }
    const got = r.value.match;
    if (onlyEstimated(got)) tried.add(key);
    await keepMatches(user.id, [got], undefined, { known: 'stay' });
    if (!onlyEstimated(got))
      void audit(user.id, 'roles.read_closely', {
        objectTable: 'roleMatches',
        objectId: got.id,
        metadata: { company: got.job.companyName, title: got.job.title, score: got.fit?.score },
      });
    return got;
  })().finally(() => reading.delete(key));
  reading.set(key, p);
  return tracked(p);
}

/** When the filters leave fewer roles than this, the server is asked for more that pass them. */
export const FEW_ROLES = 20;

/** Whether the filters narrow the list (a place, a level, kinds, remote, words): the least fit alone does not. */
export function narrows(f: RoleFilters): boolean {
  return !!f.place.trim() || f.level !== 'any' || f.kinds.length > 0 || f.remote || !!f.query.trim();
}

/** The filters as the server reads them, to list more roles that pass them. */
export function listFilterOf(f: RoleFilters, company?: string): RolesListFilter {
  const out: RolesListFilter = { minFit: fitFloor(f.minFit) };
  if (company) return { ...out, company };
  if (f.place.trim()) out.place = f.place.trim();
  if (f.level !== 'any') out.level = f.level;
  if (f.kinds.length) out.kinds = f.kinds;
  if (f.remote) out.remote = true;
  if (f.query.trim()) out.query = f.query.trim();
  return out;
}

/** filters already asked about this visit, by search: the same question is not asked twice */
const asked = new Set<string>();

/**
 * More roles that pass what the student is filtering by, from the server's whole table and not only the ones the
 * search listed (plan 47), each with its estimated fit; or, with `company`, the rest of one company's roles ("2 more
 * at Stripe"). Free: no close read is made. Kept under the search, so the table lists them. Answers how many came.
 */
export function moreForFilters(
  user: Pick<User, 'id'>,
  f: RoleFilters,
  opts: { company?: string } = {},
): Promise<{ ok: boolean; added: number }> {
  return tracked(moreNow(user, f, opts));
}

async function moreNow(
  user: Pick<User, 'id'>,
  f: RoleFilters,
  opts: { company?: string },
): Promise<{ ok: boolean; added: number }> {
  const search = await keptSearch(user.id);
  if (!search) return { ok: false, added: 0 };
  const filter = listFilterOf(f, opts.company);
  const key = `${user.id}|${search.searchId}|${JSON.stringify(filter)}`;
  if (asked.has(key)) return { ok: true, added: 0 };
  asked.add(key);
  const r = await rolesCall(user.id, '/roles/list', { view: 'matches', filter });
  if (!r.ok) {
    // asked again on the next change, or the next visit
    asked.delete(key);
    return { ok: false, added: 0 };
  }
  const more = new Set(r.value.more ?? []);
  const rows = r.value.matches.filter((m) => more.has(m.id));
  await keepMatches(user.id, rows, moreOf(r.value.searchId ?? search.searchId), { known: 'stay' });
  if (rows.length)
    void audit(user.id, 'roles.more_listed', {
      metadata: { added: rows.length, ...(opts.company ? { company: opts.company } : { filter }) },
    });
  return { ok: true, added: rows.length };
}

/**
 * "Find a way in": the company becomes a target with this role and posting (a target already there keeps its own
 * role), and the plan of who to reach is built for this role. Answers the plan and the company's page.
 */
export async function findWayIn(
  user: User,
  match: RoleMatch,
): Promise<{ plan: TargetPlan; orgId?: string; added: boolean }> {
  const job = match.job;
  const posting: PostingInfo = {
    company: job.companyName,
    role: job.title,
    team: job.team,
    location: job.remote === 'remote' ? 'Remote' : job.places[0],
    url: job.url || undefined,
  };
  const { status, target } = await addTarget(user.id, job.companyName, {
    role: job.title,
    team: job.team,
    postingUrl: job.url || undefined,
    postingSeenAt: job.url ? new Date().toISOString() : undefined,
  });
  if (!target) throw new Error('Orbit could not add that company.');
  const plan = await buildTargetPlan(user, target, posting);
  void audit(user.id, 'roles.way_in', {
    objectTable: 'roleMatches',
    objectId: match.id,
    metadata: { company: job.companyName, title: job.title, added: status === 'added' },
  });
  return { plan, orgId: target.organizationId, added: status === 'added' };
}

// ---- who the student knows at each company --------------------------------------------------------------------

/** The Path column: the people the student knows there, alumni there, or no one yet (as the company page reads it). */
export interface RolePath {
  /** people the student has a tie with, closest first */
  known: { id: string; name: string; photoUrl?: string; level: number; score?: number; title?: string }[];
  alumni: { id: string; name: string; photoUrl?: string; title?: string }[];
  /** 0 to 4: the closest tie there */
  level: number;
  /** the company's page in Orbit, when the student has it */
  orgId?: string;
}

const NO_PATH: RolePath = { known: [], alumni: [], level: 0 };

/**
 * How close someone is, in the words the Map and the person page use ("Faint tie", "Light tie", "Warm tie", "Strong
 * tie", "Close tie"), from their score. A path kept without a score reads from its bars.
 */
export function tieWords(k: { level: number; score?: number }): string {
  const score = k.score ?? [0, 20, 40, 60, 80][k.level] ?? 20;
  return `${TIE_BAND_LABELS[tieBand(score)]} tie`;
}

/**
 * The Path for each company named (keyed by normalizeCompany), from the people in this browser. `known`: everyone,
 * when the page already has them.
 */
export async function pathsFor(
  userId: string,
  companies: string[],
  known?: readonly Person[],
): Promise<Map<string, RolePath>> {
  const keys = [...new Set(companies.map((c) => normalizeCompany(c)).filter(Boolean))];
  const out = new Map<string, RolePath>();
  if (!keys.length) return out;
  const [orgs, people] = await Promise.all([
    db.organizations.where('nameNormalized').anyOf(keys).toArray(),
    known ?? allPeople(userId),
  ]);
  const orgKey = new Map(orgs.map((o) => [o.id, o.nameNormalized]));
  for (const k of keys)
    out.set(k, { ...NO_PATH, known: [], alumni: [], orgId: orgs.find((o) => o.nameNormalized === k)?.id });
  for (const p of people) {
    if (!p.isHuman || p.hiddenAt) continue;
    const k =
      (p.currentOrganizationId && orgKey.get(p.currentOrganizationId)) ||
      normalizeCompany(p.currentOrganizationRaw);
    const path = k ? out.get(k) : undefined;
    if (!path) continue;
    const knows = (p.tieScore ?? 0) > 0 || p.interactionCount > 0 || p.strength > 0.15;
    if (knows) {
      const level = Math.max(1, barsOfScore(p.tieScore ?? p.strength * 100));
      path.known.push({
        id: p.id,
        name: p.displayName,
        photoUrl: p.photoUrl,
        level,
        score: Math.round(p.tieScore ?? p.strength * 100),
        title: p.currentTitle,
      });
      path.level = Math.max(path.level, level);
    } else if (p.isAlumni)
      path.alumni.push({ id: p.id, name: p.displayName, photoUrl: p.photoUrl, title: p.currentTitle });
  }
  for (const path of out.values()) {
    path.known.sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
    if (!path.known.length && path.alumni.length) path.level = 1;
  }
  return out;
}

export const pathOf = (paths: Map<string, RolePath> | undefined, company: string): RolePath =>
  paths?.get(normalizeCompany(company)) ?? NO_PATH;

// ---- filters, order and words ---------------------------------------------------------------------------------

/**
 * Plan 45 §3: an intro to someone at the company through a person the student knows (the company page's warm route),
 * read in the background for the companies on screen.
 */
export interface RoleIntro {
  /** who the student would ask */
  via: { id: string; name: string; photoUrl?: string };
  /** who they would be introduced to there */
  to: { id: string; name: string; photoUrl?: string; title?: string };
  /** 0..1, the route's score */
  score: number;
  hops?: ReachPath['hops'];
}

/** The way in at a company, best first (plan 45 §3). */
export type WayIn = 'close' | 'known' | 'intro' | 'none';

export function wayInOf(path: RolePath, intros?: RoleIntro[]): WayIn {
  if (path.known.some((k) => k.level >= 3)) return 'close';
  if (path.known.length || path.alumni.length) return 'known';
  if (intros?.length) return 'intro';
  return 'none';
}

/** What a way in adds to the fit in "Best match": small enough that a strong fit with no one still ranks well. */
export const WAY_IN_BONUS: Record<WayIn, number> = { close: 1.5, known: 1, intro: 0.75, none: 0 };
const WAY_IN_RANK: Record<WayIn, number> = { close: 3, known: 2, intro: 1, none: 0 };

export type RolesSort = 'best' | 'fit' | 'newest' | 'warmest';

/** The way-in filter: anyone, someone they know (close or known), someone or an intro, or no way in yet. */
export type WayInFilter = 'any' | 'known' | 'reach' | 'none';

export interface RoleFilters {
  /** words to find in the title, company, team, places or the skills the posting names */
  query: string;
  /** kinds of role to show (titles from the profile); empty shows every kind */
  kinds: string[];
  level: 'any' | JobLevel;
  /** a place the role is in ("New York"); empty is anywhere */
  place: string;
  remote: boolean;
  noSponsorship: boolean;
  wayIn: WayInFilter;
  /** the least fit shown */
  minFit: number;
  sort: RolesSort;
}

export const DEFAULT_FILTERS: RoleFilters = {
  query: '',
  kinds: [],
  level: 'any',
  place: '',
  remote: false,
  noSponsorship: false,
  wayIn: 'any',
  minFit: 50,
  sort: 'best',
};

/** Whether a role is one of the kinds picked: same family as the kind, or the kind's words in the title. */
export function roleOfKind(job: Job, kind: { title: string; family?: string }): boolean {
  if (kind.family && job.family === kind.family) {
    // two kinds of one family ("Backend engineer", "Software engineer") are told apart by the title's words
    const words = kind.title
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => !/^(engineer|software|manager|analyst)$/.test(w));
    return (
      !words.length || words.some((w) => job.title.toLowerCase().includes(w)) || /software/i.test(kind.title)
    );
  }
  return job.title.toLowerCase().includes(kind.title.toLowerCase());
}

/** Plan 47, the "For you" list: roles of one company it shows at most. */
export const PER_COMPANY = 2;

const companyKeyOf = (m: RoleMatch) => normalizeCompany(m.job.companyName) || m.job.companyName.toLowerCase();

/**
 * The companies the two-a-company cap does not hold back: the ones the student searches for by name (every word
 * typed is in the company's name), the ones their profile names ("roles at Stripe"), and the ones they opened with
 * "2 more at ...". Company keys.
 */
export function liftedCompanies(
  rows: RoleMatch[],
  o: { query?: string; named?: string[]; expanded?: string[] } = {},
): Set<string> {
  const out = new Set<string>([
    ...(o.named ?? []).map((c) => normalizeCompany(c)).filter(Boolean),
    ...(o.expanded ?? []),
  ]);
  const words = (o.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length)
    for (const m of rows) {
      const name = m.job.companyName.toLowerCase();
      if (words.every((w) => name.includes(w))) out.add(companyKeyOf(m));
    }
  return out;
}

/**
 * At most `per` roles a company, the best ones by fit (then by the server's own order), in the order given. Four
 * roles at one company are one company, not four choices: the rest wait behind "2 more at Stripe". `held` says how
 * many of each company's roles were left out. Companies in `lifted` are not capped.
 */
export function capPerCompany(
  rows: RoleMatch[],
  per = PER_COMPANY,
  lifted: ReadonlySet<string> = new Set(),
): { rows: RoleMatch[]; held: { key: string; company: string; more: number }[] } {
  const by = new Map<string, RoleMatch[]>();
  for (const m of rows) {
    const k = companyKeyOf(m);
    const list = by.get(k);
    if (list) list.push(m);
    else by.set(k, [m]);
  }
  const keep = new Set<string>();
  const held: { key: string; company: string; more: number }[] = [];
  for (const [k, list] of by) {
    if (list.length <= per || lifted.has(k)) {
      for (const m of list) keep.add(m.id);
      continue;
    }
    // the best by score, a close read before an estimate of the same score, then the server's order
    const best = [...list].sort(
      (a, b) =>
        (b.fit?.score ?? -1) - (a.fit?.score ?? -1) ||
        Number(!!a.fit?.estimated) - Number(!!b.fit?.estimated) ||
        b.rank - a.rank,
    );
    for (const m of best.slice(0, per)) keep.add(m.id);
    held.push({ key: k, company: list[0]!.job.companyName, more: list.length - per });
  }
  return { rows: rows.filter((m) => keep.has(m.id)), held };
}

/**
 * The "N more at X" rows under the list: what the browser holds back for each company shown, plus what the server
 * says it holds back for it, best known first. A company whose cap is lifted has none.
 */
export function moreAtCompanies(
  shown: RoleMatch[],
  local: { key: string; company: string; more: number }[],
  server: RolesHeld[] | undefined,
  lifted: ReadonlySet<string>,
): { key: string; company: string; more: number; fetch: boolean }[] {
  const listed = new Set(shown.map(companyKeyOf));
  const out = new Map<string, { key: string; company: string; more: number; fetch: boolean }>();
  for (const h of local) if (listed.has(h.key) && !lifted.has(h.key)) out.set(h.key, { ...h, fetch: false });
  for (const h of server ?? []) {
    const key = normalizeCompany(h.company) || h.company.toLowerCase();
    if (!listed.has(key) || lifted.has(key)) continue;
    const had = out.get(key);
    // the server's count is of roles it has not sent; the browser's of roles it has and hides
    out.set(key, { key, company: had?.company ?? h.company, more: (had?.more ?? 0) + h.more, fetch: true });
  }
  return [...out.values()].sort((a, b) => b.more - a.more || a.company.localeCompare(b.company));
}

/** The places among the roles, one a metro ("SF" and "San Jose, CA" are both "SF Bay Area"), most common first. */
export function placeOptions(rows: RoleMatch[], max = 12): string[] {
  const n = new Map<string, number>();
  for (const m of rows)
    for (const label of placeLabels(m.job.places)) {
      if (!label || /^remote\b/i.test(label)) continue;
      n.set(label, (n.get(label) ?? 0) + 1);
    }
  return [...n.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([c]) => c)
    .slice(0, max);
}

/** Whether a role is in the place filtered by: the same metro, however either is written. */
export function inPlace(job: Job, place: string): boolean {
  const want = place.trim();
  if (!want) return true;
  if (placeIn(job.places, [want])) return true;
  // the filter's own label for a metro ("Raleigh-Durham")
  if (job.places.some((p) => placeLabel(p).toLowerCase() === want.toLowerCase())) return true;
  return job.remote === 'remote' && /remote/i.test(want);
}

const fitOfMatch = (m: RoleMatch) => m.fit?.score;
const roughOf = (m: RoleMatch) =>
  m.roughFit ? m.roughFit.skills + (m.roughFit.level ? 0.5 : 0) + (m.roughFit.place ? 0.3 : 0) : 0;
const postedAt = (m: RoleMatch) => Date.parse(m.job.postedAt ?? m.job.firstSeenAt ?? '') || 0;

/** Every word typed is somewhere in the role: its title, company, team, places, or a skill the posting names. */
export function matchesQuery(m: RoleMatch, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const j = m.job;
  const hay = [
    j.title,
    j.companyName,
    j.team,
    ...j.places,
    ...placeLabels(j.places),
    ...(m.answers?.skills.map((s) => s.name) ?? []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function filterMatches(
  rows: RoleMatch[],
  f: RoleFilters,
  kinds: { title: string; family?: string }[] = [],
  ways?: { paths?: Map<string, RolePath>; intros?: Map<string, RoleIntro[]> },
): RoleMatch[] {
  const picked = kinds.filter((k) => f.kinds.includes(k.title));
  return rows.filter((m) => {
    const j = m.job;
    if (f.query && !matchesQuery(m, f.query)) return false;
    if (picked.length && !picked.some((k) => roleOfKind(j, k))) return false;
    if (f.level !== 'any' && j.level && j.level !== f.level) return false;
    if (!inPlace(j, f.place)) return false;
    if (f.remote && j.remote !== 'remote') return false;
    if (f.noSponsorship && m.fit?.caps.some((c) => c.kind === 'sponsorship')) return false;
    if (f.noSponsorship && j.sponsorship === 'none') return false;
    if (f.wayIn !== 'any') {
      const w = wayInOf(pathOf(ways?.paths, j.companyName), introsOf(ways?.intros, j.companyName));
      if (f.wayIn === 'known' && w !== 'close' && w !== 'known') return false;
      if (f.wayIn === 'reach' && w === 'none') return false;
      if (f.wayIn === 'none' && w !== 'none') return false;
    }
    // an estimate is a score here; only a row with no number at all (an older answer) is not held back
    const s = fitOfMatch(m);
    if (s !== undefined && s < fitFloor(f.minFit)) return false;
    return true;
  });
}

export const introsOf = (intros: Map<string, RoleIntro[]> | undefined, company: string): RoleIntro[] =>
  intros?.get(normalizeCompany(company)) ?? [];

/**
 * Best match (plan 45 §3.1): the fit plus a little for the way in; best fit; newest; or the easiest way in first.
 * Ties go to the fit, then the way in, then the newest.
 */
export function sortMatches(
  rows: RoleMatch[],
  sort: RolesSort,
  paths?: Map<string, RolePath>,
  intros?: Map<string, RoleIntro[]>,
): RoleMatch[] {
  const way = new Map(
    rows.map((m) => [m.id, wayInOf(pathOf(paths, m.job.companyName), introsOf(intros, m.job.companyName))]),
  );
  const rank = (m: RoleMatch) => WAY_IN_RANK[way.get(m.id) ?? 'none'];
  const warm = (m: RoleMatch) => pathOf(paths, m.job.companyName).level;
  const score = (m: RoleMatch) => fitOfMatch(m) ?? -1;
  const best = (m: RoleMatch) => (fitOfMatch(m) ?? roughOf(m) * 3) + WAY_IN_BONUS[way.get(m.id) ?? 'none'];
  const by: Record<RolesSort, (a: RoleMatch, b: RoleMatch) => number> = {
    best: (a, b) =>
      best(b) - best(a) || score(b) - score(a) || rank(b) - rank(a) || postedAt(b) - postedAt(a),
    fit: (a, b) =>
      score(b) - score(a) || roughOf(b) - roughOf(a) || warm(b) - warm(a) || postedAt(b) - postedAt(a),
    newest: (a, b) => postedAt(b) - postedAt(a) || score(b) - score(a),
    warmest: (a, b) =>
      rank(b) - rank(a) || warm(b) - warm(a) || score(b) - score(a) || postedAt(b) - postedAt(a),
  };
  return [...rows].sort(by[sort]);
}

const BOARD_WORDS: Partial<Record<Job['source'], string>> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workday: 'Workday',
  smartrecruiters: 'SmartRecruiters',
  workable: 'Workable',
  recruitee: 'Recruitee',
};

/** Where the Apply button goes, in words: "Company site, on Greenhouse", "LinkedIn", "jobs.example.com". */
export function applyWhere(job: Job): { href: string; words: string } {
  const href = job.applyUrl || job.url;
  if (job.source === 'linkedin') return { href, words: 'LinkedIn' };
  const board = BOARD_WORDS[job.source];
  if (board) return { href, words: `${job.companyName} careers, on ${board}` };
  let host = '';
  try {
    host = new URL(href).hostname.replace(/^www\./, '');
  } catch {
    // a posting with no link has nowhere to apply but the company itself
  }
  return { href, words: host ? `${job.companyName} careers, ${host}` : `${job.companyName} careers` };
}

/** When nothing scores 50 or more: the best five anyway, marked as stretches. */
export function bestStretches(rows: RoleMatch[]): RoleMatch[] {
  return sortMatches(
    rows.filter((m) => m.fit && m.fit.score >= 30),
    'fit',
  ).slice(0, 5);
}

export const BAND_WORDS: Record<string, string> = {
  strong: 'Strong fit',
  good: 'Good fit',
  stretch: 'A stretch',
  out: 'Out of reach for now',
};

/**
 * "SF Bay Area" or "Remote", the first place; "and 2 more" kept for the hover. One label a metro (plan 47): "SF",
 * "San Francisco, CA" and "San Jose" are one place on the card.
 */
export function whereWords(job: Job): { place: string; all: string; term?: string } {
  const places = placeLabels(job.places).map((p) => p.replace(/^Remote\b.*$/i, 'Remote'));
  const first = job.remote === 'remote' ? 'Remote' : (places[0] ?? (job.remote === 'hybrid' ? 'Hybrid' : ''));
  const rest = [...new Set(places)].filter((p) => p !== first);
  return {
    place: rest.length ? `${first} and ${rest.length} more` : first,
    all: [...new Set([first, ...places])].filter(Boolean).join('; '),
    term: job.term,
  };
}

/** "3 days ago", "today". */
export function postedWords(job: Job, now = new Date()): string {
  const at = Date.parse(job.postedAt ?? job.firstSeenAt ?? '');
  if (!at) return '';
  const days = Math.floor((now.getTime() - at) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 5" from a day (YYYY-MM-DD) or a time; the year only when it is not this one. */
export function dayWords(iso: string | undefined, now = new Date()): string {
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!d) return '';
  const words = `${MONTHS[Number(d[2]) - 1] ?? ''} ${Number(d[3])}`;
  return Number(d[1]) === now.getFullYear() ? words : `${words}, ${d[1]}`;
}

/**
 * The one time signal a role shows: "Closes Dec 5" when the posting gives a deadline that has not passed (`soon`
 * within a week), otherwise "Posted 3 days ago". A deadline matters more than when it went up.
 */
export function timeSignal(
  job: Job,
  now = new Date(),
): { text: string; kind: 'closes' | 'posted'; soon?: boolean } | undefined {
  const today = now.toISOString().slice(0, 10);
  if (job.deadline && job.deadline >= today) {
    const days = Math.round((Date.parse(job.deadline) - Date.parse(today)) / 86_400_000);
    return {
      text: days === 0 ? 'Closes today' : `Closes ${dayWords(job.deadline, now)}`,
      kind: 'closes',
      soon: days <= 7,
    };
  }
  const posted = postedWords(job, now);
  return posted ? { text: `Posted ${posted.toLowerCase()}`, kind: 'posted' } : undefined;
}

/** The posting's must-have skills, each met or missing: what "Why this score" lists. Nice-to-haves are left out. */
export function mustHaves(m: RoleMatch): { name: string; met: boolean; listedOnly: boolean }[] {
  return (m.answers?.skills ?? [])
    .filter((s) => s.need === 'must')
    .map((s) => ({ name: s.name, met: s.answer !== 'none', listedOnly: s.answer === 'listed' }))
    .sort((a, b) => Number(b.met) - Number(a.met));
}

/**
 * The dealbreakers for this student: the caps on the score, which are already facts about them set against the
 * posting (no sponsorship only when they said they need it, a degree they do not have, a graduation year outside the
 * window, on site in a place they ruled out). A posting that says little is not one.
 */
export function dealbreakersOf(m: RoleMatch): FitCapFact[] {
  return (m.fit?.caps ?? []).filter((c) => c.kind !== 'thin');
}

// ---- after applying: when, and a note (kept in this browser) -----------------------------------------------------

/** When the student said they applied, and their one-line note. The server keeps neither, so this browser does. */
export interface AppliedNote {
  at?: string;
  note?: string;
}
export const appliedKey = (userId: string, matchId: string) => `roles:applied:${userId}:${matchId}`;

export async function appliedOf(userId: string, matchId: string): Promise<AppliedNote | undefined> {
  return (await db.kv.get(appliedKey(userId, matchId)))?.value as AppliedNote | undefined;
}

export async function saveAppliedNote(userId: string, matchId: string, note: string): Promise<void> {
  const had = await appliedOf(userId, matchId);
  await db.kv.put({ key: appliedKey(userId, matchId), value: { ...had, note: note.trim() || undefined } });
}

/** "Applied Nov 21", or "Applied" when this browser did not see it happen. */
export function appliedWords(status: MatchStatus, a: AppliedNote | undefined, now = new Date()): string {
  const word = status === 'interviewing' ? 'Interviewing' : 'Applied';
  const day = status === 'applied' ? dayWords(a?.at, now) : '';
  return day ? `${word} ${day}` : word;
}

const PART_NAMES = {
  skills: 'Skills',
  experience: 'Experience',
  education: 'Education',
  level: 'Level',
  goals: 'Your goals',
} as const;
export type FitPartName = keyof typeof PART_NAMES;

/** What an estimated fit says of itself where the ring is (plan 47). */
export const ESTIMATED_WORDS =
  'Estimated from the listing. Orbit reads the posting closely when you open it.';

/** Each part of an estimate, in words: where the number comes from when no posting has been read closely. */
const ESTIMATE_WORDS: Record<FitPartName, string> = {
  skills: 'Estimated from the skills the listing names and where your lines show them.',
  experience: 'Estimated from the jobs you have held and how close your lines are to what the role does.',
  education: 'Estimated from the degree and field the listing names.',
  level: 'From the level the listing gives, against yours.',
  goals: 'How close the role is to the kind of work and the place you are after.',
};

/** Each part of a score in its own words ("Skills: 3 of 4 the posting asks for. You have Go, SQL. Not on your resume: Kubernetes."). */
export function partWords(
  m: RoleMatch,
  sources: ('resume' | 'linkedin')[] = ['resume'],
): { part: FitPartName; name: string; value?: number; words: string }[] {
  const a = m.answers;
  const p = m.fit?.parts ?? {};
  const doc = sources.includes('resume') ? 'resume' : 'profile';
  if (!a) {
    // an estimate from the listing: the parts it has, each in plain words, with no quotes to rest on
    if (!m.fit?.estimated) return [];
    return (Object.keys(PART_NAMES) as FitPartName[])
      .filter((part) => p[part] !== undefined)
      .map((part) => ({ part, name: PART_NAMES[part], value: p[part], words: ESTIMATE_WORDS[part] }));
  }
  const shown = a.skills.filter((s) => s.answer === 'work' || s.answer === 'project');
  const listed = a.skills.filter((s) => s.answer === 'listed');
  const none = a.skills.filter((s) => s.answer === 'none');
  const skills = a.skills.length
    ? [
        `${shown.length + listed.length} of ${a.skills.length} skills the posting asks for.`,
        shown.length ? `You have ${shown.map((s) => s.name).join(', ')}.` : '',
        listed.length ? `Listed only: ${listed.map((s) => s.name).join(', ')}.` : '',
        none.length ? `Not on your ${doc}: ${none.map((s) => s.name).join(', ')}.` : '',
      ]
        .filter(Boolean)
        .join(' ')
    : 'The posting names no skills.';
  const exp = {
    same: 'You have done this kind of role before.',
    related: 'You have done a related kind of role.',
    projects: 'Projects only, no job of this kind yet.',
    none: 'Nothing related on your profile yet.',
  }[a.experience.answer];
  const edu = {
    fits: 'Your degree and year fit what it asks.',
    close: 'Close: a related field, or a year off.',
    no: 'Your degree does not fit what it asks.',
    unsaid: 'The posting does not say.',
  }[a.education.answer];
  const lvl = {
    at: 'At your level.',
    below: 'Below your level.',
    stretch: 'A step up from where you are.',
    far: 'Far above your level for now.',
  }[a.level.answer];
  return (
    [
      ['skills', skills],
      ['experience', exp],
      ['education', edu],
      ['level', lvl],
      ...(p.goals !== undefined
        ? [
            [
              'goals',
              p.goals >= 0.99
                ? 'The kind of work and the place you are after.'
                : p.goals >= 0.6
                  ? 'Close to the kind of work you are after.'
                  : 'Not quite the kind of work or place you picked.',
            ],
          ]
        : []),
    ] as [FitPartName, string][]
  ).map(([part, words]) => ({ part, name: PART_NAMES[part], value: p[part], words }));
}

/** The quotes a score rests on: the posting's lines and the student's, each once. */
export function quotesOf(m: RoleMatch): { posting: string[]; you: string[] } {
  const a = m.answers;
  if (!a) return { posting: [], you: [] };
  const all = [...a.skills, a.experience, a.education, a.level];
  const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x?.trim()))];
  return {
    posting: uniq([...all.map((x) => x.posting), ...a.caps.map((c) => c.quote)]).slice(0, 6),
    you: uniq(all.filter((x) => x.answer !== 'none' && x.answer !== 'unsaid').map((x) => x.you)).slice(0, 6),
  };
}

/** The levels a profile level looks at by default (a student internships; a new grad entry roles). */
export const defaultLevels = (level: ProfileLevel): JobLevel[] => levelsFor(level);

export const LEVEL_WORDS: Record<JobLevel, string> = {
  intern: 'Internships',
  entry: 'Entry level',
  mid: 'Mid level',
  senior: 'Senior',
  lead: 'Lead',
  exec: 'Executive',
};

export const PROFILE_LEVEL_WORDS: Record<ProfileLevel, string> = {
  student: 'Student',
  new_grad: 'New grad',
  early: 'Early career, 1 to 3 years',
  mid: 'Mid career, 3 to 8 years',
  senior: 'Senior, 8 years or more',
};

/** "Roles from 1,240 company boards, SimplifyJobs and your LinkedIn search." */
export function coverageWords(c: RolesCoverage | undefined): string {
  const boards = c?.boards ? `${c.boards.toLocaleString('en-US')} company boards` : 'company job boards';
  const parts = [boards, c?.simplify ? 'SimplifyJobs' : '', c?.linkedin ? 'your LinkedIn search' : ''].filter(
    Boolean,
  );
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return `Roles from ${list}.`;
}

/** "Read 3 hours ago" for the kept copy. */
export function readWhen(at: string | undefined, now = new Date()): string {
  if (!at) return '';
  const mins = Math.round((now.getTime() - Date.parse(at)) / 60_000);
  if (mins < 2) return 'Read just now';
  if (mins < 60) return `Read ${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Read ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.round(hours / 24);
  return `Read ${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** "Third year, B.S. Computer Science, graduating May 2027" */
export function whereTheyAre(p: RoleProfile): string {
  const grad = p.graduation
    ? new Date(`${p.graduation}-15T12:00:00Z`).toLocaleDateString('en-US', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : undefined;
  const degree = [
    p.degree === 'bachelor' ? 'B.S.' : p.degree === 'master' ? 'M.S.' : p.degree === 'phd' ? 'PhD' : p.degree,
    p.field,
  ]
    .filter(Boolean)
    .join(' ');
  return [
    PROFILE_LEVEL_WORDS[p.level],
    degree || undefined,
    p.school,
    grad ? `${p.level === 'student' ? 'graduating' : 'graduated'} ${grad}` : undefined,
  ]
    .filter(Boolean)
    .join(', ');
}
