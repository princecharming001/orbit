/**
 * Plan 44, Roles for you: the tab. The student's profile is read from their resume or LinkedIn and corrected by them;
 * Orbit lists open roles that fit with a score out of 100, the reasons and the gaps, and who the student knows at each
 * company; one tap turns a role into a target with the plan of who to reach.
 *
 * Plan 45: a small recruiting workspace with the way in first. Tabs For you, Saved, Applied, Companies; a search box
 * and filters (the way in among them); the roles as cards beside the one open (a drawer on a narrow screen), ranked
 * by the fit plus who the student knows there. The page keeps its view, filters and place while the student is away
 * (state/viewState), and the matches themselves in the browser's database, so a reload or an offline visit shows the
 * last ones.
 *
 * Plan 47: every card has a number (a role not read closely shows the fit estimated from its listing, and opening it
 * asks for the close read). "For you" lists at most two roles a company, the best two, with "2 more at Stripe" under
 * the list; searching for the company, or opening that line, shows the rest. Saved, Applied and Companies are never
 * cut. When the filters leave few roles, more that pass them are asked for, so a place leaves a long list.
 */

import {
  type DismissReason,
  type MatchStatus,
  normalizeCompany,
  type RoleMatch,
  type User,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Bookmark, Check, RefreshCw, SlidersHorizontal, UserRound } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CompaniesView, companyGroups } from '../components/roles/CompaniesView';
import { openProfileReview, ProfileSetup } from '../components/roles/ProfileSetup';
import { RoleCards, RoleCardsSkeleton, RolesEmpty } from '../components/roles/RoleCards';
import { RoleFiltersBar } from '../components/roles/RoleFilters';
import { RolePanel, RolePanelSkeleton } from '../components/roles/RolePanel';
import { RolesCoverage } from '../components/roles/RolesCoverage';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import { useFeature } from '../engine/features';
import { whyFailed } from '../engine/instant';
import { useRolePlaces } from '../engine/rolePlaces';
import {
  actOnMatch,
  atCompany,
  bestStretches,
  type CompanyFetch,
  capPerCompany,
  companyKeyOfName,
  companyNamed,
  companyRoles,
  DEFAULT_FILTERS,
  FEW_ROLES,
  filterMatches,
  fitFloor,
  forYouMatches,
  keptMatches,
  keptProfile,
  keptSearch,
  liftedCompanies,
  matchesQuery,
  moreAtCompanies,
  moreForFilters,
  narrows,
  onlyEstimated,
  PROFILE_LEVEL_WORDS,
  pathOf,
  pathsFor,
  placeOptions,
  postingFor,
  postingUrlKey,
  proposedProfile,
  type RoleFilters,
  type RoleIntro,
  type RolesRun,
  RUN_KEY,
  readClosely,
  readWhen,
  refreshMatches,
  roleAtLink,
  roleOpened,
  rolesMode,
  runSearch,
  savedMatches,
  scorePosting,
  searchRunning,
  sortMatches,
  syncProfile,
  tableMatches,
  watchCompany,
  watching as watchingOf,
  whereTheyAre,
} from '../engine/roles';
import { introsFor } from '../engine/rolesWayIn';
import { planForPosting } from '../engine/targetPlan';
import { isJobLink } from '../integrations/postings';
import { useSession } from '../state/session';
import { useViewState } from '../state/viewState';
import { Button, cx, Drawer, EmptyState, PageHeader, SkeletonRows, Tabs, useToast, useWorking } from '../ui';
import { IconButton } from '../ui/IconButton';

type View = 'roles' | 'saved' | 'applied' | 'companies';

/** What the page keeps while the student is away: the view, the filters, the card the keyboard is on. */
interface RolesPlace {
  view: View;
  filters: RoleFilters;
  active?: string;
  editing: boolean;
  /** companies opened with "2 more at ...": the two-a-company cap is lifted for them (company keys) */
  expanded?: string[];
}
const PLACE: RolesPlace = { view: 'roles', filters: DEFAULT_FILTERS, editing: false };

export function RolesPage() {
  const { user, userId } = useSession();
  const on = useFeature('roles', userId);
  if (!user) return null;
  if (!on || rolesMode(user.id) === 'off')
    return (
      <div data-testid="roles-off">
        <EmptyState
          title="Roles is not on for you yet"
          body="Roles needs an Orbit account, and Orbit turns it on for everyone at once. Nothing to do until then."
        />
      </div>
    );
  return <RolesBody user={user} />;
}

/** Wide enough for the list and the open posting side by side (plan 45 §4.4); a drawer below this. */
const WIDE = '(min-width: 1100px)';
function useWide(): boolean {
  const query = () => typeof window !== 'undefined' && !!window.matchMedia?.(WIDE).matches;
  const [wide, setWide] = useState(query);
  useEffect(() => {
    const mq = window.matchMedia?.(WIDE);
    if (!mq) return;
    const on = () => setWide(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return wide;
}

/** "Student, Data Science, Berkeley": the profile in a few words for the button that opens it. */
function profileShort(p: { level: string; field?: string; school?: string }): string {
  const school = p.school
    ?.replace(/^University of California,\s*/i, 'UC ')
    .replace(/\bUniversity\b/i, '')
    .trim();
  return [PROFILE_LEVEL_WORDS[p.level as keyof typeof PROFILE_LEVEL_WORDS], p.field, school]
    .filter(Boolean)
    .join(', ');
}

function RolesBody({ user }: { user: User }) {
  const userId = user.id;
  const nav = useNavigate();
  const toast = useToast();
  const working = useWorking();
  const wide = useWide();
  // places by metro: the page reads them again once the index is there
  const placesReady = useRolePlaces();
  const [params, setParams] = useSearchParams();
  const [place, setPlace] = useViewState<RolesPlace>(`roles:place:${userId}`, PLACE);
  const set = (part: Partial<RolesPlace>) => setPlace((p) => ({ ...p, ...part }));
  const [run] = useViewState<RolesRun>(RUN_KEY(userId), { phase: 'idle', run: 0 });
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  // null: looked and there is none; undefined: still reading
  const kept = useLiveQuery(async () => (await keptProfile(userId)) ?? null, [userId]);
  const search = useLiveQuery(async () => (await keptSearch(userId)) ?? null, [userId]);
  const rows = useLiveQuery(() => keptMatches(userId), [userId]);
  const targets =
    useLiveQuery(() => db.targetCompanies.where('userId').equals(userId).toArray(), [userId]) ?? [];
  const watchList = useLiveQuery(() => watchingOf(userId), [userId]) ?? [];

  // a new browser, or another device built the profile: the server's copy, once a visit
  const synced = useRef(false);
  useEffect(() => {
    if (kept === null && !synced.current) {
      synced.current = true;
      // no confirmed profile on the server either, but one Orbit already read: the review screen opens on it
      void syncProfile(user).then((k) => {
        const proposed = k ? undefined : proposedProfile(userId);
        if (proposed) openProfileReview(userId, proposed);
      });
    }
  }, [kept, user]);

  // on arriving: a search left half read carries on; a finished one is brought up to date (free)
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !kept || search === undefined || place.editing) return;
    started.current = true;
    if (searchRunning(userId)) return;
    if (!search) void runSearch(user);
    else if (!search.done) void runSearch(user, { resume: true });
    else if (online) void refreshMatches(user);
  }, [kept, search, user, userId, online, place.editing]);

  // "For you" is what the search listed. A role found by searching a company, filtering or pasting a link lists with
  // them only while the student is searching, so a search never changes For you, its count or Companies.
  const listedAll = useMemo(() => tableMatches(rows ?? [], search ?? undefined), [rows, search]);
  const forYouOwn = useMemo(() => forYouMatches(rows ?? [], search ?? undefined), [rows, search]);
  // "2 more at Stripe", opened by the student, adds the rest of that company's roles to the list
  const forYouRows = useMemo(() => {
    if (!place.expanded?.length) return forYouOwn;
    const open = new Set(place.expanded);
    const own = new Set(forYouOwn.map((m) => m.id));
    return [
      ...forYouOwn,
      ...listedAll.filter((m) => !own.has(m.id) && open.has(normalizeCompany(m.job.companyName))),
    ];
  }, [forYouOwn, listedAll, place.expanded]);
  const searching = narrows(place.filters);
  const table = useMemo(() => (searching ? listedAll : forYouRows), [searching, listedAll, forYouRows]);
  const saved = useMemo(() => savedMatches(rows ?? []), [rows]);
  const savedOnly = useMemo(() => saved.filter((m) => m.status === 'saved'), [saved]);
  const applied = useMemo(() => saved.filter((m) => m.status !== 'saved'), [saved]);
  const companies = useMemo(
    () => [
      ...new Set([
        ...listedAll.map((m) => m.job.companyName),
        ...saved.map((m) => m.job.companyName),
        ...targets.map((t) => t.nameRaw),
        ...watchList,
      ]),
    ],
    [listedAll, saved, targets, watchList],
  );
  const companiesKey = companies.map((c) => normalizeCompany(c)).join('|');
  const everyone = usePeople(userId);
  const paths = useLiveQuery(
    () => everyone && pathsFor(userId, companies, everyone.list),
    [userId, companiesKey, everyone],
  );
  // intros through friends, read in the background for the companies listed, best fits first (plan 45 §3)
  const [intros, setIntros] = useState<Map<string, RoleIntro[]>>(() => new Map());
  const introOrder = useMemo(
    () => sortMatches(table, 'fit').map((m) => m.job.companyName),
    // read again when the companies change, not each row
    [companiesKey],
  );
  useEffect(() => {
    let live = true;
    void introsFor(userId, introOrder, (k, got) => {
      if (live && got.length) setIntros((m) => new Map(m).set(k, got));
    });
    return () => {
      live = false;
    };
  }, [userId, introOrder]);
  const kinds = kept?.profile.kinds.filter((k) => k.on) ?? [];
  const ways = useMemo(() => ({ paths, intros }), [paths, intros]);
  const filtered = useMemo(
    () => sortMatches(filterMatches(table, place.filters, kinds, ways), place.filters.sort, paths, intros),
    // placesReady: the place filter reads the index, so the list is worked out again once it is there
    [table, place.filters, kinds, ways, paths, intros, placesReady],
  );
  // "For you": at most two roles a company, the best two; lifted for a company searched for, named or opened
  const lifted = useMemo(
    () =>
      liftedCompanies(filtered, {
        query: place.filters.query,
        named: kept?.profile.wants.companies,
        expanded: place.expanded,
      }),
    [filtered, place.filters.query, kept?.profile.wants.companies, place.expanded],
  );
  const capped = useMemo(() => capPerCompany(filtered, 2, lifted), [filtered, lifted]);
  const moreAt = useMemo(
    () => moreAtCompanies(capped.rows, capped.held, search?.held, lifted),
    [capped, search?.held, lifted],
  );
  const running = run.phase === 'running';
  const scoredStrong = table.some((m) => (m.fit?.score ?? 0) >= 50);
  const stretches = useMemo(
    () => (search?.done && !running && !scoredStrong && table.some((m) => m.fit) ? bestStretches(table) : []),
    [search?.done, running, scoredStrong, table],
  );
  const stretchIds = useMemo(() => new Set(stretches.map((m) => m.id)), [stretches]);
  const levels = useMemo(
    () => [...new Set(table.map((m) => m.job.level).filter((l): l is NonNullable<typeof l> => !!l))],
    [table],
  );
  const places = useMemo(() => {
    const options = placeOptions(table);
    // the place filtered by stays an option, however few of its roles are listed
    const at = place.filters.place.trim();
    return at && !options.includes(at) ? [at, ...options] : options;
    // placesReady: the labels read the index
  }, [table, place.filters.place, placesReady]);
  const groups = useMemo(
    () => companyGroups(forYouRows, paths, targets, watchList, fitFloor(place.filters.minFit)),
    [forYouRows, paths, targets, watchList, place.filters.minFit],
  );

  // ---- plan 48: what the search box names: a posting's link, or a company ----
  const query = place.filters.query.trim();
  const inForYou = place.view === 'roles';
  // a job link pasted in the box: the role it names among theirs, else the posting read and scored now
  const link = inForYou && isJobLink(query) && postingUrlKey(query) ? query : undefined;
  const linkKey = link ? postingUrlKey(link) : undefined;
  const everyMatch = useMemo(() => (rows ?? []).map((r) => r.match), [rows]);
  const [linkRead, setLinkRead] = useState<{
    key: string;
    phase: 'reading' | 'done' | 'problem' | 'offline';
    id?: string;
  }>();
  const linked = useMemo(() => {
    if (!link) return undefined;
    const at = roleAtLink(everyMatch, link);
    // known: theirs before the link was pasted, not the posting read for it just now
    if (at) return { match: at, known: !(linkRead?.key === linkKey && linkRead?.phase === 'done') };
    const readId = linkRead?.key === linkKey ? linkRead?.id : undefined;
    const read = readId ? everyMatch.find((m) => m.id === readId) : undefined;
    return read ? { match: read, known: false } : undefined;
  }, [link, linkKey, everyMatch, linkRead]);
  const linkAt = useRef<string | undefined>(undefined);
  linkAt.current = linkKey;
  useEffect(() => {
    if (!link || !linkKey || linked) return;
    if (linkRead?.key === linkKey && linkRead.phase !== 'offline') return;
    if (!online) {
      setLinkRead({ key: linkKey, phase: 'offline' });
      return;
    }
    // a link typed a letter at a time is read once it stops changing
    const timer = setTimeout(() => {
      setLinkRead({ key: linkKey, phase: 'reading' });
      void scorePosting(user, { url: link }).then((r) => {
        if (linkAt.current !== linkKey) return;
        setLinkRead(
          r.ok
            ? { key: linkKey, phase: 'done', id: r.match.id }
            : { key: linkKey, phase: r.offline ? 'offline' : 'problem' },
        );
      });
    }, 400);
    return () => clearTimeout(timer);
    // by the link's key and whether the role is found, not each render's objects
  }, [linkKey, !!linked, online]);
  // a role already theirs opens at once (a role read just now is listed, and opens with a tap)
  const linkOpened = useRef<string | undefined>(undefined);
  const linkedId = linked?.known ? linked.match.id : undefined;
  useEffect(() => {
    if (!linkKey || !linkedId || linkOpened.current === linkKey) return;
    linkOpened.current = linkKey;
    const m = everyMatch.find((x) => x.id === linkedId);
    if (m && params.get('role') !== m.id) open(m);
  }, [linkKey, linkedId]);

  // a company: a role's, a target's, one watched, one in their network, or one with its own careers site
  const orgHere = useLiveQuery(
    async () =>
      !link && query.length >= 2
        ? ((await db.organizations.where('nameNormalized').equals(companyKeyOfName(query)).first())?.name ??
          null)
        : null,
    [link, query],
  );
  const named = link ? undefined : companyNamed(query, [...companies, ...(orgHere ? [orgHere] : [])]);
  // words that may be a company: one to three of them, and no role listed has them anywhere
  const guess =
    !link &&
    !named &&
    inForYou &&
    query.length >= 3 &&
    query.split(/\s+/).length <= 3 &&
    /^[\p{L}\p{N} .&'-]+$/u.test(query) &&
    table.length > 0 &&
    !table.some((m) => matchesQuery(m, query))
      ? query
      : undefined;
  const asking = named ?? guess;
  const askKey = asking ? `${companyKeyOfName(asking)}|${named ? 'k' : 'g'}` : undefined;
  const [co, setCo] = useState<{
    key: string;
    phase: 'asking' | 'fetching' | 'done';
    result?: CompanyFetch;
  }>();
  const askAt = useRef<string | undefined>(undefined);
  askAt.current = askKey;
  useEffect(() => {
    if (!asking || !askKey || !inForYou || !kept) return;
    if (co?.key === askKey && (co.phase !== 'done' || co.result?.ok || !online)) return;
    if (!online) {
      setCo({ key: askKey, phase: 'done', result: { ok: false, offline: true, message: '' } });
      return;
    }
    const timer = setTimeout(
      () => {
        setCo({ key: askKey, phase: 'asking' });
        void companyRoles(user, asking, {
          guess: !named,
          onFetching: () => askAt.current === askKey && setCo({ key: askKey, phase: 'fetching' }),
        }).then((result) => {
          if (askAt.current === askKey) setCo({ key: askKey, phase: 'done', result });
        });
        // words that may not be a company wait for the typing to stop a little longer: each look is one of the day's
      },
      named ? 500 : 900,
    );
    return () => clearTimeout(timer);
  }, [askKey, inForYou, online, !!kept]);
  const coHere = co?.key === askKey ? co : undefined;
  const coFound = coHere?.result?.ok ? coHere.result : undefined;
  // the company the list keeps to: one Orbit knows, or words the server found a company for
  const company = named ?? (coFound?.known && guess ? coFound.company : undefined);
  const companyRows = useMemo(() => {
    if (!company) return [];
    const ids = new Set(coFound?.ids ?? []);
    // every role at the company, whatever its fit: they asked for it by name
    return sortMatches(
      filterMatches(
        table.filter((m) => atCompany(m, company) || ids.has(m.id)),
        { ...place.filters, query: '', minFit: 0 },
        kinds,
        ways,
      ),
      place.filters.sort,
      paths,
      intros,
    );
  }, [company, coFound, table, place.filters, kinds, ways, paths, intros]);
  const shownName = coFound?.company ?? company ?? asking;
  const searchLine = link
    ? linked
      ? { text: 'The role at that link', kind: 'link' }
      : linkRead?.key === linkKey && linkRead?.phase === 'offline'
        ? { text: 'You are offline. Orbit reads the link when you are back online.', kind: 'offline' }
        : linkRead?.key === linkKey && linkRead?.phase === 'problem'
          ? { text: "That link did not open as a job posting. Try the posting's own page.", kind: 'problem' }
          : { text: 'Reading the posting…', kind: 'reading' }
    : asking && coHere && (coHere.phase === 'fetching' || (coHere.phase === 'asking' && named))
      ? { text: `Fetching open roles at ${shownName}…`, kind: 'fetching' }
      : company && coHere?.phase === 'done' && !companyRows.length
        ? coHere.result && !coHere.result.ok && coHere.result.offline
          ? {
              text: `You are offline. Orbit looks for roles at ${shownName} when you are back online.`,
              kind: 'offline',
            }
          : coFound?.capped && !coFound.ids.length
            ? {
                text: `Orbit has looked up as many companies as it can for you today. It looks for ${shownName} again tomorrow.`,
                kind: 'capped',
              }
            : coFound && !coFound.ids.length
              ? coFound.open > 0
                ? { text: `No open roles at ${shownName} fit your level right now.`, kind: 'none' }
                : { text: `No open roles found at ${shownName} right now.`, kind: 'none' }
              : undefined
        : undefined;

  // the cards the open tab lists
  const listed = link
    ? linked
      ? [linked.match]
      : []
    : company && inForYou
      ? companyRows
      : place.view === 'saved'
        ? sortMatches(savedOnly, 'newest')
        : place.view === 'applied'
          ? sortMatches(applied, 'newest')
          : filtered.length
            ? capped.rows
            : stretches.length && fitFloor(place.filters.minFit) >= 50
              ? stretches
              : [];

  // the role open beside the list: from the address (a chat card's row, a link), a click here, or on a wide screen
  // the first one listed
  const openId = params.get('role') ?? undefined;
  const fromAddress = openId ? rows?.find((r) => r.match.id === openId)?.match : undefined;
  const opened =
    fromAddress ??
    (wide && place.view !== 'companies'
      ? (listed.find((m) => m.id === place.active) ?? listed[0])
      : undefined);
  const pane = useRef<HTMLDivElement>(null);
  const open = (m: RoleMatch) => {
    roleOpened(userId, m);
    set({ active: m.id });
    const next = new URLSearchParams(params);
    next.set('role', m.id);
    setParams(next, { replace: !!openId });
  };
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('role');
    setParams(next, { replace: true });
  };
  // a link from elsewhere (a plan's "3 open roles for you at Stripe") opens the list searched for it
  useEffect(() => {
    const q = params.get('q');
    if (!q) return;
    setPlace((pl) => ({ ...pl, view: 'roles', filters: { ...pl.filters, query: q } }));
    const next = new URLSearchParams(params);
    next.delete('q');
    setParams(next, { replace: true });
  }, [params.get('q')]);
  useEffect(() => {
    const v = params.get('view');
    if (v === 'saved' || v === 'companies' || v === 'roles' || v === 'applied') set({ view: v });
  }, [params.get('view')]);

  // a role open for a moment that only has an estimate: the close read is asked for, so its number firms up. Not
  // while a search is reading everything anyway, and never for a role only passed over with the arrow keys.
  const openedId = opened?.id;
  // another role opened beside the list starts at its top, not where the last one was scrolled to
  useEffect(() => {
    if (openedId) pane.current?.scrollTo?.({ top: 0 });
  }, [openedId]);
  const openedEstimate = !!opened && onlyEstimated(opened);
  useEffect(() => {
    if (!opened || !openedEstimate || run.phase === 'running' || !online) return;
    const timer = setTimeout(() => void readClosely(user, opened), 300);
    return () => clearTimeout(timer);
    // by the role's id and whether it is read, not each render's object
  }, [openedId, openedEstimate, run.phase, online, user]);
  // a role read before its posting's own lists came with it: they are asked for as it opens (free, no new read)
  const openedBare = !!opened && !opened.posting && !openedEstimate;
  useEffect(() => {
    if (opened && openedBare && online) void postingFor(user, opened);
  }, [openedId, openedBare, online, user]);

  // the filters leave few roles: more that pass them are asked for (free, each with its estimate)
  const few =
    place.view === 'roles' &&
    !link &&
    !asking &&
    !!search?.done &&
    run.phase !== 'running' &&
    online &&
    table.length > 0 &&
    narrows(place.filters) &&
    capped.rows.length < FEW_ROLES;
  const filtersKey = JSON.stringify(place.filters);
  // the companies the search box names: all of each one's roles are asked for, not two
  const namedKey = useMemo(() => {
    const byQuery = liftedCompanies(filtered, { query: place.filters.query });
    return [
      ...new Set(
        filtered
          .filter((m) => byQuery.has(normalizeCompany(m.job.companyName)))
          .map((m) => m.job.companyName),
      ),
    ]
      .slice(0, 3)
      .join('|');
  }, [filtered, place.filters.query]);
  useEffect(() => {
    if (!few) return;
    const timer = setTimeout(() => {
      const named = namedKey ? namedKey.split('|') : [];
      if (named.length) for (const company of named) void moreForFilters(user, place.filters, { company });
      else void moreForFilters(user, place.filters);
    }, 400);
    return () => clearTimeout(timer);
    // by what the filters say, not each render's object
  }, [few, filtersKey, namedKey, user]);

  /** "2 more at Stripe": show the rest of the company's roles, asking the server for the ones it held back. */
  const showMoreAt = (h: { key: string; company: string; fetch: boolean }) => {
    setPlace((pl) => ({ ...pl, expanded: [...new Set([...(pl.expanded ?? []), h.key])] }));
    if (h.fetch) void moreForFilters(user, place.filters, { company: h.company });
  };

  const act = async (m: RoleMatch, status: MatchStatus, reason?: DismissReason) => {
    // the row and the words change on the press; a refusal puts the row back (actOnMatch) and takes the toast's place
    const about = `role:${m.id}`;
    if (status === 'saved' && m.status === 'new')
      toast.push({ text: `Saved ${m.job.title} at ${m.job.companyName}.`, tone: 'good', about });
    if (status === 'applied') toast.push({ text: `Marked applied. It is in Applied.`, tone: 'good', about });
    if (status === 'dismissed')
      toast.push({
        text: `${m.job.title} at ${m.job.companyName} is hidden.`,
        about,
        action: { label: 'Undo', onClick: () => void act({ ...m, status: 'dismissed' }, 'new') },
      });
    const r = await actOnMatch(user, m, status, reason).catch((e: unknown) => ({
      ok: false as const,
      message: whyFailed(e),
    }));
    if (!r.ok)
      toast.push({
        text: `${m.job.title} at ${m.job.companyName} did not change. ${r.message}`,
        tone: 'bad',
        about,
      });
  };
  const toggleSave = (m: RoleMatch) => void act(m, m.status === 'new' ? 'saved' : 'new');
  const dismiss = (m: RoleMatch, reason: DismissReason) => {
    if (openId === m.id) close();
    void act(m, 'dismissed', reason);
  };
  // a company with a role open: the role opens, and its way in is in the pane; Roles is not left, nothing is added
  const companyWayIn = (company: string, m?: RoleMatch) => {
    if (m) {
      set({ view: 'roles' });
      return open(m);
    }
    void working.run(`co:${normalizeCompany(company)}`, `Planning your way into ${company}…`, async () => {
      const plan = await planForPosting(user, { company, role: '' });
      const t = await db.targetCompanies.get(plan.targetCompanyId);
      toast.push({ text: `${company} is a target now.`, tone: 'good', sticky: true });
      if (t?.organizationId) nav(`/companies/${t.organizationId}?plan=${encodeURIComponent(plan.id)}`);
    });
  };
  const watch = async (name: string, on: boolean) => {
    const r = await watchCompany(user, name, on);
    if (!r.ok) toast.push({ text: r.message ?? 'That did not work. Try again.', tone: 'bad' });
    else if (on)
      toast.push({ text: `Watching ${name}. Orbit tells you when a role there fits.`, tone: 'good' });
  };

  if (kept === undefined)
    return (
      <div data-testid="roles-loading">
        <PageHeader title="Roles" />
        <SkeletonRows rows={6} divided />
      </div>
    );
  if (kept === null || place.editing)
    return (
      <div data-testid="roles-page">
        <PageHeader title="Roles" />
        <ProfileSetup
          user={user}
          kept={kept ?? undefined}
          onDone={() => {
            started.current = true;
            set({ editing: false, view: 'roles' });
          }}
          onCancel={kept ? () => set({ editing: false }) : undefined}
        />
      </div>
    );

  const total = search?.listed ?? 0;
  const read = search?.read ?? 0;
  const noneRead = running && table.length === 0;
  const panel = (m: RoleMatch, sheet: boolean) => (
    <RolePanel
      key={m.id}
      match={m}
      user={user}
      sheet={sheet}
      path={pathOf(paths, m.job.companyName)}
      paths={paths}
      intros={intros.get(normalizeCompany(m.job.companyName))}
      sources={kept.profile.sources}
      onSave={() => toggleSave(m)}
      onStatus={(s) => void act(m, s)}
      onDismiss={(r) => dismiss(m, r)}
    />
  );
  const forYou = <Button onClick={() => set({ view: 'roles' })}>See roles for you</Button>;
  const empty =
    // a link or a company searched for: its own line above says what there is
    link || (company && inForYou) ? null : place.view === 'saved' ? (
      <RolesEmpty
        icon={<Bookmark size={18} aria-hidden />}
        title="Nothing saved yet"
        body="Save a role and it waits here."
        action={table.length ? forYou : undefined}
        testId="roles-saved-empty"
      />
    ) : place.view === 'applied' ? (
      <RolesEmpty
        icon={<Check size={18} aria-hidden />}
        title="Nothing applied to yet"
        body="Press Apply on a role, then say you applied."
        action={table.length ? forYou : undefined}
        testId="roles-applied-empty"
      />
    ) : table.length ? (
      <RolesEmpty
        icon={<SlidersHorizontal size={18} aria-hidden />}
        title="No roles match"
        body="Nothing fits every filter at once."
        action={
          <Button onClick={() => set({ filters: { ...DEFAULT_FILTERS, sort: place.filters.sort } })}>
            Clear the filters
          </Button>
        }
        testId="roles-filtered-empty"
      />
    ) : !running && search?.done ? (
      <RolesEmpty
        icon={<UserRound size={18} aria-hidden />}
        title="No open roles for this profile yet"
        body="Tick more kinds of role or add a place. Orbit reads new roles every night."
        action={<Button onClick={() => set({ editing: true })}>Edit your profile</Button>}
        testId="roles-empty"
      />
    ) : null;
  // under the list, quietly: the companies with more roles than the two shown
  const moreRows =
    place.view === 'roles' && !link && !company && moreAt.length > 0 && filtered.length > 0 ? (
      <ul
        className="divide-y divide-line-2 border-t border-line-2"
        aria-label="More roles at these companies"
        data-testid="roles-more-at"
      >
        {moreAt.map((h) => (
          <li key={h.key}>
            <button
              type="button"
              onClick={() => showMoreAt(h)}
              className="block w-full truncate px-5 py-3 text-left text-[13px] text-ink-3 hover:bg-canvas-2/60 hover:text-ink"
              data-testid="roles-more-at-row"
              data-company={h.company}
            >
              {h.more} more at {h.company}
            </button>
          </li>
        ))}
      </ul>
    ) : null;
  const cards = noneRead ? (
    <RoleCardsSkeleton />
  ) : listed.length ? (
    <RoleCards
      rows={listed}
      paths={paths}
      intros={intros}
      active={opened?.id ?? place.active}
      stretch={stretchIds}
      onActive={(id) => {
        const m = listed.find((r) => r.id === id);
        if (wide && m) open(m);
        else set({ active: id });
      }}
      onOpen={open}
      onSave={toggleSave}
      onDismiss={dismiss}
    />
  ) : (
    empty
  );
  return (
    <div data-testid="roles-page">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="text-[26px] font-normal leading-[1.1] tracking-[-0.025em] sm:text-[30px]">Roles</h1>
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => set({ editing: true })}
            className="inline-flex h-9 min-w-0 items-center gap-2 rounded-full border border-line bg-canvas px-3.5 text-[13px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
            title={whereTheyAre(kept.profile)}
            data-testid="roles-edit-profile"
          >
            <UserRound size={14} className="shrink-0 text-ink-3" aria-hidden />
            <span className="truncate" data-testid="roles-profile-line">
              {profileShort(kept.profile)}
            </span>
          </button>
          <IconButton
            icon={RefreshCw}
            label="Search again"
            spinning={running}
            onClick={() => void runSearch(user, { fresh: true })}
            disabled={running || !online}
            className="h-9 w-9"
            data-testid="roles-search-again"
          />
        </div>
      </div>
      <Tabs<View>
        value={place.view}
        onChange={(v) => set({ view: v })}
        items={[
          { value: 'roles', label: 'For you', count: forYouRows.length },
          { value: 'saved', label: 'Saved', count: savedOnly.length },
          { value: 'applied', label: 'Applied', count: applied.length },
          { value: 'companies', label: 'Companies', count: groups.open.length },
        ]}
      />

      {(kept.note || search?.note || (run.error && !running) || (!online && search?.at)) && (
        <div className="mb-3 space-y-1 text-[13px]">
          {kept.note && (
            <p className="text-ink-2" data-testid="roles-note-linkedin">
              {kept.note}
            </p>
          )}
          {search?.note && (
            <p className="text-ink-2" data-testid="roles-note-model">
              {search.note}
              {table.some((m) => !m.fit)
                ? ' Rows marked "Not read closely yet" have no score.'
                : table.some((m) => m.fit?.estimated)
                  ? ' Until it has, each shows an estimate from its listing.'
                  : ''}
            </p>
          )}
          {!online && search?.at && (
            <p className="text-ink-2" data-testid="roles-read-when">
              You are offline. These are the roles Orbit read before: {readWhen(search.at).toLowerCase()}.
            </p>
          )}
          {run.error && !running && (
            <p className="text-bad" role="alert" data-testid="roles-error">
              {run.offline
                ? 'Orbit could not be reached, so the search is paused. It carries on when you are back online.'
                : run.error}
            </p>
          )}
        </div>
      )}

      {place.view === 'roles' && table.length > 0 && (
        <div className="mb-4">
          <RoleFiltersBar
            filters={place.filters}
            onChange={(filters) => set({ filters })}
            kinds={kinds}
            levels={levels}
            places={places}
          />
        </div>
      )}

      {place.view === 'companies' ? (
        groups.open.length + groups.none.length ? (
          <CompaniesView
            open={groups.open}
            none={groups.none}
            paths={paths}
            watching={watchList}
            onOpen={open}
            onWatch={(n, on) => void watch(n, on)}
            onWayIn={companyWayIn}
            isBusy={(key) => working.isBusy(`co:${key}`)}
          />
        ) : (
          <EmptyState title="No companies yet" body="Companies show here as roles are read." />
        )
      ) : (
        <>
          {place.view === 'roles' && running && (
            <div className="mb-3" aria-live="polite" data-testid="roles-reading">
              <div className="flex items-center justify-between text-[12.5px] text-ink-2">
                <span>
                  {total ? `Reading ${total} roles against your profile` : 'Finding roles that fit you'}
                </span>
                {total > 0 && (
                  <span className="tabular-nums text-ink-3">
                    {read} of {total} read
                  </span>
                )}
              </div>
              <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-line-2">
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-500"
                  style={{ width: `${total ? Math.max(4, Math.round((read / total) * 100)) : 8}%` }}
                />
              </span>
            </div>
          )}
          {place.view === 'roles' && searchLine && (
            <p
              className={cx('mb-3 text-[13px]', searchLine.kind === 'link' ? 'text-ink-3' : 'text-ink-2')}
              aria-live="polite"
              data-testid="roles-search-line"
              data-kind={searchLine.kind}
            >
              {searchLine.text}
            </p>
          )}
          {place.view === 'roles' &&
            !link &&
            !company &&
            stretches.length > 0 &&
            !filtered.length &&
            fitFloor(place.filters.minFit) >= 50 && (
              <p className="mb-3 text-[13.5px]" data-testid="roles-no-strong">
                <span className="font-medium">No strong fits yet.</span>{' '}
                <span className="text-ink-2">The best five, as stretches.</span>{' '}
                <button
                  type="button"
                  className="text-ink-2 underline decoration-line underline-offset-4 hover:text-ink"
                  onClick={() => set({ editing: true })}
                >
                  Widen your profile
                </button>
              </p>
            )}
          {wide && (listed.length > 0 || noneRead) ? (
            // while the first roles are read the same two panes stand in grey: nothing moves when they arrive
            <div
              className="grid h-[calc(100dvh-260px)] min-h-[560px] grid-cols-[minmax(340px,420px)_minmax(0,1fr)] overflow-hidden rounded-[14px] border border-line bg-canvas"
              data-testid={noneRead ? 'roles-split-loading' : 'roles-split'}
            >
              <div className="min-h-0 overflow-y-auto border-r border-line-2">
                {cards}
                {moreRows}
              </div>
              <div ref={pane} className="@container min-h-0 overflow-y-auto" data-testid="roles-open">
                {opened && !noneRead ? panel(opened, false) : <RolePanelSkeleton />}
              </div>
            </div>
          ) : listed.length > 0 || noneRead ? (
            <div className="overflow-hidden rounded-[14px] border border-line bg-canvas">
              {cards}
              {moreRows}
            </div>
          ) : (
            cards
          )}
          {place.view === 'roles' && (
            <div className="mt-4 space-y-1">
              <RolesCoverage userId={userId} coverage={search?.coverage} onScored={open} />
              {online && search?.at && !running && (
                <p className="text-[12.5px] text-ink-3" data-testid="roles-read-when">
                  {readWhen(search.at)}.
                </p>
              )}
            </div>
          )}
        </>
      )}

      {!wide && (
        <Drawer
          open={!!opened}
          onClose={close}
          title={opened ? `${opened.job.title}` : ''}
          width={560}
          back="Roles"
          flush
          testId="role-drawer"
        >
          {opened && panel(opened, true)}
        </Drawer>
      )}
    </div>
  );
}
