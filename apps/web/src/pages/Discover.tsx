import { isColdPitch, normalizeCompany, type Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Compass, Link2, type LucideIcon, Plus, RefreshCw } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInView } from 'react-intersection-observer';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AddPersonButton } from '../components/AddPerson';
import { FindPeople } from '../components/account/FindPeople';
import { useAskIntro } from '../components/askIntro';
import { LogoText } from '../components/CompanyLogo';
import { CompanyPeopleFound } from '../components/CompanyPeopleFound';
import { StepDrawers, useOpenDraft } from '../components/DraftDrawer';
import {
  actionKey,
  FoundCardView,
  type FoundHandlers,
  NetworkCardView,
  type NetworkHandlers,
  SuggestedRow,
} from '../components/discover/cards';
import { CardSkeleton, FeedFilters, type FeedSort } from '../components/discover/parts';
import { LinkedInImportButton } from '../components/LinkedInImport';
import { ProfileLinkCard } from '../components/ProfileLink';
import { StrengthDots } from '../components/people/shared';
import { useStartWarmUp } from '../components/StartWarmUp';
import { TargetPlanCard } from '../components/TargetPlanCard';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import { recommendationsRefresh, startWarmUpOrOutreach } from '../engine/brief';
import {
  actOnFound,
  type DiscoverCard,
  type DiscoverView,
  discoverView,
  dismissFound,
  type LoadMoreOutcome,
  loadMoreDiscover,
  type NetworkCard,
  type RefreshOutcome,
  refreshDiscover,
  refreshLine,
  restoreFound,
  shownOf,
  undoFoundSave,
} from '../engine/discoverFeed';
import { readCardProfiles } from '../engine/discoverProfiles';
import { connectLinkedInLive, liveLinkedInAvailable } from '../engine/linkedinLive';
import { refreshProfiles } from '../engine/networkSearch/data';
import { type LoadedPointContext, loadPointContext } from '../engine/personPoints';
import {
  dismissRecommendation,
  outreachChannelFor,
  restoreRecommendation,
  saveRecommendation,
  saveRecommendedPerson,
  undoSaveRecommendedPerson,
  unsaveRecommendation,
} from '../engine/recommend';
import { planFromInput } from '../engine/targetPlan';
import { autoWarmUpMode, orbitRunsWarmUp } from '../engine/warmupAuto';
import { isServerUser } from '../integrations/orbitApi';
import { isJobLink, linkIn } from '../integrations/postings';
import { useLinkedInFile } from '../state/linkedinFile';
import { useSession } from '../state/session';
import { readView, useViewState, writeView } from '../state/viewState';
import {
  Avatar,
  Button,
  ButtonLink,
  cx,
  EmptyState,
  Input,
  PageHeader,
  type StateAction,
  StateCard,
  type StateTone,
  Tabs,
  useToast,
  useWorking,
} from '../ui';
import { IconButton } from '../ui/IconButton';

/**
 * Discover: an endless feed of people worth a coffee chat. New people first (found on LinkedIn by searches built from
 * the student's goals, resume and who they write to), with people already in the network worth reaching now mixed
 * in, and a row of proactive picks at the top. In account mode a second tab, Find people, searches through Orbit's
 * server (plan 16 §6).
 */
/** What the page showed when it was left, so coming back in the same visit starts from it (state/viewState). */
type LastDiscover = { view?: DiscoverView; ctx?: LoadedPointContext; ids?: string };

export function Discover() {
  const { userId } = useSession();
  const [params, setParams] = useSearchParams();
  if (!userId || !isServerUser(userId)) return <DiscoverFeed />;
  const tab = params.get('tab') === 'find' ? 'find' : 'network';
  const tabs = (
    <Tabs
      value={tab}
      onChange={(t) => setParams(t === 'find' ? { tab: 'find' } : {}, { replace: true })}
      items={[
        { value: 'network', label: 'Your network' },
        { value: 'find', label: 'Find people' },
      ]}
    />
  );
  if (tab === 'network') return <DiscoverFeed tabs={tabs} />;
  return (
    <div>
      <PageHeader title="Discover" />
      {tabs}
      {/* the Map's "Find Berkeley math majors" brings its sentence along */}
      <FindPeople userId={userId} ask={params.get('q') ?? undefined} />
    </div>
  );
}

/** The people with a network suggestion on Discover (new or saved), as the page keys its read of what cards say. */
function listedRecIds(userId: string): Promise<string> {
  return db.recommendations
    .where('userId')
    .equals(userId)
    .filter((r) => r.status === 'new' || r.status === 'saved')
    .toArray()
    .then((rs) => [...new Set(rs.map((r) => r.personId))].sort().join());
}

/** Who a list shows, as one key: two lists with the same key show the same people. */
function cardsKey(v: Pick<DiscoverView, 'found' | 'network'>): string {
  return [...v.found.map((c) => c.id), ...v.network.map((c) => c.id)].sort().join();
}

/** How many network people the page asks the ranker for each time it opens (the feed mixes them in). */
const NETWORK_BATCH = 20;
const NOBODY: Person[] = [];

function DiscoverFeed({ tabs }: { tabs?: ReactNode }) {
  const { user, userId, goals } = useSession();
  const nav = useNavigate();
  const openDraft = useOpenDraft();
  const { ask: askIntro } = useAskIntro(user);
  const toast = useToast();
  // each card's button works on its own: a second card can start while the first is on its way, and so can Refresh
  const { isBusy, run } = useWorking();
  const oneClick = useStartWarmUp();
  const refreshing = useWorking();
  // the network list is brought up to date each time the page opens, so someone just added shows up without a Refresh
  // (the update itself starts once the people already listed are on screen: see below)
  const [updating, setUpdating] = useState(true);
  const [params, setParams] = useSearchParams();
  // a company page's "Find people there" opens Discover searching for the company
  // kept while the student is away (state/viewState): back from a profile, the same search is on the page
  const linkedQ = params.get('q') ?? '';
  const [q, setQ] = useViewState(`discover:q:${userId ?? ''}`, linkedQ);
  // a link that names a search ("Find people there" on a company page) wins over what was typed before
  const seenLinkedQ = useRef('');
  useEffect(() => {
    if (linkedQ && seenLinkedQ.current !== linkedQ) setQ(linkedQ);
    seenLinkedQ.current = linkedQ;
  }, [linkedQ, setQ]);
  const [job, setJob] = useState<
    { state: 'reading' } | { state: 'plan'; id: string } | { state: 'error'; message: string }
  >();
  const jobPlan = useLiveQuery(
    () => (job?.state === 'plan' ? db.targetPlans.get(job.id) : undefined),
    [job?.state === 'plan' ? job.id : ''],
  );
  const openJob = async (text: string) => {
    if (!user) return;
    setJob({ state: 'reading' });
    const r = await planFromInput(user, text).catch(() => ({
      ok: false as const,
      message: "Orbit couldn't build a plan just now.",
    }));
    setJob(r.ok ? { state: 'plan', id: r.plan.id } : { state: 'error', message: r.message });
  };
  // people acted on or dismissed here leave the page at once: the feed is rebuilt from the database, which can lag a
  // few seconds behind while a LinkedIn sync is writing people
  const [goneHere, setGoneHere] = useViewState<Set<string>>(`discover:gone:${userId ?? ''}`, () => new Set());
  const goHere = (memberId: string) => setGoneHere((cur) => new Set(cur).add(memberId));
  const [loading, setLoading] = useState(false);
  const [outcome, setOutcome] = useState<LoadMoreOutcome>();
  const [connecting, setConnecting] = useState(false);
  // the LinkedIn file is in: the connect prompt says what connecting adds, not that the upload did nothing
  const fromFile = useLinkedInFile(userId);
  // what the network cards say about their people is read in its own live query: it reads tables a LinkedIn sync
  // writes to all the time, and the feed should not wait on them (discoverView reads it itself if this is behind)
  const recIdsQ = useLiveQuery(() => (userId ? listedRecIds(userId) : ''), [userId]);
  const recIds = recIdsQ ?? '';
  // read once for each list of people, not live: it reads every person, edge and thread, and a LinkedIn sync writes
  // to those all the time, so a live query restarted on every write and, with a big network, never finished; the
  // network cards waited on it and the page showed one person. The last result stays while a new one loads.
  // Back on the page in the same visit, it opens with what it showed: the read below brings it up to date.
  const lastKey = `discover:last:${userId ?? ''}`;
  const [last] = useState(() => readView<LastDiscover>(lastKey));
  const [pointCtx, setPointCtx] = useState(last?.ctx);
  const [ctxFor, setCtxFor] = useState(last?.ids);
  const [ctxFailed, setCtxFailed] = useState(false);
  const settled = useRef(false);
  // each read is numbered; one that ends is used unless a later one already landed. A read that the list changed
  // under is still good for the people it read (the feed shows only the people a read covers), so it is never thrown
  // away: thrown away, a list that kept changing kept the network section empty
  const started = useRef(0);
  const landed = useRef(0);
  const mounted = useRef(true);
  // set again on each mount: React's strict mode unmounts and mounts once more while developing, and a flag left
  // false there kept every read from landing
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!user || !recIds) return;
    // the first read starts at once, so the network cards come with the page; later ones wait for the list to
    // settle (a refresh writes its list in one go, a sync may write several times)
    const t = setTimeout(
      () => {
        const n = ++started.current;
        loadPointContext(user, recIds.split(','))
          .then((c) => {
            if (!mounted.current || n < landed.current) return;
            landed.current = n;
            settled.current = true;
            setPointCtx(c);
            writeView<LastDiscover>(lastKey, (l) => ({ ...l, ctx: c, ids: recIds }), {});
            setCtxFailed(false);
          })
          .catch(() => mounted.current && setCtxFailed(true))
          .finally(() => mounted.current && n >= landed.current && setCtxFor(recIds));
      },
      settled.current ? 300 : 0,
    );
    return () => clearTimeout(t);
  }, [user?.id, recIds]);
  const networkLoading = !!recIds && ctxFor !== recIds;
  // while Refresh looks for new people the list on screen stays as it was (what it writes would otherwise trickle in
  // and out of the live list); the new set replaces it in one go when it comes back
  const [frozen, setFrozen] = useState<DiscoverView>();
  // what the last Refresh said, kept under the header until the next one
  const [refreshNote, setRefreshNote] = useState<string>();
  const peopleQ = usePeople(userId ?? undefined);
  const liveView = useLiveQuery(
    () =>
      user && peopleQ
        ? discoverView(
            user,
            new Date(),
            // a failed read is made again inside the view, so the cards still come
            { people: peopleQ.list, ...(ctxFailed ? {} : { pointCtx, readContext: false }) },
          )
        : undefined,
    [user?.id, pointCtx, ctxFailed, peopleQ],
  );
  useEffect(() => {
    if (liveView) writeView<LastDiscover>(lastKey, (l) => ({ ...l, view: liveView }), {});
  }, [liveView, lastKey]);
  const view = frozen ?? liveView ?? last?.view;
  // after a Refresh that brought new people the new set is held whole until the live list shows the same people (its
  // own read of what the network cards say has landed), or a few seconds pass: the cards never come in one by one,
  // and the old set never blinks back while the live list catches up
  const thawFrom = useRef<number>(undefined);
  useEffect(() => {
    const t = thawFrom.current;
    if (t === undefined || !frozen || refreshing.busy) return;
    const thaw = () => {
      thawFrom.current = undefined;
      setFrozen(undefined);
    };
    if (liveView && cardsKey(liveView) === cardsKey(frozen)) {
      thaw();
      return;
    }
    const timer = setTimeout(thaw, Math.max(0, t + 8000 - Date.now()));
    return () => clearTimeout(timer);
  }, [frozen, liveView, refreshing.busy]);
  // what a card says comes from its person's own LinkedIn profile: the ones the server read for search are pulled,
  // then the cards on the page still without one are read once each, the picks at the top first
  const liveKey = liveView && cardsKey(liveView);
  const latest = useRef(liveView);
  latest.current = liveView;
  useEffect(() => {
    if (!user || !liveKey) return;
    let gone = false;
    const t = setTimeout(async () => {
      await refreshProfiles(user.id).catch(() => null);
      const v = latest.current;
      if (gone || !v) return;
      await readCardProfiles(user, [...v.suggestions, ...v.feed], { stop: () => gone }).catch(() => 0);
    }, 1500);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [user?.id, liveKey]);
  const people = peopleQ?.list ?? NOBODY;
  const tcCount =
    useLiveQuery(() => (userId ? db.targetCompanies.where('userId').equals(userId).count() : 0), [userId]) ??
    0;
  // people already in a chat are not recommended again; the empty list says so instead of "nobody matches"
  const inPipeline =
    useLiveQuery(() => (userId ? db.chats.where('userId').equals(userId).count() : 0), [userId]) ?? 0;
  // The update ranks the whole network again, the slowest step this page has (seconds on a big network, ten times
  // the read of the cards). Started with the page, it held back the people already listed: they waited behind it
  // under "Checking your network…". It starts once they are on screen (the first read of what they say landed, or
  // failed), or at once when nobody is listed yet and the update is what is coming.
  const refreshedFor = useRef<string | undefined>(undefined);
  const listedShown = recIdsQ === '' || !!ctxFor || ctxFailed;
  useEffect(() => {
    if (!user || recIdsQ === undefined || !listedShown || refreshedFor.current === user.id) return;
    refreshedFor.current = user.id;
    setUpdating(true);
    recommendationsRefresh(user, new Date(), { batchSize: NETWORK_BATCH })
      .catch(() => undefined)
      .finally(() => mounted.current && setUpdating(false));
  }, [user?.id, recIdsQ === undefined, listedShown]);

  const loadMore = useCallback(async () => {
    if (!user || loading) return;
    setLoading(true);
    try {
      setOutcome(await loadMoreDiscover(user));
    } catch (e) {
      setOutcome({ status: 'error', message: e instanceof Error ? e.message : 'Could not reach LinkedIn.' });
    } finally {
      setLoading(false);
    }
  }, [user, loading]);

  // an Orbit account's LinkedIn is linked on the server (this browser never holds it): the feed loads more from there
  const linked = !!view?.connected || (!!user && isServerUser(user.id));
  // the first page as soon as LinkedIn is ready, when the feed holds few new people
  const firstLoad = useRef(false);
  useEffect(() => {
    if (!linked || !liveView || firstLoad.current) return;
    firstLoad.current = true;
    if (liveView.found.length < 12) void loadMore();
  }, [linked, liveView?.found.length, loadMore]);

  // the next page when the end of the feed comes into view; a load that found nobody new waits for the button
  const { ref: sentinel, inView } = useInView({ rootMargin: '400px 0px', fallbackInView: false });
  const canAutoLoad =
    linked &&
    !!view &&
    !loading &&
    (!outcome || (outcome.status === 'ok' && outcome.added > 0)) &&
    !view.exhausted &&
    !view.limitToday &&
    view.searchesLeft > 0;
  useEffect(() => {
    if (inView && canAutoLoad && firstLoad.current) void loadMore();
  }, [inView, canAutoLoad, loadMore]);

  const searchHits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return (
      people
        .filter(
          (p) =>
            p.isHuman &&
            !p.hiddenAt &&
            (p.displayName.toLowerCase().includes(s) ||
              (p.currentOrganizationRaw ?? '').toLowerCase().includes(s) ||
              (p.currentTitle ?? '').toLowerCase().includes(s)),
        )
        // a cold pitch is still found, after everyone else
        .sort((a, b) => (isColdPitch(a) ? 1 : 0) - (isColdPitch(b) ? 1 : 0))
        .slice(0, 12)
    );
  }, [q, people]);
  // a search for a company (a company page's old link, or a company Orbit knows typed here) where nobody in the
  // network works: the people Orbit finds there on LinkedIn go on top, without being asked
  const companyQ =
    useLiveQuery(async () => {
      const term = q.trim();
      const norm = normalizeCompany(term);
      if (!norm || term.length < 2 || linkIn(term) || !userId) return '';
      const org = await db.organizations.where('nameNormalized').equals(norm).first();
      const tc = await db.targetCompanies
        .where('userId')
        .equals(userId)
        .filter((t) => normalizeCompany(t.nameRaw) === norm)
        .first();
      return org?.name ?? tc?.nameRaw ?? (term === linkedQ.trim() ? term : '');
    }, [q, linkedQ, userId]) ?? '';
  const nobodyThere = useMemo(() => {
    const at = normalizeCompany(companyQ);
    return (
      !!companyQ &&
      !people.some((p) => p.isHuman && !p.hiddenAt && normalizeCompany(p.currentOrganizationRaw) === at)
    );
  }, [companyQ, people]);
  if (!user) return null;

  const start = (personId: string, opts: { skipWarmUp?: boolean } = {}) => {
    const p = people.find((x) => x.id === personId);
    const first = p?.firstName ?? 'them';
    // the card says whether this starts a warm-up or a first message; a search hit does not know yet
    const card = [...(view?.feed ?? []), ...(view?.suggestions ?? [])].find(
      (c): c is NetworkCard => c.kind === 'network' && c.person.id === personId,
    );
    const label = opts.skipWarmUp
      ? `Writing to ${first}…`
      : card?.action === 'warm_up'
        ? `Starting the warm-up with ${first}…`
        : card
          ? `Writing to ${first}…`
          : `Getting the first step ready for ${first}…`;
    return run(actionKey(personId, opts.skipWarmUp ? 'write' : 'start'), label, async () => {
      // Orbit can run the warm-up itself: it starts in one click (the comment waits for the student's OK)
      if (!opts.skipWarmUp && (await orbitRunsWarmUp(user, personId))) {
        await oneClick.start(personId, 'recommendation');
        return;
      }
      const r = await startWarmUpOrOutreach(
        user,
        personId,
        outreachChannelFor(p ?? {}),
        'recommendation',
        opts,
      );
      // the draft opens over the list: the student is still choosing who to meet
      if (r.draft) openDraft(r.draft.id);
      else {
        // stay on the list: the student is still choosing who to meet, and the first step waits in Drafts
        toast.push({
          text: `Warm-up started for ${p?.firstName}. The first step is in Drafts.`,
          tone: 'good',
          ttl: 8000,
          action: { label: 'Open in Drafts', onClick: () => nav(`/inbox?person=${personId}`) },
        });
      }
    });
  };
  const networkH: NetworkHandlers = {
    isBusy,
    isWarming: oneClick.isBusy,
    onStart: (id, opts) => void start(id, opts),
    // the card already names who would introduce them: the request to that person is written here, over the list
    onIntro: (card) =>
      card.introducer && void askIntro(card.introducer.id, card.person.id, card.metrics.reach),
    onToggleSave: async (card) => {
      const r = card.rec;
      if (r.status === 'saved') {
        await unsaveRecommendation(r.id);
        toast.push({
          text: `Unsaved ${card.person.firstName}.`,
          action: { label: 'Undo', onClick: () => void saveRecommendation(r.id) },
        });
        return;
      }
      // saving someone puts them at To contact, with Undo
      const got = await saveRecommendedPerson(user, r.id);
      toast.push({
        text: `Added ${card.person.firstName} to To contact.`,
        tone: 'good',
        ttl: 8000,
        action: { label: 'Undo', onClick: () => void undoSaveRecommendedPerson(r.id, got.chatId) },
      });
    },
    onDismiss: async (card, reason, label) => {
      await dismissRecommendation(user.id, card.rec.id, reason);
      toast.push({
        text: `Removed (${label.toLowerCase()}). Orbit learns from this for the next list.`,
        action: { label: 'Undo', onClick: () => restoreRecommendation(card.rec.id) },
        ttl: 6000,
      });
    },
  };
  const foundH: FoundHandlers = {
    isBusy,
    onAct: (card, action) => {
      const first = card.entry.name.split(/\s+/)[0];
      const label =
        action === 'write'
          ? `Writing to ${first}…`
          : action === 'warm_up'
            ? `Starting the warm-up with ${first}…`
            : `Adding ${first} to To contact…`;
      void run(actionKey(card.id, action), label, async () => {
        // a warm-up Orbit can run: the person is saved first, then it starts in one click
        const sheet = action === 'warm_up' && !!(await autoWarmUpMode(user));
        const r = await actOnFound(user, card.entry.memberId, sheet ? 'save' : action);
        if (!r.ok) {
          toast.push({ text: r.message, tone: 'bad', ttl: 6000 });
          return;
        }
        goHere(card.entry.memberId);
        if (sheet) {
          await oneClick.start(r.personId, 'recommendation');
          return;
        }
        if (action === 'write' && r.draftId) openDraft(r.draftId);
        else if (action === 'intro') nav(`/map?reach=${r.personId}`);
        else if (action === 'warm_up')
          toast.push({
            text: `Warm-up started for ${first}. The first step is in Drafts.`,
            tone: 'good',
            ttl: 8000,
            action: { label: 'Open in Drafts', onClick: () => nav(`/inbox?person=${r.personId}`) },
          });
        // saved is added: they are in People at To contact, and the save can be taken back
        else
          toast.push({
            text: `Added ${first} to To contact.`,
            tone: 'good',
            ttl: 8000,
            action: {
              label: 'Undo',
              onClick: () => {
                setGoneHere((cur) => {
                  const next = new Set(cur);
                  next.delete(card.entry.memberId);
                  return next;
                });
                void undoFoundSave(user, card.entry.memberId, {
                  personId: r.personId,
                  created: r.created,
                  marked: r.marked,
                  chatId: r.chatId,
                  chatAdded: r.chatAdded,
                });
              },
            },
          });
      });
    },
    onDismiss: async (card, reason, label) => {
      await dismissFound(user.id, card.entry.memberId, reason);
      goHere(card.entry.memberId);
      toast.push({
        text: `Removed (${label.toLowerCase()}). Orbit learns from this for the next people it finds.`,
        action: {
          label: 'Undo',
          onClick: () => {
            setGoneHere((cur) => {
              const next = new Set(cur);
              next.delete(card.entry.memberId);
              return next;
            });
            void restoreFound(user.id, card.entry.memberId);
          },
        },
        ttl: 6000,
      });
    },
  };
  // Refresh means a new set: the network first, then new people on LinkedIn (through Orbit's server with an account).
  // The list on screen stays while it looks; when new people come back they replace it, and everyone who was on
  // screen (saved ones aside) moves out for two weeks. When there is nobody new the list stays and the page says why.
  const refresh = () =>
    refreshing.run('refresh', 'Finding new people…', async () => {
      const before = view;
      setFrozen(before);
      setRefreshNote(undefined);
      let r: RefreshOutcome;
      try {
        r = await refreshDiscover(user, shownOf(before), { batchSize: NETWORK_BATCH });
      } catch {
        r = { status: 'failed', reason: 'error' };
      }
      if (r.status === 'new') {
        // the new set, read whole, until the page's own read of the new network cards lands (thaw, below)
        const next = await discoverView(user, new Date()).catch(() => undefined);
        thawFrom.current = Date.now();
        setFrozen(next);
      } else setFrozen(undefined);
      const text = refreshLine(r, isServerUser(user.id));
      setRefreshNote(text);
      toast.push({ text, tone: r.status === 'new' ? 'good' : undefined, ttl: 6000 });
      if (r.status === 'new') window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  const connect = async () => {
    setConnecting(true);
    // before connecting, never after: the first people can be in by the time it answers, and a flag cleared then stayed
    // cleared, so reaching the end of the feed loaded nobody until the page was opened again
    firstLoad.current = false;
    try {
      const r = await connectLinkedInLive(user);
      if (r.ok) {
        toast.push({ text: 'LinkedIn connected. Finding people for you…', tone: 'good' });
      } else toast.push({ text: r.message, tone: r.reason === 'cancelled' ? undefined : 'bad', ttl: 8000 });
    } finally {
      setConnecting(false);
    }
  };

  const humans = people.filter((p) => p.isHuman && !p.hiddenAt).length;
  const missing = { people: humans === 0, goals: !goals?.targetFunctions.length && !tcCount };
  const emptyHint = missing.people
    ? 'Orbit recommends people from your own network, and it is empty so far. Add the people you know of by hand, or import your LinkedIn connections, and recommendations follow.'
    : missing.goals
      ? 'Tell Orbit which functions and companies you are recruiting for, and Discover fills in.'
      : inPipeline
        ? 'Everyone in your network who fits your goals already has a chat with you on the People board. Connect LinkedIn to find people beyond it.'
        : 'Nobody in your network matches your goals yet. Add people at your target companies or connect LinkedIn.';
  const shownHere = (c: DiscoverCard) => c.kind !== 'found' || !goneHere.has(c.entry.memberId);
  const allFeed: DiscoverCard[] = (view?.feed ?? []).filter(shownHere);
  // the sort: the overall score or one score (kept in the address)
  const sortParam = params.get('by');
  const sortBy: FeedSort =
    sortParam === 'match' || sortParam === 'reach' || sortParam === 'odds' ? sortParam : 'best';
  const metricOf = (c: DiscoverCard) => (sortBy === 'best' ? c.metrics.score : c.metrics[sortBy]);
  const feed = sortBy === 'best' ? allFeed : [...allFeed].sort((a, b) => metricOf(b) - metricOf(a));
  const setFilter = (key: 'by', value: string | undefined) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const suggestions = (view?.suggestions ?? []).filter(shownHere);
  const nothing = !!view && !feed.length && !suggestions.length;
  const server = isServerUser(user.id);
  return (
    <div>
      <StepDrawers />
      <PageHeader
        title="Discover"
        actions={
          <IconButton
            icon={RefreshCw}
            label="Refresh"
            spinning={refreshing.isBusy('refresh')}
            disabled={refreshing.isBusy('refresh')}
            onClick={() => void refresh()}
            data-testid="discover-refresh"
          />
        }
      />
      {tabs}
      {refreshing.isBusy('refresh') ? (
        <p className="mb-3 text-[13px] text-ink-3" aria-live="polite" data-testid="discover-refreshing">
          Finding new people…
        </p>
      ) : refreshNote ? (
        <p className="mb-3 text-[13px] text-ink-2" aria-live="polite" data-testid="discover-refresh-note">
          {refreshNote}
        </p>
      ) : null}
      <div className="mb-4 flex flex-wrap gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // plan 23 §4.1: a job link pasted here becomes the plan (a LinkedIn profile is a person, shown below)
            if (e.key === 'Enter' && linkIn(q) && isJobLink(q)) void openJob(q);
          }}
          placeholder="Search your network, or paste a job link"
          aria-label="Search your network, or paste a job link"
          className="w-full @[40rem]:w-80"
          data-testid="discover-search"
        />
        {humans > 1 && (
          // one link, as tall as the search beside it (a button inside a link was two stops for the keyboard);
          // the typed search goes along, so the Map opens on it
          <ButtonLink
            to={q.trim() ? `/map?reach=1&q=${encodeURIComponent(q.trim())}` : '/map?reach=1'}
            className="h-10"
            title="Opens the Map, where you pick a person and see who could introduce you"
          >
            Find an intro on the Map
          </ButtonLink>
        )}
      </div>
      {job?.state === 'reading' && (
        <p className="mb-4 text-[13px] text-ink-3" aria-busy="true">
          Reading the posting and finding who can get you in…
        </p>
      )}
      {job?.state === 'error' && <p className="mb-4 text-[13px] text-ink-2">{job.message}</p>}
      {jobPlan && <TargetPlanCard plan={jobPlan} className="mb-6" reviewHere />}
      <ProfileLinkCard user={user} text={q} className="mb-4" />
      {nobodyThere && (
        <CompanyPeopleFound company={companyQ} className="mb-6" testId="discover-company-people" />
      )}
      {searchHits.length > 0 && (
        <div className="mb-6 border border-line rounded-[var(--radius-card)] divide-y divide-line">
          {searchHits.map((p) => (
            <div key={p.id} className="p-3 flex items-center gap-3">
              <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={30} />
              <div className="min-w-0 flex-1">
                <Link to={`/people/${p.id}`} className="font-medium hover:underline">
                  {p.displayName}
                </Link>
                <LogoText person={p} className="text-[12px] text-ink-3">
                  {p.currentTitle ?? p.currentOrganizationRaw}
                </LogoText>
              </div>
              <StrengthDots v={p.strength} />
              <Button
                size="sm"
                variant="primary"
                loading={isBusy(actionKey(p.id, 'start'))}
                onClick={() => void start(p.id)}
              >
                Start
              </Button>
            </div>
          ))}
        </div>
      )}
      {view && !view.connected && !server && (
        <ConnectPrompt
          available={liveLinkedInAvailable(user)}
          fromFile={fromFile}
          busy={connecting}
          onConnect={connect}
        />
      )}
      {view && <SuggestedRow cards={suggestions} found={foundH} network={networkH} />}
      {!view || (nothing && (updating || loading || networkLoading)) ? (
        <div>
          {!view || updating || networkLoading ? (
            <p className="text-[13px] text-ink-3 mb-3" data-testid="discover-updating">
              Checking your network…
            </p>
          ) : null}
          <div className="grid grid-cols-1 @2xl:grid-cols-2 @4xl:grid-cols-3 gap-3">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
        </div>
      ) : nothing && !view.connected ? (
        <EmptyState
          icon={Compass}
          title="No recommendations yet"
          body={emptyHint}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {/* the two things the message suggests, right here, whatever is missing */}
              <AddPersonButton variant={missing.people || !missing.goals ? 'primary' : 'secondary'} />
              <LinkedInImportButton />
              {missing.goals && (
                <ButtonLink to="/settings/goals" variant={missing.people ? 'secondary' : 'primary'}>
                  Set your goals
                </ButtonLink>
              )}
              {!missing.people && !missing.goals && inPipeline > 0 && (
                <ButtonLink to="/people?view=board" variant="secondary">
                  Open the board
                </ButtonLink>
              )}
            </div>
          }
        />
      ) : (
        <section aria-labelledby="discover-feed-h">
          <h2 id="discover-feed-h" className="sr-only">
            People to meet
          </h2>
          <FeedFilters sort={sortBy} onSort={(s) => setFilter('by', s === 'best' ? undefined : s)} />
          <div
            role="feed"
            aria-busy={loading || networkLoading}
            data-testid="discover-feed"
            className="stagger grid grid-cols-1 @2xl:grid-cols-2 @4xl:grid-cols-3 gap-3 [&>*]:min-w-0"
          >
            {feed.map((c) =>
              c.kind === 'found' ? (
                <FoundCardView key={c.id} card={c} h={foundH} />
              ) : (
                <NetworkCardView key={c.id} card={c} h={networkH} />
              ),
            )}
            {/* placeholders while the network loads only when the feed is empty: below cards already shown they
                would push the load-more trigger out of view as the student scrolls */}
            {((loading && view.connected) || (networkLoading && !view.network.length)) && (
              <>
                <CardSkeleton />
                <CardSkeleton />
              </>
            )}
          </div>
          <div ref={sentinel} className="h-px" aria-hidden />
          <FeedFooter
            connected={view.connected || server}
            loading={loading}
            outcome={outcome}
            exhausted={view.exhausted}
            limitToday={view.limitToday}
            searchesLeft={view.searchesLeft}
            hasQueries={view.hasQueries}
            onMore={loadMore}
          />
        </section>
      )}
    </div>
  );
}

/** LinkedIn is not connected live here: say what connecting adds, and connect in place. */
function ConnectPrompt({
  available,
  fromFile,
  busy,
  onConnect,
}: {
  available: boolean;
  /** the LinkedIn file is in: the people shown are from it, and connecting adds search beyond it */
  fromFile?: boolean;
  busy: boolean;
  onConnect: () => void;
}) {
  return (
    <StateCard
      tone="locked"
      size="inline"
      framed
      icon={Link2}
      title="See people beyond your network"
      body={
        available
          ? fromFile
            ? 'Showing people from your LinkedIn file. Connect LinkedIn to also search people you are not connected to. Nobody is added until you choose them.'
            : 'Connect your LinkedIn and Orbit finds new people who fit your goals, with mutual connections and alumni first. Nobody is added until you choose them.'
          : 'Live LinkedIn is not switched on in this copy of Orbit yet. Until then, Discover ranks the people you already have.'
      }
      action={
        available
          ? {
              label: 'Connect LinkedIn',
              onClick: onConnect,
              loading: busy,
              testId: 'discover-connect-button',
            }
          : undefined
      }
      busy={busy}
      className="mb-6 !rounded-[var(--radius-card)] !p-4"
      testId="discover-connect"
    />
  );
}

/** The end of the feed: more on request, or why there is no more today. */
function FeedFooter({
  connected,
  loading,
  outcome,
  exhausted,
  limitToday,
  searchesLeft,
  hasQueries,
  onMore,
}: {
  connected: boolean;
  loading: boolean;
  outcome?: LoadMoreOutcome;
  exhausted: boolean;
  limitToday: boolean;
  searchesLeft: number;
  hasQueries: boolean;
  onMore: () => void;
}) {
  // only people with a specific reason to meet them are shown: the end of the list says so instead of padding it
  if (!connected) return null;
  const line = (text: string, testId: string, action?: ReactNode) => (
    <div className="mt-6 flex flex-col items-center gap-2 text-center" data-testid={testId}>
      {text && <p className="text-[13px] text-ink-3 max-w-md">{text}</p>}
      {action}
    </div>
  );
  // why the feed stops here: one composed state each (the shared StateCard), under the people already shown
  const end = (p: {
    tone: StateTone;
    icon?: LucideIcon;
    title: string;
    body: string;
    testId: string;
    action?: StateAction;
  }) => <StateCard size="page" className="mt-2 !py-8" {...p} />;
  if (loading) return <GhostMore busy testId="discover-loading" />;
  if (!hasQueries || outcome?.status === 'no_queries')
    return end({
      tone: 'empty',
      icon: Compass,
      title: 'Tell Orbit what you are recruiting for',
      body: 'Add the roles and companies you want, and it finds people who fit.',
      testId: 'discover-no-goals',
      action: { label: 'Set your goals', to: '/settings/goals' },
    });
  if (limitToday || outcome?.status === 'limit')
    return end({
      tone: 'limit',
      title: 'LinkedIn searches are used up for today',
      body: 'More people tomorrow.',
      testId: 'discover-limit',
    });
  if (searchesLeft <= 0 || outcome?.status === 'budget')
    return end({
      tone: 'limit',
      icon: Check,
      title: "That is today's new people",
      body: 'More tomorrow.',
      testId: 'discover-tomorrow',
    });
  if (exhausted || outcome?.status === 'exhausted')
    return end({
      tone: 'empty',
      icon: Check,
      title: 'That is everyone Orbit found for your goals',
      body: 'Add target companies or roles for more.',
      testId: 'discover-exhausted',
      action: { label: 'Edit your goals', to: '/settings/goals', look: 'secondary' },
    });
  if (outcome?.status === 'error')
    return end({
      tone: 'problem',
      title: 'Could not load more people',
      body: outcome.message,
      testId: 'discover-error',
      action: { label: 'Try again', onClick: onMore, look: 'secondary', testId: 'discover-retry' },
    });
  return (
    <div data-testid="discover-more">
      {outcome?.status === 'ok' &&
        outcome.added === 0 &&
        line('No one new on that page.', 'discover-none-new')}
      <GhostMore onClick={onMore} testId="discover-load-more" />
    </div>
  );
}

/**
 * The end of the feed as one more card to come: a faint outline that drifts around it and "Load more people" in the
 * middle. Pressed (or reached by scrolling), it breathes with "Finding more people" until the next cards land.
 */
function GhostMore({ busy, onClick, testId }: { busy?: boolean; onClick?: () => void; testId: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy}
      className={cx(
        'group relative mt-3 flex h-20 w-full items-center justify-center rounded-[var(--radius-card)] text-[13.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/15',
        busy ? 'ghost-tile cursor-default text-ink-3' : 'text-ink-2 hover:bg-canvas-2 hover:text-ink',
      )}
      data-testid={testId}
    >
      <svg
        className="ghost-outline pointer-events-none absolute inset-0 h-full w-full overflow-visible text-line"
        aria-hidden
      >
        <rect
          x="0.5"
          y="0.5"
          rx="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          style={{ width: 'calc(100% - 1px)', height: 'calc(100% - 1px)' }}
        />
      </svg>
      <span className="relative inline-flex items-center gap-2">
        {busy ? (
          <RefreshCw size={14} className="animate-spin motion-reduce:animate-none" aria-hidden />
        ) : (
          <Plus size={14} className="transition-transform duration-200 group-hover:rotate-90" aria-hidden />
        )}
        {busy ? 'Finding more people' : 'Load more people'}
      </span>
    </button>
  );
}
