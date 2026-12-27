import type {
  ChatStage,
  ExternalCandidate,
  IntroWeb,
  OrbitNode,
  Organization,
  Person,
  ReachPath,
  TargetCompany,
  WeightedGraph,
} from '@orbit/core';
import {
  buildIntroWeb,
  combinedPairWeights,
  dateText,
  describeIntroChain,
  hasRealName,
  introStories,
  isKnownContact,
  normalizeCompany,
  orbitGroupKey,
  orgKeyResolver,
  STAGE_LABELS,
  storedConnector,
  TIE_BAND_LABELS,
  tieBand,
  withoutRetiredTies,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, X } from 'lucide-react';
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AddPersonButton } from '../components/AddPerson';
import { AddTargetCompany, TargetToggle } from '../components/AddTargetCompany';
import { useAskIntro } from '../components/askIntro';
import { UnsettledCompany } from '../components/CompanyChooser';
import { CompanyLogo, LogoText } from '../components/CompanyLogo';
import { CompanyPeopleFound } from '../components/CompanyPeopleFound';
import { askLabel, StepDrawers, useIntroAsks, useWriteHere, writeKey } from '../components/DraftDrawer';
import { useFriendAsk, useFriendRoutes } from '../components/friends/FriendWays';
import { LinkedInImportButton } from '../components/LinkedInImport';
import { BestWaysIn } from '../components/map/BestWaysIn';
import { PanelLabel, SHOW_ALL } from '../components/map/CompanyRoutes';
import { LensList } from '../components/map/LensList';
import { exampleQueries, MapExamples, topCompanies } from '../components/map/MapExamples';
import { MapLegend, useMapLegend } from '../components/map/MapHelp';
import { MapPersonCard } from '../components/map/MapPersonCard';
import { type MissView, NoMatch } from '../components/map/NoMatch';
import { ReachMutuals } from '../components/map/ReachMutuals';
import { ReachSearch } from '../components/map/ReachSearch';
import { RouteCard } from '../components/map/RouteCard';
import { RouteAvatar, useFriendRows } from '../components/map/RoutePerson';
import { useClosenessKey } from '../components/map/useCloseness';
import { WarmPoolToggle } from '../components/map/WarmPoolToggle';
import { type CardPlace, OrbitMap, useCoarsePointer } from '../components/OrbitMap';
import type { FocusSpec, WebSpec } from '../components/orbitScene';
import { LINEAGE } from '../components/orbitScene';
import { StrengthDots } from '../components/people/shared';
import { ResizeHandle, useResizableWidth } from '../components/ResizeHandle';
import { TargetPlanCard } from '../components/TargetPlanCard';
import { useWarmIntros, WarmIntrosPanel } from '../components/WarmIntrosPanel';
import { loadSchoolIndex } from '../data/schoolMatch';
import { pendingSuggestions } from '../db/reads';
import { allCompanies, allPeople as everyoneNow, useOrgs, usePeople } from '../db/rows';
import { db } from '../db/schema';
import { schoolLink } from '../engine/alumni';
import { draftMessage } from '../engine/brief';
import { hasWarmPath, longShots } from '../engine/companyFinds';
import { useFeature } from '../engine/features';
import {
  friendRouteOn,
  isStandIn,
  standInsFor,
  withFriendPaths,
  withFriendPeople,
} from '../engine/friendWays';
import {
  buildReachGraph,
  COMPANY_ROUTED,
  type CompanyReach,
  connectorsIn,
  isColdDirect,
  isUnambiguous,
  mutualStandings,
  type ReachCandidate,
  rankReachTargets,
  reachCandidates,
  reachCompany,
  reachPersonIn,
  targetCompanyMatcher,
  WARMER_ROUTES_WHY,
  type WarmReachPath,
} from '../engine/graph';
import { checkHops, checkState, hopEvidenceVersion, subscribeHopEvidence } from '../engine/hopEvidence';
import { addLinkedInFound, type FoundView } from '../engine/linkedinSearch';
import {
  didYouMean,
  findMapPeople,
  type Guess,
  type MapAsk,
  missKind,
  parseMapQuery,
  unsureLine,
} from '../engine/mapSearch';
import { schoolIndex } from '../engine/networkSearch/data';
import { subscribePairNotes } from '../engine/pairNotes';
import { addToPipeline } from '../engine/pipelineAdd';
import { removeTargetCompany, restoreTargetCompany } from '../engine/settings';
import { planFromInput } from '../engine/targetPlan';
import { introChainNote, introWay } from '../engine/warmIntros';
import { isWarmTie, warmNote, warmCount as warmPeopleCount } from '../engine/warmWord';
import { belowWays, strongestWaysIn } from '../engine/waysIn';
import { isJobLink, linkIn } from '../integrations/postings';
import { useSession } from '../state/session';
import { useShowReasoning } from '../state/showReasoning';
import { useViewState } from '../state/viewState';
import { useMapWarmPool } from '../state/warmPool';
import { Avatar, Button, Card, Chip, cx, LinkedInMark, StateCard, useToast, useWorking } from '../ui';
import { useScrollFade } from '../ui/scrollFade';

type Filter = 'all' | 'targets' | 'alumni' | 'chats' | 'recent' | 'intros';

type AnswerBody =
  | { kind: 'miss'; view: MissView }
  /**
   * a description of people ("math majors at berkeley", "engineer at Stripe"): `ids` is undefined while the network is
   * being read; `unsure` are people who fit the school but whose major or class year is not on file, listed only when
   * the student asks (`showUnsure`)
   */
  | { kind: 'ask'; ask: MapAsk; ids?: string[]; unsure?: string[]; missing?: string; showUnsure?: boolean };
type Answer = AnswerBody & { q: string; n: number };

const FILTERS: [Filter, string][] = [
  ['all', 'Everyone'],
  ['targets', 'Target companies'],
  ['alumni', 'Your school'],
  ['chats', 'In pipeline'],
  ['recent', 'Last 90 days'],
  ['intros', 'Introductions'],
];

/** The one line an empty map says about how it fills. */
export const EMPTY_MAP_LINE = 'People you add show up here by city and school.';

/** The side panel's width until the student drags it. */
const PANEL_W = 432;
/** How many people a list in the company panel shows before "Show all". */
const LIST_SHOWN = 4;

/** How many people the pending-suggestion ripple marks at most: those behind the highest-priority suggestions. */
const RIPPLE_TOP = 3;

/** "Oct 3": the day someone was last in touch, for the Last 90 days list. */
const shortDay = (iso: string) => dateText(new Date(iso), undefined, { month: 'short', day: 'numeric' });
/** On a touch screen every control on the map page is at least 44 px tall, so a thumb lands on it. */
const TAP = 'pointer-coarse:min-h-11';
/** The first letter in capitals: "major" is Major. */
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
/** How long the legend line keeps the news of someone joining or a chat booked. */
const NEWS_MS = 6000;

const NOBODY: Person[] = [];
const NOBODY_BY_ID: ReadonlyMap<string, Person> = new Map();
const NO_ORGS: Organization[] = [];
const NO_ORG_MAP: ReadonlyMap<string, Organization> = new Map();

/** How many of each person's direct connections the map draws on hover. */
const HOVER_LINKS = 12;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Someone the search can offer: a person with a real name, not hidden. */
const named = (p: Person) => p.isHuman && !p.hiddenAt && hasRealName(p);

export function MapPage() {
  const { userId, user } = useSession();
  // why a route goes through someone: hidden unless the student turned explanations on
  const reasons = useShowReasoning();
  // the side panel's width, dragged by its edge: at least 280px, and the orbit keeps 440px where there is room.
  // 432 to start, room for a route of three people on one line and a card's two buttons side by side; a 1024 px window
  // (776 px of page) gives it what is left beside the orbit's 440
  const splitRef = useRef<HTMLDivElement>(null);
  const panel = useResizableWidth(
    'orbit:map-panel-width',
    // until it is dragged it gives way, down to 320, so the map keeps the 640 its hover card needs beside a dot
    { initial: PANEL_W, min: 280, reserve: 440, fit: { keep: 648, floor: 320 } },
    splitRef,
  );
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  useLayoutEffect(() => {
    const el = splitRef.current;
    if (!el) return;
    const measure = () => {
      const handle = el.querySelector('[role="separator"]');
      setWide(!!handle && getComputedStyle(handle).display !== 'none');
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const toast = useToast();
  // one slow click at a time on the map (an intro request, adding someone from LinkedIn), each with its spinner
  const working = useWorking();
  const reachParam = params.get('reach');
  const touch = useCoarsePointer();
  // what the marks mean: shown on the first visit, gone once closed
  const legendHelp = useMapLegend();
  // Roles is hidden in the public demo: nothing offers it there
  const rolesOn = useFeature('roles', userId);
  // whether the panel sits beside the map (asked of the page's own layout, so the two never disagree), and the
  // place above the map where the search goes when it does not
  const [wide, setWide] = useState<boolean>();
  const [searchSlot, setSearchSlot] = useState<HTMLElement | null>(null);
  // the lens and the search words are kept while the student is away (state/viewState): back from a profile, the
  // map is the map they left
  const [query, setQuery] = useViewState(`map:q:${userId ?? ''}`, '');
  const [filter, setFilter] = useViewState<Filter>(`map:lens:${userId ?? ''}`, 'all');
  // who may introduce the student on the Map: close ties (the stored warm-connector pool) unless they chose everyone
  const [pool, setPool] = useMapWarmPool(userId);
  const lensFade = useScrollFade<HTMLDivElement>([FILTERS.length]);
  const poolRef = useRef(pool);
  poolRef.current = pool;
  // undefined while routes are being computed, so the panel never claims "no route" before it knows
  const [ownPaths, setPaths] = useState<WarmReachPath[] | undefined>([]);
  // plan 21: routes re-ranked by evidence that landed while the student was reading; applied when they say so
  const [pendingPaths, setPendingPaths] = useState<WarmReachPath[]>();
  // the LinkedIn mutuals and Village introducers the current routes were ranked with, for re-ranking on new evidence
  const candidatesRef = useRef<ExternalCandidate[]>([]);
  /** re-rank the open routes after a short pause (new hop evidence, or someone on them rescored) */
  const recomputeRoutes = useRef<(() => void) | undefined>(undefined);
  // re-render when a LinkedIn read starts or ends, for the hops' "Checking…"
  useSyncExternalStore(subscribeHopEvidence, hopEvidenceVersion, hopEvidenceVersion);
  const [choices, setChoices] = useState<ReachCandidate[]>();
  const [pathIdx, setPathIdx] = useState(0);
  // the company the map is turned to: set the moment the student asks, from what the map already knows
  const [companyFocus, setCompanyFocus] = useState<{ key: string; label: string }>();
  // who the student knows there, for the panel: looked up in the background, so the map never waits on it
  const [company, setCompany] = useState<CompanyReach & { label: string }>();
  /** bumped whenever the view changes, so a lookup that finishes late cannot bring back a view the student left */
  const viewReq = useRef(0);
  const [target, setTarget] = useState<Person>();
  // plan 23 §4.1: a pasted job link becomes a plan in the panel
  const [job, setJob] = useState<
    { state: 'reading' } | { state: 'plan'; planId: string } | { state: 'error'; message: string }
  >();
  const jobPlan = useLiveQuery(
    () => (job?.state === 'plan' ? db.targetPlans.get(job.planId) : undefined),
    [job?.state === 'plan' ? job.planId : ''],
  );
  // the person under the pointer, only while the introductions view lights their chain. The card beside the dot keeps
  // its own place (HoverCard below), so moving over the map draws one small card and never the whole page
  const [hover, setHover] = useState<string>();
  const showCard = useRef<ShowCard | undefined>(undefined);
  // what the last search answered when it was not a person or a company: no one (one card in the panel, and the
  // search box shakes once), or the people a role or alumni search matched (listed in the panel, lit on the map).
  // `n` counts searches, so each miss replays the shake.
  const [answer, setAnswer] = useState<Answer>();
  const answerRef = useRef(answer);
  answerRef.current = answer;
  // a search inside the introductions view that found no one: the line under the filters says so
  const [webMiss, setWebMiss] = useState<{ q: string; n: number }>();
  // the toast a failed lookup left up: the next search takes it down, so the screen never contradicts itself
  const missToast = useRef(0);
  const clearToast = () => {
    if (missToast.current) toast.dismiss(missToast.current);
    missToast.current = 0;
  };
  const clearMiss = () => {
    clearToast();
    setAnswer(undefined);
    setWebMiss(undefined);
  };
  const say = (a: AnswerBody, q: string) =>
    setAnswer((prev) => ({ ...a, q: q.trim(), n: (prev?.n ?? 0) + 1 }) as Answer);
  /** company lists in the panel show six people until the student asks for all of them */
  const [showAll, setShowAll] = useState<string>();
  // a search inside the introductions view: a person or a company the map turns to
  const [webFocus, setWebFocus] = useState<{ id?: string; group?: string; label: string }>();
  const [storyHover, setStoryHover] = useState<string>();
  // from memory (db/rows.ts): coming back to the map reads nothing, and a photo or a logo arriving moves nobody
  const peopleQ = usePeople(userId ?? undefined);
  const orgsQ = useOrgs();
  const chatsQ = useLiveQuery(
    () => (userId ? db.chats.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const pendingQ = useLiveQuery(
    () => (userId ? pendingSuggestions(userId).then((all) => all.filter((s) => !!s.personId)) : []),
    [userId],
  );
  const tcsQ = useLiveQuery(
    () => (userId ? db.targetCompanies.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const pending = useMemo(() => pendingQ ?? [], [pendingQ]);
  const tcs = useMemo(() => tcsQ ?? [], [tcsQ]);
  const edges = useLiveQuery(
    async () => (userId ? withoutRetiredTies(await db.edges.where('userId').equals(userId).toArray()) : []),
    [userId],
  );
  // the records an introduction leaves: an intro email on a thread, a "suggested I talk with you" fact
  const introThreads = useLiveQuery(
    () =>
      userId
        ? db.threads
            .where('userId')
            .equals(userId)
            .filter((t) => !!t.introduction)
            .toArray()
        : [],
    [userId],
  );
  const suggestedFacts = useLiveQuery(
    () =>
      userId
        ? db.facts
            .where('userId')
            .equals(userId)
            .filter((f) => f.sourceTable === 'suggested_by')
            .toArray()
        : [],
    [userId],
  );
  // the arrival waits for everything the map draws, so it plays on a quiet main thread
  const loading =
    !user ||
    [peopleQ, orgsQ, chatsQ, pendingQ, tcsQ, edges, introThreads, suggestedFacts].some(
      (q) => q === undefined,
    );
  const people = peopleQ?.list ?? NOBODY;
  const orgs = orgsQ?.list ?? NO_ORGS;
  const chats = useMemo(() => chatsQ ?? [], [chatsQ]);
  const orgMap = (orgsQ?.byId ?? NO_ORG_MAP) as Map<string, Organization>;
  const stages = useMemo(
    () =>
      new Map(
        chats
          .filter((c) => !['archived', 'no_response', 'declined'].includes(c.stage))
          .map((c) => [c.personId, c.stage]),
      ),
    [chats],
  );
  // the ripple marks the people behind the most pressing suggestions only: when everyone ripples, no one stands out
  const pendingIds = useMemo(
    () =>
      new Set(
        [...pending]
          .sort((a, b) => b.priorityScore - a.priorityScore)
          .map((s) => s.personId!)
          .filter((id, i, all) => all.indexOf(id) === i)
          .slice(0, RIPPLE_TOP),
      ),
    [pending],
  );
  const isTarget = useMemo(() => targetCompanyMatcher(tcs, orgMap), [tcs, orgMap]);
  // only people the student knows: named, with real history (a newsletter sender or an address handle is not)
  const visible = useMemo(
    () => people.filter((p) => isKnownContact(p, { hasChat: stages.has(p.id) })),
    [people, stages],
  );
  const byId = useMemo(() => new Map(visible.map((p) => [p.id, p])), [visible]);
  // everyone the search can name (a target need not be someone the student already knows)
  const peopleById = peopleQ?.byId ?? NOBODY_BY_ID;
  // the school list loads once, so "UC Berkeley" in a headline and "University of California, Berkeley" are one school.
  // It is large: it loads when Your school is opened, or once the map has arrived and the browser is idle, never while
  // the map animates in
  const [schoolsReady, setSchoolsReady] = useState(false);
  const [wantSchools, setWantSchools] = useState(false);
  useEffect(() => {
    if (filter === 'alumni') setWantSchools(true);
  }, [filter]);
  useEffect(() => {
    if (loading || wantSchools) return;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    };
    const t = setTimeout(() => {
      if (w.requestIdleCallback) w.requestIdleCallback(() => setWantSchools(true), { timeout: 10_000 });
      else setWantSchools(true);
    }, 6000);
    return () => clearTimeout(t);
  }, [loading, wantSchools]);
  useEffect(() => {
    if (!wantSchools) return;
    let live = true;
    void loadSchoolIndex()
      .catch(() => undefined)
      .then(() => live && setSchoolsReady(true));
    return () => {
      live = false;
    };
  }, [wantSchools]);
  // each person's tie to the school, kept by what it is read from, so a sync that changes others asks nothing again
  const schoolCache = useRef(new Map<string, 'alum' | 'school' | undefined>());
  const schoolOf = useMemo(() => {
    const out = new Map<string, 'alum' | 'school'>();
    if (!schoolsReady || !user?.school) return out;
    for (const p of visible) {
      const k = `${p.id}|${user.school}|${p.isAlumni ? 1 : 0}|${p.school ?? ''}|${p.currentOrganizationRaw ?? ''}|${p.headline ?? ''}|${p.currentTitle ?? ''}`;
      let l = schoolCache.current.get(k);
      if (!schoolCache.current.has(k)) {
        l = schoolLink(p, user);
        schoolCache.current.set(k, l);
      }
      if (l) out.set(p.id, l);
    }
    return out;
  }, [visible, schoolsReady, user]);
  // who each tab lights: the chips say how many (a count, cheap), the panel lists the open tab's closest first
  const inLens = useMemo(() => {
    const now = Date.now();
    return {
      targets: (p: Person) => isTarget(p),
      alumni: (p: Person) => schoolOf.has(p.id),
      chats: (p: Person) => stages.has(p.id),
      recent: (p: Person) =>
        !!p.lastInteractionAt && now - new Date(p.lastInteractionAt).getTime() < 90 * 86_400_000,
    };
  }, [isTarget, schoolOf, stages]);
  const lensCounts = useMemo(() => {
    // Target companies counts companies (the others count people, which their names say): "Target companies 6"
    const c = { targets: tcs.length, alumni: schoolOf.size, chats: 0, recent: 0 };
    for (const p of visible) {
      if (inLens.chats(p)) c.chats++;
      if (inLens.recent(p)) c.recent++;
    }
    return c;
  }, [visible, inLens, schoolOf, tcs.length]);
  const lensPeople = useMemo(() => {
    if (filter === 'all' || filter === 'intros') return [];
    const list = visible
      .filter(inLens[filter])
      .sort((a, b) => b.strength - a.strength || a.displayName.localeCompare(b.displayName));
    if (filter === 'recent')
      list.sort((a, b) => (b.lastInteractionAt ?? '').localeCompare(a.lastInteractionAt ?? ''));
    return list;
  }, [filter, visible, inLens]);
  const highlightIds = useMemo(() => {
    if (filter === 'all' || filter === 'intros') return undefined;
    return new Set(lensPeople.map((p) => p.id));
  }, [filter, lensPeople]);
  // a search with several matches lights them on the map, so the student sees where each one is before picking
  const choiceIds = useMemo(() => {
    if (!choices) return undefined;
    const keys = new Set(
      choices.filter((c) => c.kind === 'company').map((c) => `n:${orgKeyResolver(orgMap)(c.label)}`),
    );
    const ids = new Set(choices.filter((c) => c.kind === 'person').map((c) => c.id));
    const orgIds = new Set(choices.filter((c) => c.kind === 'company').map((c) => c.id));
    return new Set(
      visible
        .filter(
          (p) =>
            ids.has(p.id) ||
            (!!p.currentOrganizationId && orgIds.has(p.currentOrganizationId)) ||
            keys.has(orbitGroupKey(p, orgMap)),
        )
        .map((p) => p.id),
    );
  }, [choices, visible, orgMap]);
  // a role or alumni search lights the people it matched, until one is opened
  const askIds = useMemo(() => {
    if (answer?.kind !== 'ask' || target) return undefined;
    const ids = answer.showUnsure ? [...(answer.ids ?? []), ...(answer.unsure ?? [])] : answer.ids;
    return ids?.length ? new Set(ids) : undefined;
  }, [answer, target]);
  // Target companies: their wedges are tinted, and the panel lists them so one click turns the map to it
  const targetGroups = useMemo(() => {
    if (filter !== 'targets') return undefined;
    const groups = new Map<string, { key: string; label: string; orgId?: string; people: Person[] }>();
    for (const p of visible) {
      if (!isTarget(p)) continue;
      const key = orbitGroupKey(p, orgMap);
      const org = p.currentOrganizationId ? orgMap.get(p.currentOrganizationId) : undefined;
      const g = groups.get(key) ?? {
        key,
        label: org?.name ?? p.currentOrganizationRaw ?? 'Other',
        orgId: org?.id,
        people: [],
      };
      g.people.push(p);
      groups.set(key, g);
    }
    return [...groups.values()].sort(
      (a, b) => b.people.length - a.people.length || a.label.localeCompare(b.label),
    );
  }, [filter, visible, isTarget, orgMap]);
  const highlightGroups = useMemo(
    () => (targetGroups ? new Set(targetGroups.map((g) => g.key)) : undefined),
    [targetGroups],
  );
  // the panel lists every target company: those with people first, then the ones where no one is known yet, each
  // with the stored target it comes from (so it can be taken off the list)
  const targetRows = useMemo(() => {
    if (!targetGroups) return undefined;
    const tcOf = (key: string, orgId?: string) =>
      tcs.find(
        (t) => (!!orgId && t.organizationId === orgId) || `n:${orgKeyResolver(orgMap)(t.nameRaw)}` === key,
      );
    const rows = targetGroups.map((g) => ({ ...g, tc: tcOf(g.key, g.orgId) }));
    const listed = new Set(rows.map((r) => r.tc?.id).filter(Boolean));
    for (const t of tcs)
      if (!listed.has(t.id))
        rows.push({ key: `tc:${t.id}`, label: t.nameRaw, orgId: t.organizationId, people: [], tc: t });
    return rows;
  }, [targetGroups, tcs, orgMap]);
  // the referral web, built only from recorded introductions, referrals and suggestions
  const web: IntroWeb = useMemo(
    () =>
      buildIntroWeb({
        people: visible,
        edges: edges ?? [],
        threads: introThreads ?? [],
        chats,
        facts: suggestedFacts ?? [],
      }),
    [visible, edges, introThreads, chats, suggestedFacts],
  );
  const introducerOf = useMemo(() => new Map([...web.parent].map(([to, l]) => [to, l.fromId])), [web]);
  // each person's strongest direct connections inside the network, for the hover lines
  const connections = useMemo(() => {
    const out = new Map<string, { id: string; w: number }[]>();
    for (const [key, c] of combinedPairWeights(edges ?? [])) {
      const [a, b] = key.split('|') as [string, string];
      if (!byId.has(a) || !byId.has(b)) continue;
      for (const [x, y] of [
        [a, b],
        [b, a],
      ] as const) {
        const list = out.get(x);
        if (list) list.push({ id: y, w: c.weight });
        else out.set(x, [{ id: y, w: c.weight }]);
      }
    }
    return new Map(
      [...out].map(([id, list]) => [
        id,
        list
          .sort((x, y) => y.w - x.w)
          .slice(0, HOVER_LINKS)
          .map((x) => x.id),
      ]),
    );
  }, [edges, byId]);
  const firstNames = useMemo(() => {
    const count = new Map<string, number>();
    for (const id of web.members) {
      const f = byId.get(id)?.firstName ?? '';
      count.set(f, (count.get(f) ?? 0) + 1);
    }
    return count;
  }, [web, byId]);
  const nameOf = (id: string) => {
    const p = byId.get(id);
    if (!p) return 'someone';
    return (firstNames.get(p.firstName) ?? 0) > 1 ? p.displayName : p.firstName;
  };
  const stories = useMemo(() => introStories(web, nameOf), [web, firstNames, byId]);
  // someone new, or a chat booked, while the map is open: the legend line says it in words for a few seconds
  const [news, setNews] = useState<
    { kind: 'joined'; ids: string[] } | { kind: 'stage'; id: string; stage: string }
  >();
  const seen = useRef<{ people: Set<string>; stages: Map<string, string> }>(undefined);
  const newsTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(newsTimer.current), []);
  useEffect(() => {
    if (loading) return;
    const prev = seen.current;
    seen.current = { people: new Set(visible.map((p) => p.id)), stages: new Map(stages) };
    if (!prev) return;
    const born = visible.filter((p) => !prev.people.has(p.id)).map((p) => p.id);
    let next: typeof news;
    if (born.length) next = { kind: 'joined', ids: born };
    else
      for (const [id, stage] of stages)
        if (prev.stages.get(id) !== stage && (stage === 'scheduled' || stage === 'completed'))
          next = { kind: 'stage', id, stage };
    if (!next) return;
    setNews(next);
    clearTimeout(newsTimer.current);
    newsTimer.current = setTimeout(() => setNews(undefined), NEWS_MS);
  }, [visible, stages, loading]);
  const newsLine = (() => {
    if (!news) return '';
    if (news.kind === 'stage') {
      const p = byId.get(news.id);
      if (!p) return '';
      return news.stage === 'scheduled'
        ? `Your chat with ${p.displayName} is booked.`
        : `You had your chat with ${p.displayName}.`;
    }
    if (news.ids.length > 1) return `${news.ids.length} people joined your orbit.`;
    const p = byId.get(news.ids[0]!);
    if (!p) return '';
    const by = byId.get(introducerOf.get(p.id) ?? '');
    return by
      ? `${p.displayName} joined your orbit, introduced by ${by.displayName}.`
      : `${p.displayName} joined your orbit.`;
  })();
  const reachMode = !!reachParam;
  const webMode = filter === 'intros' && !reachMode;
  const typedQuery = query.trim();
  const suggestions = useMemo(() => {
    const q = query.trim();
    if (q.length < 1 || !peopleQ || !orgsQ) return [];
    if (webMode) {
      const low = q.toLowerCase();
      return [...web.members]
        .map((id) => byId.get(id))
        .filter(
          (p): p is Person =>
            !!p &&
            p.displayName
              .toLowerCase()
              .split(/\s+/)
              .some((w) => w.startsWith(low)),
        )
        .slice(0, 6)
        .map(
          (p): ReachCandidate => ({
            kind: 'person',
            id: p.id,
            label: p.displayName,
            sub: p.currentOrganizationRaw,
            score: 1,
          }),
        );
    }
    // people Orbit can name: an address handle or an initial is no one to reach
    return rankReachTargets(q, peopleQ.list.filter(named), orgsQ.list).slice(0, 6);
  }, [query, peopleQ, orgsQ, webMode, web, byId]);
  // the full school list, so "math majors at lehigh" knows Lehigh (well-known short names work before it loads)
  const [schools, setSchools] = useState<Awaited<ReturnType<typeof schoolIndex>>>();
  useEffect(() => {
    let live = true;
    void schoolIndex()
      .then((s) => live && setSchools(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  // the student's own companies, so "Stripe engineers" finds the company without an "at"
  const companyNames = useMemo(() => {
    const names = new Set<string>();
    for (const o of orgs) names.add(o.name);
    for (const p of visible) if (p.currentOrganizationRaw) names.add(p.currentOrganizationRaw);
    return [...names];
  }, [orgs, visible]);
  // searches to tap under the empty box, from the student's own companies and school
  const examplePicks = useMemo(
    () => exampleQueries(topCompanies(visible), user?.school),
    [visible, user?.school],
  );
  // words that read as a search for people ("engineer at Stripe") get a row of their own above the names, unless a
  // name or a company starts with them
  const askRow = useMemo(() => {
    const q = query.trim();
    if (webMode || !q || suggestions.some((c) => c.score >= 80)) return undefined;
    return parseMapQuery(q, companyNames, { schools });
  }, [query, webMode, suggestions, companyNames, schools]);
  const pickSuggestion = (c: ReachCandidate) => {
    setQuery(c.label);
    clearMiss();
    if (webMode) return searchWeb(c.label);
    choose(c);
  };
  // resolve reach param (person id or '1' = open search)
  useEffect(() => {
    if (!userId || !reachParam || reachParam === '1') {
      setTarget(undefined);
      setPaths([]);
      if (!reachParam) {
        // a company result set by runSearch survives the reach=1 param update
        viewReq.current++;
        setCompanyFocus(undefined);
        setCompany(undefined);
        setChoices(undefined);
        setAnswer(undefined);
      }
      return;
    }
    viewReq.current++;
    // a role or alumni search's list stays behind the person opened from it, so Back returns to it
    if (answerRef.current?.kind === 'ask') clearToast();
    else clearMiss();
    let cancelled = false;
    (async () => {
      const p = await db.people.get(reachParam);
      if (cancelled) return;
      if (!p) {
        setTarget(undefined);
        setPaths([]);
        return;
      }
      setTarget(p);
      setJob(undefined);
      setCompanyFocus(undefined);
      setCompany(undefined);
      setChoices(undefined);
      setPaths(undefined);
      setPendingPaths(undefined);
      setPathIdx(0);
      candidatesRef.current = [];
      // Orbit's own routes show at once; LinkedIn mutuals and Village introducers join them when they answer. With no
      // route of its own, the panel keeps saying it is looking rather than "No route found" before they have.
      const { g } = await buildReachGraph(userId);
      if (cancelled) return;
      const local = reachPersonIn(g, p.id, 3, [], { pool });
      if (local.length) setPaths(local);
      const extra = await reachCandidates(userId, p.id);
      if (cancelled) return;
      candidatesRef.current = extra;
      setPaths(extra.length ? reachPersonIn(g, p.id, 3, extra, { pool }) : local);
      // plan 21: now that the student opened them, read how well the target's mutuals know them, best-first
      const mutualIds = extra.filter((c) => c.kind === 'linkedin_mutual').map((c) => c.introducerId);
      if (!user || !p.linkedinMemberId || !mutualIds.length) return;
      const standing = mutualStandings(g, p.id, mutualIds);
      // close ties first: LinkedIn's reads go to the people a route starts with by default
      const close = connectorsIn(g);
      const ranked = [...mutualIds].sort(
        (a, b) =>
          Number(close.has(b)) - Number(close.has(a)) ||
          (standing.get(b)?.ask ?? 0) * (standing.get(b)?.know ?? 0) -
            (standing.get(a)?.ask ?? 0) * (standing.get(a)?.know ?? 0),
      );
      const people = (await db.people.bulkGet(ranked)).filter((x): x is Person => !!x);
      if (!cancelled) void checkHops(user, p, people);
    })();
    return () => {
      cancelled = true;
    };
  }, [reachParam, userId, pool]);
  // plan 21: new evidence (a LinkedIn read landing) updates the hop words in place; a changed order waits behind
  // "Order changed" so routes never move under the student's hand. What the student says about a pair applies at once.
  useEffect(() => {
    if (!userId || !target) return;
    const id = target.id;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const order = (ps: WarmReachPath[]) => ps.map((r) => r.hops.map((h) => h.toId).join('>')).join('|');
    const recompute = async (theirs: boolean) => {
      const { g } = await buildReachGraph(userId);
      if (!live) return;
      const next = reachPersonIn(g, id, 3, candidatesRef.current, { pool: poolRef.current });
      setPaths((cur) => {
        if (!cur || theirs || order(cur) === order(next)) {
          setPendingPaths(undefined);
          return next;
        }
        setPendingPaths(next);
        const same = new Map(next.map((r) => [r.hops.map((h) => h.toId).join('>'), r]));
        return cur.map((r) => same.get(r.hops.map((h) => h.toId).join('>')) ?? r);
      });
    };
    recomputeRoutes.current = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void recompute(false), 1500);
    };
    const offEvidence = subscribeHopEvidence(() => recomputeRoutes.current?.());
    const offNotes = subscribePairNotes(() => void recompute(true));
    return () => {
      live = false;
      clearTimeout(timer);
      recomputeRoutes.current = undefined;
      offEvidence();
      offNotes();
    };
  }, [userId, target?.id]);
  // a friend on Orbit is a close tie: who they can reach is ranked with the student's own routes
  const friends = useFriendRows();
  const friendRoutes = useFriendRoutes(
    user ?? undefined,
    target
      ? { person: target }
      : company
        ? { company: company.org?.name ?? company.label, domain: company.org?.domains?.[0] }
        : {},
  );
  const friendAsk = useFriendAsk(user ?? undefined);
  const standIns = useMemo(() => standInsFor(friendRoutes ?? [], friends), [friendRoutes, friends]);
  const paths = useMemo(
    () => (target && ownPaths ? withFriendPaths(ownPaths, friendRoutes ?? [], friends, target.id) : ownPaths),
    [target, ownPaths, friendRoutes, friends],
  );
  // plan 27: someone on a route was rescored (a warm reply read): the routes re-rank like new evidence
  const routePeople = useMemo(() => (paths ?? []).flatMap((r) => r.hops.map((h) => h.toId)), [paths]);
  const routeCloseness = useClosenessKey(routePeople);
  const lastCloseness = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (routeCloseness === undefined) return;
    const ids = (s?: string) => s?.split('#')[0];
    if (lastCloseness.current !== undefined && ids(lastCloseness.current) === ids(routeCloseness))
      if (lastCloseness.current !== routeCloseness) recomputeRoutes.current?.();
    lastCloseness.current = routeCloseness;
  }, [routeCloseness]);
  const openCompany = async (orgIdOrName: string, label: string) => {
    if (!userId) return;
    const req = ++viewReq.current;
    clearMiss();
    setShowAll(undefined);
    setJob(undefined);
    // the map turns at once, from the layout it already has; the panel's lists arrive when the lookup is done
    const keyOf = orgKeyResolver(orgMap);
    const norm = keyOf(orgIdOrName);
    const org =
      orgMap.get(orgIdOrName) ??
      orgs.find((o) => !!norm && o.nameNormalized === norm) ??
      orgs.find((o) => !!norm && keyOf(o.name) === norm);
    setChoices(undefined);
    setTarget(undefined);
    setPaths([]);
    setCompany(undefined);
    setCompanyFocus({
      // the wedge's key as the layout makes it (orbitGroupKey), even for a company stored without nameNormalized
      key: `n:${keyOf(org?.name ?? label) || org?.nameNormalized}`,
      label: org?.name ?? label,
    });
    // a company link already put this company in the address (company=Jane%20Street): writing it again would add a
    // second Map entry that reads the same, so Back from the next page landed on a Map that looked untouched
    if (!(params.get('reach') === '1' && params.get('company') === label))
      setParams({ reach: '1', company: label });
    companyAsked.current = { query: orgIdOrName, label };
    companyRouted.current = undefined;
    setWaysShown([]);
    try {
      const found = await reachCompany(userId, orgIdOrName, undefined, { pool: poolRef.current });
      if (viewReq.current === req) setCompany({ ...found, label });
    } catch {
      if (viewReq.current !== req) return;
      // the lookup failed: the panel stops saying it is looking, and a toast says so (the next search takes it down)
      setCompanyFocus(undefined);
      clearMiss();
      missToast.current = toast.push({
        text: `Orbit could not look up ${label} just now. Try again.`,
        ttl: 5000,
      });
    }
  };
  // the student switched who may introduce them: the company's ways in again, through that pool
  const companyAsked = useRef<{ query: string; label: string } | undefined>(undefined);
  /** how many people at the company get a full route: more after "Show more ways in" has looked further */
  const companyRouted = useRef<number | undefined>(undefined);
  const companyLabel = company?.label;
  useEffect(() => {
    const asked = companyAsked.current;
    if (!userId || !asked || companyLabel !== asked.label) return;
    const req = viewReq.current;
    void reachCompany(userId, asked.query, undefined, { pool, routed: companyRouted.current })
      .then((found) => {
        if (viewReq.current === req) setCompany({ ...found, label: asked.label });
      })
      .catch(() => undefined);
  }, [pool]);
  // the company's strongest ways in, in the one order the panel and "Plan my way in" share (engine/waysIn.ts)
  const companyWays = useMemo(
    () =>
      company
        ? strongestWaysIn(withFriendPeople(company.people, friendRoutes ?? [], friends, peopleById))
        : undefined,
    [company, friendRoutes, friends, peopleById],
  );
  /** the people the "Best ways in" cards show: the lists under them need not lead with the same names */
  const [waysShown, setWaysShown] = useState<string[]>([]);
  // "Show more ways in" at the end of the list, at a big company: routes for the next people there
  const lookDeeper = async () => {
    const asked = companyAsked.current;
    if (!userId || !asked) return;
    const req = viewReq.current;
    companyRouted.current = (companyRouted.current ?? COMPANY_ROUTED) + 2 * COMPANY_ROUTED;
    // the loader is drawn before the routes are worked out: one turn of the page, no longer
    await new Promise((r) => setTimeout(r, 0));
    const found = await reachCompany(userId, asked.query, undefined, {
      pool: poolRef.current,
      routed: companyRouted.current,
    }).catch(() => undefined);
    if (found && viewReq.current === req) setCompany({ ...found, label: asked.label });
  };
  // a company link opened directly (or a reload) focuses that company again
  const companyParam = params.get('company');
  useEffect(() => {
    // "?company=Stripe" without "reach=1" is the same question: the address is completed in place (no extra Back
    // step), and the company is answered, found or not, instead of the link being ignored (F-17)
    if (userId && !reachParam && companyParam) {
      const next = new URLSearchParams(params);
      next.set('reach', '1');
      setParams(next, { replace: true });
      return;
    }
    // another company in the address (Back, or a link followed from here) takes the place of the one that is open
    const other = !!companyFocus && companyAsked.current?.label !== companyParam;
    if (userId && reachParam === '1' && companyParam && (!companyFocus || other)) {
      if (other) setQuery(companyParam);
      void openCompany(companyParam, companyParam);
    }
  }, [userId, reachParam, companyParam]);
  /**
   * Someone found on LinkedIn, picked from the search: the map shows the routes to them. Looking is not adding: they
   * are kept as a person so the routes can be drawn, and they join People (at To contact) only when the student
   * presses Add to To contact (or writes to them, or asks for an intro) in the panel.
   */
  const chooseLinkedIn = async (f: FoundView) => {
    if (!user) return;
    await working.run(`linkedin:${f.id}`, `Finding routes to ${f.name}…`, async () => {
      const r = await addLinkedInFound(user, [f.id], new Date(), { lookUp: true });
      if (!r.ok) return void toast.push({ text: r.message, tone: 'neutral' });
      setQuery(f.name);
      setParams({ reach: r.people[0]!.id });
    });
  };
  // whether the person the panel is on has a card on the pipeline already
  const targetChat = useLiveQuery(
    async () =>
      reachParam && reachParam !== '1'
        ? ((await db.chats
            .where('personId')
            .equals(reachParam)
            .filter((c) => c.stage !== 'archived')
            .first()) ?? null)
        : null,
    [reachParam],
  );
  const addTargetToPipeline = async (p: Person) => {
    if (!user) return;
    const r = await addToPipeline(user, p.id, { reason: 'reach:added' });
    if (r)
      toast.push({
        text: r.added
          ? `Added ${p.firstName || p.displayName} to To contact.`
          : `${p.firstName || p.displayName} is already in People.`,
        tone: 'good',
      });
  };
  const choose = (c: ReachCandidate) => {
    setChoices(undefined);
    if (c.kind === 'person') setParams({ reach: c.id });
    else void openCompany(c.id, c.label);
  };
  /** Inside the introductions view the search box looks only at the people in the web. */
  const searchWeb = (q: string) => {
    const norm = q.trim().toLowerCase();
    const comp = orgKeyResolver(orgMap)(q);
    const members = [...web.members].map((id) => byId.get(id)).filter((p): p is Person => !!p);
    const person =
      members.find((p) => p.displayName.toLowerCase() === norm) ??
      members.find((p) =>
        p.displayName
          .toLowerCase()
          .split(/\s+/)
          .some((w) => w.startsWith(norm)),
      );
    if (person) return setWebFocus({ id: person.id, label: person.displayName });
    const atCompany = members.find(
      (p) => comp && orbitGroupKey(p, orgMap) === `n:${comp}` && normalizeCompany(p.currentOrganizationRaw),
    );
    if (atCompany)
      return setWebFocus({
        group: orbitGroupKey(atCompany, orgMap),
        label:
          orgMap.get(atCompany.currentOrganizationId ?? '')?.name ?? atCompany.currentOrganizationRaw ?? q,
      });
    setWebMiss((m) => ({ q: q.trim(), n: (m?.n ?? 0) + 1 }));
  };
  /** A job link (or "Software Engineer Intern at Stripe"): the posting read, the plan built, shown in the panel. */
  const openJob = async (q: string) => {
    if (!user) return;
    const req = ++viewReq.current;
    setTarget(undefined);
    setCompany(undefined);
    setChoices(undefined);
    setPaths([]);
    setJob({ state: 'reading' });
    if (reachParam !== '1') setParams({ reach: '1' });
    const r = await planFromInput(user, q).catch(() => ({
      ok: false as const,
      message: "Orbit couldn't build a plan just now.",
    }));
    if (viewReq.current !== req) return;
    if (!r.ok) return setJob({ state: 'error', message: r.message });
    setJob({ state: 'plan', planId: r.plan.id });
    // the map turns to the company the plan is for
    const norm = orgKeyResolver(orgMap)(r.plan.posting.company);
    setCompanyFocus({ key: `n:${norm}`, label: r.plan.posting.company });
  };
  // "Plan my way in" on a company: the plan opens in the place of its people, and the address gains plan=1, so Back
  // (or the link above the plan) returns to that company as it was.
  const [planFrom, setPlanFrom] = useState<string>();
  const planCompany = async (label: string) => {
    await openJob(label);
    setPlanFrom(label);
    const next = new URLSearchParams(params);
    next.set('reach', '1');
    next.set('plan', '1');
    setParams(next);
  };
  const planParam = params.get('plan');
  const planShown = useRef(false);
  const jobNow = useRef(job);
  jobNow.current = job;
  useEffect(() => {
    if (!planFrom) {
      planShown.current = false;
      return;
    }
    if (planParam) {
      planShown.current = true;
      return;
    }
    // the address has not caught up with the plan yet
    if (!planShown.current) return;
    planShown.current = false;
    setPlanFrom(undefined);
    // gone back from the plan: the company's people again (a new search has already moved the panel on)
    if (jobNow.current?.state !== 'plan') return;
    setJob(undefined);
    void openCompany(companyParam ?? planFrom, companyParam ?? planFrom);
  }, [planParam, planFrom]);
  /** The panel shows no route, company or earlier answer: what the last search showed is gone before a new one lands. */
  const leaveView = () => {
    setTarget(undefined);
    setCompanyFocus(undefined);
    setCompany(undefined);
    setChoices(undefined);
    setPaths([]);
  };
  /** "software engineer at Stripe", "Cornell alumni at Figma": the people in the network who match, listed and lit. */
  const runAsk = async (q: string, ask: MapAsk, req: number) => {
    if (!user) return;
    leaveView();
    if (reachParam !== '1' || params.get('company')) setParams({ reach: '1' });
    say({ kind: 'ask', ask }, q);
    const found = await findMapPeople(user, ask, new Set(byId.keys())).catch(() => ({
      ids: [] as string[],
      unsure: undefined,
      missing: undefined,
    }));
    if (viewReq.current !== req) return;
    say({ kind: 'ask', ask, ids: found.ids, unsure: found.unsure, missing: found.missing }, q);
  };
  /** The people a description could not settle, in a line ("4 people went to Berkeley, but their major is not on file."). */
  const unsureWords =
    answer?.kind === 'ask' && answer.unsure?.length
      ? unsureLine(answer.unsure.length, answer.ask.school, answer.missing)
      : undefined;
  /** "Show them": those people listed and lit, apart from the matches. */
  const showUnsure = () => setAnswer((prev) => (prev?.kind === 'ask' ? { ...prev, showUnsure: true } : prev));
  const runSearch = async (q: string) => {
    if (!userId || !q.trim()) return;
    setPlanFrom(undefined);
    clearMiss();
    if (webMode) return searchWeb(q);
    if (linkIn(q) && isJobLink(q)) return openJob(q);
    setJob(undefined);
    const req = ++viewReq.current;
    // what the map already holds; a search typed before the map finished loading reads the database
    const [allPeople, allOrgs] =
      peopleQ && orgsQ
        ? [peopleQ.list, orgsQ.list]
        : await Promise.all([everyoneNow(userId), allCompanies()]);
    if (viewReq.current !== req) return;
    const known = allPeople.filter(named);
    const cands = rankReachTargets(q, known, allOrgs);
    // a name or a company that starts with the words wins; a sentence ("engineer at Stripe") is a search for people
    const ask = cands.some((c) => c.score >= 80) ? undefined : parseMapQuery(q, companyNames, { schools });
    if (ask) return runAsk(q, ask, req);
    if (cands.length && isUnambiguous(cands)) {
      // the box says who was chosen, never the first letters typed
      setQuery(cands[0]!.label);
      return choose(cands[0]!);
    }
    if (cands.length) {
      // several plausible matches ("Priya" is five people, "go" Google or Goldman Sachs): the student picks, never
      // the first of them
      setTarget(undefined);
      setCompanyFocus(undefined);
      setCompany(undefined);
      setPaths([]);
      setChoices(cands);
      if (reachParam !== '1') setParams({ reach: '1' });
      return;
    }
    const keyOf = orgKeyResolver(orgMap);
    const norm = keyOf(q);
    const tc = norm ? tcs.find((t) => keyOf(t.nameRaw) === norm) : undefined;
    if (tc) return openCompany(tc.organizationId ?? tc.nameRaw, tc.nameRaw);
    // the route or company the last search showed goes, so the map and the panel never answer an older question
    leaveView();
    if (reachParam && reachParam !== '1') setParams({ reach: '1' });
    else if (params.get('company') || !reachParam) setParams({ reach: '1' });
    // one answer, in the panel: a spelling it is close to, or a company or name the student has no one at
    const guesses = didYouMean(q, known, allOrgs);
    say({ kind: 'miss', view: { kind: missKind(q), q: q.trim(), guesses } }, q);
  };
  /** "Did you mean Zara Fischer?": picked, the box says so and the search goes on with the right name. */
  const pickGuess = (g: Guess) => {
    setQuery(g.label);
    clearMiss();
    choose({ kind: g.kind, id: g.id, label: g.label, score: 100 });
  };
  /** Take a company off the targets, with an Undo that puts it back as it was. */
  // words carried over from another page's search box (Discover's "Find an intro on the Map"): searched at once,
  // so the student does not type them again
  const carried = params.get('q');
  useEffect(() => {
    // the profile too: a description ("math majors at berkeley") is searched with it, and was dropped without it
    if (!userId || !user || !carried) return;
    setQuery(carried);
    void runSearch(carried);
    setParams(
      (p) => {
        p.delete('q');
        return p;
      },
      { replace: true },
    );
  }, [userId, user, carried]);
  const dropTarget = async (t: TargetCompany) => {
    const gone = await removeTargetCompany(t.id);
    if (!gone) return;
    toast.push({
      text: `${t.nameRaw} is off your targets.`,
      action: { label: 'Undo', onClick: () => void restoreTargetCompany(gone) },
    });
  };
  const openCluster = (node: OrbitNode) => {
    const g = node.groupKey;
    const group = node.cluster;
    if (!group) return;
    // the wedge's rows (one company can have several): the one holding the company's key names it
    const keyOf = orgKeyResolver(orgMap);
    const rows = [...orgMap.values()].filter((o) => `n:${keyOf(o.name) || o.nameNormalized}` === g);
    const org = rows.find((o) => `n:${o.nameNormalized}` === g) ?? rows[0];
    // the "+N" dot bursts open on the map, and the panel lists everyone there
    if (org) void openCompany(org.id, org.name);
    else if (group.label !== 'Other companies' && g !== 'independent')
      void openCompany(group.label, group.label);
    else nav('/people?view=list');
  };
  const exitReach = () => {
    viewReq.current++;
    clearMiss();
    setParams({});
    setQuery('');
    setJob(undefined);
    setCompanyFocus(undefined);
    setCompany(undefined);
    setChoices(undefined);
  };
  /** Esc clears what the map is focused on, with the reverse animation: a search, a route, a filter. */
  const onEscape = useRef<() => void>(() => {});
  onEscape.current = () => {
    if (webFocus) setWebFocus(undefined);
    // a company the map has already turned to counts even before the address bar has caught up with it
    else if (reachMode || companyFocus) exitReach();
    else if (filter !== 'all') setFilter('all');
    else return;
    setQuery('');
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"]')) return;
      onEscape.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!webMode) {
      setWebFocus(undefined);
      setStoryHover(undefined);
    }
  }, [webMode]);
  const askIntro = async (path: ReachPath) => {
    if (!target) return;
    await askIntroVia(path.hops[0]!.toId, target.id, path.score, path.hops);
  };
  // the same intro request for a warm intro path from Village, which names who introduces and to whom
  const { ask: askIntroVia, isAsking } = useAskIntro(user, working);
  // where each intro request stands, so the button that made it says so, and "Write to" opens the draft here
  const asks = useIntroAsks(user?.id);
  const { write: writeHere } = useWriteHere(user, working);
  const current = paths?.[pathIdx];
  // Village's warm intros to the target: shown on the route through the same person, or as a route of their own
  const targetIntros = useWarmIntros(user ?? undefined, target ?? undefined, undefined, pool);
  const villageFor = (personId: string) =>
    targetIntros?.find((w) => w.introducer.personId === personId && w.targetPersonId === target?.id);
  // the stored warm-connector pool, for the Map's own lists (the routes read it through the reach graph)
  const poolIds = useMemo(
    () =>
      new Set([
        ...people.filter((p) => storedConnector(p)).map((p) => p.id),
        ...friends.flatMap((f) => (f.personId ? [f.personId] : [])),
      ]),
    [people, friends],
  );
  // an introducer Orbit does not have yet is shown too, by name and LinkedIn; only someone Orbit has can be asked here.
  // With close ties only (the default), warmIntrosFor has kept to them.
  const extraIntros = (targetIntros ?? []).filter(
    (w) =>
      w.introducer.personId !== target?.id &&
      !(
        w.introducer.personId &&
        (paths ?? []).some((p) => p.hops.length > 1 && p.hops[0]!.toId === w.introducer.personId)
      ),
  );
  const companyKey = companyFocus?.key;
  // the legend line and the chip on the map count the same people: those in the company's wedge
  const [companyCount, warmCount] = useMemo(() => {
    if (!companyKey) return [0, 0];
    let n = 0;
    let warm = 0;
    for (const p of visible)
      if (orbitGroupKey(p, orgMap) === companyKey) {
        n++;
        if (isWarmTie(p.strength)) warm++;
      }
    return [n, warm];
  }, [companyKey, visible, orgMap]);
  const status = paths === undefined ? 'searching' : paths.length ? 'found' : 'none';
  // something is answered: a route, a company, several matches, a plan, a role search. The first letter typed is not
  // an answer, so the heading and the lenses stay where they are until there is one (no jump at the first letter)
  const resultOpen = reachMode && !!(target || companyFocus || choices || job || answer);
  // a faint tie the student has to the target, offered after the warmer routes: the panel says why it comes last
  const coldDirect = paths?.find((p, i) => i > 0 && isColdDirect(p));
  const routeIds = current
    ? ['user', ...current.hops.map((h) => h.toId).filter((id) => !isStandIn(id))].join('>')
    : '';
  const focus: FocusSpec | undefined = useMemo(() => {
    if (target)
      return { kind: 'reach', targetId: target.id, status, ids: routeIds ? routeIds.split('>') : [] };
    if (companyKey) return { kind: 'company', groupKey: companyKey, count: companyCount, warm: warmCount };
    return undefined;
  }, [target, status, routeIds, companyKey, companyCount, warmCount]);
  const webLit = webMode
    ? (storyHover ?? (hover && web.members.has(hover) ? hover : undefined) ?? webFocus?.id)
    : undefined;
  const webSpec: WebSpec | undefined = useMemo(
    () =>
      webMode
        ? {
            web,
            focusId: webLit,
            focusGroup: webLit ? undefined : webFocus?.group,
            // a search match turns the orbit to it; hovering never moves the dot under the pointer
            turnTo: webFocus ? { id: webFocus.id, group: webFocus.group } : undefined,
          }
        : undefined,
    [webMode, web, webLit, webFocus],
  );
  // nobody on the map yet (and the network has been read): it says how it fills and offers the two ways to fill it
  const emptyMap = !loading && visible.length === 0;
  // which route is lit, in words ("Route 2 of 4 to Jay, through Lilly")
  const routeSentence =
    target && paths && current && current.hops.length > 1 && !isColdDirect(current)
      ? `Route ${pathIdx + 1} of ${paths.length} to ${target.displayName}, through ${
          (byId.get(current.hops[0]!.toId) ?? standIns.get(current.hops[0]!.toId))?.firstName ?? 'someone'
        }.`
      : '';
  // one line under the filters that says what the map shows, in words, whenever it changes
  const legend = (() => {
    if (webMiss && webMiss.q === typedQuery)
      return `No one matches “${webMiss.q}” in your introductions yet.`;
    if (newsLine && !reachMode) return newsLine;
    if (reachMode) {
      if (answer?.kind === 'ask' && !target)
        return answer.ids
          ? answer.showUnsure && answer.unsure?.length
            ? `Showing ${plural(answer.ids.length + answer.unsure.length, 'person', 'people')} who may match.`
            : `Showing ${plural(answer.ids.length, 'person', 'people')} who match.`
          : 'Looking through your network.';
      if (job?.state === 'reading') return 'Reading the posting.';
      if (job?.state === 'plan' && jobPlan)
        return `Your plan for ${jobPlan.posting.company}, lit on the map.`;
      if (companyFocus)
        return `Showing ${plural(companyCount, 'person', 'people')} at ${companyFocus.label}${
          warmCount ? `, ${warmCount} warm` : ''
        }.`;
      if (target) {
        if (paths === undefined) return `Finding routes to ${target.displayName}.`;
        if (!current) return `No route to ${target.displayName} through your network yet.`;
        if (isColdDirect(current))
          return `You know ${target.displayName} only slightly, so a note straight to them would be a cold one.`;
        if (current.hops.length === 1) return `You know ${target.displayName} directly.`;
        return routeSentence;
      }
      return '';
    }
    switch (filter) {
      case 'targets':
        return `Showing ${plural(highlightIds?.size ?? 0, 'person', 'people')} at ${plural(
          targetGroups?.length ?? 0,
          'target company',
          'target companies',
        )}.`;
      case 'alumni': {
        if (!user?.school) return 'Add your school in Settings to see who is from it.';
        if (!schoolsReady) return `Finding people from ${user.school}.`;
        const n = highlightIds?.size ?? 0;
        const alums = [...schoolOf.values()].filter((l) => l === 'alum').length;
        if (n && alums === n) return `Showing ${plural(n, 'alum', 'alumni')} of ${user.school}.`;
        return `Showing ${plural(n, 'person', 'people')} from ${user.school}${
          alums ? `, ${plural(alums, 'alum', 'alumni')} among them` : ''
        }.`;
      }
      case 'chats':
        return `Showing ${plural(highlightIds?.size ?? 0, 'person', 'people')} in your pipeline.`;
      case 'recent':
        return `Showing ${plural(highlightIds?.size ?? 0, 'person', 'people')} you were in touch with in the last 90 days.`;
      case 'intros':
        if (!web.links.length)
          return 'No introductions yet. Orbit finds them in your email, when someone introduces you to someone, and when you mark who introduced you on a person’s page.';
        if (webFocus && !webLit && webFocus.group) return `Showing introductions at ${webFocus.label}.`;
        if (webFocus?.id && webLit === webFocus.id)
          return `Showing the introductions through ${webFocus.label}.`;
        return `${plural(web.links.length, 'introduction')} in ${plural(web.roots.length, 'chain')}. Each ring out from You is one more introduction. ${
          touch ? 'Tap' : 'Hover over'
        } a person to light up their chain.`;
      default:
        return emptyMap ? EMPTY_MAP_LINE : '';
    }
  })();
  // beside the panel the route cards already show which route is lit, so that sentence is read out and not drawn
  // (on a phone it stays: there it is the title of the bar that keeps the map in view)
  const legendSpoken = !!routeSentence && legend === routeSentence;
  // a chain lit from the map, in words, unless the list already says exactly that
  const chainSentence = webLit ? describeIntroChain(web, webLit, nameOf) : '';
  const litSentence = stories.some((s) => s.text === chainSentence) ? '' : chainSentence;
  // the search box, one element wherever it sits: pinned at the top of the panel beside the map, above the map on
  // a narrow screen (the panel is then under the map, where a phone would never see it)
  const searchBox = user && (
    // the one search on the map, where the student acts: people and companies in their network as they type, people
    // on LinkedIn once they pause; in the introductions view, the people in the web
    <ReachSearch
      className={wide === false ? 'border-b border-line px-4 pb-2 pt-3' : undefined}
      shake={
        webMiss && webMiss.q === typedQuery
          ? webMiss.n
          : answer &&
              answer.q === typedQuery &&
              (answer.kind === 'miss' || (answer.kind === 'ask' && answer.ids?.length === 0))
            ? answer.n
            : 0
      }
      user={user}
      query={query}
      onQuery={(q) => {
        setQuery(q);
        clearMiss();
        if (webMode) {
          if (!q) setWebFocus(undefined);
          return;
        }
        // a search goes on in Reach, where its results have room
        if (q.trim() && !reachMode) setParams({ reach: '1' });
      }}
      network={suggestions}
      byId={peopleById}
      onPick={pickSuggestion}
      onPickLinkedIn={(f) => void chooseLinkedIn(f)}
      adding={!!working.busy?.startsWith('linkedin:')}
      onSubmit={(q) => void runSearch(q)}
      ask={askRow}
      compact={!!(target || companyFocus || choices || answer)}
      // what the box takes, in few words (a longer one is cut off by the side column's box)
      placeholder={webMode ? 'Search your introductions' : 'Name, company or role'}
      hint={reachMode ? undefined : null}
      linkedIn={!webMode}
      autoFocus={reachMode}
      examples={
        // on a phone the search sits above the map: examples there would push the map off the first screen
        webMode || !examplePicks.length || wide === false
          ? undefined
          : (focusBox) => (
              <MapExamples
                queries={examplePicks}
                onTry={(q) => {
                  setQuery(q);
                  clearMiss();
                  if (!reachMode) setParams({ reach: '1' });
                  void runSearch(q);
                }}
                onName={focusBox}
              />
            )
      }
    />
  );
  // on a narrow screen with something open, the map stays at the top while the routes scroll under it, with a way
  // out and the route it shows in words: choosing another route never leaves the student looking at the wrong map
  const stuck = wide === false && !!(target || companyFocus || choices || job || answer?.kind === 'ask');
  // a search that found no one: the map is shorter, so the answer is on the first screen and not below the fold
  const shortStage = wide === false && !stuck && !!answer;
  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0" data-testid="map-page">
      {/* an intro request or a message started here opens over the map, and closes when it is sent */}
      <StepDrawers />
      <div className="px-4 md:px-8 xl:px-10 pt-5 pb-3 flex flex-wrap items-center gap-2 border-b border-line bg-canvas">
        <div className="min-w-0">
          <h1 className="text-[24px] font-normal tracking-[-0.02em]">
            {resultOpen ? 'Reach' : webMode ? 'Introductions' : 'Your orbit'}
          </h1>
          {!resultOpen && !webMode && (
            <p className="min-h-[18px] text-[12px] text-ink-3" data-testid="map-people-count">
              {loading ? (
                // no "0 people" while the network is still being read
                <span
                  className="mt-1 inline-block h-3 w-16 animate-pulse rounded bg-canvas-2 align-middle"
                  aria-hidden
                />
              ) : (
                `${visible.length} people`
              )}
            </p>
          )}
        </div>
        <div className="ml-auto flex items-center gap-1">
          {resultOpen && !stuck && (
            <Button variant="ghost" size="sm" className={TAP} onClick={exitReach}>
              <X size={14} /> Exit reach
            </Button>
          )}
        </div>
        {!resultOpen && (
          <div
            // on a narrow screen the lenses are one row to swipe, not three rows pushing the search and the map down
            className="w-full flex flex-wrap gap-1.5 mt-1 @max-[44rem]:-mx-4 @max-[44rem]:w-[calc(100%+2rem)] @max-[44rem]:flex-nowrap @max-[44rem]:overflow-x-auto @max-[44rem]:px-4 @max-[44rem]:[scrollbar-width:none]"
            role="group"
            aria-label="Show"
            // a row that runs past the edge fades there, so a cut chip reads as "swipe" (audit F-16)
            {...lensFade.props}
          >
            {FILTERS.map(([k, l]) => (
              <button
                key={k}
                onClick={() => {
                  setFilter(k);
                  setWebFocus(undefined);
                }}
                aria-pressed={filter === k}
                className={cx(
                  'h-7 px-2.5 rounded-full border text-[12px] shrink-0 whitespace-nowrap transition-colors pointer-coarse:h-11 pointer-coarse:px-3.5 pointer-coarse:text-[13px]',
                  filter === k ? 'bg-ink text-white border-ink' : 'border-line text-ink-2 hover:bg-canvas-2',
                )}
                data-testid={`map-filter-${k}`}
              >
                {l}
                {k !== 'all' && k !== 'intros' && (
                  <span
                    className={cx('ml-1.5 tabular', filter === k ? 'text-white/70' : 'text-ink-3')}
                    data-testid={`map-count-${k}`}
                  >
                    {loading || (k === 'alumni' && !schoolsReady && !!user?.school && !emptyMap) ? (
                      // the count is on its way: the chip keeps its width, so nothing moves when it lands
                      <span
                        className={cx(
                          'inline-block h-2.5 w-3.5 animate-pulse rounded align-middle',
                          filter === k ? 'bg-white/30' : 'bg-canvas-2',
                        )}
                        aria-hidden
                      />
                    ) : (
                      lensCounts[k]
                    )}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        <div className="w-full">
          {!stuck && (
            <p
              className={legendSpoken ? 'sr-only' : 'min-h-[18px] text-[12px] text-ink-3'}
              aria-live="polite"
              data-testid="map-legend-line"
            >
              {legend}
            </p>
          )}
          {legendHelp.open && <MapLegend onClose={legendHelp.close} />}
          {/* on a phone the side panel is below the map, off the first screen: the two ways in are under the line */}
          {emptyMap && filter === 'all' && !reachMode && !webMode && wide === false && (
            <div className="mt-2 flex flex-wrap gap-2" data-testid="map-empty">
              <AddPersonButton variant="primary" />
              <LinkedInImportButton variant="secondary" label="Import from LinkedIn" />
            </div>
          )}
        </div>
      </div>
      {/* a narrow screen's search: above the map, where it is the first thing in reach */}
      <div ref={setSearchSlot} className="@[44rem]:hidden" />
      <div
        ref={splitRef}
        // the panel's width is the student's: they drag its edge, and it stays that way next time
        // from 1024 px up the row is as tall as the page leaves it and no taller: the panel scrolls inside it, so what it lists
        // never makes the map grow or shrink (that moved every dot)
        className="@[44rem]:flex-1 @[44rem]:min-h-0 grid grid-cols-1 @[44rem]:grid-cols-[minmax(0,1fr)_auto_var(--panel-w)] @[44rem]:lg:grid-rows-[minmax(0,1fr)]"
        style={{ '--panel-w': `${panel.width}px` } as CSSProperties}
      >
        <div
          className={cx(
            'relative min-w-0 flex flex-col overflow-hidden @[44rem]:min-h-[420px] bg-[radial-gradient(circle_at_center,_#fff_0%,_#fbfaf9_70%)]',
            // beside the panel the map is as tall as the page leaves it (the whole window from 1024 px up): the fixed
            // heights below are for the stacked layout and a window under 1024 px, so they stop there
            '@[44rem]:max-lg:h-[min(72vh,640px)] @[44rem]:lg:h-auto',
            // a phone's orbit is as wide as the screen, so the canvas is only as tall as that orbit needs (with
            // room for the top and bottom labels): no empty band above it pushing its bottom under the tab bar. With
            // a route open it is shorter and stays at the top while the routes scroll under it
            stuck
              ? 'sticky top-0 z-20 h-[min(36vh,320px)] min-h-[260px] border-b border-line'
              : shortStage
                ? 'h-[min(30vh,260px)] min-h-[220px]'
                : 'h-[min(72vh,560px,calc(100vw_+_60px))] min-h-[340px]',
          )}
          data-testid="orbit-stage"
        >
          {stuck && (
            <div className="flex min-h-11 shrink-0 items-center gap-1 border-b border-line bg-canvas pr-3">
              <button
                type="button"
                onClick={exitReach}
                aria-label="Exit reach"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-canvas-2 hover:text-ink"
                data-testid="reach-exit"
              >
                <ArrowLeft size={18} aria-hidden />
              </button>
              <p
                className="min-w-0 flex-1 text-[12.5px] leading-snug text-ink-2 line-clamp-2"
                aria-live="polite"
                data-testid="map-legend-line"
              >
                {legend}
              </p>
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            <OrbitMap
              people={visible}
              orgs={orgMap}
              stages={stages}
              pending={pendingIds}
              loading={loading}
              highlightIds={choiceIds ?? askIds ?? highlightIds}
              highlightGroups={highlightGroups}
              focus={focus}
              web={webSpec}
              connections={connections}
              introducerOf={introducerOf}
              onSelect={(id) => {
                // while the walkthrough shows the map, a face says who it is and opens nothing
                if (document.documentElement.hasAttribute('data-walk-step')) return;
                if (reachMode) setParams({ reach: id });
                else nav(`/people/${id}`);
              }}
              onSelectCluster={(node) => {
                if (!document.documentElement.hasAttribute('data-walk-step')) openCluster(node);
              }}
              personCard
              question={webFocus}
              onHover={(id, place) => {
                showCard.current?.(id, place);
                setHover(webMode ? id : undefined);
              }}
            />
            <HoverCard
              show={showCard}
              byId={byId}
              stages={stages}
              route={reachMode ? current : undefined}
              touch={touch}
            />
          </div>
        </div>
        <ResizeHandle
          width={panel.width}
          onResize={panel.set}
          onReset={panel.reset}
          side="right"
          label="Resize the side panel"
          className="hidden @[44rem]:flex"
        />
        <aside
          className="min-w-0 border-t @[44rem]:border-t-0 @[44rem]:border-l border-line bg-canvas @[44rem]:min-h-[168px] @[44rem]:overflow-y-auto scroll-thin p-4 space-y-3 @max-[44rem]:has-[[data-testid=map-panel-body]:empty]:hidden"
          data-testid="map-panel"
        >
          {/* beside the map the search is the first thing in the panel; on a narrow screen it is above the map */}
          {wide && searchBox}
          {wide === false && searchSlot && searchBox && createPortal(searchBox, searchSlot)}
          {/* who may introduce the student: close ties (the default) or anyone they are connected with */}
          {/* a company keeps the same choice small, beside "Best ways in" */}
          {reachMode && target && <WarmPoolToggle pool={pool} onChange={setPool} />}
          {/* keyed on what the panel shows, so its cards cascade in again when the target changes; the search above
              stays the same element, so what the student types while a result lands is never lost */}
          <div
            key={`${reachParam === '1' ? '' : (reachParam ?? '')}|${target?.id ?? ''}|${company?.label ?? ''}|${webFocus?.label ?? ''}|${webMode}`}
            className="stagger space-y-3"
            data-testid="map-panel-body"
          >
            {!reachMode && !webMode && (
              <>
                {emptyMap && filter === 'all' && wide !== false && (
                  // the line under the filters says how the map fills; these are the two ways to fill it
                  <div className="flex flex-wrap gap-2" data-testid="map-empty">
                    <AddPersonButton variant="primary" />
                    <LinkedInImportButton variant="secondary" label="Import from LinkedIn" />
                  </div>
                )}
                {targetRows && user && (
                  <Card padded>
                    <div className="font-medium text-[13px] mb-2">Target companies</div>
                    <ul className="space-y-0.5 stagger">
                      {targetRows.map((g) => (
                        <li key={g.key} className="group relative">
                          <button
                            className={cx(
                              'w-full flex items-center gap-2 text-left text-[13px] rounded-md pl-2 pr-9 py-1.5 hover:bg-canvas-2',
                              TAP,
                            )}
                            onClick={() => void openCompany(g.orgId ?? g.label, g.label)}
                            data-testid="map-company-row"
                          >
                            <CompanyLogo name={g.label} orgId={g.orgId} size={16} decorative />
                            <span className="font-medium truncate">{g.label}</span>
                            <span className="ml-auto text-ink-3 tabular shrink-0">
                              {g.people.length ? plural(g.people.length, 'person', 'people') : 'No one yet'}
                            </span>
                          </button>
                          {g.tc && (
                            <button
                              type="button"
                              className={cx(
                                'absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 inline-flex items-center justify-center rounded text-ink-3 hover:text-ink hover:bg-black/[0.06] transition-opacity',
                                touch ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                              )}
                              onClick={() => void dropTarget(g.tc!)}
                              aria-label={`Take ${g.label} off your targets`}
                              title={`Take ${g.label} off your targets`}
                              data-testid="map-target-remove"
                            >
                              <X size={13} aria-hidden />
                            </button>
                          )}
                          {/* a target Orbit cannot put a logo to yet: the student says which company it is */}
                          {g.tc && <UnsettledCompany user={user} name={g.label} orgId={g.orgId} />}
                        </li>
                      ))}
                    </ul>
                    <div className="mt-2">
                      <AddTargetCompany
                        userId={user.id}
                        taken={tcs.map((t) => t.nameRaw)}
                        testId="map-add-target"
                      />
                    </div>
                  </Card>
                )}
                {(filter === 'alumni' || filter === 'chats' || filter === 'recent') && user && (
                  <LensList
                    title={
                      filter === 'alumni'
                        ? `From ${user.school ?? 'your school'}`
                        : filter === 'chats'
                          ? 'In your pipeline'
                          : 'In touch in the last 90 days'
                    }
                    people={lensPeople}
                    note={
                      filter === 'alumni'
                        ? (p) => (schoolOf.get(p.id) === 'alum' ? 'Alum' : undefined)
                        : filter === 'chats'
                          ? (p) => {
                              const st = stages.get(p.id);
                              return st ? STAGE_LABELS[st] : undefined;
                            }
                          : (p) => (p.lastInteractionAt ? shortDay(p.lastInteractionAt) : undefined)
                    }
                    emptyTitle={
                      filter === 'alumni'
                        ? user.school
                          ? `No one from ${user.school} yet`
                          : 'Your school is not set'
                        : filter === 'chats'
                          ? 'No one in your pipeline yet'
                          : 'No recent messages'
                    }
                    empty={
                      filter === 'alumni'
                        ? user.school
                          ? 'Orbit finds them from LinkedIn headlines, schools and alumni email addresses.'
                          : 'Add your school in Settings, and Orbit lights everyone from it.'
                        : filter === 'chats'
                          ? 'Save someone to contact from People or Discover.'
                          : 'No messages with anyone in the last 90 days. Connect Gmail or LinkedIn to bring them in.'
                    }
                    onPick={(p) => setParams({ reach: p.id })}
                  />
                )}
              </>
            )}
            {webMode && (
              <>
                <Card padded>
                  <div className="font-medium text-[13px] mb-2">Your introductions</div>
                  {stories.length === 0 && <p className="text-[12px] text-ink-3">No introductions yet.</p>}
                  <ul className="space-y-1">
                    {stories.map((s) => (
                      <li key={s.text}>
                        <button
                          className={cx(
                            'w-full flex items-start gap-2 text-left text-[13px] rounded-md px-2 py-1.5 hover:bg-canvas-2',
                            TAP,
                            // the chain lit from the map, when this entry already says it in words
                            !storyHover && chainSentence === s.text && 'bg-accent-soft/40',
                          )}
                          data-lit={!storyHover && chainSentence === s.text ? 'true' : undefined}
                          onMouseEnter={() => setStoryHover(s.focusId)}
                          onMouseLeave={() => setStoryHover(undefined)}
                          onFocus={() => setStoryHover(s.focusId)}
                          onBlur={() => setStoryHover(undefined)}
                          onClick={() => nav(`/people/${s.focusId}`)}
                          data-testid="map-intro-story"
                        >
                          <span
                            className="mt-1.5 w-2 h-2 rounded-full shrink-0"
                            style={{ background: LINEAGE[web.roots.indexOf(s.rootId) % LINEAGE.length] }}
                          />
                          <span>{s.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Card>
                {/* a chain lit from the map, said in words (a chain hovered in the list already says it); below the list,
                  so nothing under the pointer moves when it appears */}
                {litSentence && !storyHover && (
                  <Card padded className="border-accent/40 bg-accent-soft/30">
                    <p className="text-[13px]" data-testid="map-chain-sentence">
                      {litSentence}
                    </p>
                  </Card>
                )}
              </>
            )}
            {/* a search that found no one, or a role or alumni search: one answer, here */}
            {user && answer?.kind === 'miss' && !target && (
              <NoMatch
                view={answer.view}
                user={user}
                tcs={tcs}
                roles={rolesOn}
                onGuess={pickGuess}
                onDropTarget={(t) => void dropTarget(t)}
              />
            )}
            {user && answer?.kind === 'ask' && !target && (
              <>
                {answer.ids === undefined && (
                  <p className="text-[13px] text-ink-3" data-testid="map-ask-loading" aria-busy="true">
                    Looking through your network…
                  </p>
                )}
                {answer.ids?.length === 0 && !answer.showUnsure && (
                  <NoMatch
                    view={{
                      kind: 'ask',
                      q: answer.q,
                      reading: answer.ask.reading,
                      empty: answer.ask.empty,
                      unsure: unsureWords,
                    }}
                    user={user}
                    tcs={tcs}
                    roles={rolesOn}
                    onGuess={pickGuess}
                    onDropTarget={(t) => void dropTarget(t)}
                    onShowUnsure={showUnsure}
                  />
                )}
                {!!answer.ids?.length && (
                  <div data-testid="map-ask-found">
                    <LensList
                      title="Matches"
                      lead={`Read as ${answer.ask.reading}.`}
                      people={answer.ids.map((id) => byId.get(id)).filter((p): p is Person => !!p)}
                      note={(p) =>
                        TIE_BAND_LABELS[p.tieBand ?? tieBand(p.tieScore ?? Math.round(p.strength * 100))]
                      }
                      empty=""
                      onPick={(p) => setParams({ reach: p.id })}
                    />
                  </div>
                )}
                {/* people who fit the school but whose major or year is not on file: a line, then a list on request */}
                {!!answer.ids?.length && unsureWords && !answer.showUnsure && (
                  <p className="text-[13px] text-ink-2" data-testid="map-ask-unsure">
                    {unsureWords}{' '}
                    <button
                      type="button"
                      onClick={showUnsure}
                      className={cx(
                        '-mx-1 inline-flex min-h-7 items-center rounded px-1 font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink',
                        TAP,
                      )}
                      data-testid="map-ask-show-unsure"
                    >
                      Show them
                    </button>
                  </p>
                )}
                {answer.showUnsure && !!answer.unsure?.length && (
                  <div data-testid="map-ask-unsure-list">
                    <LensList
                      title={`${answer.missing ? cap(answer.missing) : 'Details'} not on file`}
                      lead={unsureWords ?? ''}
                      people={answer.unsure.map((id) => byId.get(id)).filter((p): p is Person => !!p)}
                      note={(p) =>
                        TIE_BAND_LABELS[p.tieBand ?? tieBand(p.tieScore ?? Math.round(p.strength * 100))]
                      }
                      empty=""
                      onPick={(p) => setParams({ reach: p.id })}
                    />
                  </div>
                )}
              </>
            )}
            {choices && (
              <div>
                <div className="text-[13px] text-ink-2 mb-2">Several matches. Which one did you mean?</div>
                <ul className="space-y-1.5">
                  {choices.map((c) => (
                    <li key={`${c.kind}:${c.id}`}>
                      <button
                        className="w-full text-left border border-line rounded-[10px] px-3 py-2 hover:bg-canvas-2"
                        onClick={() => choose(c)}
                        data-testid="reach-choice"
                      >
                        <span className="font-medium text-[13px]">{c.label}</span>
                        <span className="ml-2 text-[11px] text-ink-3">
                          {c.kind === 'company' ? 'Company' : 'Person'}
                        </span>
                        {c.sub && <div className="text-[12px] text-ink-3 truncate">{c.sub}</div>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {target && (
              <>
                <div className="flex items-center gap-3">
                  <Avatar name={target.displayName} src={target.photoUrl} id={target.id} size={40} />
                  <div className="min-w-0">
                    <Link
                      to={`/people/${target.id}`}
                      className={cx('font-medium hover:underline inline-flex items-center', TAP)}
                    >
                      {target.displayName}
                    </Link>
                    <LogoText person={target} className="text-[12px] text-ink-3">
                      {target.currentTitle ?? target.currentOrganizationRaw}
                    </LogoText>
                  </div>
                  {/* looking someone up adds no one: this is the one clear way to add them (People, at To contact) */}
                  {targetChat === null ? (
                    <Button
                      size="sm"
                      className={cx('ml-auto shrink-0', TAP)}
                      onClick={() => void addTargetToPipeline(target)}
                      data-testid="reach-add-pipeline"
                    >
                      Add to To contact
                    </Button>
                  ) : targetChat ? (
                    <span className="ml-auto shrink-0 text-[12px] text-ink-3" data-testid="reach-in-pipeline">
                      In your pipeline
                    </span>
                  ) : null}
                </div>
                {paths === undefined && (
                  <p className="text-[13px] text-ink-3" data-testid="reach-loading" aria-busy="true">
                    Finding routes through your network…
                  </p>
                )}
                {pendingPaths && (
                  <button
                    type="button"
                    className="inline-flex"
                    onClick={() => {
                      setPaths(pendingPaths);
                      setPendingPaths(undefined);
                      setPathIdx(0);
                    }}
                    data-testid="reach-order-changed"
                  >
                    <Chip className="h-6" tone="warn">
                      Order changed · refresh
                    </Chip>
                  </button>
                )}
                {paths?.map((p, i) => {
                  const viaFriend = friendRouteOn(p);
                  const first = byId.get(p.hops[0]!.toId) ?? standIns.get(p.hops[0]!.toId);
                  // the same introducer in Village's warm intros: said on the route, never listed twice
                  const village = p.hops.length > 1 ? villageFor(p.hops[0]!.toId) : undefined;
                  const selected = i === pathIdx;
                  // the person searched for need not be someone the student knows yet: their name is known from the
                  // search, so a hop to them never waits on a placeholder
                  const named = (id: string) =>
                    byId.get(id) ??
                    peopleById.get(id) ??
                    standIns.get(id) ??
                    (id === target.id ? target : undefined);
                  return (
                    <RouteCard
                      key={i}
                      path={p}
                      index={i}
                      selected={selected}
                      onSelect={() => setPathIdx(i)}
                      target={target}
                      named={named}
                      village={village ? { way: introWay(village, false) } : undefined}
                      reasons={reasons}
                      // plan 21: whether Orbit is still reading LinkedIn for a pair past the student's own tie
                      reading={(from, to) =>
                        [from?.linkedinMemberId, to?.linkedinMemberId].some((m) => {
                          const st = checkState(m);
                          return st === 'queued' || st === 'reading';
                        })
                      }
                      action={
                        p.hops.length > 1 ? (
                          <Button
                            size="sm"
                            variant={selected ? 'primary' : 'secondary'}
                            className={TAP}
                            onClick={() => (viaFriend ? friendAsk.ask(viaFriend) : void askIntro(p))}
                            loading={isAsking(p.hops[0]!.toId, target.id)}
                            data-testid="reach-path-action"
                          >
                            {askLabel(
                              viaFriend
                                ? friendAsk.asked(viaFriend)
                                  ? 'asked'
                                  : undefined
                                : asks.get(`${p.hops[0]!.toId}:${target.id}`),
                              first?.firstName ?? 'them',
                            )}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant={selected ? 'primary' : 'secondary'}
                            className={TAP}
                            onClick={() => void writeHere(target.id)}
                            loading={working.isBusy(writeKey(target.id))}
                            data-testid="reach-path-action"
                          >
                            Write to {target.firstName} directly
                          </Button>
                        )
                      }
                    />
                  );
                })}
                {/* warm intros from Village through someone no route above goes through: one more route each */}
                {extraIntros.length > 0 && (
                  <div className="space-y-2" data-testid="map-warm-intros">
                    {extraIntros.map((w, j) => {
                      // laid out like the routes above: numbered after them, one step per person, the source tagged
                      const steps = w.hops.slice(1);
                      return (
                        <div
                          key={`${w.introducer.name}:${w.hops.join('>')}`}
                          className="border border-line rounded-[12px] p-3 hover:bg-canvas-2 transition-colors"
                          data-testid="map-warm-intro"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-medium">
                              Route {(paths?.length ?? 0) + j + 1} · {steps.length} hop
                              {steps.length > 1 ? 's' : ''}
                            </span>
                            {/* quiet words like the routes' meter, never coloured badges */}
                            <span className="text-[11.5px] text-ink-3" data-testid="map-warm-intro-source">
                              {/* said in words, not in a hover title: a service that knows connections your own
                                  email and LinkedIn do not show */}
                              Warm-intro service · {introWay(w, !target).toLowerCase()}
                            </span>
                          </div>
                          <ol className="mt-2 space-y-1.5 text-[13px]">
                            {steps.map((name, k) => (
                              <li key={`${name}-${k}`} className="flex items-start gap-2">
                                <span className="text-ink-3 tabular w-4">{k + 1}.</span>
                                <span>
                                  <span
                                    className="font-medium"
                                    title={k === steps.length - 1 ? w.note : undefined}
                                  >
                                    {name}
                                  </span>
                                  {reasons && k === steps.length - 1 && w.note ? (
                                    <>
                                      <br />
                                      <span className="text-ink-3">{w.note}</span>
                                    </>
                                  ) : null}
                                </span>
                              </li>
                            ))}
                          </ol>
                          {w.introducer.personId && w.targetPersonId ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              className={cx('mt-2', TAP)}
                              onClick={() =>
                                askIntroVia(
                                  w.introducer.personId!,
                                  w.targetPersonId!,
                                  w.warmth,
                                  undefined,
                                  introChainNote(w, false),
                                )
                              }
                              loading={isAsking(w.introducer.personId, w.targetPersonId)}
                              data-testid="map-warm-intro-ask"
                            >
                              {askLabel(
                                asks.get(`${w.introducer.personId}:${w.targetPersonId}`),
                                w.introducer.name.split(' ')[0] ?? 'them',
                              )}
                            </Button>
                          ) : (
                            <p
                              className="mt-2 text-[12px] text-ink-3 flex items-center gap-1.5"
                              data-testid="map-warm-intro-outside"
                            >
                              {w.introducer.linkedinUrl &&
                                /linkedin\.com/i.test(w.introducer.linkedinUrl) && (
                                  <LinkedInMark url={w.introducer.linkedinUrl} name={w.introducer.name} />
                                )}
                              {w.introducer.name.split(' ')[0]} is not in your Orbit yet; reach them on
                              LinkedIn.
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {coldDirect && reasons && (
                  <p className="text-[12.5px] text-ink-3" data-testid="reach-cold-note">
                    Route {paths!.indexOf(coldDirect) + 1} is writing to {target.firstName} yourself.{' '}
                    {coldDirect.hops[0]!.text}, a faint tie, so the routes through people you know come first.
                  </p>
                )}
                {/* the people closest to the target, whether or not the student knows them, past who the routes
                  show: whether or not a route clears the bar, and for someone the student knows too */}
                {user && (
                  <ReachMutuals
                    user={user}
                    target={target}
                    onAsk={(personId, score) => void askIntroVia(personId, target.id, score)}
                    isAsking={(personId) => isAsking(personId, target.id)}
                    // no route at all: what LinkedIn says about who knows them is then the panel's one answer ("No
                    // route to Peter yet", why, and what to do), never a loose line above a second one
                    noRoute={paths?.length === 0 && extraIntros.length === 0}
                    onDirect={() => nav(`/people/${target.id}?draft=outreach`)}
                    pool={pool === 'close' ? poolIds : undefined}
                    // who the routes and Village's extra routes already show is never listed again under them
                    exclude={[
                      ...routePeople,
                      ...extraIntros.flatMap((w) => (w.introducer.personId ? [w.introducer.personId] : [])),
                    ]}
                  />
                )}
              </>
            )}
            {friendAsk.panel}
            {job?.state === 'reading' && (
              <p className="text-[13px] text-ink-3" data-testid="job-plan-reading" aria-busy="true">
                Reading the posting and finding who can get you in…
              </p>
            )}
            {job?.state === 'error' && (
              <StateCard
                tone="problem"
                size="inline"
                framed
                title="No plan yet"
                body={job.message}
                testId="job-plan-error"
              />
            )}
            {job?.state === 'plan' && jobPlan && planFrom && (
              // the plan took the place of a company's people: this is the way back to them (Back does the same)
              <button
                type="button"
                onClick={() => nav(-1)}
                className="inline-flex items-center gap-1.5 -ml-1 px-1 h-8 rounded-md text-[13px] text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                data-testid="map-plan-back"
              >
                <ArrowLeft size={14} aria-hidden />
                Back to people at {planFrom}
              </button>
            )}
            {job?.state === 'plan' && jobPlan && <TargetPlanCard plan={jobPlan} reviewHere />}
            {companyFocus && !company && !job && (
              <>
                <div className="font-medium">{companyFocus.label}</div>
                <p className="text-[13px] text-ink-3" data-testid="company-loading" aria-busy="true">
                  Looking up who you know at {companyFocus.label}…
                </p>
              </>
            )}
            {company && (
              <>
                <div className="flex items-center gap-2">
                  <CompanyLogo
                    name={company.org?.name ?? company.label}
                    orgId={company.org?.id}
                    size={20}
                    decorative
                  />
                  <span className="font-medium truncate">{company.org?.name ?? company.label}</span>
                  {user && (
                    <TargetToggle
                      userId={user.id}
                      name={company.org?.name ?? company.label}
                      orgId={company.org?.id}
                      tcs={tcs}
                      onDrop={(t) => void dropTarget(t)}
                    />
                  )}
                </div>
                {/* first: the three strongest paths in, writing to someone close or an intro, in one ranked list */}
                {companyWays && (
                  <BestWaysIn
                    key={pool}
                    ways={companyWays}
                    named={(id) => byId.get(id) ?? peopleById.get(id) ?? standIns.get(id)}
                    reasons={reasons}
                    askState={(w) => {
                      const viaFriend = friendRouteOn(w.entry.route.path);
                      if (viaFriend) return friendAsk.asked(viaFriend) ? 'asked' : undefined;
                      return asks.get(`${w.entry.route.path!.hops[0]!.toId}:${w.entry.person.id}`);
                    }}
                    onAsk={(w) => {
                      const path = w.entry.route.path!;
                      const viaFriend = friendRouteOn(path);
                      if (viaFriend) return friendAsk.ask(viaFriend);
                      void askIntroVia(path.hops[0]!.toId, w.entry.person.id, path.score, path.hops);
                    }}
                    asking={(w) => isAsking(w.entry.route.path!.hops[0]!.toId, w.entry.person.id)}
                    onWrite={(w) => void writeHere(w.entry.person.id)}
                    writing={(w) => working.isBusy(writeKey(w.entry.person.id))}
                    onOpen={(id) => setParams({ reach: id })}
                    onShown={setWaysShown}
                    why={reasons ? WARMER_ROUTES_WHY : undefined}
                    toggle={<WarmPoolToggle pool={pool} onChange={setPool} compact />}
                    none={
                      company.direct.length === 0 ? (
                        <span data-testid="company-none">No one you know works there yet.</span>
                      ) : undefined
                    }
                    // nothing warm: the people Orbit finds there on LinkedIn, without being asked
                    fallback={
                      <CompanyPeopleFound
                        company={company.org?.name ?? company.label}
                        longShots={longShots(company)}
                        testId="map-company-people"
                      />
                    }
                    deeper={{
                      left: company.people.filter((c) => c.route.unrouted).length,
                      run: lookDeeper,
                    }}
                  />
                )}
                {/* every way in is a long shot: the people to write to directly, under the routes that say so */}
                {companyWays && companyWays.warm > 0 && (
                  <CompanyPeopleFound
                    company={company.org?.name ?? company.label}
                    enabled={!hasWarmPath(company)}
                    weak
                    testId="map-company-people"
                  />
                )}
                {(
                  [
                    ['People you know there', company.direct],
                    ['Saved to contact', company.saved],
                    ['Used to work there', company.former],
                  ] as const
                )
                  // a list with no one in it is left out, not shown as an empty heading
                  .filter(([, list]) => list.length > 0)
                  .map(([title, all]) => {
                    // whoever a card above already shows comes last here: the same name does not lead twice
                    const list = belowWays(all, waysShown);
                    return (
                      <div key={title} data-testid="company-list" data-count={list.length}>
                        <PanelLabel
                          title={title}
                          count={list.length}
                          // the same count the legend line and the chip on the map say, from the same rule
                          note={
                            title === 'People you know there' ? warmNote(warmPeopleCount(list)) : undefined
                          }
                        />
                        <ul className="space-y-1.5">
                          {(showAll === title ? list : list.slice(0, LIST_SHOWN)).map((d) => (
                            <li key={d.person.id} className="flex items-center gap-2 text-[13px]">
                              <RouteAvatar person={d.person} id={d.person.id} size={22} />
                              <button
                                className={cx('hover:underline truncate text-left', TAP)}
                                onClick={() => setParams({ reach: d.person.id })}
                              >
                                {d.person.displayName}
                              </button>
                              {d.person.isAlumni && <Chip>Alum</Chip>}
                              {title === 'People you know there' && isWarmTie(d.strength) && (
                                <span className="text-[12px] text-ink-3" data-testid="company-person-warm">
                                  Warm
                                </span>
                              )}
                              <span className="ml-auto">
                                <StrengthDots v={d.strength} />
                              </span>
                            </li>
                          ))}
                        </ul>
                        {list.length > LIST_SHOWN && showAll !== title && (
                          <button
                            className={cx(SHOW_ALL, TAP)}
                            onClick={() => setShowAll(title)}
                            data-testid="company-show-all"
                          >
                            Show all {list.length}
                          </button>
                        )}
                      </div>
                    );
                  })}
                {/* the sample student's intros from the Warm-intro service: under the student's own ways in */}
                {user && (
                  <WarmIntrosPanel
                    user={user}
                    company={company.org?.name ?? company.label}
                    onAsk={askIntroVia}
                    isAsking={isAsking}
                    pool={pool}
                  />
                )}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
                  {user && (
                    <Button
                      variant="primary"
                      size="sm"
                      className={TAP}
                      onClick={() => void planCompany(company.org?.name ?? company.label)}
                      data-testid="company-plan"
                    >
                      Plan my way in
                    </Button>
                  )}
                  {company.org && (
                    <Link
                      to={`/companies/${company.org.id}`}
                      className={cx(
                        'text-[13px] text-ink-2 hover:text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink',
                        TAP,
                      )}
                    >
                      {/* says which page: the company's own, with its people by team and its plan */}
                      Open {company.org.name}'s page
                    </Link>
                  )}
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

export async function draftIntro(userId: string, personId: string) {
  const user = await db.users.get(userId);
  const person = await db.people.get(personId);
  if (!user || !person) return;
  return draftMessage(user, personId, 'intro_request', person.primaryEmail ? 'gmail' : 'linkedin');
}

type ShowCard = (id: string | undefined, place?: CardPlace) => void;

/**
 * The card of the person under the pointer. It holds who and where by itself, told through `show`, so sweeping the
 * pointer over the map draws this card and leaves the page, its lists and the map's own data alone.
 */
function HoverCard({
  show,
  byId,
  stages,
  route,
  touch,
}: {
  show: RefObject<ShowCard | undefined>;
  byId: ReadonlyMap<string, Person>;
  stages: ReadonlyMap<string, ChatStage>;
  route?: ReachPath;
  touch: boolean;
}) {
  const [hover, setHover] = useState<string>();
  // where the card goes: beside the dot, or at the top or bottom of a narrow map (the map picks it)
  const [place, setPlace] = useState<CardPlace>({ at: 'bottom', y: 0 });
  useLayoutEffect(() => {
    show.current = (id, at) => {
      setHover(id);
      if (at) setPlace(at);
    };
    return () => {
      show.current = undefined;
    };
  }, [show]);
  const hovered = hover ? byId.get(hover) : undefined;
  if (!hovered) return null;
  return (
    // one card that follows the focus from dot to dot: it fades in when it first shows, not again with each arrow key
    <div
      className={cx(
        'absolute bg-canvas border border-line rounded-[12px] p-3 shadow-[var(--shadow-card)] fade-up',
        // the map puts the card next to the dot on a wide map and at the top or bottom of a narrow one, never
        // over the person (on a phone the bottom only when it is clear of the tab bar); with a mouse the card
        // lets the pointer through
        'at' in place ? 'left-3 right-3' : 'w-[260px]',
        touch ? '' : 'pointer-events-none',
      )}
      style={'at' in place ? { top: place.y } : { left: place.x, top: place.y }}
      data-place={'at' in place ? place.at : 'beside'}
      data-testid="map-tooltip"
    >
      <MapPersonCard
        person={hovered}
        stage={stages.get(hovered.id)}
        route={route}
        nameOf={(id) => byId.get(id)?.firstName ?? 'them'}
        touch={touch}
      />
    </div>
  );
}
