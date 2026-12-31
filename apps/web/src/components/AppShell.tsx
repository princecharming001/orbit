import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive,
  Briefcase,
  CalendarClock,
  Compass,
  Ellipsis,
  History,
  Inbox,
  LogOut,
  Map as MapIcon,
  MessageSquare,
  MessageSquareText,
  NotebookPen,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  SquarePen,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useChatEngine } from '../chat/engineContext';
import type { ChatConversation } from '../chat/types';
import { withoutRefs } from '../chat/ui/cards/next';
import { sentenceCase, tidyRecent } from '../chat/ui/recentChats';
import { anyTurnRunning, isRunning, threadActions, useThreadPart } from '../chat/ui/threadStore';
import { warmRows } from '../db/rows';
import { db } from '../db/schema';
import { requestPersistentStorage } from '../db/storageHealth';
import { unreadBountyChats } from '../engine/bountyUnread';
import { DEMO_USER_ID } from '../engine/demoUser';
import { useFeature } from '../engine/features';
import { readHere } from '../engine/onDevice';
import { realCalls } from '../engine/realCalls';
import { waitingCount } from '../engine/waiting';
import { isServerUser } from '../integrations/orbitApi';
import { afterOpen, idle, setAfterOpenBusy } from '../lib/afterOpen';
import { arrives } from '../lib/arrives';
import { markOpening } from '../lib/openMarks';
import { soon } from '../lib/soon';
import { preloadPages, preloadPointedAt } from '../pages/lazyPages';
import { useSession } from '../state/session';
import { keepScroll, scrollOf } from '../state/viewState';
import { Avatar, calendarDaysBetween, cx, Skeleton, useToast } from '../ui';
import { useTrackPlace } from './BackLink';
import { DemoBanner } from './DemoBanner';
import { ErrorBoundary } from './ErrorBoundary';
import { Logo } from './Logo';
import { MorningDock } from './MorningDock';
import { openMascot } from './mascot/openMascot';
import { OfflineBanner } from './OfflineBanner';
import { ReadinessChip } from './sync/ReadinessChip';
import { UnsavedNotice } from './sync/UnsavedNotice';
import { startTour } from './tour/startTour';
import { useLogOut } from './useLogOut';

/** What the page of calls with people is called, everywhere (the address stays /chats). */
export const CONVERSATIONS = 'Conversations';

// the chat is home (New chat and the logo open it); People holds the board and the list, Drafts what waits to be sent
const NAV_TOP = [
  { to: '/people', label: 'People', icon: Users },
  // plan 29 §A1: friends pool their networks; between People and Drafts on the laptop, inside More on the phone.
  // An Orbit account feature: a student whose data stays in this browser is not shown it (NU-15)
  { to: '/friends', label: 'Friends', icon: UserPlus },
  { to: '/inbox', label: 'Drafts', icon: Inbox },
  // plan 23 §4.4: the page a student opens at 2:50 pm, one tap from anywhere. It lists the calls and coffee chats
  // with real people, so it is Conversations: "chat" is only ever the assistant (NU-15)
  { to: '/chats', label: CONVERSATIONS, icon: CalendarClock },
];
const NAV_MORE = [
  { to: '/map', label: 'Map', icon: MapIcon },
  { to: '/discover', label: 'Discover', icon: Compass },
];
/** plan 44: Roles, after Discover, only while the owner's switch has it on for the student (engine/features) */
const NAV_ROLES = { to: '/roles', label: 'Roles', icon: Briefcase };
/** plan 46: Comments, after Roles, while its switch is on for the student (the owner alone until it is launched) */
const NAV_COMMENTS = { to: '/comments', label: 'Comments', icon: MessageSquareText };
// the first tab is the assistant: it is called Orbit, as everywhere else ("Chat" also meant a talk with a person)
const PHONE_TABS = [
  { to: '/', label: 'Orbit', icon: MessageSquare },
  ...NAV_TOP.filter((n) => n.to !== '/chats' && n.to !== '/friends'),
  { to: '/map', label: 'Map', icon: MapIcon },
];
/** The phone's More sheet: what does not fit in the tab bar. */
const PHONE_MORE = [
  { to: '/chats', label: CONVERSATIONS, icon: CalendarClock },
  { to: '/friends', label: 'Friends', icon: UserPlus },
  { to: '/discover', label: 'Discover', icon: Compass },
  NAV_ROLES,
  NAV_COMMENTS,
  { to: '/notes/new', label: 'Add note', icon: NotebookPen },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const SIDEBAR_KEY = 'orbit:sidebar';

// opened from the search ("Add a person") and from nowhere else in the shell, so its code waits until it is asked for
const loadAdd = arrives(() => import('./AddPerson'), 'AddPerson');
const AddPersonDialog = soon(() => loadAdd().then((m) => ({ default: m.AddPersonDialog })));

// Not on the first page, so not in its download: the search (fetched once the page is up, so it is there when it is
// pressed), what opens over a page, and the quiet work behind it all
const loadSync = arrives(() => import('../engine/sync'), 'sync');
const loadPalette = arrives(() => import('./CommandPalette'), 'CommandPalette');
const CommandPalette = soon(() => loadPalette().then((m) => ({ default: m.CommandPalette })));
const loadMascot = arrives(() => import('./mascot/Mascot'), 'Mascot');
const Mascot = soon(loadMascot);
const loadHosts = arrives(() => import('./ShellHosts'), 'ShellHosts');
const ShellHosts = soon(loadHosts);
const loadWatchers = arrives(() => import('./ShellWatchers'), 'ShellWatchers');
const ShellWatchers = soon(loadWatchers);
const loadActivity = arrives(() => import('./ActivityLine'), 'ActivityLine');
const loadStarted = arrives(() => import('./tour/GetStarted'), 'GetStarted');
const loadMedal = arrives(() => import('./MedalDot'), 'MedalDot');
const loadFoot = () => Promise.all([loadActivity(), loadStarted(), loadMedal()]);
const ActivityLine = soon(() => loadActivity().then((m) => ({ default: m.ActivityLine })));
const GetStarted = soon(() => loadStarted().then((m) => ({ default: m.GetStarted })));
const MedalDot = soon(loadMedal);

/** The address asks for a card over the page (Prep), or a first load is going: what draws it cannot wait for an idle moment. */
const asksForCard = (id?: string) =>
  typeof window !== 'undefined' &&
  (/[?&]prep=/.test(window.location.search) ||
    /^(?!.*"done)./.test(readHere(`orbit:first-load:${id}`) ?? ''));

/** Narrower than a small laptop (a tablet, or a window pulled narrow), live as the window changes. */
function useNarrowScreen(): boolean {
  const query = '(max-width: 1023.98px)';
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** "/" is a shortcut only where it is not a character being typed: not in a field, not with a modifier, not in a dialog. */
export function opensSearch(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'defaultPrevented' | 'target'>,
): boolean {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return false;
  const t = e.target;
  if (!(t instanceof HTMLElement)) return true;
  if (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName)) return false;
  // a dialog or a sheet is open: the slash belongs to it
  return !t.closest('[role="dialog"],[role="menu"],[role="listbox"]');
}

/** The shortcut as it reads on this machine: Cmd K on a Mac, Ctrl K elsewhere. */
export function searchShortcut(): string {
  const mac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  return mac ? '⌘K' : 'Ctrl K';
}

/** How long a place the student came back to is held once the page is tall enough for it. */
const HOLD_PLACE_MS = 400;
/** How long a page may take to grow tall enough for the place it is brought back to (a slow machine, a long list). */
const PLACE_WAIT_MS = 8000;
export function AppShell() {
  const { user, userId } = useSession();
  const nav = useNavigate();
  const [palette, setPalette] = useState(false);
  const roles = useFeature('roles', userId);
  const comments = useFeature('comments', userId);
  // the mascot: search, what is waiting and the morning line all live in it, so their own places go
  const mascot = useFeature('mascot', userId);
  const navMore = [...NAV_MORE, ...(roles ? [NAV_ROLES] : []), ...(comments ? [NAV_COMMENTS] : [])];
  // Friends needs an Orbit account: with none (everything kept in this browser) it is not in the nav at all
  const hasFriends = isServerUser(user?.id);
  const navTop = hasFriends ? NAV_TOP : NAV_TOP.filter((n) => n.to !== '/friends');
  const phoneMore = PHONE_MORE.filter(
    (n) =>
      (roles || n !== NAV_ROLES) && (comments || n !== NAV_COMMENTS) && (hasFriends || n.to !== '/friends'),
  );
  const [adding, setAdding] = useState(false);
  const [more, setMore] = useState(false);
  // the phone's chat history: the sidebar's Recent list, which a phone has no sidebar for (audit CH-10)
  const [history, setHistory] = useState(false);
  // labelled by default, as Tsenta's sidebar is; a student who collapses it keeps the icon rail
  const [wideExpanded, setWideExpanded] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) !== '0';
    } catch {
      return true;
    }
  });
  // on a tablet the labelled sidebar would take a third of the screen: below 1024px it starts as the icon rail, and
  // opening it there lasts until the window widens again (the stored choice is the laptop's)
  const narrow = useNarrowScreen();
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  const expanded = narrow ? narrowExpanded : wideExpanded;
  const { pathname, key: placeKey } = useLocation();
  const arrivedBy = useNavigationType();
  useTrackPlace();
  const mainRef = useRef<HTMLElement>(null);
  const fillsScreen = pathname === '/map';
  // pages read as text (settings, notes, one person) keep a column you can read across; boards, lists and grids take
  // the room the screen has, so a wide screen shows more at once instead of margins
  const reading = /^\/(settings|notes)(\/|$)/.test(pathname);
  const focused = /^\/(people|companies)\/[^/]+/.test(pathname);
  // a feed of white cards reads best on a soft grey page, as LinkedIn's and Nextdoor's do
  const tinted = pathname === '/comments';
  const isChat = pathname === '/';
  const engine = useChatEngine();
  const chat = useMemo(() => threadActions(engine), [engine]);
  // A page the student goes to starts at its top (before any card scrolls itself into view). A page they come BACK
  // to (the back or forward button) opens where they left it: down a long list, a profile opened and closed should
  // not cost them their place. Lists fill in a moment after the page mounts, so the place is set again each frame
  // until the page is tall enough (for up to PLACE_WAIT_MS), and given up the moment the student scrolls themselves.
  // The entry on screen, and whether the shell itself is moving the page: while it is, the scroll it causes (the
  // reset for a new page, the page being left shrinking away) is not the student's and must not be written over
  // the place they left.
  const liveKey = useRef(placeKey);
  const lastPath = useRef(pathname);
  const moving = useRef(0);
  useLayoutEffect(() => {
    const main = mainRef.current;
    const samePage = lastPath.current === pathname && liveKey.current !== placeKey;
    lastPath.current = pathname;
    liveKey.current = placeKey;
    // the same page under another address (a filter, a tab, a drawer over it) stays where it is
    if (samePage) {
      if (main) keepScroll(placeKey, main.scrollTop);
      return;
    }
    setMore(false);
    const turn = ++moving.current;
    // two frames on, the scroll events of this move have been delivered. The place is kept as it is then: a scroll the
    // student made in those two frames (its events were set aside with the shell's own) is not lost. `reached`
    // false: the list never grew tall enough to hold the place, and the place they left is kept for next time.
    const settled = (reached = true) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (moving.current !== turn) return;
          moving.current = 0;
          if (reached && main && liveKey.current === placeKey) keepScroll(placeKey, main.scrollTop);
        }),
      );
    const back = arrivedBy === 'POP' ? scrollOf(placeKey) : 0;
    if (!back) {
      if (main) main.scrollTop = 0;
      window.scrollTo(0, 0);
      settled();
      return;
    }
    if (!main) {
      moving.current = 0;
      return;
    }
    // a time, not a count of frames: on a slow machine the frames come slowly and a list can take seconds to fill
    const started = performance.now();
    // when the page first grew tall enough: the place is held a moment longer, since a list that is still filling in
    // can shrink for a frame (a skeleton swapped for its rows) and the browser would pull the scroll up to fit it
    let reachedAt = 0;
    let frame = 0;
    let given = false;
    // while the place is set, the browser's scroll anchoring stays off: it would move the page as rows fill in above,
    // and that move would read as the student's own
    const anchor = main.style.overflowAnchor;
    main.style.overflowAnchor = 'none';
    const unanchor = () => {
      main.style.overflowAnchor = anchor;
    };
    const giveUp = () => {
      given = true;
      unanchor();
      if (moving.current === turn) moving.current = 0;
    };
    const place = () => {
      if (given) return;
      main.scrollTop = back;
      // tall enough to hold the place for a few frames running, or the wait is over: done
      const now = performance.now();
      const reached = main.scrollHeight - main.clientHeight >= back;
      if (!reached) reachedAt = 0;
      else if (!reachedAt) reachedAt = now;
      if ((reached && now - reachedAt >= HOLD_PLACE_MS) || now - started > PLACE_WAIT_MS) {
        unanchor();
        settled(reached);
        return;
      }
      frame = requestAnimationFrame(place);
    };
    // while the place is held, a scroll the page had room for is the student's own (a scrollbar drag, a jump): it ends
    // the hold. One the page forced, by shrinking under the place, is put back on the next frame.
    const onScroll = () => {
      if (!reachedAt || given) return;
      const room = main.scrollHeight - main.clientHeight >= back;
      if (room && Math.abs(main.scrollTop - back) > 1) {
        giveUp();
        // the shell's own listener set this scroll aside as the shell's: it is the student's, and is their place now
        if (liveKey.current === placeKey) keepScroll(placeKey, main.scrollTop);
      }
    };
    place();
    main.addEventListener('scroll', onScroll, { passive: true });
    main.addEventListener('wheel', giveUp, { passive: true, once: true });
    main.addEventListener('touchstart', giveUp, { passive: true, once: true });
    main.addEventListener('keydown', giveUp, { once: true });
    return () => {
      given = true;
      unanchor();
      cancelAnimationFrame(frame);
      main.removeEventListener('scroll', onScroll);
      main.removeEventListener('wheel', giveUp);
      main.removeEventListener('touchstart', giveUp);
      main.removeEventListener('keydown', giveUp);
    };
    // the place belongs to the history entry: a change of path is what moves between pages
  }, [pathname, placeKey, arrivedBy]);
  // how far down this history entry is scrolled, kept as the student scrolls, for the day they come back to it
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const keep = () => {
      if (!moving.current) keepScroll(liveKey.current, main.scrollTop);
    };
    main.addEventListener('scroll', keep, { passive: true });
    return () => main.removeEventListener('scroll', keep);
  }, []);
  // the student's people and companies, read once before a page asks for them (db/rows.ts)
  useEffect(() => {
    if (userId) warmRows(userId);
  }, [userId]);
  // what waits on the student in Drafts: the same number as the To send tab and the morning brief (engine/waiting.ts)
  const pending = useLiveQuery(async () => (userId ? waitingCount(userId) : 0), [userId]) ?? 0;
  // bounty chats with something new to read: the Friends badge (plan 52)
  const unreadChats = useLiveQuery(async () => (userId ? unreadBountyChats(userId) : 0), [userId]) ?? 0;
  const unreadTitle = `${unreadChats} bounty chat${unreadChats === 1 ? '' : 's'} to read`;
  const logOut = useLogOut();
  // today's chats still ahead: the Chats badge
  const chatsToday =
    useLiveQuery(async () => {
      if (!userId) return 0;
      const now = new Date();
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      return db.events
        .where('startAt')
        .between(new Date(now.getTime() - 4 * 3_600_000).toISOString(), end.toISOString(), true, true)
        .filter((e) => e.userId === userId && e.status !== 'cancelled' && Date.parse(e.endAt) > now.getTime())
        .toArray()
        .then(async (all) => (await realCalls(userId, all)).length);
    }, [userId]) ?? 0;
  const gmail =
    useLiveQuery(
      async () =>
        userId
          ? (await db.integrations.where('userId').equals(userId).toArray()).some(
              (i) => i.provider === 'google' && i.status === 'active',
            )
          : false,
      [userId],
    ) ?? false;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (mascot) openMascot();
        else setPalette((p) => !p);
        return;
      }
      // "/" opens the search from anywhere the student is not typing (PL-21)
      if (e.key === '/' && opensSearch(e)) {
        e.preventDefault();
        if (mascot) openMascot();
        else setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mascot]);
  // What the first page does not need comes after it, in this order and never two at once (lib/afterOpen.ts): what
  // answers in the chat, the day's upkeep, the search, the foot of the sidebar, the watchers, then every other page's
  // code, so moving between them never waits on the network (and never while an answer is being worked out: the first
  // answer after opening Orbit took twice as long for the pages' code).
  const [hosts, setHosts] = useState(() => asksForCard(user?.id));
  const [foot, setFoot] = useState(false);
  const [watching, setWatching] = useState(false);
  const [settled, setSettled] = useState(false);
  const onStarted = useCallback(() => setSettled(true), []);
  // the chat's tools and answers, then the day's upkeep
  useEffect(() => (engine.load ? afterOpen(() => engine.load?.()) : undefined), [engine]);
  useEffect(() => {
    if (!user?.onboardingCompletedAt) return;
    return afterOpen(() =>
      loadSync()
        .then((m) => m.dailyMaintenance(user))
        .catch(console.error),
    );
  }, [user?.id, user?.onboardingCompletedAt]);
  useEffect(() => {
    let live = true;
    // the cards that open over a page and the queue that sends are not in line: a message waiting to be sent is never held back by an answer being worked out
    idle(() => live && setHosts(true), 1000);
    setAfterOpenBusy(anyTurnRunning);
    const drop = [
      afterOpen(loadPalette),
      afterOpen(() => loadFoot().then(() => setFoot(true))),
      afterOpen(() => loadWatchers().then(() => setWatching(true))),
    ];
    return () => {
      live = false;
      for (const d of drop) d();
    };
  }, []);
  useEffect(preloadPointedAt, []);
  useEffect(markOpening, []);
  useEffect(() => {
    if (settled) preloadPages(anyTurnRunning);
  }, [settled]);
  // The signed-in app is nobody's search result: the shell asks crawlers not to index it, for as long as it is up
  // (the landing page and the static pages carry no such tag).
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.append(meta);
    return () => meta.remove();
  }, []);
  // Once someone has set Orbit up for themselves, ask the browser (once) to keep their data when the disk runs low.
  // Never for the made-up demo student: there is nothing of theirs to keep, and Firefox asks out loud.
  useEffect(() => {
    if (user?.onboardingCompletedAt && user.id !== DEMO_USER_ID) void requestPersistentStorage();
  }, [user?.id, user?.onboardingCompletedAt]);
  // the phone's More sheet closes on Escape like any other sheet
  useEffect(() => {
    if (!more) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMore(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [more]);
  const toggleSidebar = () => {
    if (narrow) {
      setNarrowExpanded((v) => !v);
      return;
    }
    setWideExpanded((v) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, v ? '0' : '1');
      } catch {
        // storage blocked: the choice lasts for this page only
      }
      return !v;
    });
  };
  const newChat = () => {
    chat.newChat();
    setHistory(false);
    nav('/');
  };
  const badge = pending > 0 && (
    <span
      className={cx(
        'tabular font-medium inline-flex items-center justify-center rounded-full',
        expanded
          ? 'ml-auto text-[11px] min-w-[22px] h-[20px] px-1.5 bg-accent-soft text-accent border border-[#d3e5dc]'
          : 'absolute top-1 right-1 text-[10px] min-w-[16px] h-[16px] px-1 bg-ember text-white',
      )}
      title={`${pending} message${pending === 1 ? '' : 's'} waiting on you: to send, or to mark as sent`}
      data-testid="approvals-badge"
    >
      {pending}
    </span>
  );
  const medalDot = foot && <MedalDot expanded={expanded} />;
  const chatsBadge = chatsToday > 0 && (
    <span
      className={cx(
        'tabular font-medium inline-flex items-center justify-center rounded-full',
        expanded
          ? 'ml-auto text-[11px] min-w-[22px] h-[20px] px-1.5 bg-canvas-2 text-ink-2 border border-line'
          : 'absolute top-1 right-1 text-[10px] min-w-[16px] h-[16px] px-1 bg-ink text-white',
      )}
      title={`${chatsToday} conversation${chatsToday === 1 ? '' : 's'} today`}
      data-testid="chats-badge"
    >
      {chatsToday}
    </span>
  );
  const friendsBadge = unreadChats > 0 && (
    <span
      className={cx(
        'tabular font-medium inline-flex items-center justify-center rounded-full',
        expanded
          ? 'ml-auto text-[11px] min-w-[22px] h-[20px] px-1.5 bg-accent-soft text-accent border border-[#d3e5dc]'
          : 'absolute top-1 right-1 text-[10px] min-w-[16px] h-[16px] px-1 bg-ember text-white',
      )}
      title={unreadTitle}
      data-testid="friends-badge"
    >
      {unreadChats}
    </span>
  );
  const itemClass = (active: boolean) =>
    cx(
      'relative rounded-[10px] flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 transition-colors duration-150',
      expanded ? 'h-9 px-2.5 gap-2.5 text-[14px]' : 'tip w-11 h-11 justify-center',
      // Tsenta's active item: a soft grey fill and a short dark bar at the left edge
      active
        ? cx(
            'bg-[#f0efed] text-ink font-medium',
            expanded &&
              "before:content-[''] before:absolute before:-left-3 before:top-2 before:bottom-2 before:w-[3px] before:rounded-r before:bg-ink",
          )
        : 'text-ink-2 hover:bg-[#f5f4f2] hover:text-ink',
    );
  const railLink = (to: string, label: string, Icon: typeof Users, extra?: ReactNode) => (
    <NavLink
      key={to}
      to={to}
      className={({ isActive }) => itemClass(isActive)}
      aria-label={label}
      data-tip={expanded ? undefined : label}
      data-tour={to}
    >
      <Icon size={expanded ? 17 : 19} strokeWidth={1.75} aria-hidden className="shrink-0" />
      {expanded && <span className="truncate">{label}</span>}
      {extra}
    </NavLink>
  );
  const railButton = (label: string, Icon: typeof Users, onClick: () => void, testId?: string) => (
    <button
      type="button"
      onClick={onClick}
      className={itemClass(false)}
      aria-label={label}
      data-tip={expanded ? undefined : label}
      data-testid={testId}
      data-tour={testId}
    >
      <Icon size={expanded ? 17 : 19} strokeWidth={1.75} aria-hidden className="shrink-0" />
      {expanded && <span className="truncate">{label}</span>}
    </button>
  );
  return (
    <div className="h-full flex">
      {/* the first stop for the keyboard: straight to the page, past the dozen links of the sidebar */}
      <button
        type="button"
        onClick={() => {
          // the page takes focus for this one jump only, so a click on its blank space never does
          const main = mainRef.current;
          if (!main) return;
          main.tabIndex = -1;
          main.focus();
          main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[6px] focus:bg-ink focus:px-3 focus:py-2 focus:text-[13px] focus:font-medium focus:text-white"
        data-testid="skip-to-content"
      >
        Skip to content
      </button>
      {hosts && <ShellHosts />}
      {watching && <ShellWatchers onStarted={onStarted} />}
      <aside
        className={cx(
          'shrink-0 hidden md:flex flex-col h-full border-r border-line bg-canvas transition-[width] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]',
          expanded ? 'w-[248px] px-3' : 'w-16 px-2.5',
        )}
        data-testid="rail"
        data-expanded={expanded}
      >
        <div className={cx('h-14 flex items-center shrink-0', expanded ? 'px-1 gap-2' : 'justify-center')}>
          <NavLink
            to="/"
            onClick={chat.newChat}
            className="inline-flex items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            aria-label="Orbit home"
          >
            <Logo />
            {expanded && <span className="font-medium tracking-[-0.01em] text-[16px]">Orbit</span>}
          </NavLink>
          {expanded && (
            <button
              type="button"
              onClick={toggleSidebar}
              className="ml-auto w-9 h-9 rounded-lg inline-flex items-center justify-center text-ink-2 hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              aria-label="Collapse sidebar"
              aria-expanded
              data-testid="sidebar-toggle"
            >
              <PanelLeft size={18} aria-hidden />
            </button>
          )}
        </div>
        <nav className="flex flex-col gap-0.5" aria-label="Main">
          {!expanded && railButton('Expand sidebar', PanelLeft, toggleSidebar, 'sidebar-toggle')}
          {/* the search is a button with its shortcut on it, so it is found without knowing the keys (PL-21) */}
          {mascot ? null : expanded ? (
            <button
              type="button"
              onClick={() => setPalette(true)}
              className="mb-1 mt-1 flex h-9 w-full items-center gap-2 rounded-[10px] border border-line bg-canvas px-2.5 text-left text-[13.5px] text-ink-3 transition-colors hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20"
              aria-label="Search"
              aria-keyshortcuts="Control+K Meta+K /"
              data-testid="search-button"
              data-tour="search-button"
            >
              <Search size={16} strokeWidth={1.75} aria-hidden className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">Search</span>
              <kbd className="rounded border border-line px-1.5 text-[11px] font-sans text-ink-3">
                {searchShortcut()}
              </kbd>
            </button>
          ) : (
            railButton(`Search (${searchShortcut()})`, Search, () => setPalette(true), 'search-button')
          )}
          {railButton('New chat', SquarePen, newChat, 'new-chat')}
          {navTop.map(({ to, label, icon }) =>
            railLink(
              to,
              label,
              icon,
              label === 'Drafts'
                ? badge
                : label === CONVERSATIONS
                  ? chatsBadge
                  : label === 'Friends'
                    ? friendsBadge
                    : undefined,
            ),
          )}
          <div className="my-2 h-px bg-line mx-2.5" role="separator" />
          {navMore.map(({ to, label, icon }) => railLink(to, label, icon))}
        </nav>
        {expanded && <Recent chat={chat} />}
        <div className={cx('mt-auto pb-3 pt-2 flex flex-col gap-0.5', !expanded && 'items-center')}>
          {/* what Orbit is doing, in one quiet line above the account row (plan 23 §4.7) */}
          {/* plan 40: where the first import stands, and the checklist behind it */}
          {foot && <GetStarted compact={!expanded} />}
          <ReadinessChip compact={!expanded} className={expanded ? 'mb-0.5' : undefined} />
          {settled && <ActivityLine compact={!expanded} className={expanded ? 'mb-1' : undefined} />}
          {railLink('/settings', 'Settings', Settings, medalDot)}
          {user && <AccountMenu user={user} gmail={gmail} expanded={expanded} />}
        </div>
      </aside>
      <div className="relative flex-1 min-w-0 flex flex-col">
        <header className="md:hidden h-12 shrink-0 border-b border-line bg-canvas/90 backdrop-blur-md flex items-center gap-0.5 px-3">
          {/* the way back to the chat as it stands: a new chat starts only from New chat, never as a side effect */}
          <NavLink to="/" className="inline-flex items-center gap-1.5" aria-label="Orbit home">
            <Logo /> <span className="font-medium tracking-[-0.01em]">Orbit</span>
          </NavLink>
          {!mascot && (
            <button
              type="button"
              onClick={() => setPalette(true)}
              className="ml-auto w-11 h-11 rounded-md inline-flex items-center justify-center hover:bg-canvas-2"
              aria-label="Search"
              title="Search"
              aria-haspopup="dialog"
              data-testid="mobile-search"
            >
              <Search size={18} aria-hidden />
            </button>
          )}
          <button
            type="button"
            onClick={() => setHistory(true)}
            className={cx(
              'w-11 h-11 rounded-md inline-flex items-center justify-center hover:bg-canvas-2',
              mascot && 'ml-auto',
            )}
            aria-label="History"
            title="History"
            aria-haspopup="dialog"
            data-testid="mobile-history"
          >
            <History size={18} aria-hidden />
          </button>
          <button
            type="button"
            onClick={newChat}
            className="h-11 px-2.5 rounded-md inline-flex items-center justify-center gap-1.5 text-[13.5px] font-medium hover:bg-canvas-2"
            aria-label="New chat"
            title="New chat"
            data-testid="mobile-new-chat"
          >
            <SquarePen size={18} aria-hidden />
            {/* the one icon button a first-time student has to guess at says what it does */}
            <span>New chat</span>
          </button>
          <NavLink
            to="/settings"
            className={({ isActive }) =>
              cx(
                'w-11 h-11 rounded-md inline-flex items-center justify-center hover:bg-canvas-2',
                isActive && 'text-accent',
              )
            }
            aria-label="Settings"
            title="Settings"
            data-testid="mobile-settings"
          >
            <Settings size={18} aria-hidden />
          </NavLink>
        </header>
        <DemoBanner />
        {/* no connection: one slim line saying nothing typed is lost, and "Back online" for a moment after */}
        <OfflineBanner />
        {/* a change Orbit's server would not take: said once, with Try again and Discard, never dropped quietly */}
        <UnsavedNotice />
        {/* the way back to the morning brief: a glass island floating at the bottom of this column, above the message box */}
        {!mascot && <MorningDock />}
        <main
          ref={mainRef}
          className={cx(
            'flex-1 min-h-0 outline-none',
            tinted ? 'bg-canvas-2' : 'bg-page',
            isChat ? 'overflow-hidden' : 'overflow-y-auto scroll-thin',
          )}
        >
          {isChat ? (
            <ErrorBoundary resetKey={pathname}>
              <Outlet />
            </ErrorBoundary>
          ) : (
            <div
              // a soft fade as the student moves between sections (keyed on the section, so a person page to the
              // next person does not replay it)
              key={pathname.split('/')[1]}
              className={cx(
                'page-in',
                // the page's own layout (columns, side by side or stacked) follows this box, so the same page also fits the chat's side panel
                // the map takes the whole width, edge to edge: the orbit needs the room; every other page reads in a column
                fillsScreen
                  ? '@container pb-24 md:pb-0'
                  : cx(
                      '@container mx-auto px-4 md:px-8 xl:px-10 py-6 md:py-9 pb-24',
                      // room to scroll the last row clear of the mascot
                      mascot ? 'md:pb-24' : 'md:pb-10',
                      reading ? 'max-w-[1120px]' : focused ? 'max-w-[1320px]' : 'max-w-[1800px]',
                    ),
                // on a wide screen the map fills exactly the room under the header and the demo banner, so the page
                // never scrolls under it (focusing the canvas or a route would otherwise jump the page)
                fillsScreen && 'lg:h-full lg:flex lg:flex-col',
              )}
            >
              <ErrorBoundary resetKey={pathname}>
                <Outlet />
              </ErrorBoundary>
            </div>
          )}
        </main>
        {history && <HistorySheet chat={chat} onClose={() => setHistory(false)} onNew={newChat} />}
        {more && (
          <div className="md:hidden fixed inset-0 z-40" data-testid="more-sheet">
            <div className="absolute inset-0 bg-black/20" onClick={() => setMore(false)} />
            <div
              className="glass glass-strong absolute inset-x-2 bottom-16 rounded-[18px] p-2 sheet-in"
              role="dialog"
              aria-label="More"
            >
              <div className="flex items-center justify-between px-3 h-11">
                <h2 className="text-[15px] font-semibold">More</h2>
                <button
                  type="button"
                  onClick={() => setMore(false)}
                  className="w-11 h-11 -mr-2 inline-flex items-center justify-center rounded-md"
                  aria-label="Close"
                >
                  <X size={16} aria-hidden />
                </button>
              </div>
              <ReadinessChip className="px-0.5" />
              <ActivityLine below className="px-0.5 pb-1" />
              {/* a word on every row, 44 px tall: a page is one tap from here */}
              {phoneMore.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setMore(false)}
                  className={({ isActive }) =>
                    cx(
                      'min-h-11 px-3 rounded-[12px] flex items-center gap-3 text-[15px]',
                      isActive ? 'bg-[#f0efed] text-ink font-medium' : 'hover:bg-canvas-2',
                    )
                  }
                  data-testid="more-row"
                >
                  <Icon size={20} aria-hidden className="text-ink-3" /> {label}
                  {to === '/friends' && unreadChats > 0 && (
                    <span
                      className="ml-auto inline-flex h-[20px] min-w-[22px] items-center justify-center rounded-full border border-[#d3e5dc] bg-accent-soft px-1.5 text-[11px] font-medium tabular text-accent"
                      title={unreadTitle}
                      data-testid="more-friends-badge"
                    >
                      {unreadChats}
                    </span>
                  )}
                </NavLink>
              ))}
              {user && (
                <div className="mt-1 px-3 min-h-12 flex items-center gap-2.5 text-[13px] border-t border-line-2">
                  <Avatar name={user.fullName} src={user.avatarUrl} id={user.id} size={28} />
                  <span className="min-w-0 truncate" title={user.fullName}>
                    {user.fullName}
                  </span>
                  <button
                    type="button"
                    onClick={() => void logOut()}
                    className="ml-auto h-11 shrink-0 whitespace-nowrap px-3 rounded-full inline-flex items-center gap-1.5 text-[13px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
                    data-testid="drawer-log-out"
                  >
                    <LogOut size={14} aria-hidden /> Log out
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        <nav
          className="md:hidden shrink-0 border-t border-line bg-canvas/95 backdrop-blur-md grid grid-cols-5 h-14 pb-[env(safe-area-inset-bottom)]"
          aria-label="Main"
          data-testid="tab-bar"
        >
          {PHONE_TABS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              data-tour={to}
              className={({ isActive }) =>
                cx(
                  'relative min-w-0 min-h-11 flex flex-col items-center justify-center gap-0.5 text-[10.5px]',
                  isActive && !more ? 'text-ink font-medium' : 'text-ink-3',
                )
              }
            >
              <Icon size={20} aria-hidden />
              <span className="truncate max-w-full px-0.5">{label}</span>
              {label === 'Drafts' && pending > 0 && (
                <span
                  className="absolute top-1.5 left-1/2 ml-2 min-w-4 h-4 px-1 rounded-full bg-ember text-white text-[9px] inline-flex items-center justify-center tabular"
                  data-testid="tab-drafts-badge"
                >
                  {pending}
                </span>
              )}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setMore((m) => !m)}
            className={cx(
              'relative min-w-0 min-h-11 flex flex-col items-center justify-center gap-0.5 text-[10.5px]',
              more || phoneMore.some((n) => pathname.startsWith(n.to))
                ? 'text-ink font-medium'
                : 'text-ink-3',
            )}
            aria-label="More"
            aria-expanded={more}
            data-testid="tab-more"
          >
            <Ellipsis size={20} aria-hidden />
            <span>More</span>
            {unreadChats > 0 && (
              <span
                className="absolute left-1/2 top-2 ml-2 h-2 w-2 rounded-full bg-ember"
                data-testid="tab-more-dot"
              >
                <span className="sr-only">{unreadTitle}</span>
              </span>
            )}
          </button>
        </nav>
      </div>
      {/* mounted only while open: its live query reads every person and would re-run on every write */}
      {palette && (
        <CommandPalette
          open
          onClose={() => setPalette(false)}
          account={hasFriends}
          onAddPerson={() => setAdding(true)}
        />
      )}
      {mascot && hosts && <Mascot account={hasFriends} onAddPerson={() => setAdding(true)} />}
      {adding && <AddPersonDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

/**
 * The student at the foot of the sidebar: a quiet row (an avatar alone when the sidebar is narrow) that opens a small
 * menu above it, with their profile and settings, and Log out.
 */
function AccountMenu({
  user,
  gmail,
  expanded,
}: {
  user: { id: string; fullName: string; avatarUrl?: string };
  gmail: boolean;
  expanded: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const logOut = useLogOut();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cx(
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 transition-colors',
          expanded
            ? 'mt-2 w-full px-2.5 h-12 rounded-[10px] text-ink flex items-center gap-2.5 text-[13px] text-left hover:bg-canvas-2'
            : 'tip mt-1 w-11 h-11 rounded-full inline-flex items-center justify-center',
          open && expanded && 'bg-canvas-2',
        )}
        aria-label={expanded ? undefined : user.fullName}
        data-tip={expanded ? undefined : user.fullName}
        data-testid="account-row"
      >
        <Avatar name={user.fullName} src={user.avatarUrl} id={user.id} size={30} />
        {expanded && (
          <div className="min-w-0">
            <div className="font-medium truncate">{user.fullName}</div>
            <div className="text-[12px] text-ink-3 truncate">
              {gmail ? 'Gmail connected' : isServerUser(user.id) ? 'Orbit account' : 'Local data'}
            </div>
          </div>
        )}
      </button>
      {open && (
        <div
          role="menu"
          className={cx(
            'pop-in absolute z-50 bottom-full mb-1.5 w-56 rounded-[12px] border border-line bg-canvas p-1.5 shadow-[var(--shadow-card)]',
            expanded ? 'left-0' : 'left-0',
          )}
          data-testid="account-menu"
        >
          <NavLink
            to="/settings/profile"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="h-9 px-2.5 rounded-[8px] flex items-center gap-2 text-[13.5px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
          >
            <Settings size={15} aria-hidden /> Profile and settings
          </NavLink>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              startTour();
            }}
            className="w-full h-9 px-2.5 rounded-[8px] flex items-center gap-2 text-[13.5px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
            data-testid="take-tour"
          >
            <Compass size={15} aria-hidden /> Take the tour
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void logOut();
            }}
            className="w-full h-9 px-2.5 rounded-[8px] flex items-center gap-2 text-[13.5px] text-ink-2 hover:bg-canvas-2 hover:text-ink"
            data-testid="log-out"
          >
            <LogOut size={15} aria-hidden /> Log out
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The phone's chat history: the sidebar's Recent list in a sheet, with a New chat button, so a phone can open an
 * earlier chat and start a new one on purpose (audit CH-10). Focus goes in on open and back to the button on close.
 */
function HistorySheet({
  chat,
  onClose,
  onNew,
}: {
  chat: ReturnType<typeof threadActions>;
  onClose: () => void;
  onNew: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <div className="md:hidden fixed inset-0 z-40" data-testid="history-sheet">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="History"
        tabIndex={-1}
        className="glass glass-strong absolute inset-x-2 top-3 bottom-16 flex flex-col overflow-hidden rounded-[18px] sheet-in focus:outline-none"
      >
        <div className="flex h-12 shrink-0 items-center gap-1 px-3">
          <h2 className="flex-1 text-[15px] font-semibold">History</h2>
          <button
            type="button"
            onClick={onNew}
            className="h-9 px-3 rounded-full inline-flex items-center gap-1.5 text-[13.5px] font-medium text-ink-2 hover:bg-canvas-2 hover:text-ink"
            data-testid="history-new-chat"
          >
            <SquarePen size={15} aria-hidden /> New chat
          </button>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 inline-flex items-center justify-center rounded-md hover:bg-canvas-2"
            aria-label="Close"
          >
            <X size={16} aria-hidden />
          </button>
        </div>
        <Recent chat={chat} sheet onOpened={onClose} />
      </div>
    </div>
  );
}

/**
 * Recent conversations in the expanded sidebar: the pinned ones on top, then the rest newest first, grouped by day,
 * each with pin, rename and archive.
 */
function Recent({
  chat,
  sheet,
  onOpened,
}: {
  chat: ReturnType<typeof threadActions>;
  /** drawn in the phone's history sheet: bigger rows, and pin, rename and archive always there (no hover on a phone) */
  sheet?: boolean;
  /** a conversation was opened from the list */
  onOpened?: () => void;
}) {
  const engine = useChatEngine();
  // not the words of an answer being written: the list has nothing to say about those
  const thread = useThreadPart((t) => ({ conversation: t.conversation, historyVersion: t.historyVersion }));
  const nav = useNavigate();
  // a running chat is marked whenever the student is not looking at it: another chat is open, or another page is
  const onChat = useLocation().pathname === '/';
  const watching = (id: string) => onChat && thread.conversation?.id === id;
  // undefined until the first list arrives: the sidebar shows lines, never "No conversations yet", meanwhile
  const [items, setItems] = useState<ChatConversation[]>();
  const [editing, setEditing] = useState<{ id: string; title: string } | undefined>();
  useEffect(() => {
    let live = true;
    engine
      .listConversations()
      .then((xs) => live && setItems(xs))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [engine, thread.historyVersion]);
  const groups = useMemo(() => {
    const now = new Date();
    const g: Record<'Pinned' | 'Today' | 'Yesterday' | 'Earlier', ChatConversation[]> = {
      Pinned: [],
      Today: [],
      Yesterday: [],
      Earlier: [],
    };
    for (const c of tidyRecent(items ?? [], thread.conversation?.id)) {
      if (c.pinnedAt) {
        g.Pinned.push(c);
        continue;
      }
      const d = calendarDaysBetween(new Date(c.updatedAt), now);
      g[d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : 'Earlier'].push(c);
    }
    return g;
  }, [items, thread.conversation?.id]);
  const toast = useToast();
  const open = async (id: string) => {
    try {
      await chat.open(id);
    } catch {
      // archived or deleted in another tab since the list was read: say so, and let the list catch up
      toast.push({ text: 'That conversation is no longer here.', tone: 'bad' });
      engine
        .listConversations()
        .then(setItems)
        .catch(() => undefined);
      return;
    }
    nav('/');
    onOpened?.();
  };
  const commitRename = async () => {
    if (!editing) return;
    const title = editing.title.trim();
    setEditing(undefined);
    if (title) await chat.rename(editing.id, title);
  };
  return (
    <div
      className={cx('flex-1 min-h-0 overflow-y-auto scroll-thin', sheet ? 'px-2 pb-3' : 'mt-4 -mx-1 px-1')}
      data-testid="recent"
    >
      {!sheet && <div className="label-mono px-2.5 mb-1">History</div>}
      {items === undefined && (
        <div className="px-2.5 pt-1 space-y-2.5 loading-in" aria-hidden data-testid="recent-loading">
          {['78%', '62%', '70%'].map((w) => (
            <Skeleton key={w} className="h-2.5" style={{ width: w }} />
          ))}
        </div>
      )}
      {items?.length === 0 && <p className="px-2.5 text-[12.5px] text-ink-3">No conversations yet.</p>}
      {(Object.keys(groups) as (keyof typeof groups)[]).map(
        (k) =>
          groups[k].length > 0 && (
            <div key={k} className="mb-2" data-testid={`recent-${k.toLowerCase()}`}>
              <div className="px-2.5 text-[11.5px] text-ink-3 mt-2 mb-0.5">{k}</div>
              <ul>
                {groups[k].map((c) => (
                  <li key={c.id} className="group relative">
                    {editing?.id === c.id ? (
                      <input
                        ref={(el) => el?.focus()}
                        value={editing.title}
                        onChange={(e) => setEditing({ id: c.id, title: e.target.value })}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename();
                          if (e.key === 'Escape') setEditing(undefined);
                        }}
                        className="w-full h-9 px-2.5 rounded-[10px] border border-ink/30 bg-canvas text-[13.5px] focus:outline-none"
                        aria-label="Conversation title"
                        data-testid="recent-rename-input"
                      />
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => open(c.id)}
                          className={cx(
                            // the title has the whole row; room for pin, rename and archive opens only while they show
                            'w-full px-2.5 rounded-[10px] text-left text-ink-2 truncate hover:bg-[#f5f4f2] hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
                            sheet
                              ? 'h-11 pr-28 text-[15px]'
                              : 'h-8 text-[13.5px] group-hover:pr-24 group-focus-within:pr-24',
                            thread.conversation?.id === c.id && 'bg-[#f0efed] text-ink font-medium',
                          )}
                          title={sentenceCase(withoutRefs(c.title))}
                          data-testid="recent-item"
                        >
                          {isRunning(c.id) && !watching(c.id) && (
                            <span
                              className="inline-block w-1.5 h-1.5 rounded-full bg-accent animate-pulse mr-1.5 align-middle"
                              title="Still working on this"
                              data-testid="recent-running"
                            />
                          )}
                          {sentenceCase(withoutRefs(c.title))}
                        </button>
                        <span
                          className={cx(
                            'absolute right-1 flex gap-0.5',
                            sheet
                              ? 'top-1'
                              : 'top-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100',
                          )}
                        >
                          <button
                            type="button"
                            className={cx(
                              'rounded-md inline-flex items-center justify-center text-ink-3 hover:bg-white hover:text-ink',
                              sheet ? 'w-9 h-9' : 'w-7 h-7',
                            )}
                            aria-label={c.pinnedAt ? `Unpin ${c.title}` : `Pin ${c.title}`}
                            title={c.pinnedAt ? 'Unpin' : 'Pin to the top'}
                            onClick={() => chat.pin(c.id, !c.pinnedAt)}
                            data-testid={c.pinnedAt ? 'recent-unpin' : 'recent-pin'}
                          >
                            {c.pinnedAt ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
                          </button>
                          <button
                            type="button"
                            className={cx(
                              'rounded-md inline-flex items-center justify-center text-ink-3 hover:bg-white hover:text-ink',
                              sheet ? 'w-9 h-9' : 'w-7 h-7',
                            )}
                            aria-label={`Rename ${c.title}`}
                            onClick={() => setEditing({ id: c.id, title: c.title })}
                            data-testid="recent-rename"
                          >
                            <Pencil size={13} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className={cx(
                              'rounded-md inline-flex items-center justify-center text-ink-3 hover:bg-white hover:text-ink',
                              sheet ? 'w-9 h-9' : 'w-7 h-7',
                            )}
                            aria-label={`Archive ${c.title}`}
                            onClick={() => chat.archive(c.id)}
                            data-testid="recent-archive"
                          >
                            <Archive size={13} aria-hidden />
                          </button>
                        </span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ),
      )}
    </div>
  );
}

// the mark lives in its own file so the pages that load before the app can draw it; kept exported here for older imports
export { Logo };
