/**
 * Orbit's mascot: it sleeps in a corner until it is pressed. Then the student talks to it: it answers there, takes them
 * anywhere, or does anything in the app. What is waiting on them is told only when they ask, and it wakes by itself
 * only for a call about to start or a message that did not go. It replaces the sidebar's search.
 *
 * - Finding: `find.ts` looks at the page as it is (names, links, selectors); `useMotion.ts` keeps it beside what it
 *   found, wherever that is on screen. Neither holds a list of places.
 * - Doing: `readLocally.ts` answers "take me to", "open" and "where is" at once; everything else is a turn of the
 *   chat's own assistant, with every tool it has, read by `reply.ts`.
 * - Nothing goes out, and nothing the chat would ask about happens, before the student has seen it and said yes.
 */

import type { AppFeedbackRow, OutboundMessage, Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowRight,
  ArrowUp,
  CalendarClock,
  CircleAlert,
  Inbox,
  MessageSquare,
  SlidersHorizontal,
  Square,
  Sun,
  Users,
} from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SLASH_COMMANDS, type SlashCommand } from '../../chat/commands';
import { useChatEngine } from '../../chat/engineContext';
import { settingById } from '../../chat/settingsMap';
import { COMMAND_LOOK, CommandMenu, commandRowId } from '../../chat/ui/CommandMenu';
import { RESTARTS, threadActions } from '../../chat/ui/threadStore';
import { usePeople } from '../../db/rows';
import { db } from '../../db/schema';
import { feedbackList, feedbackSaid, ownerAsksFeedback, saidAt } from '../../engine/appFeedback';
import { featureOn } from '../../engine/features';
import type { Sent } from '../../engine/feedbackShots';
import { parseMapQuery } from '../../engine/mapSearch';
import { keepHere, readHere } from '../../engine/onDevice';
import {
  closeness,
  type Event as Felt,
  FLASH_MS,
  type Flash,
  feel,
  firstToday,
  isShort,
  type Manner,
  readFeelings,
  restingFace,
  setManner,
} from '../../engine/orbiFeelings';
import {
  changeGoal,
  type DailyGoal,
  notStarted,
  prepped,
  readGoal,
  saveGoal,
  shouldAsk,
} from '../../engine/orbiGoals';
import {
  askAgain,
  changeMind,
  clumsiness,
  dayOf,
  hear,
  keepAnswer,
  momentFor,
  type Question,
  type Remark,
  readAnswer,
  readMind,
  readWeek,
  remarkFor,
  saidIt,
  type Week,
} from '../../engine/orbiMind';
import {
  changeNudges,
  firstStep,
  ignored,
  leaveAlone,
  lookAtToday,
  mayPeek,
  type Nudge,
  pressed,
  readNudges,
  type Look as TodayLook,
} from '../../engine/orbiNudge';
import { confirmHandoff, revertHandoff, undoQueued } from '../../engine/send';
import { pulledOnce } from '../../engine/serverSync';
import { saveGoals } from '../../engine/settings';
import { isServerUser } from '../../integrations/orbitApi';
import { useSession } from '../../state/session';
import { Avatar } from '../../ui';
import { conversationHref } from '../ConversationPeek';
import { type PaletteAction, paletteActions } from '../commandActions';
import { AddShots, DropHere, SentShots, ShotStrip, TheirShots } from '../feedback/Shots';
import { useShots } from '../feedback/useShots';
import { openMorningBrief } from '../morningAsk';
import { useOpenPrep } from '../people/PrepHost';
import { goalsHeldBack } from '../tour/automated';
import { startTour } from '../tour/startTour';
import { Face, type Mood } from './Face';
import { find, inSight, type Look, OWN, searchField, waitFor } from './find';
import { GoalTalk, stepOf } from './GoalTalk';
import { isGuiding, useGuiding } from './guiding';
import { toOrbi } from './hearing';
import { inWords, type Notice, newsLine, quietHours, studentBusy, useNews, useNotices } from './notices';
import { onAskGoals, onOpenMascot } from './openMascot';
import {
  elsewhere,
  hrefOf,
  type Local,
  type Match,
  matchesFor,
  placeName,
  readLocally,
  settingLooks,
  smallTalk,
} from './readLocally';
import { known, mentioned, named, whoFor } from './readSearch';
import { listen, type Reply, replyOf, sentWords } from './reply';
import { leftToday, readStatus, type Status } from './status';
import { fill, send, until } from './typeInto';
import { lastSeen, reduced, useMotion } from './useMotion';
import { hearWords, type Says, says, speak } from './voice';
import './mascot.css';

const NOBODY: Person[] = [];
const NO_WORK: string[] = [];
const LINE_MS = 8000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Act {
  label: string;
  sub?: string;
  quiet?: boolean;
  run: () => void;
}
interface Line {
  id: number;
  text: string;
  quote?: string;
  person?: Person;
  acts: Act[];
  /** the acts are answers to choose from, drawn one to a row */
  list?: boolean;
  /** still working on it: the next thing said takes its place */
  busy?: boolean;
  /** what is waiting on the student goes under it */
  waiting?: boolean;
  /** said by the student */
  mine?: boolean;
  /** the screenshots they sent with it */
  shots?: string[];
  /** what students said about Orbit, for the owner */
  rows?: AppFeedbackRow[];
}
type Step = ReturnType<typeof stepOf>;
type Check = Extract<Reply, { kind: 'check' }> & { draft?: OutboundMessage; to?: Person };

/** Three things worth asking for on the page that is up: a question, something to do and somewhere to go. */
function ideasFor(path: string): string[] {
  if (path.startsWith('/people/'))
    return ['Write to them', 'Prep me for a call with them', 'Show me the map'];
  if (path.startsWith('/people')) return ['Who went quiet?', 'Add a person', 'Show me the map'];
  if (path.startsWith('/map')) return ['Who do I know at Stripe?', 'Take me to my pipeline', 'Add a person'];
  if (path.startsWith('/inbox'))
    return ['Who should I message today?', 'Take me to sending limits', 'Show me the map'];
  if (path.startsWith('/chats'))
    return ['Who do I owe a thank you?', 'Prep me for my next call', 'Take me to my pipeline'];
  if (path.startsWith('/settings'))
    return ['Where do I add my resume?', 'Change my writing style', 'Take me to my pipeline'];
  return ['Who should I message today?', 'Show me the map', 'Show me around'];
}

/** "What is waiting for me?": the list it used to open on, now only when asked for. */
const ASKS_WAITING =
  /^(?:what(?:'s|’s| is| have)?|anything|is there anything|show me (?:what|everything)(?:'s|’s| is)?)\s*(?:i|did i)?\s*(?:waiting(?: (?:for|on) me)?|new|miss(?:ed)?|needs? me)\s*(?:today|here)?[?.! ]*$/i;
const FB = /^\/fb\b\s*/i;
/** the commands Orbi itself runs: the ones that write to people open a card, which the chat has room for */
const HERE = SLASH_COMMANDS.filter((c) => c.name === 'fb');
const WRONG_PAGE =
  /^(?:no[,. ]+|nah[,. ]+|wait[,. ]+|uh[,. ]+)?(?:(?:that'?s |this is )?(?:the )?wrong (?:page|place|one|spot|person)|not (?:that|this) (?:page|place|one|person))[.! ]*$/i;
const UP_TO =
  /^(?:(?:hey|yo|hi)[, ]+)?(?:what(?:'s|’s| are| have)?(?: you)?(?: been)? up to(?: today)?|what are you doing|what do you do all day|how(?:'s| is) the (?:landing|flying)(?: going)?)[?.! ]*$/i;
/** The page they are on, without who is on it. */
const pageOf = (path: string) => `/${path.split('/').filter(Boolean)[0] ?? ''}`;
/** After this long a talk is over: the next time it is woken it starts fresh. */
const TALK_MS = 10 * 60_000;

const ICONS: Record<Notice['kind'], typeof Sun> = {
  morning: Sun,
  call: CalendarClock,
  failed: CircleAlert,
  reply: MessageSquare,
  question: MessageSquare,
  drafts: Inbox,
  ready: Users,
};

type Does = 'nod' | 'bump' | 'smile' | 'hop' | 'bounce' | 'wobble' | 'spin' | 'lean';
/** The face a feeling makes for a moment, and what the rest of it does. */
const MAKES: Record<Flash, { face: Mood; does?: Does }> = {
  glad: { face: 'happy' },
  pleased: { face: 'happy' },
  proud: { face: 'proud', does: 'spin' },
  excited: { face: 'excited', does: 'bounce' },
  touched: { face: 'touched', does: 'hop' },
  hurt: { face: 'hurt' },
  sheepish: { face: 'sheepish' },
  dizzy: { face: 'dizzy' },
};
/** How long it stays leaned out. */
const LEAN_MS = 14_000;
/** Whether it said this already, today or (`once`) ever; asking is what marks it said. */
const saidToday = (userId: string, what: string, now = new Date(), once = false): boolean => {
  const key = `orbit:orbi-said:${userId}`;
  let was: string[] = [];
  try {
    was = JSON.parse(readHere(key) ?? '[]') as string[];
  } catch {
    // broken: it starts over
  }
  const id = once ? what : `${what}|${dayOf(now)}`;
  if (was.includes(id)) return true;
  keepHere(key, JSON.stringify([...was, id].slice(-60)));
  return false;
};
/** how long the questions stand down after "Later", or after something else was asked first */
const ASK_AGAIN_MS = 4 * 60 * 60_000;
const whoOf = (n: Nudge) => ('who' in n ? n.who.id : '');
/** "a week", "5 days" */
const longAgo = (days: number) =>
  days < 2 ? 'a day' : days === 7 ? 'a week' : days < 12 ? `${days} days` : `${Math.round(days / 7)} weeks`;

export default function Mascot({ account, onAddPerson }: { account: boolean; onAddPerson: () => void }) {
  const { user, userId } = useSession();
  const engine = useChatEngine();
  const chat = useMemo(() => threadActions(engine), [engine]);
  const nav = useNavigate();
  const loc = useLocation();
  const here = useRef(loc);
  here.current = loc;
  const openPrep = useOpenPrep();
  const people = usePeople(userId ?? undefined)?.list ?? NOBODY;
  const peopleRef = useRef(people);
  peopleRef.current = people;
  const notices = useNotices(userId ?? undefined);

  const bot = useRef<HTMLButtonElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const float = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const motion = useMotion({ bot, lines, float });

  const [open, setOpen] = useState(false);
  const [mood, setMood] = useState<Mood>('sleep');
  const [line, setLine] = useState<Line>();
  const [log, setLog] = useState<Line[]>([]);
  const [check, setCheck] = useState<Check>();
  const [working, setWorking] = useState(false);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<number>();
  /** a press or the keyboard is on it while it sleeps: it opens one eye */
  const [near, setNear] = useState(false);
  /** a small thing it does with its whole body, once */
  const [does, setDoes] = useState<Does>();
  /** what it opens with, on the few days it has something to say */
  const [opener, setOpener] = useState<{
    text: string;
    kind: Remark['kind'] | 'nudge' | 'status' | 'goalDone';
    q?: Question;
    person?: Person;
    acts?: Act[];
  }>();
  /** a feeling on its face for a moment */
  const [flash, setFlash] = useState<Flash>();
  /** today's goal, and what there is to bring up */
  const [today, setToday] = useState<TodayLook>();
  /** the five questions, while they are up */
  const [asking, setAsking] = useState<{ from: Step; again: boolean; whole: boolean; n: number }>();
  const [goal, setGoal] = useState<DailyGoal>();
  const awake = open || !!line || !!check || working || (mood !== 'sleep' && mood !== 'peek');

  // one thing at a time: anything new the student starts ends what it was doing
  const turn = useRef(0);
  const abort = useRef<AbortController | undefined>(undefined);
  const talk = useRef<{ id: string; at: number } | undefined>(undefined);
  const isOpen = useRef(false);
  const busyId = useRef(0);
  const spoke = useRef(0);
  const show = useCallback((up: boolean) => {
    isOpen.current = up;
    setOpen(up);
  }, []);
  const lineId = useRef(0);
  const lastKey = useRef(0);
  const before = useRef<HTMLElement | null>(null);

  useEffect(() => motion.setAwake(awake), [awake, motion]);
  // out showing the student round: there is one of it, and it comes back to where the walk left it
  const guiding = useGuiding();
  const wasGuiding = useRef(false);
  useLayoutEffect(() => {
    if (guiding) {
      wasGuiding.current = true;
      void restRef.current();
    } else if (wasGuiding.current) {
      wasGuiding.current = false;
      const at = lastSeen();
      if (at) motion.from(at);
      motion.run();
    }
  }, [guiding, motion]);
  // something floating was drawn or changed: put it in its place before it is seen
  useEffect(() => motion.run(), [motion, open, line, check, q, log]);

  const actions = useMemo(
    () =>
      paletteActions({
        roles: featureOn('roles', userId),
        comments: featureOn('comments', userId),
        account,
      }),
    [userId, account],
  );

  // ---- resting, waking, speaking ------------------------------------------------------------------------

  /** screenshots being added to it. They outlast a closed window: going to take another one is why it was closed. */
  const holding = useRef(false);
  /** when it last took the student to a page */
  const moved = useRef(0);
  const begin = useCallback(() => {
    abort.current?.abort();
    abort.current = undefined;
    setWorking(false);
    busyId.current = 0;
    setLog((was) => (was.some((l) => l.busy) ? was.filter((l) => !l.busy) : was));
    return ++turn.current;
  }, []);

  const rest = useCallback(async () => {
    const id = begin();
    show(false);
    setLine(undefined);
    setCheck(undefined);
    if (!holding.current) setQ('');
    setPick(undefined);
    setMood('look');
    await motion.home();
    if (turn.current === id) setMood('sleep');
  }, [begin, motion]);

  const restRef = useRef(rest);
  restRef.current = rest;

  /** Says a line: in the talk while that is open, else beside it, wherever it is standing. */
  /** who the talk is about: the last person named in it or shown by it */
  const about = useRef<{ id: string; at: number } | undefined>(undefined);
  const nowAbout = useCallback((p: Person | undefined) => {
    about.current = p && { id: p.id, at: Date.now() };
  }, []);

  const say = useCallback((text: string, extra: Partial<Omit<Line, 'id' | 'text'>> = {}) => {
    // what it is busy with is one line that changes, so its Stop stays under the finger
    const id = (extra.busy && busyId.current) || ++lineId.current;
    busyId.current = extra.busy ? id : 0;
    const next: Line = { id, text, acts: [], ...extra };
    if (extra.person) about.current = { id: extra.person.id, at: Date.now() };
    spoke.current = Date.now();
    setCheck(undefined);
    setLog((was) => [...was.filter((l) => !l.busy), next].slice(-20));
    setLine(isOpen.current ? undefined : next);
    return next.id;
  }, []);

  /** After a line has been up long enough, it goes back to its corner; a line being read or used stays. */
  const settle = useCallback(
    async (id: number, ms = LINE_MS) => {
      // a talk stays open until the student leaves it
      if (isOpen.current) return;
      const said = lineId.current;
      let left = ms;
      while (left > 0) {
        await wait(250);
        if (turn.current !== id || lineId.current !== said) return;
        const f = float.current;
        if (!f?.matches(':hover') && !f?.contains(document.activeElement)) left -= 250;
      }
      if (turn.current === id && lineId.current === said) void rest();
    },
    [rest],
  );

  const wake = useCallback(() => {
    begin();
    if (!before.current)
      before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLine(undefined);
    setCheck(undefined);
    if (!holding.current) setQ('');
    setPick(undefined);
    setMood('idle');
    if (Date.now() - spoke.current > TALK_MS) setLog([]);
    openWith.current();
    show(true);
    void motion.home();
    setTimeout(() => input.current?.focus({ preventScroll: true }), 30);
  }, [begin, motion]);

  const openWith = useRef(() => {});

  const close = useCallback(() => {
    const back = before.current;
    before.current = null;
    void rest();
    if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
  }, [rest]);

  // ---- who it is ----------------------------------------------------------------------------------------

  /** how it talks right now: stiff after someone was rude, or for someone who wants only the helper */
  const tune = useCallback(() => {
    if (!userId) return;
    const f = readFeelings(userId);
    speak(
      f.manner === 'plain' || isShort(f, new Date())
        ? 'stiff'
        : f.manner === 'full' && closeness(f) !== 'new'
          ? 'close'
          : 'usual',
    );
  }, [userId]);
  useEffect(() => tune(), [tune]);
  const flashing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(flashing.current), []);
  /** a small thing it does with its whole body, once */
  const doOnce = useCallback((what: Does, ms: number) => {
    if (reduced()) return;
    // leaning out is not cut short by a scroll
    setDoes((d) => (d === 'lean' && what === 'wobble' ? d : what));
    setTimeout(() => setDoes((d) => (d === what ? undefined : d)), ms);
  }, []);
  /** Something happened to it: its face says so for a moment, and what it feels stays a while. */
  const stir = useCallback(
    (what: Felt) => {
      if (!userId) return;
      const f = feel(userId, what);
      tune();
      if (!f) return;
      clearTimeout(flashing.current);
      setFlash(f);
      flashing.current = setTimeout(() => setFlash(undefined), FLASH_MS[f]);
      const d = MAKES[f].does;
      if (d) doOnce(d, d === 'bounce' ? 1400 : d === 'spin' ? 1100 : 640);
    },
    [doOnce, tune, userId],
  );

  /** A landing: it is new at this, and now and then it comes in a little hot. It gets better with the months. */
  const landed = useCallback(() => {
    if (!userId) return;
    const m = changeMind(userId, (x) => ({ landings: x.landings + 1 }));
    if (reduced() || Math.random() >= clumsiness(m)) return;
    changeMind(userId, (x) => ({ bumps: x.bumps + 1 }));
    setDoes('bump');
    setTimeout(() => setDoes((d) => (d === 'bump' ? undefined : d)), 700);
  }, [userId]);

  // ---- going and pointing -------------------------------------------------------------------------------

  /** Stands beside a thing on the page and draws a line around it. */
  const point = useCallback(
    async (el: HTMLElement, looks: Look[], id: number) => {
      if (!inSight(el))
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: reduced() ? 'auto' : 'smooth' });
      await motion.to(el, looks, true);
      return turn.current === id;
    },
    [motion],
  );

  /** Takes the student to an address: past the link to it, when there is one, then to the thing itself. */
  const travel = useCallback(
    async (href: string, text: string, looks: Look[], id: number, extra: Partial<Line> = {}) => {
      show(false);
      setCheck(undefined);
      setLine(undefined);
      setMood('look');
      const now = `${here.current.pathname}${here.current.search}${here.current.hash}`;
      if (now !== href) {
        const link = find({ href }) ?? find({ href: href.split(/[?#]/)[0]! });
        if (link && !link.closest('main')) {
          if (!(await point(link, [{ href }], id))) return;
          await wait(reduced() ? 0 : 260);
          if (turn.current !== id) return;
        }
        nav(href);
        moved.current = Date.now();
        motion.unring();
        await wait(80);
      }
      const el = await waitFor([...looks, { title: true }], 5000, () => turn.current !== id);
      if (turn.current !== id) return;
      setMood('happy');
      if (el) {
        // a title a page draws again as it loads is still the one it came to
        const kept = el === find({ title: true }) ? [...looks, { title: true }] : looks;
        if (!(await point(el, kept, id))) return;
        landed();
      } else await motion.home();
      if (turn.current !== id) return;
      say(text, extra);
      setMood('idle');
      void settle(id, 5000);
    },
    [landed, motion, nav, point, say, settle],
  );

  const doLocal = useCallback(
    async (go: Local, asked?: string): Promise<void> => {
      const id = begin();
      if (go.kind === 'action') {
        const run = go.action.run;
        if (run) {
          await rest();
          if (run === 'morning') openMorningBrief();
          else if (run === 'tour') startTour();
          else onAddPerson();
          return;
        }
        const name = placeName(go.action.label);
        return travel(
          go.action.to!,
          says('page', { what: name === 'Ask Orbit' ? 'the chat' : name === 'Map' ? 'your map' : name }),
          // a part of Settings is pointed at by its own name: the page's title is only "Settings"
          go.action.to!.startsWith('/settings/') ? [{ words: name }] : [],
          id,
        );
      }
      if (go.kind === 'person')
        return travel(
          hrefOf(go)!,
          says('person', { who: go.person.firstName || go.person.displayName }),
          [{ words: go.person.displayName }],
          id,
          { person: go.person },
        );
      if (go.kind === 'then') {
        // the page first, and the rest once it is up, as if it were said there
        setMood('look');
        if (here.current.pathname !== go.page.to) {
          const old = find({ title: true });
          nav(go.page.to!);
          moved.current = Date.now();
          const fresh = () => {
            const t = find({ title: true });
            return t === old ? undefined : t;
          };
          await until(fresh, 3000, () => turn.current === id);
        }
        if (turn.current !== id) return;
        const rest = readLocally(go.rest, { actions, people });
        return rest && rest.kind !== 'then' ? doLocalRef.current(rest, go.rest) : askRef.current(go.rest);
      }
      if (go.kind === 'search') return seekRef.current(go, asked ?? go.words, id);
      if (go.kind === 'setting') return travel(hrefOf(go)!, go.spot.what, settingLooks(go.spot), id);
      // something on this page, by its words
      const el = find({ words: go.words });
      if (el) {
        show(false);
        setMood('look');
        if (!(await point(el, [{ words: go.words }], id))) return;
        const opens = el.matches('a[href],summary,[role="tab"],[aria-haspopup],[aria-expanded="false"]');
        if (go.press && opens) {
          await wait(reduced() ? 0 : 320);
          if (turn.current !== id) return;
          el.click();
          say(says('opened'));
        } else say(says('here'));
        setMood('happy');
        void settle(id, 5000);
        return;
      }
      const other = elsewhere(go.words, actions);
      if (other) return doLocalRef.current(other);
      return askRef.current(asked ?? go.words);
    },
    [actions, begin, motion, nav, onAddPerson, people, point, rest, say, settle, travel],
  );
  const doLocalRef = useRef(doLocal);
  doLocalRef.current = doLocal;

  /** Types into a page's own search, in front of the student, and shows them who came up. */
  const seek = async (go: { words: string; page?: PaletteAction }, asked: string, id: number) => {
    const { one, many, near } = whoFor(go.words, people);
    const live = () => turn.current === id;
    // no page named: the one that is up when it can search for this, else the map for someone they have
    let to = go.page?.to;
    if (!to) {
      const mine = known(go.words, people) || !!one || !!near;
      // "look up her email" is a question, whatever page is up; the map can also read "engineers at Stripe"
      if (!mine && !(here.current.pathname === '/map' && parseMapQuery(go.words)))
        return askRef.current(asked);
      if (!searchField()) to = '/map';
    }
    show(false);
    setCheck(undefined);
    setLine(undefined);
    setMood('look');
    // the page being left stays up until the next one is ready: its search is not the one to type in
    let old: { field?: HTMLElement; title?: HTMLElement } = {};
    if (to && here.current.pathname !== to) {
      old = { field: searchField(), title: find({ title: true }) };
      nav(to);
      motion.unring();
    }
    // a page that is up and still shows no search has none
    let up = 0;
    const field = await until(
      () => {
        const f = searchField();
        if (f && f !== old.field) return { f };
        const title = find({ title: true });
        if (title && title !== old.title) up ||= performance.now();
        return up && performance.now() - up > 700 ? {} : undefined;
      },
      6000,
      live,
    ).then((got) => got?.f);
    if (!live()) return;
    const looks: Look[] = [{ words: one?.displayName ?? go.words }];
    if (!field) {
      // a page with no search: they may still be on it
      const el = find(looks[0]!);
      if (!el) return one && !go.page ? travelRef.current(one, id) : askRef.current(asked);
      if (!(await point(el, looks, id))) return;
      say(says('here'), one ? { person: one } : {});
      setMood('happy');
      return void settle(id, 5000);
    }
    // the typing starts as Orbi comes in to land, not after
    if (!(await Promise.race([point(field, [], id), wait(reduced() ? 0 : 800).then(live)]))) return;
    let box = field;
    if (box instanceof HTMLButtonElement) {
      box.click();
      const opened = await until(
        () => {
          const f = searchField();
          return f instanceof HTMLInputElement ? f : undefined;
        },
        3000,
        live,
      );
      if (!live()) return;
      if (!opened) return askRef.current(asked);
      box = opened;
    }
    const typed = one?.displayName ?? go.words;
    if (!(await fill(box as HTMLInputElement, typed, live, reduced()))) return;
    send(box as HTMLInputElement);
    // what came up, wherever the page puts it
    const el = many === 1 ? await waitFor(looks, 2500, () => !live()) : undefined;
    if (!live()) return;
    setMood('happy');
    if (el && !(await point(el, looks, id))) return;
    say(
      el && one
        ? says('person', { who: one.displayName })
        : many > 1
          ? says('many', { n: many, what: typed })
          : near
            ? says('near', { what: typed, who: near.displayName })
            : says('searched', { what: typed }),
      el && one
        ? { person: one }
        : near
          ? {
              acts: [
                {
                  label: `Yes, ${near.displayName}`,
                  run: () => void doLocalRef.current({ ...go, kind: 'search', words: near.displayName }),
                },
              ],
            }
          : {},
    );
    void settle(id, 6000);
  };
  const seekRef = useRef(seek);
  seekRef.current = seek;
  const toPerson = (p: Person, id: number) =>
    travel(
      `/people/${p.id}`,
      says('person', { who: p.firstName || p.displayName }),
      [{ words: p.displayName }],
      id,
      {
        person: p,
      },
    );
  const travelRef = useRef(toPerson);
  travelRef.current = toPerson;

  // ---- asking the assistant -----------------------------------------------------------------------------

  const inChat = useCallback(
    (id: string) => {
      void rest();
      void chat.open(id).then(() => nav('/'));
    },
    [chat, nav, rest],
  );

  const showReply = useCallback(
    async (r: Reply, asked: string, cid: string, id: number) => {
      if (turn.current !== id) return;
      // what it answered is what the talk is about now: one person, or nobody in particular, so that "write to him"
      // after a new name is never someone from before
      const told = r.kind === 'go' || r.kind === 'line' ? r.names : [];
      const by = mentioned([asked, ...told, 'line' in r ? r.line : ''].join(' , '), peopleRef.current);
      if (r.kind !== 'stuck') nowAbout(by);
      const full: Act = { label: 'See it all', run: () => inChat(cid) };
      if (r.kind === 'go') return travel(r.href, r.line, looksFor(r.href, r.names), id);
      if (r.kind === 'check') {
        const draft = r.draftId ? await db.outbound.get(r.draftId) : undefined;
        const to = draft ? await db.people.get(draft.personId) : undefined;
        if (turn.current !== id) return;
        if (to) nowAbout(to);
        const wrote = to && draft ? says('draft', { who: to.firstName || to.displayName }) : r.title;
        setLog((was) => [...was.filter((l) => !l.busy), { id: ++lineId.current, text: wrote, acts: [] }]);
        spoke.current = Date.now();
        setLine(undefined);
        show(false);
        setMood('ask');
        setCheck({ ...r, ...(draft ? { draft } : {}), ...(to ? { to } : {}) });
        void motion.home();
        return;
      }
      if (r.kind === 'pick') {
        setMood('ask');
        say(r.line, {
          list: true,
          acts: [
            ...r.options.map((o) => ({
              label: o.label,
              sub: o.sub,
              run: () => void askRef.current(o.message),
            })),
            // in the talk, saying something else is enough
            ...(isOpen.current ? [] : [{ label: 'Never mind', quiet: true, run: () => void rest() }]),
          ],
        });
        return;
      }
      if (r.kind === 'stuck') {
        setMood('stuck');
        say(r.line, {
          acts: [
            ...(r.retry ? [{ label: 'Try again', run: () => void askRef.current(asked) }] : []),
            ...(r.href ? [{ label: 'Fix it', run: () => void travel(r.href!, 'Here.', [], begin()) }] : []),
            { label: 'Open in chat', quiet: r.retry, run: () => inChat(cid) },
          ],
        });
        void settle(id, 14_000);
        return;
      }
      // what it changed, when that is on the page that is up; an answer to a question stays in the talk
      const el = r.undo && r.names[0] ? find({ words: r.names[0] }) : undefined;
      if (el) {
        show(false);
        if (!(await point(el, [{ words: r.names[0]! }], id))) return;
      }
      setMood('happy');
      const acts: Act[] = [];
      if (r.undo) {
        const undo = r.undo;
        acts.push({
          label: 'Undo',
          run: () => {
            const next = begin();
            setMood('think');
            void engine
              .runStep(cid, r.from!, { label: 'Undo', run: { ...undo, done: 'Put back' } })
              .then((env) => {
                if (turn.current !== next) return;
                setMood(env.kind === 'error' ? 'stuck' : 'happy');
                say(env.kind === 'error' ? env.summary : says('undone'));
                void settle(next, 4000);
              });
          },
        });
      }
      if (r.more) acts.push(full);
      else if (r.href && !r.undo)
        acts.push({
          label: 'Take me there',
          run: () => void travel(r.href!, says('arrived'), looksFor(r.href!, r.names), begin()),
        });
      say(r.line, { acts });
      void settle(id, 6000 + r.line.length * 60);
    },
    [begin, engine, inChat, motion, point, rest, say, settle, show, travel],
  );

  const ask = useCallback(
    async (text: string) => {
      const id = begin();
      const stop = new AbortController();
      abort.current = stop;
      setWorking(true);
      setMood('think');
      const saying = (words: string) =>
        turn.current === id &&
        say(`${words.replace(/[.…]+$/, '')}…`, {
          busy: true,
          acts: [{ label: 'Stop', quiet: true, run: () => stopRef.current() }],
        });
      saying('On it');
      void motion.home();
      let cid = '';
      let r: Reply;
      try {
        // a follow-up soon after belongs to the same talk ("and tell her Thursday works")
        if (!talk.current || Date.now() - talk.current.at > TALK_MS)
          talk.current = { id: (await engine.startConversation({ temporary: false })).id, at: 0 };
        cid = talk.current.id;
        const heard = listen(saying);
        await engine.send(cid, text, heard.on, stop.signal);
        r = heard.reply();
      } catch {
        talk.current = undefined;
        r = replyOf([], '', { kind: 'other', message: says('failed') });
      }
      if (turn.current !== id) return;
      if (talk.current) talk.current.at = Date.now();
      setWorking(false);
      await showReply(r, text, cid, id);
    },
    [begin, engine, motion, rest, say, showReply],
  );
  /** Stop, wherever it is pressed: in the bar while the talk is open, beside its words otherwise. */
  const stop = () => {
    if (!isOpen.current) return void rest();
    begin();
    setMood('idle');
    input.current?.focus({ preventScroll: true });
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const askRef = useRef(ask);
  askRef.current = ask;

  const cameAt = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the page changed
  useEffect(() => {
    cameAt.current = Date.now();
  }, [loc.pathname]);
  const whoNow = (): Person | undefined => {
    const on = /^\/people\/([^/?]+)$/.exec(here.current.pathname)?.[1];
    const a = about.current;
    const id = a && Date.now() - a.at < TALK_MS && (!on || a.at > cameAt.current) ? a.id : on;
    return id ? people.find((p) => p.id === id) : undefined;
  };

  /** "/fb": keeps what the student thinks of Orbit, or shows the owner what everyone said */
  const feedback = async (words: string, pictures?: Sent) => {
    if (!user) return;
    const id = begin();
    setMood('think');
    const page = pageOf(here.current.pathname);
    if (pictures) say(says('sending'), { busy: true });
    const shots = await pictures?.shots;
    const said = await feedbackSaid(user, words, { page, shots, tried: pictures?.urls.length });
    if (turn.current !== id) {
      // they went on with something else: only what did not go through is still said
      if (!said.missed) return;
      say(said.text);
      return void settle(turn.current, 9000);
    }
    setMood(said.ok ? 'happy' : 'stuck');
    say(said.text, said.rows ? { rows: said.rows } : {});
    void settle(id, 6000);
  };
  /** The answer to its question goes where drafts, the chat and Discover read it; one press takes it back. */
  const learn = async (asked: Question, answer: string) => {
    if (!user) return;
    const id = begin();
    setMood('think');
    const kept = await keepAnswer(user, asked, answer).catch(() => undefined);
    if (turn.current !== id) return;
    setMood(kept ? 'happy' : 'stuck');
    if (!kept) return void say(says('blocked'));
    say(asked.thanks, {
      acts: [
        {
          label: 'Undo',
          quiet: true,
          run: () => {
            const next = begin();
            void kept
              .undo()
              .catch(() => false)
              .then((ok) => {
                if (turn.current === next) say(says(ok ? 'undone' : 'blocked'));
              });
          },
        },
      ],
    });
  };

  const request = (text: string, pictures?: Sent) => {
    const t = text.trim();
    if (!t && !pictures) return;
    setQ('');
    setPick(undefined);
    if (t) hearWords(t);
    if (t && userId) hear(userId, t, mentioned(t, people));
    const mine: Line = { id: ++lineId.current, text: t, acts: [], mine: true, shots: pictures?.urls };
    // what it opened with is the first thing said in the talk it started
    const first: Line[] = opener ? [{ id: ++lineId.current, text: opener.text, acts: [] }] : [];
    const asked = opener?.q;
    setOpener(undefined);
    if (asking) skipAsk.current = Date.now();
    setAsking(undefined);
    setLog((was) => (was.length ? [...was, mine] : [...first, mine]));
    if (FB.test(t) || pictures) return void feedback(t.replace(FB, '').trim(), pictures);
    if (ownerAsksFeedback(t)) return void feedback('list');
    if (WRONG_PAGE.test(t) && Date.now() - moved.current < 60_000) {
      moved.current = 0;
      begin();
      setMood('stuck');
      return void say(says('wrongPage'), { acts: [{ label: 'Go back', run: () => nav(-1) }] });
    }
    if (UP_TO.test(t) && userId) {
      begin();
      setMood('happy');
      const m = readMind(userId);
      const n = `${m.bumps} ${m.bumps === 1 ? 'thing' : 'things'}`;
      return void say(says(m.landings >= 40 ? 'upToGood' : 'upToNew', { n, landings: m.landings }));
    }
    // something said about itself is never the answer to its question ("I'm bad at this" may well be one)
    const me = toOrbi(t);
    if (asked && user && me && me.kind !== 'down') askAgain(user.id, asked);
    else if (asked && user && !ASKS_WAITING.test(t)) {
      const how = readAnswer(t);
      // a page or a person by name is somewhere to go, not an answer
      if (how === 'pass') {
        begin();
        setMood('idle');
        return void say(says('notNow'));
      }
      if (how === 'answer' && !smallTalk(t) && !readLocally(t, { actions, people }))
        return void learn(asked, t);
      askAgain(user.id, asked);
    }
    if (ASKS_WAITING.test(t)) {
      begin();
      setMood('idle');
      return tellWaiting();
    }
    if (me && userId) return aboutOrbi(me);
    const small = smallTalk(t);
    if (small) {
      begin();
      setMood(small === 'thanks' ? 'idle' : 'happy');
      if (small === 'thanks') stir('thanks');
      if (small === 'thanks') return void say(says('thanks'));
      return void say(
        small === 'hello'
          ? user?.firstName
            ? says('hello', { name: user.firstName })
            : says('helloNoName')
          : says('can'),
        {
          list: true,
          acts: ideasFor(here.current.pathname).map((i) => ({ label: i, run: () => request(i) })),
        },
      );
    }
    // "write to her" is whoever was last spoken of, or whose page is up when that was opened since
    const said = named(t, whoNow(), people);
    const spoken = mentioned(said, people);
    if (spoken) nowAbout(spoken);
    const local = readLocally(said, { actions, people });
    if (local) void doLocal(local, said);
    else void ask(said);
  };

  // ---- its goal, its nudges, and itself -----------------------------------------------------------------

  const setOut = (from: Step, again = false) => {
    if (!userId) return;
    setOpener(undefined);
    const g = readGoal(userId);
    setGoal(g);
    // one that is set, from before the numbers too, stands until the new one is saved
    setAsking({ from, again, whole: again || !!g.setAt, n: ++lineId.current });
  };
  const manner = (m: Manner) => {
    if (!userId) return;
    setManner(userId, m);
    tune();
    begin();
    setMood('idle');
    say(says(m === 'full' ? 'mannerFull' : m === 'calm' ? 'mannerCalm' : 'mannerPlain'));
  };
  /** What was said to it about itself. */
  const aboutOrbi = (me: NonNullable<ReturnType<typeof toOrbi>>) => {
    const id = begin();
    setMood('idle');
    switch (me.kind) {
      case 'thanks':
        stir('thanks');
        return void say(says('kind'));
      case 'sorry':
        stir('sorry');
        return void say(says('sorry'));
      case 'rude':
        stir('rude');
        return void say(says('rude'));
      case 'down':
        return void say(says('down'));
      case 'goal':
        setLog([]);
        return setOut('why', true);
      case 'week':
        leaveAlone(userId!, 7);
        return void say(says('nudgeWeek'));
      case 'stop':
        changeNudges(userId!, () => ({ off: true }));
        return void say(says('nudgeStop'));
      case 'start':
        changeNudges(userId!, () => ({ off: false, until: undefined, missed: 0 }));
        return void say(says('nudgeStart'));
      case 'manner':
        if (me.manner) return manner(me.manner);
        return void say(says('mannerAsk'), {
          list: true,
          acts: [
            { label: 'All of me', run: () => manner('full') },
            { label: 'A bit calmer', run: () => manner('calm') },
            { label: 'Just the helper', run: () => manner('plain') },
          ],
        });
      case 'left':
        return void leftToday(user!).then((n) => {
          if (turn.current === id) say(n ? says('limitLeft', { n }) : says('limitNone'));
        });
      case 'whyFailed': {
        const n = notices.find((x) => x.kind === 'failed');
        if (!n) return void say(says('noneFailed'));
        const who = n.person?.firstName || n.person?.displayName || 'That one';
        return void say(says('whyFailed', { who }), {
          quote: n.sub,
          acts: [{ label: 'Fix it', run: () => openNotice(n) }],
        });
      }
      case 'today':
        return void lookAtToday(user!, new Date(), true).then((l) => {
          if (turn.current !== id) return;
          setToday(l);
          const t = l.today;
          const doneOf = t.parts.filter((p) => p.done >= 1).length;
          if (!l.goal.setAt)
            return void say(says('todayNoGoal'), {
              acts: [{ label: 'Pick one', run: () => (setLog([]), setOut(stepOf(readGoal(userId!)))) }],
            });
          if (!t.on) return void say(says('todayOff'));
          const guess = guessOf(t);
          if (t.done || t.stopped || !t.parts.length)
            return void say([says('todayDone'), guess].filter(Boolean).join(' '));
          const next = l.nudge ? nudgeWords(l.nudge, l.goal).acts.slice(0, 1) : [];
          // each number and how far it is, in the words of its card
          const far = t.parts.flatMap((p) => (p.name ? [`${p.name}: ${p.did} of ${p.of}.`] : [])).join(' ');
          const first = t.ahead
            ? says('todayAhead')
            : far && t.share
              ? ''
              : t.share
                ? says('todayLeft', { n: doneOf, all: t.parts.length })
                : says(next.length ? 'todayStart' : 'todayNone');
          say([t.ahead ? '' : far, first, guess].filter(Boolean).join(' '), { acts: next });
        });
    }
  };

  /** What it leans out for, in words, and the one press that does it. */
  const nudgeWords = (n: Nudge, g: DailyGoal): { text: string; acts: Act[]; person?: Person } => {
    const who = 'who' in n ? n.who.firstName || n.who.displayName : '';
    const later: Act = {
      label: 'Later',
      quiet: true,
      run: () => {
        if (!userId) return;
        leaveAlone(userId, 1);
        begin();
        setMood('idle');
        say(says('nudgeLater'), {
          acts: [
            { label: 'Skip this week', quiet: true, run: () => aboutOrbi({ kind: 'week' }) },
            { label: 'No more nudges', quiet: true, run: () => aboutOrbi({ kind: 'stop' }) },
          ],
        });
      },
    };
    const helped = (run: () => void) => () => {
      stir('helped');
      run();
    };
    const seeDraft = (p: Person, draftId: string | undefined, label: string): Act => ({
      label,
      run: helped(() =>
        draftId
          ? void travel(`/inbox?draft=${draftId}`, says('arrived'), [{ words: p.displayName }], begin(), {
              person: p,
            })
          : request(`Write to ${p.displayName}`),
      ),
    });
    switch (n.kind) {
      case 'reply':
        return {
          text: says('replied', { who }),
          person: n.who,
          acts: [
            {
              label: 'Read it',
              run: helped(
                () =>
                  void travel(
                    conversationHref(n.who.id),
                    says('theySaid'),
                    looksFor('', [n.who.displayName]),
                    begin(),
                    {
                      person: n.who,
                    },
                  ),
              ),
            },
            later,
          ],
        };
      case 'followUp':
        return {
          text: n.accepted
            ? says('accepted', { who })
            : n.days
              ? says('followUp', { who, time: longAgo(n.days) })
              : says('followUpDue', { who }),
          person: n.who,
          acts: [seeDraft(n.who, n.draftId, n.draftId ? 'See it' : 'Write it'), later],
        };
      case 'write': {
        const lead: Says = !n.draftId
          ? 'writeNew'
          : g.blocks.includes('nerves')
            ? 'writeNerves'
            : g.blocks.includes('time')
              ? 'writeTime'
              : g.blocks.includes('words')
                ? 'writeWords'
                : 'write';
        return {
          text: says(lead, { who }),
          person: n.who,
          acts: [
            seeDraft(
              n.who,
              n.draftId,
              !n.draftId ? 'Write it' : lead === 'writeNerves' ? 'Just read it' : 'Look at it',
            ),
            later,
          ],
        };
      }
      case 'prep':
        return {
          text: says('prepCall', { who }),
          person: n.who,
          acts: [
            {
              label: 'Prep',
              run: helped(() => {
                void rest();
                openPrep(n.who.id);
              }),
            },
            later,
          ],
        };
      case 'catch':
        return {
          text: says('catchUp'),
          acts: [
            { label: 'Show me who', run: helped(() => void travel('/people', says('arrived'), [], begin())) },
            later,
          ],
        };
      case 'find':
        return {
          text: says('findSomeone'),
          acts: [
            { label: 'Show me', run: helped(() => void travel('/discover', says('arrived'), [], begin())) },
            later,
          ],
        };
    }
  };

  /** A goal was just set: one thing to start with, and then they are left to it. */
  const sayFirst = (l: TodayLook) => {
    const f = firstStep(l.goal, l.waiting ?? { replies: [], followUps: [], drafts: [], calls: [] });
    const who = 'who' in f ? f.who.firstName || f.who.displayName : '';
    const go =
      (href: string, looks: Look[] = [], person?: Person) =>
      () => {
        stir('helped');
        void travel(href, says('allYours'), looks, begin(), person ? { person } : {});
      };
    const [text, label, run] =
      f.kind === 'write' || f.kind === 'followUp'
        ? ([
            says(f.kind === 'write' ? 'startWrite' : 'startFollowUp', { who }),
            'Take a look',
            go(`/inbox?draft=${f.draftId}`, [{ words: f.who.displayName }], f.who),
          ] as const)
        : f.kind === 'catch'
          ? ([says('startCatch'), 'Show me who', go('/people')] as const)
          : ([says('startFind'), 'Find someone', go('/discover')] as const);
    say(`${says('goalSet')} ${text}`, {
      acts: [
        { label, run },
        { label: "I'll look around", quiet: true, run: () => close() },
      ],
      ...('who' in f ? { person: f.who } : {}),
    });
  };

  const decide = async (yes: boolean, edited?: { body: string; subject?: string }) => {
    const c = check;
    const cid = talk.current?.id;
    if (!c || !cid) return;
    if (!yes) {
      // a draft that is not sent stays in Drafts; an action that is not wanted is dropped
      if (c.id.startsWith('conf_') || c.tool !== 'send_draft') await engine.cancel(c.id);
      const next = begin();
      setMood('idle');
      say(says(c.draftId ? 'held' : 'dropped'));
      return settle(next, 2600);
    }
    const id = begin();
    setWorking(true);
    setMood('think');
    const env = await engine
      .approve(c.id, edited, c.draftId && !c.id.startsWith('conf_') ? { draftId: c.draftId } : undefined)
      .catch(() => ({ kind: 'error' as const, data: undefined, summary: says('blocked') }));
    if (env.kind !== 'error' && RESTARTS.has(c.tool)) {
      window.location.assign(
        `${import.meta.env.BASE_URL}${('href' in env && env.href ? env.href : '/').replace(/^\//, '')}`,
      );
      return;
    }
    if (turn.current !== id) return;
    setWorking(false);
    if (env.kind === 'error') {
      setMood('stuck');
      setCheck({ ...c, blocked: env.summary });
      return;
    }
    const sent = c.draftId ? await db.outbound.get(c.draftId) : undefined;
    if (!sent || !user)
      return showReply(replyOf([{ id: c.id, tool: c.tool, envelope: env }], ''), '', cid, id);
    const told = sentWords(sent, c.to?.firstName || c.to?.displayName || 'them');
    const person = c.to ? { person: c.to } : {};
    /** One press that changes where the message stands, and what to say when it did or could not. */
    const press = (label: string, run: () => Promise<boolean>, did: Says, not: Says): Act => ({
      label,
      run: () => {
        const again = begin();
        void run()
          .catch(() => false)
          .then((ok) => {
            if (turn.current !== again) return;
            setMood(ok ? 'happy' : 'stuck');
            say(says(ok ? did : not), person);
            void settle(again, 5000);
          });
      },
    });
    setMood(told.state === 'by_hand' ? 'ask' : 'happy');
    say(told.text, {
      ...person,
      acts:
        told.state === 'waiting'
          ? [press('Undo', () => undoQueued(user, sent.id), 'pulled', 'tooLate')]
          : told.state === 'by_hand'
            ? [
                press(
                  'I sent it',
                  async () => (await confirmHandoff(user, sent.id)).ok,
                  'byHand',
                  'notMarked',
                ),
                {
                  ...press('Not sent', () => revertHandoff(user, sent.id), 'backInDrafts', 'notMarked'),
                  quiet: true,
                },
              ]
            : [],
    });
    // one the student has to send stays until they say so; it also waits in Drafts
    if (told.state !== 'by_hand') void settle(id, 9000);
  };

  // ---- what is waiting ----------------------------------------------------------------------------------

  /** What is waiting, because they asked. */
  const tellWaiting = () => {
    say(says(notices.length > 1 ? 'waiting' : notices.length ? 'oneWaiting' : 'clear'), {
      waiting: notices.length > 0,
    });
  };

  const openNotice = (n: Notice) => {
    const id = begin();
    if (n.run || n.prep) {
      void rest();
      n.run?.();
      if (n.prep) openPrep(n.prep);
      return;
    }
    const line = n.kind === 'reply' || n.kind === 'question' ? says('theySaid') : says('arrived');
    void travel(n.href!, line, looksFor(n.href!, n.person ? [n.person.displayName] : []), id, {
      ...(n.person ? { person: n.person } : {}),
    });
  };

  useNews(
    userId ?? undefined,
    notices,
    () => isGuiding() || awake || !!motion.pointing() || studentBusy(lastKey.current),
    (news) => {
      const l = newsLine(news);
      if (!l) return;
      const id = begin();
      setMood('nudge');
      void motion.home();
      say(l.text, {
        ...(l.quote ? { quote: l.quote } : {}),
        ...(l.one?.person ? { person: l.one.person } : {}),
        acts: [
          {
            label: l.act,
            run: () => {
              if (l.one) return openNotice(l.one);
              wake();
              tellWaiting();
            },
          },
          { label: 'Later', quiet: true, run: () => void rest() },
        ],
      });
      void settle(id);
    },
  );

  // ---- what just happened -------------------------------------------------------------------------------

  /** what it saw the last time it looked, so that opening it never waits */
  const offer = useRef<{ nudge: Nudge; day: string } | undefined>(undefined);
  const status = useRef<Status[]>([]);
  /** when the questions stood down */
  const skipAsk = useRef(0);
  const saw = useRef<{ week: Week; known: Parameters<typeof remarkFor>[2] } | undefined>(undefined);
  openWith.current = () => {
    setOpener(undefined);
    const s = saw.current;
    setAsking(undefined);
    if (!userId) return;
    const now = new Date();
    const hello = firstToday(userId, now);
    if (now.getHours() < 5 && !saidToday(userId, 'late', now)) feel(userId, 'late', now);
    // what it leaned out for is what it says when it is pressed
    const n = offer.current;
    offer.current = undefined;
    setDoes((d) => (d === 'lean' ? undefined : d));
    // left unpressed so often that it stopped, any press starts it again
    if (n?.day === dayOf(now) || readNudges(userId).missed >= 4) pressed(userId);
    // only while it still holds: a message that went since is not brought up
    const fresh = today?.today.day === dayOf(now) ? today : undefined;
    const due = fresh?.nudge;
    const same = !!n && !!due && n.nudge.kind === due.kind && whoOf(n.nudge) === whoOf(due);
    const quiet = readNudges(userId);
    const spare = !quiet.off && !(quiet.until && Date.parse(quiet.until) > now.getTime());
    if (due && (same || (spare && !log.length && !saidToday(userId, 'nudge', now)))) {
      const g = readGoal(userId);
      setLog([]);
      const w = nudgeWords(due, g);
      if (w.person) nowAbout(w.person);
      return setOpener({
        text: w.text,
        kind: 'nudge',
        acts: w.acts,
        ...(w.person ? { person: w.person } : {}),
      });
    }
    if (log.length && Date.now() - spoke.current <= TALK_MS) return;
    if (hello) stir('hello');
    const g = readGoal(userId);
    if (shouldAsk(g) && !goalsHeldBack() && Date.now() - skipAsk.current > ASK_AGAIN_MS)
      return setOut(stepOf(g));
    if (fresh?.today.done && fresh.today.on && !saidToday(userId, 'goalDone', now))
      return setOpener({
        text: [says('goalDone'), guessOf(fresh.today)].filter(Boolean).join(' '),
        kind: 'goalDone',
      });
    const st = status.current.find((x) => !saidToday(userId, x.id, now, x.once));
    if (st) {
      const act = st.act;
      return setOpener({
        text: st.text(),
        kind: 'status',
        acts: act
          ? [
              {
                label: act.label,
                run: () => void travel(act.href, says('arrived'), looksFor(act.href, []), begin()),
              },
            ]
          : [],
      });
    }
    if (!s || readFeelings(userId, now).manner === 'plain') return;
    const r = remarkFor(s.week, readMind(userId, now), s.known, new Map(people.map((p) => [p.id, p])), now);
    if (!r) return;
    saidIt(userId, r, now);
    const who = 'who' in r ? r.who.firstName || r.who.displayName : '';
    const text =
      r.kind === 'question'
        ? r.q.text
        : r.kind === 'effort'
          ? says('effort', { n: r.days })
          : r.kind === 'cameTrue'
            ? r.call
              ? says('cameTrueCall', { who, when: callWhen(r.call, now) })
              : says('cameTrueReply', { who })
            : says(r.kind, { who });
    if ('who' in r) nowAbout(r.who);
    setOpener({ text, kind: r.kind, ...(r.kind === 'question' ? { q: r.q } : {}) });
  };

  /** It looks up, does its small thing, and goes back to sleep without a word. */
  const quietly = async (what: 'nod' | 'smile' | 'reply' | 'goal') => {
    const id = begin();
    setMood('peek');
    await wait(reduced() ? 0 : 320);
    if (turn.current !== id) return;
    setMood('happy');
    if (what === 'goal' || what === 'reply') {
      stir(what);
      if (what === 'reply') doOnce('nod', 1300);
      await wait(what === 'goal' ? FLASH_MS.proud : 1500);
    } else {
      setDoes(what);
      await wait(1500);
      setDoes((d) => (d === what ? undefined : d));
    }
    if (turn.current === id) void rest();
  };
  /** The first reply ever: once round the screen, and then who it was. */
  const lap = async (who: Person) => {
    const id = begin();
    setMood('happy');
    if (!reduced())
      for (const [x, y] of [
        [0.86, 0.2],
        [0.5, 0.12],
        [0.14, 0.22],
        [0.16, 0.74],
        [0.5, 0.84],
      ] as const) {
        await motion.spot((_, v) => ({ x: v.x + v.w * x, y: v.y + v.h * y }));
        if (turn.current !== id) return;
      }
    await motion.home();
    if (turn.current !== id) return;
    say(says('firstReply', { who: who.firstName || who.displayName }), {
      person: who,
      acts: [
        {
          label: 'Read it',
          run: () =>
            void travel(conversationHref(who.id), says('theySaid'), [{ words: who.displayName }], begin(), {
              person: who,
            }),
        },
      ],
    });
    void settle(id, 12_000);
  };
  const lookNow = useRef<() => Promise<void>>(async () => {});
  lookNow.current = async () => {
    if (!userId || document.hidden) return;
    // nothing is counted from an account that has not come down yet
    if (isServerUser(userId) && !(await pulledOnce(userId))) return;
    const now = new Date();
    const [week, goals] = await Promise.all([readWeek(userId, now), db.goals.get(userId)]);
    saw.current = { week, known: goals ?? {} };
    // read before anything below can stop here, so what it says when pressed is never yesterday's
    const [l, st] = user
      ? await Promise.all([lookAtToday(user, now), readStatus(user, now).catch(() => [])])
      : [undefined, []];
    if (l) setToday(l);
    status.current = st;
    const m = readMind(userId, now);
    const moment = momentFor(week, m);
    // a moment waits until it interrupts nothing, and until the morning
    if (moment && (quietHours(now) || isGuiding() || awakeRef.current || studentBusy(lastKey.current)))
      return;
    changeMind(userId, () => ({ replies: week.replied.length, sent: week.sent }), now);
    if (moment?.kind === 'lap') {
      feel(userId, 'reply', now);
      return void lap(moment.who);
    }
    if (moment) return void quietly(moment.kind === 'nod' ? 'reply' : moment.kind);
    if (!l) return;
    const free = () =>
      !document.hidden &&
      document.hasFocus() &&
      !isGuiding() &&
      !awakeRef.current &&
      !does &&
      !quietHours(now) &&
      !studentBusy(lastKey.current);
    if (!free()) return;
    // it is done for today: once, it is proud, and then it leaves them alone
    if (l.today.done && l.today.on && !saidToday(userId, 'proud', now)) return void quietly('goal');
    const big = st.find((x) => x.wakes && !saidToday(userId, x.id, now, x.once));
    if (big) return wakeFor(big);
    if (l.nudge && mayPeek(readNudges(userId), now)) void leanOut(l.nudge);
  };
  /** Something that cannot wait to be asked about: it wakes and says it, once. */
  const wakeFor = (st: Status) => {
    const id = begin();
    setMood('nudge');
    void motion.home();
    const act = st.act;
    say(st.text(), {
      acts: [
        ...(act
          ? [
              {
                label: act.label,
                run: () => void travel(act.href, says('arrived'), looksFor(act.href, []), begin()),
              },
            ]
          : []),
        { label: act ? 'Later' : 'Okay', quiet: true, run: () => void rest() },
      ],
    });
    void settle(id, 12_000);
  };
  /** One eye open, out of its corner a little, and not a word. Not pressed, it sits back and thinks nothing of it. */
  const leanOut = async (nudge: Nudge) => {
    if (!userId) return;
    const day = dayOf(new Date());
    const mine = { nudge, day };
    offer.current = mine;
    changeNudges(userId, () => ({ peeked: day }));
    setDoes('lean');
    let seen = 0;
    let busy = false;
    for (let t = 0; t < LEAN_MS; t += 500) {
      await wait(500);
      if (offer.current !== mine) return;
      if (!document.hidden && document.hasFocus()) seen += 500;
      if (awakeRef.current || isGuiding()) break;
      // they turned to something: it sits back, and that is not a no
      if (studentBusy(lastKey.current)) {
        busy = true;
        break;
      }
    }
    setDoes((d) => (d === 'lean' ? undefined : d));
    if (offer.current !== mine || busy) return;
    // one nobody could have seen counts for nothing, and may come again
    if (seen >= LEAN_MS * 0.6) ignored(userId);
    else changeNudges(userId, () => ({ peeked: undefined }));
  };
  const awakeRef = useRef(awake);
  awakeRef.current = awake;
  // the ring follows what happened within a moment of it, not at the next look
  const went = useLiveQuery(async () => {
    if (!userId) return '';
    const mine = { userId };
    return (
      await Promise.all([
        db.outbound.where('[userId+status]').equals([userId, 'sent']).count(),
        db.chats.where(mine).count(),
        db.chats
          .where(mine)
          .filter((c) => !!c.connectionRequestedAt)
          .count(),
        db.stageEvents.where(mine).count(),
        db.people.where(mine).count(),
      ])
    ).join();
  }, [userId]);
  const prep = new URLSearchParams(loc.search).get('prep');
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time something a number counts happened, or a prep was opened
  useEffect(() => {
    if (!user) return;
    if (prep) prepped(user.id, prep);
    if (!readGoal(user.id).setAt) return;
    let on = true;
    void lookAtToday(user)
      .then((l) => on && setToday(l))
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [went, user?.id, prep]);
  const ringNow =
    today?.goal.setAt && today.today.on && !today.today.stopped
      ? today.today.parts.length
        ? today.today.done
          ? undefined
          : today.today.share
        : today.goal.acts?.length
          ? 0
          : undefined
      : // a full ring before the first day would look like a day already done
        today && notStarted(today.goal, new Date())
        ? 0
        : undefined;
  // right after a goal is set the ring empties and fills once, piece by piece, so that what it says can be seen
  const [ringShown, setRingShown] = useState<number>();
  const showing = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => showing.current.forEach(clearTimeout), []);
  const showRing = () => {
    showing.current.forEach(clearTimeout);
    if (reduced()) return;
    const at = (ms: number, share: number | undefined) => setTimeout(() => setRingShown(share), ms);
    setRingShown(0);
    showing.current = [at(1300, 0.34), at(2500, 0.67), at(3700, 1), at(5600, undefined)];
  };
  const ringShare = ringShown ?? ringNow;
  // the walkthrough is over: the questions come next, while they have a minute for it
  const startGoals = useRef(() => {});
  startGoals.current = () => {
    if (!userId || goalsHeldBack() || !shouldAsk(readGoal(userId)) || openNow.current.open) return;
    wake();
    setOut(stepOf(readGoal(userId)));
  };
  useEffect(() => onAskGoals(() => startGoals.current()), []);
  const targets = useLiveQuery(async () => (userId ? await db.goals.get(userId) : undefined), [userId]);
  useEffect(() => {
    if (!userId) return;
    saw.current = undefined;
    setOpener(undefined);
    const look = () => void lookNow.current().catch(() => undefined);
    // what it saw before the page was left is old by the time they are back
    const seen = () => {
      if (document.hidden) saw.current = undefined;
      else look();
    };
    document.addEventListener('visibilitychange', seen);
    const first = setTimeout(look, 2500);
    const t = setInterval(look, 45_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [userId]);
  // the owner asked for the feedback somewhere else in Orbit
  const listFeedback = useRef(() => {});
  listFeedback.current = () => {
    wake();
    setOpener(undefined);
    void feedback('list');
  };
  useEffect(() => feedbackList.onAsk(() => listFeedback.current()), []);

  // asleep, whatever is waiting; it opens one eye for someone about to press it
  const [spying, setSpying] = useState(false);
  const resting: Mood = near || does === 'lean' || spying ? 'peek' : 'sleep';
  const [yawns, setYawns] = useState(false);
  const calm = ((): Mood => {
    if (!awake || !userId) return 'idle';
    const f = restingFace(readFeelings(userId), new Date());
    return f === 'content' ? 'idle' : f === 'groggy' && yawns ? 'yawn' : f;
  })();
  // busy faces win over a feeling, and asleep always looks asleep
  const face: Mood =
    mood === 'sleep'
      ? resting
      : flash && (mood === 'idle' || mood === 'happy')
        ? MAKES[flash].face
        : mood === 'idle'
          ? calm
          : mood;
  // slow in the morning and at night: it yawns now and then
  useEffect(() => {
    if (!awake || reduced()) return;
    let shut: ReturnType<typeof setTimeout> | undefined;
    const yawn = () => {
      setYawns(true);
      shut = setTimeout(() => setYawns(false), 1500);
    };
    const t = setInterval(yawn, 9000);
    return () => {
      clearInterval(t);
      clearTimeout(shut);
      setYawns(false);
    };
  }, [awake]);
  // habits, asleep only: a fast scroll rocks it, and it opens one eye at what is being written
  useEffect(() => {
    if (!userId || awake || reduced() || readFeelings(userId).manner !== 'full') return;
    let rocked = 0;
    let peeked = 0;
    let since = 0;
    let shut: ReturnType<typeof setTimeout> | undefined;
    const last = new WeakMap<EventTarget, { y: number; at: number; far: number }>();
    const scroll = (e: globalThis.Event) => {
      const el = e.target === document ? document.scrollingElement : (e.target as Element | null);
      if (!el || (el as Element).closest?.(OWN)) return;
      const now = performance.now();
      const was = last.get(el);
      const y = el.scrollTop;
      const far = was && now - was.at < 120 ? was.far * 0.8 + Math.abs(y - was.y) : 0;
      last.set(el, { y, at: now, far });
      if (far > 1500 && now - rocked > 20_000) {
        rocked = now;
        doOnce('wobble', 900);
      }
    };
    const typing = (e: globalThis.Event) => {
      const el = e.target as HTMLElement | null;
      if (!el || el.closest?.(OWN) || !(el.isContentEditable || el instanceof HTMLTextAreaElement)) return;
      const now = performance.now();
      if (!since || now - since > 20_000) since = now;
      if (now - since < 3000 || (peeked && now - peeked < 180_000)) return;
      peeked = now;
      since = 0;
      const b = el.getBoundingClientRect();
      const at = motion.at();
      const dx = b.left + b.width / 2 - at.x;
      const dy = b.top + b.height / 2 - at.y;
      const d = Math.hypot(dx, dy) || 1;
      motion.look({ x: dx / d, y: dy / d }, 0.8);
      setSpying(true);
      shut = setTimeout(() => setSpying(false), 3200);
    };
    window.addEventListener('scroll', scroll, { passive: true, capture: true });
    window.addEventListener('input', typing, { passive: true, capture: true });
    return () => {
      window.removeEventListener('scroll', scroll, { capture: true });
      window.removeEventListener('input', typing, { capture: true });
      clearTimeout(shut);
      setSpying(false);
      motion.look({ x: 0, y: 0 }, 0);
    };
  }, [awake, doOnce, motion, userId]);

  // ---- keys, pointer ------------------------------------------------------------------------------------

  const openNow = useRef({ open, awake, wake, close, working });
  openNow.current = { open, awake, wake, close, working };
  useEffect(
    () =>
      onOpenMascot(() => {
        if (isGuiding()) return;
        const o = openNow.current;
        if (o.open) o.close();
        else o.wake();
      }),
    [],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      lastKey.current = Date.now();
      const o = openNow.current;
      if (e.key !== 'Escape' || !o.awake || e.defaultPrevented) return;
      // a window open over the page closes first, unless the student is in the mascot's own
      const inside = (e.target as Element | null)?.closest?.(OWN);
      if (!inside && document.querySelector('[role="dialog"]:not([data-mascot] *)')) return;
      e.preventDefault();
      o.close();
    };
    const press = (e: PointerEvent) => {
      if (openNow.current.open && !(e.target as Element | null)?.closest?.(OWN)) {
        before.current = null;
        // it goes on with what it was asked, and says so beside itself when it is done
        if (openNow.current.working) show(false);
        else openNow.current.close();
      }
    };
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', press);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', press);
    };
  }, []);
  useEffect(() => () => abort.current?.abort(), []);

  // its eyes follow the pointer while it is awake
  useEffect(() => {
    const el = bot.current;
    if (!awake || !el || reduced()) return;
    const look = (e: PointerEvent) => {
      const at = motion.at();
      const dx = e.clientX - at.x;
      const dy = e.clientY - at.y;
      const d = Math.hypot(dx, dy) || 1;
      motion.look({ x: dx / d, y: dy / d }, Math.min(1, d / 160));
    };
    window.addEventListener('pointermove', look, { passive: true });
    return () => {
      window.removeEventListener('pointermove', look);
      el.style.removeProperty('--gx');
      el.style.removeProperty('--gy');
    };
  }, [awake, motion]);

  const drag = useRef<
    | {
        x: number;
        y: number;
        moved: boolean;
        lx: number;
        ly: number;
        at: number;
        fast: number;
        dizzy?: boolean;
      }
    | undefined
  >(undefined);
  const wasDragged = useRef(false);
  const onDown = (e: ReactPointerEvent) => {
    if (e.button) return;
    const at = { x: e.clientX, y: e.clientY };
    drag.current = { ...at, moved: false, lx: at.x, ly: at.y, at: performance.now(), fast: 0 };
    wasDragged.current = false;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 7) return;
    if (!d.moved) {
      d.moved = true;
      begin();
      show(false);
      setLine(undefined);
      setMood('nudge');
    }
    // swung about fast for a third of a second is enough to make anyone dizzy
    const t = performance.now();
    const speed = Math.hypot(e.clientX - d.lx, e.clientY - d.ly) / Math.max(1, t - d.at);
    d.fast = speed > 0.95 ? d.fast + (t - d.at) : Math.max(0, d.fast - (t - d.at) * 0.5);
    d.lx = e.clientX;
    d.ly = e.clientY;
    d.at = t;
    if (d.fast > 330) d.dizzy = true;
    motion.hold({ x: e.clientX, y: e.clientY });
  };
  const onUp = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = undefined;
    if (!d?.moved) return;
    wasDragged.current = true;
    const id = turn.current;
    void motion.drop({ x: e.clientX, y: e.clientY }).then(async () => {
      if (d.dizzy) {
        setMood('idle');
        stir('dizzy');
        await wait(FLASH_MS.dizzy);
      }
      if (turn.current === id) setMood('sleep');
    });
  };

  // ---- the box ------------------------------------------------------------------------------------------

  const { rows, sure } = useMemo(
    () => (open ? matchesFor(q, { actions, people }) : { rows: [], sure: false }),
    [open, q, actions, people],
  );
  // what is typed is said to it, unless it is plainly the name of someone or somewhere: then that is first
  // "/": the commands, as in the chat. One picked stands in the box by itself, and what is typed is its words.
  const prefix = /^\/fb\s/i.exec(q)?.[0] ?? '';
  const [menuShut, setMenuShut] = useState(false);
  const commands =
    !prefix && !menuShut && /^\/[a-z]*$/i.test(q)
      ? HERE.filter((c) => c.name.startsWith(q.slice(1).toLowerCase()))
      : [];
  const pane = useRef<HTMLDivElement>(null);
  const shots = useShots({
    on: open && (!!prefix || holding.current),
    zone: pane,
    onStart: () => setQ((was) => `/fb ${was.replace(/^\/[a-z]*\s*/i, '')}`),
    onAdded: () => input.current?.focus({ preventScroll: true }),
    onProblem: (why) => say(why),
  });
  holding.current = shots.count > 0;
  // a command alone has nothing to send yet
  const typed = (!commands.length && !!q.slice(prefix.length).trim()) || shots.count > 0;
  const count = q.trim() && !shots.count && !q.startsWith('/') ? rows.length : 0;
  const asksPlace = !!q.trim() && (!!smallTalk(q) || !!readLocally(q, { actions, people }));
  const chosen = pick ?? (sure && !asksPlace && count ? 0 : -1);
  // a picture given to Orbi is always feedback, so it needs no "/fb" first
  const fbOn = !!prefix || shots.count > 0;
  // where the cursor goes once the box shows the words without the command, counted in the whole text
  const caret = useRef<number | undefined>(undefined);
  const write = (next: string, at: number) => {
    const cut = /^\/fb\s/i.exec(next)?.[0].length ?? 0;
    // only when the box is about to show something other than what was typed
    if (cut !== prefix.length) caret.current = Math.max(0, at - cut);
    setQ(next);
    setPick(undefined);
    setMenuShut(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time the text changes
  useLayoutEffect(() => {
    if (caret.current !== undefined) input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = undefined;
  }, [q]);
  const pickCommand = (c: SlashCommand) => {
    input.current?.focus({ preventScroll: true });
    write(`/${c.name} `, c.name.length + 2);
  };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (commands[0]) return pickCommand(commands[0]);
    if (shots.count) return request(FB.test(q) ? q : `/fb ${q}`, shots.take('feedback'));
    // the command waits for its words
    if (!q.trim() || /^\/fb\s*$/i.test(q)) return;
    const row = rows[chosen];
    if (row) {
      setQ('');
      void doLocal(row.go);
    } else request(q);
  };
  // the newest thing said is the one in view
  const talkBox = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time something is said
  useLayoutEffect(() => {
    talkBox.current?.scrollTo({ top: talkBox.current.scrollHeight });
    // the button that was pressed is gone: typing goes on in the field (a finger would only get the keyboard)
    if (open && document.activeElement === document.body && window.matchMedia('(pointer: fine)').matches)
      input.current?.focus({ preventScroll: true });
  }, [log, open]);

  return (
    <div
      className="mascot-root"
      data-mascot
      data-up={awake}
      data-testid="mascot"
      style={guiding ? { visibility: 'hidden' } : undefined}
    >
      <svg ref={lines} className="mascot-lines" aria-hidden />
      <div ref={float}>
        {check ? (
          <CheckCard key={check.id} c={check} busy={working} onDecide={decide} />
        ) : line ? (
          <SayLine key={line.id} line={line} />
        ) : open ? (
          <div className="mascot-panel mascot-glass mascot-window" ref={pane} data-testid="mascot-panel">
            {shots.over && <DropHere />}
            <div className="mascot-talk" id="mascot-list" ref={talkBox}>
              {count > 0 ? (
                <div role="listbox" aria-label="Matches">
                  {rows.map((r, i) => (
                    <MatchRow
                      key={r.id}
                      row={r}
                      id={`mascot-row-${i}`}
                      on={i === chosen}
                      onOver={() => setPick(i)}
                      onPick={() => void doLocal(r.go)}
                    />
                  ))}
                </div>
              ) : asking && goal && user ? (
                <GoalTalk
                  key={asking.n}
                  onStep={(from) => setAsking((a) => a && { ...a, from })}
                  goal={goal}
                  functions={targets?.targetFunctions ?? NO_WORK}
                  savedCycle={targets?.cycleLabel}
                  gradYear={user.graduationYear}
                  from={asking.from}
                  // a goal that is set is changed as a whole, once they say it is right: left half way, the old one stands
                  onGoal={(patch) =>
                    setGoal((g) => (asking.whole && g ? { ...g, ...patch } : changeGoal(user.id, patch)))
                  }
                  onFunctions={(next) => void saveGoals(user.id, { targetFunctions: next })}
                  onDone={async () => {
                    const id = turn.current;
                    await saveGoal(user, goal);
                    const l = await lookAtToday(user);
                    setToday(l);
                    // closed, or on to something else, while it was being saved
                    if (turn.current !== id || !isOpen.current) return true;
                    setAsking(undefined);
                    stir('helped');
                    sayFirst(l);
                    showRing();
                    return true;
                  }}
                  onLater={
                    asking.again
                      ? undefined
                      : () => {
                          const g = changeGoal(user.id, { putOff: readGoal(user.id).putOff + 1 });
                          skipAsk.current = Date.now();
                          setAsking(undefined);
                          say(says(g.putOff >= 2 ? 'goalNever' : 'goalLater'));
                        }
                  }
                />
              ) : log.length ? null : (
                <div className="mascot-hello">
                  <h2 data-testid="mascot-opener" data-kind={opener?.kind}>
                    {opener?.text ?? 'What can I do for you?'}
                  </h2>
                  {opener?.acts && opener.acts.length > 0 && (
                    <div className="mascot-does">
                      {opener.acts.map((a) => (
                        <button
                          key={a.label}
                          type="button"
                          className={a.quiet ? 'goal-quiet' : 'mascot-go'}
                          onClick={() => {
                            // what it opened with stays the first thing said in the talk
                            const said = opener.text;
                            setOpener(undefined);
                            setLog([{ id: ++lineId.current, text: said, acts: [] }]);
                            a.run();
                          }}
                          data-testid={a.quiet ? 'mascot-later' : 'mascot-do'}
                        >
                          {a.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {opener?.q && (
                    <button type="button" onClick={() => request('Not now')} data-testid="mascot-pass">
                      Not now
                    </button>
                  )}
                  {/* on a hard day it asks for nothing, and its own question stands alone */}
                  {(fbOn || opener?.q || opener?.acts?.length || opener?.kind === 'dayOff'
                    ? []
                    : ideasFor(loc.pathname)
                  ).map((t) => (
                    <button key={t} type="button" onClick={() => request(t)} data-testid="mascot-idea">
                      {t}
                    </button>
                  ))}
                </div>
              )}
              {/* always there, so that a first answer is read out too */}
              <div
                role="log"
                aria-label="What you and Orbi said"
                hidden={count > 0 || !log.length}
                data-testid="mascot-log"
              >
                {log.map((l, i) => (
                  <Said key={l.id} line={l} last={i === log.length - 1}>
                    {l.waiting &&
                      notices.map((n) => <NoticeRow key={n.id} n={n} onOpen={() => openNotice(n)} />)}
                  </Said>
                ))}
              </div>
            </div>
            <form
              className="mascot-bar"
              data-shots={shots.tiles.length > 0 || undefined}
              // a question card is only for answering it: nothing to type under it
              hidden={!!(asking && goal && user)}
              onSubmit={submit}
            >
              {commands.length > 0 && (
                <CommandMenu
                  id="mascot-commands"
                  commands={commands}
                  active={0}
                  onActive={() => undefined}
                  onPick={pickCommand}
                />
              )}
              <ShotStrip
                tiles={shots.tiles}
                onRemove={(id) => {
                  shots.remove(id);
                  input.current?.focus({ preventScroll: true });
                }}
              />
              {prefix && (
                <span
                  className={`mascot-command ${COMMAND_LOOK}`}
                  id="mascot-command"
                  data-testid="command-token"
                >
                  {prefix.trim()}
                </span>
              )}
              <input
                ref={input}
                value={q.slice(prefix.length)}
                className={commands.length ? COMMAND_LOOK : undefined}
                onChange={(e) => {
                  const typed = e.target.value;
                  const next = prefix && FB.test(typed) ? typed : prefix + typed;
                  write(next, next.length - typed.length + (e.target.selectionStart ?? typed.length));
                }}
                onPaste={shots.onPaste}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (commands[0] && e.key === 'Tab' && !e.shiftKey) {
                    e.preventDefault();
                    return pickCommand(commands[0]);
                  }
                  // the first Escape puts the list away, the next one Orbi
                  if (commands[0] && e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    e.nativeEvent.stopImmediatePropagation();
                    return setMenuShut(true);
                  }
                  const { selectionStart, selectionEnd } = e.currentTarget;
                  if (prefix && e.key === 'Backspace' && !selectionStart && !selectionEnd) {
                    e.preventDefault();
                    // held down to clear the words, it stops at the command while that has pictures with it
                    if (!(shots.count && e.repeat))
                      write(prefix.trim() + q.slice(prefix.length), prefix.trim().length);
                    return;
                  }
                  if (!count || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
                  e.preventDefault();
                  // up from the first goes back to what was typed
                  const to = chosen + (e.key === 'ArrowDown' ? 1 : -1);
                  setPick(to >= count ? -1 : to < -1 ? count - 1 : to);
                }}
                role="combobox"
                aria-expanded={count > 0 || commands.length > 0}
                aria-controls={commands.length ? 'mascot-commands' : 'mascot-list'}
                aria-activedescendant={
                  commands[0]
                    ? commandRowId('mascot-commands', commands[0].name)
                    : count && chosen >= 0
                      ? `mascot-row-${chosen}`
                      : undefined
                }
                aria-describedby={prefix ? 'mascot-command' : asking ? 'goal-question' : undefined}
                aria-label="Ask Orbi"
                placeholder={
                  shots.count
                    ? 'Add a few words, or just send'
                    : prefix
                      ? "What's good, or what's broken?"
                      : opener?.q
                        ? 'Tell me'
                        : asking
                          ? 'Or ask me anything'
                          : 'Ask, or tell me what to do'
                }
                autoComplete="off"
                enterKeyHint="go"
                data-testid="mascot-input"
              />
              {fbOn && !working && <AddShots onFiles={shots.add} className="mascot-key" />}
              {working && !typed ? (
                <button
                  type="button"
                  className="mascot-key"
                  data-kind="stop"
                  aria-label="Stop"
                  onClick={stop}
                  data-testid="mascot-stop"
                >
                  <Square size={13} fill="currentColor" aria-hidden />
                </button>
              ) : (
                typed && (
                  <button type="submit" className="mascot-key" data-kind="send" aria-label="Send">
                    <ArrowUp size={17} aria-hidden />
                  </button>
                )
              )}
            </form>
          </div>
        ) : null}
      </div>
      <button
        ref={bot}
        type="button"
        className="mascot-bot"
        data-awake={awake}
        data-mood={face}
        data-does={does}
        data-share={ringShare?.toFixed(2)}
        style={{ '--way': motion.corner().endsWith('l') ? 1 : -1 } as React.CSSProperties}
        data-testid="mascot-button"
        data-tour="search-button"
        aria-label="Ask Orbi"
        onPointerEnter={(e) => e.pointerType === 'mouse' && setNear(true)}
        onPointerLeave={() => setNear(false)}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && setNear(true)}
        onBlur={() => setNear(false)}
        aria-expanded={open}
        aria-keyshortcuts="Control+K Meta+K /"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClick={() => {
          if (wasDragged.current) {
            wasDragged.current = false;
            return;
          }
          // while it is saying something, a press asks for more; its list or a check open, it puts them away
          if (open || check) close();
          else wake();
        }}
      >
        <span className="mascot-breath">
          <span className="mascot-body" data-part="body">
            <Face mood={face} {...(ringShare === undefined ? {} : { share: ringShare })} />
          </span>
        </span>
      </button>
      <span className="sr-only" role="status">
        {line && !open
          ? `${line.text}${line.quote ? ` ${line.quote}` : ''}`
          : check
            ? `Check this first. ${check.title}`
            : ''}
      </span>
    </div>
  );
}

/** "tomorrow at 2 PM", "in 2 hours" */
function callWhen(at: string, now: Date): string {
  const d = new Date(at);
  const left = d.getTime() - now.getTime();
  if (d.toDateString() === now.toDateString()) return inWords(left);
  const time = d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    ...(d.getMinutes() ? { minute: '2-digit' } : {}),
  });
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  return d.toDateString() === next.toDateString()
    ? `tomorrow at ${time}`
    : `${d.toLocaleDateString('en-US', { weekday: 'long' })} at ${time}`;
}

/** What to circle on a page it was sent to: the setting the address names, else who it is about. */
/** One of the people a number is about, for saying it is not sure they are one. */
const AS_ONE: Record<string, string> = {
  customers: 'a customer',
  cofounders: 'a cofounder',
  investors: 'an investor',
  sponsors: 'a sponsor',
  advisors: 'an advisor',
  professors: 'a professor',
  lab: 'in a lab',
  grads: 'a grad student',
  program: 'in the program',
};
/** Who was counted today without being sure, said out loud. */
const guessOf = (t: { unsure?: { name: string; k: string } }): string =>
  t.unsure ? says('notSure', { who: t.unsure.name, what: AS_ONE[t.unsure.k] ?? 'who you mean' }) : '';

function looksFor(href: string, names: string[]): Look[] {
  const spot = settingById(href.split('#')[1]);
  return [...(spot ? settingLooks(spot).filter((l) => !l.title) : []), ...names.map((words) => ({ words }))];
}

const Words = ({ text, from = 0 }: { text: string; from?: number }) => (
  <>
    {text.split(' ').map((w, i) => (
      <span key={i} className="w" style={{ '--i': i + from } as React.CSSProperties}>
        {w}{' '}
      </span>
    ))}
  </>
);

/** One thing said in the talk. What can be pressed about it is there only while it is the newest. */
function Said({ line, last, children }: { line: Line; last: boolean; children?: ReactNode }) {
  if (line.mine)
    return (
      <div className="mascot-mine">
        {line.shots && <SentShots urls={line.shots} />}
        {line.text && (
          <p>
            {FB.test(line.text) && <span className={COMMAND_LOOK}>{line.text.slice(0, 3)}</span>}
            {line.text.replace(/^\/fb\b/i, '')}
          </p>
        )}
      </div>
    );
  return (
    <div className="mascot-said" data-busy={line.busy || undefined} data-testid="mascot-said">
      <p>{line.text}</p>
      {children}
      {line.rows && (
        <ul className="mascot-notes" data-testid="mascot-feedback">
          {line.rows.map((r) => (
            <li key={r.id}>
              <b title={r.email}>{r.name}</b>
              <time dateTime={r.at}>{saidAt(r.at)}</time>
              <p>{r.text}</p>
              {r.shots && <TheirShots shots={r.shots} />}
            </li>
          ))}
        </ul>
      )}
      {/* while it works, Stop is in the bar, where Send is */}
      {last && !line.busy && line.acts.length > 0 && (
        <div className={line.list ? 'choices' : 'acts'}>
          {line.acts.map((a) => (
            <button
              key={a.label + (a.sub ?? '')}
              type="button"
              className={line.list ? 'mascot-row' : 'mascot-act'}
              data-quiet={a.quiet || undefined}
              onClick={a.run}
            >
              {line.list ? (
                <span className="what">
                  <b>{a.label}</b>
                  {a.sub && <small>{a.sub}</small>}
                </span>
              ) : (
                a.label
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SayLine({ line }: { line: Line }) {
  if (line.list)
    return (
      <div className="mascot-glass mascot-sheet mascot-panel" style={{ gap: 0 }} data-testid="mascot-line">
        <h2>{line.text}</h2>
        {line.acts.map((a) => (
          <button key={a.label + (a.sub ?? '')} type="button" className="mascot-row" onClick={a.run}>
            <span className="what">
              <b style={a.quiet ? { color: 'var(--color-ink-3)' } : undefined}>{a.label}</b>
              {a.sub && <small>{a.sub}</small>}
            </span>
          </button>
        ))}
      </div>
    );
  return (
    <div className="mascot-glass mascot-say" data-face={!!line.person} data-testid="mascot-line">
      {line.person && (
        <Avatar name={line.person.displayName} src={line.person.photoUrl} id={line.person.id} size={28} />
      )}
      <span className="words">
        <Words text={line.text} />
        {line.quote && (
          <span className="quote">
            <Words text={line.quote} from={line.text.split(' ').length} />
          </span>
        )}
      </span>
      {line.acts.length > 0 && (
        <span className="acts">
          {line.acts.map((a) => (
            <button
              key={a.label}
              type="button"
              className={line.busy ? 'mascot-key' : 'mascot-act'}
              data-quiet={!!a.quiet}
              data-kind={line.busy ? 'stop' : undefined}
              aria-label={a.label}
              onClick={a.run}
            >
              {line.busy ? <Square size={12} fill="currentColor" aria-hidden /> : a.label}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

function NoticeRow({ n, onOpen }: { n: Notice; onOpen: () => void }) {
  const Icon = ICONS[n.kind];
  return (
    <div className="flex items-center">
      <button
        type="button"
        className="mascot-row"
        onClick={onOpen}
        data-testid={n.kind === 'morning' ? 'morning-resume' : 'mascot-notice'}
      >
        {n.person ? (
          <Avatar name={n.person.displayName} src={n.person.photoUrl} id={n.person.id} size={32} />
        ) : (
          <span className="mark">
            <Icon size={16} strokeWidth={1.75} aria-hidden />
          </span>
        )}
        <span className="what">
          <b>{n.title}</b>
          <small>{n.sub}</small>
        </span>
        <em>{n.act}</em>
      </button>
      {n.dismiss && (
        <button type="button" className="mascot-act" data-quiet onClick={n.dismiss}>
          Not now
        </button>
      )}
    </div>
  );
}

function MatchRow({
  row,
  id,
  on,
  onOver,
  onPick,
}: {
  row: Match;
  id: string;
  on: boolean;
  onOver: () => void;
  onPick: () => void;
}) {
  let mark: ReactNode;
  if (row.person) mark = <Avatar name={row.label} src={row.person.photoUrl} id={row.person.id} size={32} />;
  else
    mark = (
      <span className="mark">
        {row.go.kind === 'setting' ? (
          <SlidersHorizontal size={15} aria-hidden />
        ) : (
          <ArrowRight size={15} aria-hidden />
        )}
      </span>
    );
  return (
    <button
      type="button"
      role="option"
      aria-selected={on}
      id={id}
      className="mascot-row"
      data-on={on}
      data-testid="mascot-match"
      onMouseMove={onOver}
      onClick={onPick}
    >
      {mark}
      <span className="what">
        <b>{row.label}</b>
        {row.sub && <small>{row.sub}</small>}
      </span>
    </button>
  );
}

/** The whole of what is about to happen, before it does. */
function CheckCard({
  c,
  busy,
  onDecide,
}: {
  c: Check;
  busy: boolean;
  onDecide: (yes: boolean, edited?: { body: string; subject?: string }) => void;
}) {
  const [body, setBody] = useState(c.draft ? (c.draft.bodyFinal ?? c.draft.bodyDraft) : '');
  const [subject, setSubject] = useState(c.draft?.subject ?? '');
  const [editing, setEditing] = useState(false);
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const how = c.draft ? (c.draft.channel === 'linkedin' ? 'LinkedIn message' : 'Email') : '';
  return (
    <div
      ref={first}
      tabIndex={-1}
      role="dialog"
      aria-label="Check this first"
      className="mascot-glass mascot-sheet mascot-check"
      data-testid="mascot-check"
      style={{ outline: 'none' }}
    >
      <h2>Check this first</h2>
      <p className="title">{c.to && c.draft ? `${how} to ${c.to.displayName}` : c.title}</p>
      {c.draft &&
        (editing ? (
          <>
            {c.draft.subject !== undefined && (
              <input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" />
            )}
            <textarea value={body} onChange={(e) => setBody(e.target.value)} aria-label="Message" />
          </>
        ) : (
          <>
            {subject && <p className="note">Subject: {subject}</p>}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long message is scrolled with the keyboard */}
            <div className="text" tabIndex={0} data-testid="mascot-check-text">
              {body}
            </div>
          </>
        ))}
      {!c.draft && c.lines.length > 0 && <div className="text">{c.lines.join('\n')}</div>}
      {c.blocked && (
        <p className="note" role="alert" style={{ color: 'var(--color-warn)' }}>
          {c.blocked}
        </p>
      )}
      <div className="mascot-foot">
        <button
          type="button"
          className="mascot-go"
          disabled={busy || (!!c.draft && !body.trim())}
          onClick={() => onDecide(true, c.draft ? { body, ...(subject ? { subject } : {}) } : undefined)}
          data-testid="mascot-yes"
        >
          {c.label}
        </button>
        {c.draft && !editing && (
          <button type="button" className="mascot-act" disabled={busy} onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        <button
          type="button"
          className="mascot-act"
          data-quiet
          disabled={busy}
          onClick={() => onDecide(false)}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
