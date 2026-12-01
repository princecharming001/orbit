import type {
  ExternalCandidate,
  IntroWeb,
  OrbitNode,
  Person,
  ReachPath,
  TargetCompany,
  WeightedGraph,
} from '@orbit/core';
import {
  buildIntroWeb,
  combinedPairWeights,
  describeIntroChain,
  hasRealName,
  introStories,
  isKnownContact,
  MEDIUM_TIE,
  normalizeCompany,
  orbitGroupKey,
  STAGE_LABELS,
  storedConnector,
  TIE_BAND_LABELS,
  tieBand,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, Building2, X } from 'lucide-react';
import { type CSSProperties, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AddTargetCompany, TargetToggle } from '../components/AddTargetCompany';
import { useAskIntro } from '../components/askIntro';
import { UnsettledCompany } from '../components/CompanyChooser';
import { CompanyLogo, LogoText } from '../components/CompanyLogo';
import { CompanyPeopleFound } from '../components/CompanyPeopleFound';
import { askLabel, StepDrawers, useIntroAsks, useWriteHere, writeKey } from '../components/DraftDrawer';
import { ThroughFriends } from '../components/friends/ThroughFriends';
import { LensList } from '../components/map/LensList';
import { MapPersonCard } from '../components/map/MapPersonCard';
import { PairNoteMenu } from '../components/map/PairNoteMenu';
import { ReachMutuals } from '../components/map/ReachMutuals';
import { ReachSearch } from '../components/map/ReachSearch';
import { RouteBadge } from '../components/map/RouteBadge';
import { useClosenessKey } from '../components/map/useCloseness';
import { WarmPoolToggle } from '../components/map/WarmPoolToggle';
import { type CardPlace, OrbitMap, useCoarsePointer } from '../components/OrbitMap';
import type { FocusSpec, WebSpec } from '../components/orbitScene';
import { LINEAGE } from '../components/orbitScene';
import { PeopleArriving } from '../components/PeopleArriving';
import { StrengthDots } from '../components/people/shared';
import { ResizeHandle, useResizableWidth } from '../components/ResizeHandle';
import { TargetPlanCard } from '../components/TargetPlanCard';
import { useWarmIntros, WarmIntrosPanel } from '../components/WarmIntrosPanel';
import { loadSchoolIndex } from '../data/schoolMatch';
import { db } from '../db/schema';
import { schoolLink } from '../engine/alumni';
import { draftMessage } from '../engine/brief';
import { hasWarmPath, longShots } from '../engine/companyFinds';
import {
  buildReachGraph,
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
  userTieWeight,
  WARMER_ROUTES_WHY,
  type WarmReachPath,
} from '../engine/graph';
import { checkHops, checkState, hopEvidenceVersion, subscribeHopEvidence } from '../engine/hopEvidence';
import { addLinkedInFound, type FoundView } from '../engine/linkedinSearch';
import { subscribePairNotes } from '../engine/pairNotes';
import { addToPipeline } from '../engine/pipelineAdd';
import { removeTargetCompany, restoreTargetCompany } from '../engine/settings';
import { maintenanceRunning, watchMaintenance } from '../engine/sync';
import { planFromInput } from '../engine/targetPlan';
import { isJobLink, linkIn } from '../integrations/postings';
import { useSession } from '../state/session';
import { useShowReasoning } from '../state/showReasoning';
import { useViewState } from '../state/viewState';
import { useMapWarmPool } from '../state/warmPool';
import { Avatar, Button, Card, Chip, cx, LinkedInMark, StateCard, useToast, useWorking } from '../ui';

type Filter = 'all' | 'targets' | 'alumni' | 'chats' | 'recent' | 'intros';

const FILTERS: [Filter, string][] = [
  ['all', 'Everyone'],
  ['targets', 'Target companies'],
  ['alumni', 'Your school'],
  ['chats', 'In pipeline'],
  ['recent', 'Last 90 days'],
  ['intros', 'Introductions'],
];

/** How many people the pending-suggestion ripple marks at most: those behind the highest-priority suggestions. */
const RIPPLE_TOP = 3;

/** "Oct 3": the day someone was last in touch, for the Last 90 days list. */
const shortDay = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
/** On a touch screen every control on the map page is at least 44 px tall, so a thumb lands on it. */
const TAP = 'pointer-coarse:min-h-11';
/** The longest the map waits for the day's maintenance before it lays out anyway. */
const MAINTENANCE_WAIT_MS = 2500;
/** How long the legend line keeps the news of someone joining or a chat booked. */
const NEWS_MS = 6000;

/** How many of each person's direct connections the map draws on hover. */
const HOVER_LINKS = 12;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Someone the search can offer: a person with a real name, not hidden. */
const named = (p: Person) => p.isHuman && !p.hiddenAt && hasRealName(p);

/** The student's tie to someone on a route, as on their card: "warm tie · 48". */
function tieWords(p: Person): string {
  const s = Math.round(userTieWeight(p) * 100);
  return `${TIE_BAND_LABELS[tieBand(s)].toLowerCase()} tie · ${s}`;
}

/** With close ties only: the routes all connections would add, the ones that start with someone outside the pool. */
function outsidePool(g: WeightedGraph, targetId: string, candidates: ExternalCandidate[]): number {
  const pool = connectorsIn(g);
  return reachPersonIn(g, targetId, 3, candidates, { pool: 'all' }).filter(
    (r) => r.hops.length > 1 && !pool.has(r.hops[0]!.toId),
  ).length;
}

/** How well two people on a route know each other, in the route card's words (plan 21 §3.7). */
const HOP_WORDS = {
  close: 'close',
  know: 'know each other',
  connected: 'connected',
  unclear: 'unclear',
} as const;

export function MapPage() {
  const { userId, user } = useSession();
  // why a route goes through someone: hidden unless the student turned explanations on
  const reasons = useShowReasoning();
  // the side panel's width, dragged by its edge: at least 300px, and the orbit always keeps 440px
  const splitRef = useRef<HTMLDivElement>(null);
  const panel = useResizableWidth(
    'orbit:map-panel-width',
    { initial: 380, min: 300, reserve: 440 },
    splitRef,
  );
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  // one slow click at a time on the map (an intro request, adding someone from LinkedIn), each with its spinner
  const working = useWorking();
  const reachParam = params.get('reach');
  const touch = useCoarsePointer();
  // the lens and the search words are kept while the student is away (state/viewState): back from a profile, the
  // map is the map they left
  const [query, setQuery] = useViewState(`map:q:${userId ?? ''}`, '');
  const [filter, setFilter] = useViewState<Filter>(`map:lens:${userId ?? ''}`, 'all');
  // who may introduce the student on the Map: close ties (the stored warm-connector pool) unless they chose everyone
  const [pool, setPool] = useMapWarmPool(userId);
  const poolRef = useRef(pool);
  poolRef.current = pool;
  // undefined while routes are being computed, so the panel never claims "no route" before it knows
  const [paths, setPaths] = useState<WarmReachPath[] | undefined>([]);
  // with close ties only: how many more routes all connections would show (the line under the routes offers them)
  const [moreRoutes, setMoreRoutes] = useState(0);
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
  const [hover, setHover] = useState<string>();
  // where the person card goes: beside the dot, or at the top or bottom of a narrow map (the map picks it)
  const [hoverPlace, setHoverPlace] = useState<CardPlace>({ at: 'bottom', y: 0 });
  // a search that found no one: the line under the filters says so and the search box shakes once
  const [missed, setMissed] = useState<{ q: string; n: number }>();
  // the toast a search that found no one left up: the next search takes it down, so the screen never contradicts itself
  const missToast = useRef(0);
  const clearMiss = () => {
    if (missToast.current) toast.dismiss(missToast.current);
    missToast.current = 0;
  };
  const sayMiss = (q: string, text: string, ttl: number) => {
    setMissed((m) => ({ q: q.trim(), n: (m?.n ?? 0) + 1 }));
    clearMiss();
    missToast.current = toast.push({ text, ttl });
  };
  /** company lists in the panel show six people until the student asks for all of them */
  const [showAll, setShowAll] = useState<string>();
  // a search inside the introductions view: a person or a company the map turns to
  const [webFocus, setWebFocus] = useState<{ id?: string; group?: string; label: string }>();
  const [storyHover, setStoryHover] = useState<string>();
  const peopleQ = useLiveQuery(
    () => (userId ? db.people.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const orgsQ = useLiveQuery(() => db.organizations.toArray(), []);
  const chatsQ = useLiveQuery(
    () => (userId ? db.chats.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const pendingQ = useLiveQuery(
    () =>
      userId
        ? db.suggestions
            .where('userId')
            .equals(userId)
            .filter((s) => s.status === 'pending' && !!s.personId)
            .toArray()
        : [],
    [userId],
  );
  const tcsQ = useLiveQuery(
    () => (userId ? db.targetCompanies.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const pending = useMemo(() => pendingQ ?? [], [pendingQ]);
  const tcs = useMemo(() => tcsQ ?? [], [tcsQ]);
  const edges = useLiveQuery(
    () => (userId ? db.edges.where('userId').equals(userId).toArray() : []),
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
  // the day's maintenance recomputes every tie's strength when the app opens: the map waits for it (a little while
  // at most), so people do not change rings straight after they have landed
  const maintaining = useSyncExternalStore(watchMaintenance, maintenanceRunning);
  const [waitedEnough, setWaitedEnough] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaitedEnough(true), MAINTENANCE_WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  // the arrival waits for everything the map draws, so it plays on a quiet main thread
  const loading =
    !user ||
    (maintaining && !waitedEnough) ||
    [peopleQ, orgsQ, chatsQ, pendingQ, tcsQ, edges, introThreads, suggestedFacts].some(
      (q) => q === undefined,
    );
  const people = useMemo(() => peopleQ ?? [], [peopleQ]);
  const orgs = useMemo(() => orgsQ ?? [], [orgsQ]);
  const chats = useMemo(() => chatsQ ?? [], [chatsQ]);
  const orgMap = useMemo(() => new Map(orgs.map((o) => [o.id, o])), [orgs]);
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
  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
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
    const c = { targets: 0, alumni: schoolOf.size, chats: 0, recent: 0 };
    for (const p of visible) {
      if (inLens.targets(p)) c.targets++;
      if (inLens.chats(p)) c.chats++;
      if (inLens.recent(p)) c.recent++;
    }
    return c;
  }, [visible, inLens, schoolOf]);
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
      choices.filter((c) => c.kind === 'company').map((c) => `n:${normalizeCompany(c.label)}`),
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
      tcs.find((t) => (!!orgId && t.organizationId === orgId) || `n:${normalizeCompany(t.nameRaw)}` === key);
    const rows = targetGroups.map((g) => ({ ...g, tc: tcOf(g.key, g.orgId) }));
    const listed = new Set(rows.map((r) => r.tc?.id).filter(Boolean));
    for (const t of tcs)
      if (!listed.has(t.id))
        rows.push({ key: `tc:${t.id}`, label: t.nameRaw, orgId: t.organizationId, people: [], tc: t });
    return rows;
  }, [targetGroups, tcs]);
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
    return rankReachTargets(q, peopleQ.filter(named), orgsQ).slice(0, 6);
  }, [query, peopleQ, orgsQ, webMode, web, byId]);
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
      }
      return;
    }
    viewReq.current++;
    clearMiss();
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
      setMoreRoutes(0);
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
      setMoreRoutes(pool === 'close' ? outsidePool(g, p.id, extra) : 0);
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
    const norm = normalizeCompany(orgIdOrName);
    const org = orgMap.get(orgIdOrName) ?? orgs.find((o) => !!norm && o.nameNormalized === norm);
    setChoices(undefined);
    setTarget(undefined);
    setPaths([]);
    setCompany(undefined);
    setCompanyFocus({
      // the wedge's key as the layout makes it (orbitGroupKey), even for a company stored without nameNormalized
      key: `n:${org?.nameNormalized || normalizeCompany(org?.name ?? label)}`,
      label: org?.name ?? label,
    });
    setParams({ reach: '1', company: label });
    companyAsked.current = { query: orgIdOrName, label };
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
  const companyLabel = company?.label;
  useEffect(() => {
    const asked = companyAsked.current;
    if (!userId || !asked || companyLabel !== asked.label) return;
    const req = viewReq.current;
    void reachCompany(userId, asked.query, undefined, { pool })
      .then((found) => {
        if (viewReq.current === req) setCompany({ ...found, label: asked.label });
      })
      .catch(() => undefined);
  }, [pool]);
  // a company link opened directly (or a reload) focuses that company again
  const companyParam = params.get('company');
  useEffect(() => {
    if (userId && reachParam === '1' && companyParam && !companyFocus && !choices)
      void openCompany(companyParam, companyParam);
  }, [userId, reachParam, companyParam]);
  /**
   * Someone found on LinkedIn, picked from the search: the map shows the routes to them. Looking is not adding: they
   * are kept as a person so the routes can be drawn, and nothing goes on the pipeline until the student presses
   * Add to pipeline (or writes to them, or asks for an intro) in the panel.
   */
  const chooseLinkedIn = async (f: FoundView) => {
    if (!user) return;
    await working.run(`linkedin:${f.id}`, `Finding routes to ${f.name}…`, async () => {
      const r = await addLinkedInFound(user, [f.id], new Date(), { pipeline: false });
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
        text: `Added ${p.firstName || p.displayName} to your pipeline, under To contact.`,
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
    const comp = normalizeCompany(q);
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
    sayMiss(q, 'No one by that name or company in your introductions yet.', 4000);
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
    const norm = normalizeCompany(r.plan.posting.company);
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
        ? [peopleQ, orgsQ]
        : await Promise.all([db.people.where('userId').equals(userId).toArray(), db.organizations.toArray()]);
    if (viewReq.current !== req) return;
    const cands = rankReachTargets(q, allPeople.filter(named), allOrgs);
    if (cands.length && isUnambiguous(cands)) return choose(cands[0]!);
    if (cands.length) {
      // several plausible matches ("go" could be Google or Goldman Sachs): let the student pick
      setTarget(undefined);
      setCompanyFocus(undefined);
      setCompany(undefined);
      setPaths([]);
      setChoices(cands);
      if (reachParam !== '1') setParams({ reach: '1' });
      return;
    }
    const norm = normalizeCompany(q);
    const tc = norm ? tcs.find((t) => normalizeCompany(t.nameRaw) === norm) : undefined;
    if (tc) return openCompany(tc.organizationId ?? tc.nameRaw, tc.nameRaw);
    // the route or company the last search showed goes, so the map and the panel never answer an older question
    setTarget(undefined);
    setCompanyFocus(undefined);
    setCompany(undefined);
    setChoices(undefined);
    setPaths([]);
    if (reachParam && reachParam !== '1') setParams({ reach: '1' });
    else if (params.get('company')) setParams({ reach: '1' });
    sayMiss(
      q,
      'No one by that name or company in your network yet. Add them from LinkedIn or Discover.',
      5000,
    );
  };
  /** Take a company off the targets, with an Undo that puts it back as it was. */
  // words carried over from another page's search box (Discover's "Find an intro on the Map"): searched at once,
  // so the student does not type them again
  const carried = params.get('q');
  useEffect(() => {
    if (!userId || !carried) return;
    setQuery(carried);
    void runSearch(carried);
    setParams(
      (p) => {
        p.delete('q');
        return p;
      },
      { replace: true },
    );
  }, [userId, carried]);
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
    const org = [...orgMap.values()].find((o) => `n:${o.nameNormalized || normalizeCompany(o.name)}` === g);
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
  const hovered = hover ? byId.get(hover) : undefined;
  const current = paths?.[pathIdx];
  // Village's warm intros to the target: shown on the route through the same person, or as a route of their own
  const targetIntros = useWarmIntros(user ?? undefined, target ?? undefined, undefined, pool);
  const villageFor = (personId: string) =>
    targetIntros?.find((w) => w.introducer.personId === personId && w.targetPersonId === target?.id);
  // the stored warm-connector pool, for the Map's own lists (the routes read it through the reach graph)
  const poolIds = useMemo(() => new Set(people.filter((p) => storedConnector(p)).map((p) => p.id)), [people]);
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
        if (p.strength >= MEDIUM_TIE) warm++;
      }
    return [n, warm];
  }, [companyKey, visible, orgMap]);
  const status = paths === undefined ? 'searching' : paths.length ? 'found' : 'none';
  // a faint tie the student has to the target, offered after the warmer routes: the panel says why it comes last
  const coldDirect = paths?.find((p, i) => i > 0 && isColdDirect(p));
  const routeIds = current ? ['user', ...current.hops.map((h) => h.toId)].join('>') : '';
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
  // one line under the filters that says what the map shows, in words, whenever it changes
  const legend = (() => {
    if (missed && missed.q === query.trim())
      return `No one matches “${missed.q}” ${webMode ? 'in your introductions' : 'in your network'} yet.`;
    if (newsLine && !reachMode) return newsLine;
    if (reachMode) {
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
        const via = byId.get(current.hops[0]!.toId)?.firstName ?? 'someone';
        return `Route ${pathIdx + 1} of ${paths.length} to ${target.displayName}, through ${via}.`;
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
        return '';
    }
  })();
  // a chain lit from the map, in words, unless the list already says exactly that
  const chainSentence = webLit ? describeIntroChain(web, webLit, nameOf) : '';
  const litSentence = stories.some((s) => s.text === chainSentence) ? '' : chainSentence;
  return (
    <div className="flex flex-col lg:flex-1 lg:min-h-0" data-testid="map-page">
      {/* an intro request or a message started here opens over the map, and closes when it is sent */}
      <StepDrawers />
      <div className="px-4 md:px-8 xl:px-10 pt-5 pb-3 flex flex-wrap items-center gap-2 border-b border-line bg-canvas">
        <div className="min-w-0">
          <h1 className="text-[24px] font-normal tracking-[-0.02em]">
            {reachMode ? 'Reach' : webMode ? 'Introductions' : 'Your orbit'}
          </h1>
          {!reachMode && !webMode && <p className="text-[12px] text-ink-3">{visible.length} people</p>}
        </div>
        <div className="w-full @[40rem]:w-auto @[40rem]:ml-auto flex items-center gap-2">
          {reachMode && (
            <Button variant="ghost" size="sm" className={TAP} onClick={exitReach}>
              <X size={14} /> Exit reach
            </Button>
          )}
        </div>
        {!reachMode && (
          <div className="w-full flex flex-wrap gap-1.5 mt-1" role="group" aria-label="Show">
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
                {k !== 'all' && k !== 'intros' && !loading && (
                  <span
                    className={cx('ml-1.5 tabular', filter === k ? 'text-white/70' : 'text-ink-3')}
                    data-testid={`map-count-${k}`}
                  >
                    {k === 'alumni' && !schoolsReady ? '' : lensCounts[k]}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        <p
          className={cx('w-full text-[12px] text-ink-3', legend && 'min-h-[18px] mt-0.5')}
          aria-live="polite"
          data-testid="map-legend-line"
        >
          {legend}
        </p>
      </div>
      <div
        ref={splitRef}
        // the panel's width is the student's: they drag its edge, and it stays that way next time
        className="@4xl:flex-1 @4xl:min-h-0 grid grid-cols-1 @4xl:grid-cols-[minmax(0,1fr)_auto_var(--panel-w)]"
        style={{ '--panel-w': `${panel.width}px` } as CSSProperties}
      >
        <div
          className={cx(
            'relative min-w-0 overflow-hidden @4xl:h-auto @4xl:min-h-[420px] bg-[radial-gradient(circle_at_center,_#fff_0%,_#fbfaf9_70%)]',
            // on phones the routes sit under the canvas, so in reach mode the canvas leaves room for them
            // a phone's orbit is as wide as the screen, so the canvas is only as tall as that orbit needs (with
            // room for the top and bottom labels): no empty band above it pushing its bottom under the tab bar
            reachMode
              ? 'h-[min(48vh,420px)] min-h-[280px]'
              : 'h-[min(72vh,560px,calc(100vw_+_60px))] min-h-[340px]',
          )}
          data-testid="orbit-stage"
        >
          <OrbitMap
            people={visible}
            orgs={orgMap}
            stages={stages}
            pending={pendingIds}
            loading={loading}
            highlightIds={choiceIds ?? highlightIds}
            highlightGroups={highlightGroups}
            focus={focus}
            web={webSpec}
            connections={connections}
            introducerOf={introducerOf}
            onSelect={(id) => (reachMode ? setParams({ reach: id }) : nav(`/people/${id}`))}
            onSelectCluster={openCluster}
            personCard
            question={webFocus}
            onHover={(id, place) => {
              setHover(id);
              if (place) setHoverPlace(place);
            }}
          />
          {!loading && peopleQ && <PeopleArriving have={peopleQ.length} />}
          {hovered && (
            // one card that follows the focus from dot to dot: it fades in when it first shows, not again with
            // each arrow key
            <div
              className={cx(
                'absolute bg-canvas border border-line rounded-[12px] p-3 shadow-[var(--shadow-card)] fade-up',
                // the map puts the card next to the dot on a wide map and at the top or bottom of a narrow one, never
                // over the person (on a phone the bottom only when it is clear of the tab bar); with a mouse the card
                // lets the pointer through
                'at' in hoverPlace ? 'left-3 right-3' : 'w-[260px]',
                touch ? '' : 'pointer-events-none',
              )}
              style={'at' in hoverPlace ? { top: hoverPlace.y } : { left: hoverPlace.x, top: hoverPlace.y }}
              data-place={'at' in hoverPlace ? hoverPlace.at : 'beside'}
              data-testid="map-tooltip"
            >
              <MapPersonCard
                person={hovered}
                stage={stages.get(hovered.id)}
                route={reachMode ? current : undefined}
                nameOf={(id) => byId.get(id)?.firstName ?? 'them'}
                touch={touch}
              />
            </div>
          )}
        </div>
        <ResizeHandle
          width={panel.width}
          onResize={panel.set}
          onReset={panel.reset}
          side="right"
          label="Resize the side panel"
          className="hidden @4xl:flex"
        />
        <aside
          className="min-w-0 min-h-[168px] border-t @4xl:border-t-0 @4xl:border-l border-line bg-canvas @4xl:overflow-y-auto scroll-thin p-4 space-y-3"
          data-testid="map-panel"
        >
          {user && (
            // the one search on the map, where the student acts: people and companies in their network as they type,
            // people on LinkedIn once they pause; in the introductions view, the people in the web
            <ReachSearch
              shake={missed && missed.q === query.trim() ? missed.n : 0}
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
              compact={!!(target || companyFocus || choices)}
              // short enough for the side column's search box, which cuts a longer one off
              placeholder={webMode ? 'Search your introductions' : 'Person, company or job link'}
              hint={reachMode ? undefined : null}
              linkedIn={!webMode}
              autoFocus={reachMode}
            />
          )}
          {/* who may introduce the student: close ties (the default) or anyone they are connected with */}
          {reachMode && (target || companyFocus) && <WarmPoolToggle pool={pool} onChange={setPool} />}
          {/* keyed on what the panel shows, so its cards cascade in again when the target changes; the search above
              stays the same element, so what the student types while a result lands is never lost */}
          <div
            key={`${reachParam === '1' ? '' : (reachParam ?? '')}|${target?.id ?? ''}|${company?.label ?? ''}|${webFocus?.label ?? ''}|${webMode}`}
            className="stagger space-y-3"
            data-testid="map-panel-body"
          >
            {!reachMode && !webMode && (
              <>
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
                  {/* looking someone up never puts them on the pipeline: this is the one clear way to */}
                  {targetChat === null ? (
                    <Button
                      size="sm"
                      className={cx('ml-auto shrink-0', TAP)}
                      onClick={() => void addTargetToPipeline(target)}
                      data-testid="reach-add-pipeline"
                    >
                      Add to pipeline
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
                  const first = byId.get(p.hops[0]!.toId);
                  // the same introducer in Village's warm intros: said on the route, never listed twice
                  const village = p.hops.length > 1 ? villageFor(p.hops[0]!.toId) : undefined;
                  const selected = i === pathIdx;
                  return (
                    <div
                      key={i}
                      className={cx(
                        'border rounded-[12px] transition-colors',
                        selected ? 'border-accent bg-accent-soft/40' : 'border-line hover:bg-canvas-2',
                      )}
                      data-testid="reach-path"
                    >
                      <button
                        type="button"
                        onClick={() => setPathIdx(i)}
                        aria-pressed={selected}
                        className="w-full text-left p-3 pb-2 rounded-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-medium">
                            Route {i + 1} · {p.hops.length} hop{p.hops.length > 1 ? 's' : ''}
                          </span>
                          <span className="flex items-center gap-1">
                            {village && (
                              <Chip className="h-5" data-testid="reach-village">
                                Village · {village.warmthWord}
                              </Chip>
                            )}
                            {/* the route's strength out of 100: the chance the intro happens, every hop counted */}
                            <RouteBadge
                              path={p}
                              className="h-5"
                              testId={p.weak && !isColdDirect(p) ? 'reach-path-weak' : 'reach-path-score'}
                            />
                          </span>
                        </div>
                        <ol className="mt-2 space-y-1.5 text-[13px]">
                          {p.hops.map((h, k) => {
                            const to = byId.get(h.toId);
                            const from = byId.get(h.fromId);
                            // plan 21: past the student's own tie, how well the two know each other, and whether
                            // Orbit is still reading LinkedIn for it
                            const reading = [from?.linkedinMemberId, to?.linkedinMemberId].some((m) => {
                              const st = checkState(m);
                              return st === 'queued' || st === 'reading';
                            });
                            return (
                              <li key={k} className="flex items-start gap-2" data-testid="reach-hop">
                                <span className="text-ink-3 tabular w-4">{k + 1}.</span>
                                <span>
                                  <span className="font-medium" title={h.text}>
                                    {to?.displayName ?? '…'}
                                  </span>
                                  {/* the student's own tie to the first person, with its score */}
                                  {k === 0 && to && (
                                    <span className="text-ink-3" data-testid="reach-hop-tie">
                                      {' · '}your {tieWords(to)}
                                    </span>
                                  )}
                                  {/* past it, how well the two know each other, out of 100 */}
                                  {k > 0 && h.band && (
                                    <span className="text-ink-3" data-testid="reach-hop-band">
                                      {' · '}
                                      {HOP_WORDS[h.band]} · {Math.round(h.weight * 100)}
                                      {h.fading ? ', quiet lately' : ''}
                                    </span>
                                  )}
                                  {k > 0 && reading && (
                                    <span className="text-ink-3" data-testid="reach-hop-checking">
                                      {' · '}Checking…
                                    </span>
                                  )}
                                  {reasons && (
                                    <>
                                      <br />
                                      <span className="text-ink-3">{h.text}</span>
                                    </>
                                  )}
                                </span>
                              </li>
                            );
                          })}
                        </ol>
                        {p.weak && reasons && (
                          <p className="mt-1.5 text-[12px] text-ink-3">
                            You know {first?.firstName ?? 'them'} only slightly, but LinkedIn says{' '}
                            {first?.firstName ?? 'they'} knows {target.firstName}: a weaker route, and a real
                            one.
                          </p>
                        )}
                      </button>
                      {/* each route carries its own next step */}
                      {user && selected && p.hops.length > 1 && (
                        <div className="px-3 pb-1.5 space-y-1">
                          {p.hops.slice(1).map((h) => (
                            <PairNoteMenu
                              key={`${h.fromId}>${h.toId}`}
                              userId={user.id}
                              aId={h.fromId}
                              bId={h.toId}
                              aName={byId.get(h.fromId)?.firstName ?? 'They'}
                              bName={byId.get(h.toId)?.firstName ?? 'them'}
                              className="block"
                              named={p.hops.length > 2}
                            />
                          ))}
                        </div>
                      )}
                      <div className="px-3 pb-3">
                        {p.hops.length > 1 ? (
                          <Button
                            size="sm"
                            variant={selected ? 'primary' : 'secondary'}
                            className={TAP}
                            onClick={() => askIntro(p)}
                            loading={isAsking(p.hops[0]!.toId, target.id)}
                            data-testid="reach-path-action"
                          >
                            {askLabel(
                              asks.get(`${p.hops[0]!.toId}:${target.id}`),
                              first?.firstName ?? 'them',
                            )}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant={selected ? 'primary' : 'secondary'}
                            className={TAP}
                            onClick={() => void writeHere(target.id)}
                            loading={working.busy === writeKey(target.id)}
                            data-testid="reach-path-action"
                          >
                            Write to {target.firstName} directly
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {pool === 'close' && moreRoutes > 0 && (
                  <p className="text-[12.5px] text-ink-3" data-testid="map-pool-more">
                    {moreRoutes} more {moreRoutes === 1 ? 'route starts' : 'routes start'} with a connection
                    you have not been in touch with.{' '}
                    <button
                      type="button"
                      className={cx('font-medium text-ink-2 hover:text-ink hover:underline', TAP)}
                      onClick={() => setPool('all')}
                      data-testid="map-pool-show-all"
                    >
                      Show all connections
                    </button>
                  </p>
                )}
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
                            <span className="flex items-center gap-1">
                              <Chip
                                className="h-5"
                                title="Found by Village, a warm-intro service that knows connections your own email and LinkedIn do not show"
                              >
                                Village
                              </Chip>
                              <Chip
                                className="h-5"
                                tone={
                                  w.warmthWord === 'warm'
                                    ? 'good'
                                    : w.warmthWord === 'good'
                                      ? 'accent'
                                      : 'neutral'
                                }
                              >
                                {w.warmthWord}
                              </Chip>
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
                              onClick={() => askIntroVia(w.introducer.personId!, w.targetPersonId!, w.warmth)}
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
                {/* the target's LinkedIn mutuals, whether or not a route clears the bar, and for someone the student
                  knows too: they asked for a way in */}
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
                    onShowAll={() => setPool('all')}
                  />
                )}
                {/* plan 29 §A5: friends on Orbit who know them, each a route the friend forwards */}
                <ThroughFriends user={user} target={{ person: target }} />
              </>
            )}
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
                {user && (
                  <WarmIntrosPanel
                    user={user}
                    company={company.org?.name ?? company.label}
                    onAsk={askIntroVia}
                    isAsking={isAsking}
                    pool={pool}
                  />
                )}
                {/* plan 29 §A5: the people friends on Orbit know there */}
                <ThroughFriends
                  user={user}
                  target={{ company: company.org?.name ?? company.label, domain: company.org?.domains?.[0] }}
                />
                {company.direct.length === 0 && (
                  <StateCard
                    tone="empty"
                    size="inline"
                    icon={Building2}
                    title="No one you know works there yet"
                    body={
                      company.twoHop.length
                        ? 'The routes below go through people you know.'
                        : 'Plan your way in, and Orbit finds who to write to.'
                    }
                    testId="company-none"
                  />
                )}
                {/* no route in: the people Orbit finds there on LinkedIn, without being asked */}
                <CompanyPeopleFound
                  company={company.org?.name ?? company.label}
                  enabled={!hasWarmPath(company)}
                  longShots={longShots(company)}
                  testId="map-company-people"
                />
                {(
                  [
                    ['People you know there', company.direct],
                    ['Saved to contact', company.saved],
                    ['Used to work there', company.former],
                  ] as const
                )
                  // a list with no one in it is left out, not shown as an empty heading
                  .filter(([, list]) => list.length > 0)
                  .map(([title, list]) => (
                    <div key={title} data-testid="company-list" data-count={list.length}>
                      <div className="flex items-baseline gap-1.5 text-[12.5px] mb-1.5">
                        <span className="font-medium text-ink-2">{title}</span>
                        <span className="text-ink-3 tabular">{list.length}</span>
                      </div>
                      <ul className="space-y-1.5">
                        {(showAll === title ? list : list.slice(0, 6)).map((d) => (
                          <li key={d.person.id} className="flex items-center gap-2 text-[13px]">
                            <Avatar
                              name={d.person.displayName}
                              src={d.person.photoUrl}
                              id={d.person.id}
                              size={22}
                            />
                            <button
                              className={cx('hover:underline truncate text-left', TAP)}
                              onClick={() => setParams({ reach: d.person.id })}
                            >
                              {d.person.displayName}
                            </button>
                            {d.person.isAlumni && <Chip>Alum</Chip>}
                            <span className="ml-auto">
                              <StrengthDots v={d.strength} />
                            </span>
                          </li>
                        ))}
                      </ul>
                      {list.length > 6 && showAll !== title && (
                        <button
                          className={cx(
                            'mt-1.5 text-[12px] text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink',
                            TAP,
                          )}
                          onClick={() => setShowAll(title)}
                          data-testid="company-show-all"
                        >
                          Show all {list.length}
                        </button>
                      )}
                    </div>
                  ))}
                {company.twoHop.length > 0 && (
                  <div>
                    <div className="text-[12.5px] font-medium text-ink-2 mb-1">
                      Routes through people you know
                    </div>
                    {reasons && (
                      <p className="text-[12px] text-ink-3 mb-1.5" data-testid="company-routes-why">
                        {WARMER_ROUTES_WHY}
                      </p>
                    )}
                    <ul className="space-y-1 text-[13px]" data-testid="company-routes">
                      {company.twoHop.map((t) => (
                        <li key={t.target.id}>
                          <button
                            className={cx('hover:underline font-medium', TAP)}
                            onClick={() => setParams({ reach: t.target.id })}
                          >
                            {t.target.displayName}
                          </button>{' '}
                          {/* the route Reach finds for this person in Orbit's own records (Reach adds LinkedIn mutuals) */}
                          <span className="text-ink-3">
                            {plural(t.path.hops.length, 'hop')}, via{' '}
                            {t.path.hops
                              .slice(0, -1)
                              .map((h) => byId.get(h.toId)?.firstName ?? 'someone')
                              .join(' then ')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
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
  if (!user) return;
  return draftMessage(user, personId, 'intro_request', 'gmail');
}
