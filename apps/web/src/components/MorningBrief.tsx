import type { OutboundMessage, Person, User } from '@orbit/core';
import { inNewDays } from '@orbit/core/profile';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, ExternalLink, Minus, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { markWarmUpAction, redraftOnceKnown } from '../engine/brief';
import { composeDraft } from '../engine/drafts';
import { runEnrichment } from '../engine/enrichment';
import {
  deckHasSomething,
  hasPeopleToBrief,
  localDay,
  type MorningDeck,
  type MorningMove,
  markMorningSeen,
  morningDeck,
  morningDue,
} from '../engine/morning';
import {
  extrasHaveNews,
  type MorningExtras,
  type MorningReply,
  morningExtras,
  NO_EXTRAS,
} from '../engine/morningExtras';
import { photoWanted } from '../engine/photoSignals';
import { dismissHint } from '../engine/settings';
import { useSession } from '../state/session';
import { Avatar, Button, cx, useToast } from '../ui';
import { DeckLayer, useDeckFocus, useDeckKeys, useDeckSwipe } from '../ui/Deck';
import { runApproval } from './approve';
import { CompanyLogo } from './CompanyLogo';
import { DraftEditor } from './DraftEditor';
import { ELO_INTRO_HINT, type EloIntroStep, eloIntroSteps, wantsEloIntro } from './eloIntro';
import { useFirstStepsDone } from './firstSteps';
import { PersonNameLink } from './MergePair';
import { type MorningLine, publishMorningLine } from './MorningDock';
import { EloIntroSlide, EloSlide, EndSlide, MedalsSlide, RepliesSlide } from './MorningSlides';
import { onOpenMorningBrief } from './morningAsk';
import { useOpenPrep } from './people/PrepHost';

/** The people slide shows this many to reach out to. */
export const MORNING_PEOPLE = 2;

type SlideKind = 'overview' | 'elo' | 'medals' | 'replies' | 'people' | 'done';
/** `intro`: one of the slides that say what the ELO is, the first time it is shown */
type Slide = { kind: SlideKind; intro?: EloIntroStep };

/** The deck and what the brief adds to it, read together. */
type Brief = { deck: MorningDeck; extras: MorningExtras; eloIntro?: EloIntroStep[] };
async function buildBrief(user: User): Promise<Brief> {
  const now = new Date();
  const [deck, extras, settings] = await Promise.all([
    morningDeck(user),
    morningExtras(user.id).catch(() => NO_EXTRAS),
    db.settings.get(user.id).catch(() => undefined),
  ]);
  // settled once, here: the slides stay in this brief after they are marked as seen
  const eloIntro =
    extras.elo && wantsEloIntro(user, settings, now)
      ? eloIntroSteps(extras.elo.elo, inNewDays(user.createdAt, now))
      : undefined;
  return { deck, extras, eloIntro };
}
/** Two people to reach out to: someone added and not written to yet, or Discover's best picks. */
export function peopleToReach(deck: Pick<MorningDeck, 'moves'>): MorningMove[] {
  return deck.moves.filter((m) => m.kind === 'reach_out' || m.kind === 'write').slice(0, MORNING_PEOPLE);
}
function slidesOf({ deck, extras, eloIntro }: Brief): Slide[] {
  // an account with nobody in it has one step: what to do first
  if (deck.peopleCount === 0) return [{ kind: 'overview' }];
  return [
    { kind: 'overview' },
    // the first time, what it is and the ranks there are, in place of yesterday's change
    ...(eloIntro?.map((intro) => ({ kind: 'elo' as const, intro })) ??
      (extras.elo ? [{ kind: 'elo' as const }] : [])),
    ...(extras.medals.length ? [{ kind: 'medals' as const }] : []),
    ...(extras.replies.length ? [{ kind: 'replies' as const }] : []),
    ...(peopleToReach(deck).length ? [{ kind: 'people' as const }] : []),
    { kind: 'done' },
  ];
}

/** A step the line on Home counts; the ELO's first slides are one. */
const inTheLine = (s: Slide) => s.kind !== 'overview' && s.kind !== 'done';

/**
 * A deck waiting as a pill outlives a reload of the tab: which day, and which step it was on. Only this tab's session;
 * losing it only loses the pill.
 */
const PILL_KEY = 'orbit:morning-pill';
/** A brief with nothing to say is worked out again after this long. */
const EMPTY_AGAIN_MS = 10 * 60_000;
type SavedPill = { userId: string; day: string; step: SlideKind; away: boolean };
function readPill(): SavedPill | undefined {
  try {
    return (JSON.parse(sessionStorage.getItem(PILL_KEY) ?? 'null') as SavedPill | null) ?? undefined;
  } catch {
    return undefined;
  }
}
function writePill(x: SavedPill | undefined): void {
  try {
    if (x) sessionStorage.setItem(PILL_KEY, JSON.stringify(x));
    else sessionStorage.removeItem(PILL_KEY);
  } catch {}
}

/**
 * The morning brief: once a day, after the brief time, a deck in the middle of the screen (a sheet from the bottom on a
 * phone). Click, swipe or use the arrow keys to move through it, one idea a step:
 * 1. the day at a glance (the week's pace and the numbers),
 * 2. how the personal ELO moved yesterday and what moved it (the first time: what it is, over a few slides),
 * 3. the medals earned since yesterday,
 * 4. the people who wrote back and are waiting, each with an answer Orbit already wrote, sent right there,
 * 5. two people to reach out to, picked for the student's goal, written to right there,
 * 6. the end, with what got done.
 * A step with nothing to say is left out.
 *
 * It opens by itself at most once a day (the day is kept the moment it opens, so a reload never brings it back), only
 * on Home, and only when Orbit was opened on Home: a student who followed a link to a page is never covered by it
 * (PL-42). Put away, or not opened because they came by a link, it waits as one line on Home (MorningDock). A button in
 * the deck that opens another page says so, and a line on that one page brings the student back to the same step.
 */
export function MorningBrief() {
  const { user, userId, settings } = useSession();
  const { pathname } = useLocation();
  const nav = useNavigate();
  const [mode, setMode] = useState<'hidden' | 'open' | 'pill'>('hidden');
  const [brief, setBrief] = useState<Brief>();
  const [i, setI] = useState(0);
  // what got done inside the deck, for the last step
  // the student went to another page from the deck: the line says it brings them back
  const [away, setAway] = useState(false);
  // a new student meets Orbi first: the walkthrough, then its questions
  const firstDone = useFirstStepsDone();
  const setUp = !!user?.onboardingCompletedAt && !pathname.startsWith('/onboarding');
  // opening by itself waits for those; opened by the student, it shows
  const ready = setUp && firstDone;
  // put away once in this visit: it never comes back by itself before tomorrow, even before the saved day loads
  const putAway = useRef(false);
  const openedOnHome = useRef(pathname === '/');
  const now = useRef(pathname);
  now.current = pathname;
  // today's brief is due and waiting to be asked for (they came by a link): Home says so, quietly
  const [due, setDue] = useState(false);
  const dueNow = useRef(due);
  dueNow.current = due;
  // when a brief was last worked out and had nothing to say
  const emptyAt = useRef(0);
  const awayFrom = useRef(pathname);
  const [awayAt, setAwayAt] = useState<string>();
  const ref = useRef<HTMLElement>(null);

  // one build at a time: the morning's own check and a tap can both open it
  const opening = useRef(false);
  const open = useCallback(
    async (byItself = false, built?: Brief) => {
      if (!user || opening.current) return;
      opening.current = true;
      try {
        writePill(undefined);
        setDue(false);
        // opened by itself: today is used up now, so a reload or a second tab never opens it again
        if (byItself) await markMorningSeen(user.id).catch(() => undefined);
        setBrief(built ?? (await buildBrief(user)));
        setI(0);
        setAway(false);
        setAwayAt(undefined);
        setMode('open');
      } finally {
        opening.current = false;
      }
    },
    [user],
  );

  // a pill from before a reload comes back as a pill, on the step it was on
  const restored = useRef(false);
  useEffect(() => {
    if (!ready || !user || restored.current) return;
    restored.current = true;
    const saved = readPill();
    if (!saved || saved.userId !== user.id || saved.day !== localDay(new Date())) return;
    putAway.current = true;
    void buildBrief(user).then((b) => {
      const at = slidesOf(b).findIndex((x) => x.kind === saved.step);
      setBrief(b);
      setI(Math.max(0, at));
      setAway(saved.away);
      setAwayAt(undefined);
      setMode('pill');
    });
  }, [ready, user]);

  // everyone in the deck: their photo links are refreshed before their step comes up, and the people to write to whose
  // role Orbit does not know yet are looked up, so each line can say what they do
  useEffect(() => {
    if (!brief || !user || mode === 'hidden') return;
    const picks = peopleToReach(brief.deck);
    const ids = [
      ...new Set([...brief.extras.replies.map((r) => r.personId), ...picks.map((m) => m.personId)]),
    ];
    const release = [...ids].reverse().map((id) => photoWanted(id));
    const unknown = picks
      .map((m) => brief.deck.people[m.personId])
      .filter((p): p is Person => !!p && !p.currentTitle && !p.currentOrganizationRaw && !p.headline)
      .map((p) => p.id);
    if (unknown.length) void runEnrichment(user, { only: unknown, reason: 'view' }).catch(() => undefined);
    return () => {
      for (const r of release) r();
    };
  }, [brief, user, mode]);

  // once a day, after the brief time: checked on load and every few minutes while the app is open
  useEffect(() => {
    if (!ready || mode !== 'hidden' || !settings || putAway.current) return;
    // a browser driven by tests only gets it when the test asks (`__ORBIT_MORNING__`), so it covers nothing else
    const g = globalThis as { __ORBIT_MORNING__?: unknown };
    const automated = typeof navigator !== 'undefined' && navigator.webdriver && g.__ORBIT_MORNING__ !== 'on';
    if (automated) return;
    let live = true;
    const check = () => {
      if (document.hidden || !userId || !morningDue(settings, new Date(), user)) return;
      // nobody in the account yet: there is nothing to brief on, so it stays shut until there is
      // the brief is worked out from most of what Orbit knows: once it is due it is not worked out again, and one with
      // nothing in it is looked at again after a while, not on every return to the tab
      if (dueNow.current || Date.now() - emptyAt.current < EMPTY_AGAIN_MS) return;
      void hasPeopleToBrief(userId).then(async (some) => {
        if (!live || !some || !user) return;
        const built = await buildBrief(user);
        if (!live) return;
        if (!(deckHasSomething(built.deck) || extrasHaveNews(built.extras))) {
          emptyAt.current = Date.now();
          return;
        }
        // never under the walkthrough, where it would be used up unseen
        const covered = !!document.querySelector('.walk-host[role="dialog"]');
        if (openedOnHome.current && now.current === '/' && !covered) void open(true, built);
        else setDue(true);
      });
    };
    check();
    const t = setInterval(check, 5 * 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      live = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', check);
    };
  }, [ready, mode, settings, open, userId, user]);

  // Settings or the palette ask for it: a deck waiting as a pill comes back where it was, otherwise a fresh one
  useEffect(() => {
    const onAsk = () => {
      if (mode === 'open' && brief) return;
      if (mode === 'pill' && brief) {
        setAway(false);
        setAwayAt(undefined);
        setMode('open');
      } else void open();
    };
    return onOpenMorningBrief(onAsk);
  }, [open, mode, brief]);

  const slides: Slide[] = brief ? slidesOf(brief) : [];
  const go = useCallback((to: number) => setI(Math.max(0, Math.min(slides.length - 1, to))), [slides.length]);
  // the day is saved before the card goes, so leaving the page right after never loses it
  const close = useCallback(async () => {
    putAway.current = true;
    writePill(undefined);
    if (userId) await markMorningSeen(userId).catch(() => undefined);
    setMode('hidden');
  }, [userId]);
  const minimize = useCallback(
    (toPage = false) => {
      putAway.current = true;
      if (userId) void markMorningSeen(userId);
      awayFrom.current = now.current;
      setAwayAt(undefined);
      setAway(toPage);
      setMode('pill');
    },
    [userId],
  );
  /** Go to another page of Orbit; the deck waits as a line that brings the student back to this step. */
  const leave = useCallback(
    (to?: string) => {
      minimize(true);
      if (to) nav(to);
    },
    [minimize, nav],
  );
  const resume = () => {
    setAway(false);
    setAwayAt(undefined);
    setMode('open');
  };
  useEffect(() => {
    if (mode !== 'pill' || !away) return;
    if (awayAt === undefined) {
      if (pathname !== awayFrom.current) setAwayAt(pathname);
    } else if (pathname !== awayAt) {
      setAway(false);
      setAwayAt(undefined);
    }
  }, [mode, away, awayAt, pathname]);

  useDeckFocus(ref, mode === 'open', i);

  const slide = slides[i];
  const next = () => go(i + 1);
  // told once: the last of the ELO's first slides was reached
  const introDone = mode === 'open' && !!slide?.intro && slide.intro === brief?.eloIntro?.at(-1);
  useEffect(() => {
    if (introDone && userId) void dismissHint(userId, ELO_INTRO_HINT).catch(() => undefined);
  }, [introDone, userId]);
  useEffect(() => {
    if (mode !== 'pill' || !user || !slide) return;
    writePill({ userId: user.id, day: localDay(new Date()), step: slide.kind, away });
  }, [mode, away, slide, user]);
  useDeckKeys(ref, { open: mode === 'open', i, go, onEscape: () => minimize() });
  const swipe = useDeckSwipe(i, go);

  // The way back is one line in the page's own column (MorningDock), never a box on top of the page (V-10)
  const lineKind: MorningLine['kind'] | undefined = (() => {
    if (!ready || !user) return undefined;
    if (mode === 'hidden') return due && pathname === '/' ? 'link' : undefined;
    if (mode !== 'pill' || !brief || !slide) return undefined;
    if (!away) return pathname === '/' ? 'link' : undefined;
    return (awayAt !== undefined ? pathname === awayAt : pathname === awayFrom.current) ? 'back' : undefined;
  })();
  const lineActs = useRef({ click: () => {}, close: () => {} });
  lineActs.current = {
    click: mode === 'hidden' ? () => void open() : resume,
    close: () => void close(),
  };
  // how many steps the line can promise: the replies and people waiting, the ELO and medals
  const started = mode === 'pill' && i > 0;
  const stepsLeft = brief
    ? new Set(slides.filter((s, k) => inTheLine(s) && (!started || k >= i)).map((s) => s.kind)).size
    : 0;
  const stepsTotal = new Set(slides.filter(inTheLine).map((s) => s.kind)).size;
  const replyKey = brief ? brief.extras.replies.map((r) => r.personId).join(',') : '';
  useEffect(() => {
    publishMorningLine(
      lineKind
        ? {
            kind: lineKind,
            onClick: () => lineActs.current.click(),
            onClose: lineKind === 'back' ? () => lineActs.current.close() : undefined,
            steps: stepsLeft,
            total: stepsTotal,
            started,
            replyIds: replyKey ? replyKey.split(',') : undefined,
          }
        : null,
    );
    return () => publishMorningLine(null);
  }, [lineKind, stepsLeft, stepsTotal, started, replyKey]);
  if (!setUp || !user || mode !== 'open' || !brief || !slide) return null;
  const { deck, extras } = brief;
  // the number on Drafts in the sidebar
  const draftsReady = deck.messagesWaiting ?? 0;
  return (
    <DeckLayer
      deckRef={ref}
      label="Morning brief"
      testId="morning-brief"
      layerTestId="morning-layer"
      backdropTestId="morning-backdrop"
      step={slide.kind}
      onBackdrop={() => minimize()}
      swipe={swipe}
    >
      {slide.kind === 'overview' && deck.peopleCount > 0 && <Sky />}
      {slide.kind === 'done' && <Sky up />}
      <header className="relative px-4 md:px-5 pt-2.5 md:pt-4 pb-2 flex items-center gap-2">
        <Progress slides={slides} i={i} />
        <button
          onClick={() => minimize()}
          className="w-8 h-8 rounded-full inline-flex items-center justify-center text-ink-3 hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label="Minimize. It waits on Home"
          title="Minimize (Esc). It waits on Home"
          data-testid="morning-minimize"
        >
          <Minus size={16} />
        </button>
        <button
          onClick={() => void close()}
          className="w-8 h-8 rounded-full inline-flex items-center justify-center text-ink-3 hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label="Close the morning brief until tomorrow"
          title="Close until tomorrow"
          data-testid="morning-close"
        >
          <X size={16} />
        </button>
      </header>
      <div
        className="relative px-5 md:px-6 pb-4 flex-1 min-h-0 overflow-y-auto scroll-thin flex flex-col"
        // the ELO's first slides are one scene: its string winds from rank to rank, so they stay on the page
        key={slide.intro ? 'elo-intro' : i}
      >
        {/* every step fills the panel, so its last line sits at the bottom rather than leaving a gap */}
        <div className="fade-up flex-1 flex flex-col">
          {slide.kind === 'overview' && (
            <Overview
              deck={deck}
              replies={extras.replies}
              toReach={peopleToReach(deck).length}
              draftsReady={draftsReady}
              onLeave={leave}
            />
          )}
          {slide.intro && <EloIntroSlide step={slide.intro} />}
          {slide.kind === 'elo' && !slide.intro && extras.elo && <EloSlide elo={extras.elo} />}
          {slide.kind === 'medals' && <MedalsSlide medals={extras.medals} />}
          {slide.kind === 'replies' && (
            <RepliesSlide replies={extras.replies} user={user} onSent={() => undefined} onLeave={leave} />
          )}
          {slide.kind === 'people' && (
            <PeopleSlide deck={deck} user={user} onLeave={leave} onWritten={() => undefined} />
          )}
          {slide.kind === 'done' && <EndSlide comingUp={extras.comingUp} onClose={() => void close()} />}
        </div>
      </div>
      <footer
        className={cx(
          'px-3 md:px-4 py-3 border-t border-line-2 flex items-center gap-2 min-h-[60px]',
          slides.length === 1 && 'hidden',
        )}
      >
        <button
          onClick={() => go(i - 1)}
          disabled={i === 0}
          className="w-9 h-9 shrink-0 rounded-full inline-flex items-center justify-center text-ink-2 hover:bg-canvas-2 disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label="Back"
          title="Back (←)"
          data-testid="morning-back"
        >
          <ChevronLeft size={17} />
        </button>
        <span className="flex-1 text-center text-[12px] text-ink-3 tabular" aria-hidden>
          {i + 1} / {slides.length}
        </span>
        {slide.kind !== 'done' && (
          <Button
            size="sm"
            variant="primary"
            className="shrink-0"
            onClick={next}
            data-testid="morning-next"
            data-primary="true"
            title="Next (→)"
          >
            {slide.kind === 'overview'
              ? 'Start'
              : slide.kind === 'replies' || slide.kind === 'people'
                ? 'Done'
                : 'Next'}
            <ChevronRight size={14} />
          </Button>
        )}
      </footer>
    </DeckLayer>
  );
}

/** One segment per step, like stories. */
function Progress({ slides, i }: { slides: Slide[]; i: number }) {
  return (
    <div
      className="flex-1 flex gap-1"
      role="progressbar"
      aria-label="Morning brief progress"
      aria-valuemin={1}
      aria-valuemax={slides.length}
      aria-valuenow={i + 1}
      aria-valuetext={`Step ${i + 1} of ${slides.length}`}
      data-testid="morning-progress"
    >
      {slides.map((x, k) => (
        <span
          key={x.intro ? `elo-${x.intro.rank}` : x.kind}
          className="h-[3px] flex-1 rounded-full bg-line overflow-hidden"
        >
          <span
            className={cx(
              'block h-full rounded-full transition-[width] duration-500 ease-out',
              k <= i ? 'bg-ink' : 'bg-transparent',
            )}
            style={{ width: k <= i ? '100%' : '0%' }}
          />
        </span>
      ))}
    </div>
  );
}

/** Two people worth writing to today, side by side, each written to right there. */
function PeopleSlide({
  deck,
  user,
  onLeave,
  onWritten,
}: {
  deck: MorningDeck;
  user: User;
  onLeave: (to?: string) => void;
  onWritten: (name: string) => void;
}) {
  const picks = peopleToReach(deck);
  return (
    <div className="flex-1 flex flex-col" data-testid="morning-people">
      <h2 className="text-[26px] font-normal tracking-[-0.025em] leading-tight mt-2">
        {picks.length === 1
          ? 'One worth a hello'
          : `${picks.length === 2 ? 'Two' : picks.length} worth a hello`}
      </h2>
      <ul
        className={cx('flex-1 grid mt-4 content-stretch', picks.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}
      >
        {picks.map((m, k) => (
          <MoveRow
            key={m.id}
            m={m}
            user={user}
            known={deck.people[m.personId]}
            onLeave={onLeave}
            onWritten={onWritten}
            delay={k * 0.12}
            column
            leading={k === 0}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * The brief's sky: it fades in from the white top of the panel, a sun rising behind two hills, and back to white. The
 * first card has the sun coming up; on the last one (`up`) it has cleared the hills.
 */
function Sky({ up }: { up?: boolean }) {
  const sun = up ? { cx: 280, cy: 158 } : { cx: 410, cy: 282 };
  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-0 h-[300px] md:h-[330px] overflow-hidden rounded-t-[24px]"
      style={{
        background: 'linear-gradient(180deg,#fff 0%,#fbf6ee 30%,#f6eee1 72%,#fff 100%)',
        // no edge where the sky meets the card: the last stretch fades out
        maskImage: 'linear-gradient(180deg,#000 80%,transparent)',
        WebkitMaskImage: 'linear-gradient(180deg,#000 80%,transparent)',
      }}
      data-testid="morning-sky"
      data-sun={up ? 'up' : 'rising'}
      aria-hidden
    >
      <svg
        viewBox="0 0 560 330"
        preserveAspectRatio="xMidYMax slice"
        className="absolute inset-0 w-full h-full mb-fade"
      >
        <defs>
          <linearGradient id="mb-sky-fade" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset="1" stopColor="#fff" stopOpacity="1" />
          </linearGradient>
        </defs>
        <g className="mb-rise">
          <circle {...sun} r="100" fill="#f3dcb0" opacity=".75" />
          <circle {...sun} r="66" fill="#eec27a" opacity=".85" />
          <circle {...sun} r="42" fill="#e8a03c" />
        </g>
        <path d="M0 284 Q140 246 280 268 T560 258 V330 H0Z" fill="#e3ebe3" />
        <path d="M0 300 Q120 284 260 294 T560 290 V330 H0Z" fill="#d2e0d4" />
        <rect x="0" y="262" width="560" height="68" fill="url(#mb-sky-fade)" />
      </svg>
    </div>
  );
}

/** "Caleb", "Caleb and Hannah", "Caleb, Hannah and Marcus" */
const namesLine = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

function Overview({
  deck,
  replies,
  toReach,
  draftsReady,
  onLeave,
}: {
  deck: MorningDeck;
  replies: MorningReply[];
  toReach: number;
  draftsReady: number;
  onLeave: (to?: string) => void;
}) {
  const ids = replies.map((r) => r.personId);
  const people = useLiveQuery(() => db.people.bulkGet(ids), [ids.join()]);
  const wrote = (people ?? []).filter((p): p is Person => !!p);
  // nobody in the account yet: no zeros to read, just what to do first, one button each
  if (deck.peopleCount === 0)
    return (
      <div data-testid="morning-overview" data-empty="true">
        <div className="text-[12.5px] text-ink-3 mt-2">{deck.dateLabel}</div>
        <h2 className="text-[26px] font-normal tracking-[-0.02em] leading-tight mt-0.5">{deck.greeting}</h2>
        <p className="text-[14px] text-ink-2 mt-2" data-testid="morning-headline">
          {deck.headline}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => onLeave('/people')} data-testid="morning-add-people">
            Add your first person <ArrowUpRight size={14} />
          </Button>
          <Button onClick={() => onLeave('/settings/integrations')} data-testid="morning-import">
            Import your LinkedIn connections <ArrowUpRight size={14} />
          </Button>
        </div>
      </div>
    );
  const rest = [
    toReach ? `${toReach} ${toReach === 1 ? 'person' : 'people'} to reach` : '',
    // said once: the big line already counts the messages when that is what it is about
    draftsReady && (wrote.length > 0 || deck.stats.chatsToday > 0 || deck.stats.replies > 0)
      ? `${draftsReady} ${draftsReady === 1 ? 'draft' : 'drafts'} ready`
      : '',
  ].filter(Boolean);
  return (
    <div className="flex-1 flex flex-col min-h-[440px]" data-testid="morning-overview">
      <div className="text-[13px] text-ink-2 mt-1">{deck.dateLabel}</div>
      <h2 className="text-[32px] md:text-[34px] font-normal tracking-[-0.03em] leading-tight mt-1">
        {deck.greeting}
      </h2>
      <div className="flex-1 flex flex-col justify-end pb-3 pt-[150px] md:pt-[170px]">
        {wrote.length > 0 ? (
          <>
            <span className="flex" data-testid="morning-wrote-faces">
              {wrote.map((p, k) => (
                <span
                  key={p.id}
                  className="mb-pop flex rounded-full ring-2 ring-canvas"
                  style={{ marginLeft: k ? -16 : 0, animationDelay: `${0.2 + k * 0.08}s` }}
                >
                  <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={56} />
                </span>
              ))}
            </span>
            <p
              className="text-[26px] md:text-[30px] tracking-[-0.03em] leading-[1.15] mt-4"
              data-testid="morning-headline"
            >
              {namesLine(wrote.map((p) => p.firstName))} wrote back
            </p>
          </>
        ) : (
          <p
            className="text-[26px] md:text-[30px] tracking-[-0.03em] leading-[1.15]"
            data-testid="morning-headline"
          >
            {deck.headline}
          </p>
        )}
        {rest.length > 0 && (
          <p className="text-[15px] md:text-[16px] text-ink-2 mt-2.5">{rest.join(' · ')}</p>
        )}
      </div>
    </div>
  );
}

/** One person to reach out to, written to right there (a warm-up is an option on the draft). */
function MoveRow({
  m,
  user,
  known,
  onLeave,
  onWritten,
  delay = 0,
  column = false,
  leading = false,
}: {
  m: MorningMove;
  user: User;
  known?: Person;
  onLeave: (to?: string) => void;
  onWritten?: (name: string) => void;
  delay?: number;
  /** one of two side by side: a big photo over the name, centered (a draft opens across both) */
  column?: boolean;
  /** the left one of the two: no line before it */
  leading?: boolean;
}) {
  const toast = useToast();
  const person = useLiveQuery(() => db.people.get(m.personId), [m.personId], known);
  // what they do, so a line about someone new says who they are
  const role = person
    ? [person.currentTitle, person.currentOrganizationRaw].filter(Boolean).join(' at ') || person.headline
    : undefined;
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'composing' | 'done'>('idle');
  const [doneText, setDoneText] = useState('');
  const [draftId, setDraftId] = useState<string>();
  const [opened, setOpened] = useState(false);
  const draft = useLiveQuery(() => (draftId ? db.outbound.get(draftId) : undefined), [draftId]);
  const first = person?.firstName ?? 'them';
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      // a failed draft says so, rather than the button going quiet
      toast.push({
        text: e instanceof Error && e.message ? e.message : "That didn't work. Try again.",
        tone: 'bad',
      });
    } finally {
      setBusy(false);
    }
  };
  const write = () =>
    act(async () => {
      // someone whose LinkedIn Orbit has not read yet: the draft opens now, and once the read is in it opens on what
      // they do rather than asking the student why them
      const known = role ? undefined : roleWithin(user, m.personId, 6000);
      const r = await composeDraft(user, m.personId, 'outreach');
      if (r.kind === 'draft') {
        if (known) redraftOnceKnown(user, r.draft, known);
        setDraftId(r.draft.id);
        setPhase('composing');
      } else
        toast.push({
          text: `Orbit has no email or LinkedIn for ${first} yet. Add one on their page and try again.`,
          action: { label: 'Open their page', onClick: () => onLeave(m.href) },
        });
    });
  const approve = async (d: OutboundMessage, body: string, subject?: string) => {
    setBusy(true);
    try {
      const err = await runApproval(user, d, body, subject, toast, person?.firstName);
      if (!err) {
        setDoneText(`Sent to ${first}.`);
        setPhase('done');
        onWritten?.(first);
      }
      return err;
    } finally {
      setBusy(false);
    }
  };
  const openPrep = useOpenPrep();
  let button: ReactNode = null;
  if (phase === 'idle') {
    if (m.kind === 'prep')
      button = (
        <Button
          size="sm"
          onClick={() => {
            // this deck waits as a pill while the prep deck opens over the page underneath
            onLeave();
            if (person) openPrep(person.id);
            else onLeave(m.href);
          }}
          title="Opens their prep. This brief waits at the bottom of the screen"
          data-testid="morning-move-action"
          data-effect="page"
        >
          Open prep <ArrowUpRight size={13} />
        </Button>
      );
    else if (m.kind === 'warm_up')
      button = opened ? (
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          data-testid="morning-move-done"
          onClick={() =>
            act(async () => {
              await markWarmUpAction(user.id, m.chatId!, m.actionId!, true);
              setDoneText('Logged. The next step shows on its day.');
              setPhase('done');
            })
          }
        >
          <Check size={13} /> Mark done
        </Button>
      ) : (
        <a
          href={m.url}
          target="_blank"
          rel="noreferrer noopener"
          onClick={() => setOpened(true)}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[13px] font-medium bg-canvas text-ink border border-line shadow-[var(--shadow-pill)] hover:bg-canvas-2"
          title="Opens LinkedIn in a new tab. This stays open"
          data-testid="morning-move-action"
          data-effect="tab"
        >
          Open LinkedIn <ExternalLink size={12} />
        </a>
      );
    else
      button = (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => void write()}
          data-testid="morning-move-action"
          data-effect="compose"
          title="Orbit drafts it here. Nothing is sent until you approve it"
        >
          {busy ? 'Drafting' : 'Write'}
        </Button>
      );
  }
  const wide = phase === 'composing';
  // the company is already written under the name: "At Linear, on your list" says only "On your list"
  const org = person?.currentOrganizationRaw;
  const reason = (
    org && m.short?.startsWith(`At ${org}`)
      ? m.short.slice(`At ${org}`.length).replace(/^[,\s]+/, '')
      : m.short
  )?.replace(/^./, (c) => c.toUpperCase());
  if (column && !wide)
    return (
      <li
        className={cx(
          'mb-pop flex flex-col items-center justify-center text-center px-3 py-6 min-w-0',
          !leading && 'border-l border-line-2',
        )}
        style={{ animationDelay: `${delay}s` }}
        data-testid="morning-move"
        data-kind={m.kind}
      >
        {person ? (
          <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={112} />
        ) : (
          <span className="w-28 h-28 rounded-full bg-canvas-2" />
        )}
        <span className="mt-4 text-[18px] md:text-[19px] font-medium tracking-[-0.01em] max-w-full truncate">
          {person ? (
            <PersonNameLink person={person} onNavigate={() => onLeave()} testId="morning-move-name" />
          ) : (
            m.text
          )}
        </span>
        {person?.currentTitle && (
          <span
            className="text-[14px] text-ink-2 mt-0.5 max-w-full line-clamp-2"
            data-testid="morning-move-role"
          >
            {person.currentTitle}
          </span>
        )}
        {person?.currentOrganizationRaw && (
          <span className="inline-flex items-center gap-1.5 text-[14px] text-ink-2 mt-0.5 max-w-full">
            <CompanyLogo
              name={person.currentOrganizationRaw}
              orgId={person.currentOrganizationId}
              size={16}
              decorative
            />
            <span className="truncate">{person.currentOrganizationRaw}</span>
          </span>
        )}
        {!person?.currentTitle && !person?.currentOrganizationRaw && role && (
          <span className="text-[14px] text-ink-2 mt-0.5 line-clamp-2" data-testid="morning-move-role">
            {role}
          </span>
        )}
        {reason && (
          <span className="text-[13px] leading-snug text-ink-3 mt-2.5 line-clamp-2" title={m.sub}>
            {reason}
          </span>
        )}
        <span className="mt-4">
          {phase === 'done' ? (
            <span className="inline-flex items-center gap-1.5 text-[13px] text-accent">
              <Check size={15} aria-label="Done" /> {doneText}
            </span>
          ) : (
            button
          )}
        </span>
      </li>
    );
  return (
    <li
      className={cx('mb-pop rounded-[16px] border border-line-2 p-3', column && 'col-span-full my-2')}
      style={{ animationDelay: `${delay}s` }}
      data-testid="morning-move"
      data-kind={m.kind}
    >
      <div className="flex items-center gap-3">
        {person ? (
          <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={44} />
        ) : (
          <span className="w-11 h-11 rounded-full bg-canvas-2" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium line-clamp-2">
            {person ? (
              <>
                {m.text.replace(new RegExp(`${escapeRe(person.firstName)}$`), '')}
                <PersonNameLink
                  person={{ ...person, displayName: person.firstName }}
                  onNavigate={() => onLeave()}
                  testId="morning-move-name"
                />
              </>
            ) : (
              m.text
            )}
          </span>
          {role && (
            <span className="block text-[12.5px] text-ink-2 truncate" data-testid="morning-move-role">
              {role}
            </span>
          )}
          {m.sub && (
            // a Discover pick's why is a sentence: two lines of it, the whole of it on hover
            <span className="block text-[12px] leading-snug text-ink-3 line-clamp-2" title={m.sub}>
              {m.sub}
            </span>
          )}
        </span>
        {phase === 'done' ? (
          <Check size={16} className="text-accent shrink-0" aria-label="Done" />
        ) : (
          <span className="shrink-0">{button}</span>
        )}
      </div>
      {phase === 'composing' && draft && (
        <div className="mt-2.5" data-testid="morning-move-composer">
          <DraftEditor
            draft={draft}
            compact
            focusOnOpen
            busy={busy}
            onApprove={(b, subj) => approve(draft, b, subj)}
            onCancel={() => setPhase('idle')}
            extraActions={
              <Button size="sm" variant="ghost" onClick={() => setPhase('idle')}>
                Close
              </Button>
            }
          />
        </div>
      )}
      {phase === 'done' && <p className="mt-1.5 ml-14 text-[12.5px] text-accent">{doneText}</p>}
    </li>
  );
}

/**
 * Give a LinkedIn read of someone up to `ms`, so the draft to them can say what they do. Nothing to
 * wait for (no LinkedIn connected, the sample student, a read already under way) returns at once.
 */
async function roleWithin(user: User, personId: string, ms: number): Promise<void> {
  await Promise.race([
    runEnrichment(user, { only: [personId], reason: 'view' }).catch(() => undefined),
    new Promise((r) => setTimeout(r, ms)),
  ]);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
