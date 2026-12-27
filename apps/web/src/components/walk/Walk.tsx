/**
 * The guided walkthrough: Orbi shows three things Orbit does, on Orbit's own pages, with a made-up student's people. The
 * student presses the real buttons; Orbi says what to press and then what the page answered. The page stays in view
 * in the dark that is open over what is being shown. The opening, the card and Orbi move as one (stage.ts).
 */
import { Check, List } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { inWalkFrame, orbiStays, tellPage } from '../../walkFrame';
import { Body } from '../mascot/Body';
import type { Mood } from '../mascot/Face';
import { inSight, measure } from '../mascot/find';
import { type Box, clamp, shared } from '../mascot/geometry';
import { setGuiding } from '../mascot/guiding';
import { reduced, useMotion, viewNow } from '../mascot/useMotion';
import { onStartTour } from '../tour/startTour';
import { LESSONS, type WalkStep } from './lessons';
import { placeWords, type Side } from './place';
import { cardAt, makeStage, ORBI, ORBI_SCALE, orbiOn, type Pose, sideOf, timeFor } from './stage';
import { AGAIN_KEY, setWalking, WALK_KEY } from './walking';
import './walk.css';

type Where = { is: 'hello' | 'list' | 'end' } | { is: 'step'; lesson: number; step: number; run: number };
type Face = 'hello' | 'list' | 'end';
type At = { lesson: number; step: number };
type Said = { title: string; text: string; side: Side; next?: string; back: boolean };
const DONE_KEY = `${WALK_KEY}:done`;
const PAD = 8;
const BAR = 70;
const apart = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h);
const grown = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, w: b.w + by * 2, h: b.h + by * 2 });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const savedDone = (): string[] => {
  try {
    return JSON.parse(sessionStorage.getItem(DONE_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
};

/** A press on the covered page does nothing, not even take the cursor out of the field being used. */
const keepCursor = (e: React.MouseEvent) => e.preventDefault();

/** What the page keeps over the top or the bottom edge of `box`, where `el` is: a map that stays put, the chat's field. */
function coverAt(el: HTMLElement, box: Box, edge: 'top' | 'bottom'): HTMLElement | undefined {
  const x = clamp(box.x + box.w / 2, 1, window.innerWidth - 1);
  // a little further in as well: what stays there may leave a gap at the very edge
  let over = [6, 44, 90]
    .filter((d) => d === 6 || d < box.h / 2)
    .map((d) => (edge === 'top' ? box.y + d : box.y + box.h - d))
    .filter((y) => y >= 0 && y <= window.innerHeight)
    .map((y) => document.elementsFromPoint(x, y).find((e) => !e.closest('.walk, .mascot-root')))
    .find((e): e is HTMLElement => !!e && !el.contains(e) && !e.contains(el));
  // all of what stays there, not only the part the point fell on
  while (over?.parentElement && !over.parentElement.contains(el)) over = over.parentElement;
  return over;
}
/** The part of `box` nothing is over. */
function clear(box: Box, over: { top?: HTMLElement; bottom?: HTMLElement }): Box {
  const top = Math.max(box.y, over.top?.isConnected ? over.top.getBoundingClientRect().bottom + PAD : box.y);
  const end = Math.min(
    box.y + box.h,
    over.bottom?.isConnected ? over.bottom.getBoundingClientRect().top - PAD : box.y + box.h,
  );
  // hardly anything of it left: better all of it, partly covered
  return end - top < 40 ? box : { ...box, y: top, h: end - top };
}

/** Puts words in a field the way typing does, so the page hears every letter. */
async function typeInto(sel: string, text: string, live: () => boolean) {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel);
  if (!el || !('value' in el)) return;
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
  const put = (v: string) => {
    set?.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  el.focus({ preventScroll: true });
  if (reduced()) return put(text);
  for (let i = 1; i <= text.length && live(); i++) {
    put(text.slice(0, i));
    await wait(34);
  }
}

export default function Walk() {
  const nav = useNavigate();
  const loc = useLocation();
  const [where, setWhere] = useState<Where>(() => ({
    is: sessionStorage.getItem(WALK_KEY) === 'start' ? 'hello' : 'list',
  }));
  const [done, setDone] = useState(savedDone);
  const [missing, setMissing] = useState(false);
  const [side, setSide] = useState<Side>('left');
  /** the step whose words are on the card; behind `where` until everything sets off for the next one */
  const [shown, setShown] = useState<At>();
  /** what the card said before, on its way out */
  const [old, setOld] = useState<Said>();
  const [mood, setMood] = useState<Mood>('idle');
  const [away, setAway] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const bot = useRef<HTMLSpanElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const none = useRef<HTMLDivElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const block = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const [words, setWords] = useState('');
  const say = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const eyes = useRef<{ x: number; y: number } | undefined>(undefined);
  /** what the last step lit, and whether the next one is on the same page and can be glided to */
  const wasLit = useRef<HTMLElement | undefined>(undefined);
  const near = useRef(false);
  /** what is on the card, as it is drawn now; and how much of it could be read when it was left */
  const onCard = useRef<Said | undefined>(undefined);
  const carried = useRef(0);
  const runs = useRef(0);
  /** the keyboard was on the card: it goes on from the next Next */
  const refocus = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const motion = useMotion({ bot, lines, float: none }, { guide: true });

  const stage = useMemo(
    () =>
      makeStage((p, words) => {
        const v = veil.current;
        const c = say.current;
        if (!v || !c) return;
        for (const k of ['x', 'y', 'w', 'h'] as const)
          v.style.setProperty(`--${k}`, `${p.box[k].toFixed(1)}px`);
        v.style.setProperty('--hole', p.hole.toFixed(3));
        c.style.transform = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0)`;
        c.style.opacity = p.card.toFixed(3);
        c.style.visibility = p.card > 0.01 ? 'visible' : 'hidden';
        c.style.setProperty('--h', `${p.h.toFixed(1)}px`);
        c.style.setProperty('--old', words.old.toFixed(3));
        c.style.setProperty('--now', words.now.toFixed(3));
        // its buttons can be pressed once they can be read
        const ready = words.now > 0.6;
        if (root.current && ready !== root.current.hasAttribute('data-ready')) {
          root.current.toggleAttribute('data-ready', ready);
          if (ready && refocus.current) {
            refocus.current = false;
            if (document.activeElement === document.body)
              text.current?.querySelector<HTMLElement>('.walk-next')?.focus({ preventScroll: true });
          }
        }
        motion.carry(orbiOn(p, c.offsetWidth), p.scale, eyes.current);
      }),
    [motion],
  );

  const lesson = where.is === 'step' ? LESSONS[where.lesson]! : undefined;
  const step: WalkStep | undefined = where.is === 'step' ? lesson!.steps[where.step] : undefined;
  const key = where.is === 'step' ? `${where.lesson}.${where.step}` : where.is;
  const run = where.is === 'step' ? where.run : 0;
  const path = useRef('');
  path.current = loc.pathname + loc.search;

  useEffect(() => {
    // a reload in the middle comes back to the list, not to the hello
    const first = setTimeout(() => sessionStorage.setItem(WALK_KEY, 'on'), 500);
    return () => clearTimeout(first);
  }, []);
  // put away, the page is the student's and Orbi goes back to its corner and to sleep; asked to show them round, it
  // comes back with the list
  const gone = where.is === 'list' && away;
  useEffect(() => {
    if (gone) return onStartTour(() => setAway(false));
    setGuiding(true);
    setWalking(true);
    return () => {
      setGuiding(false);
      setWalking(false);
    };
  }, [gone]);
  useEffect(() => sessionStorage.setItem(DONE_KEY, JSON.stringify(done)), [done]);

  /** Opens a step on its page. A step with no page of its own goes on from what is open, or from the one before it. */
  const go = useCallback(
    (l: number, s: number, back = false, close = false) => {
      const steps = LESSONS[l]!.steps;
      let to = s;
      if (back) while (to > 0 && !steps[to]!.at) to--;
      const at = steps[to]!.at;
      if (at && path.current !== at) nav(at);
      if (at === '/')
        document
          .querySelector<HTMLElement>('[data-tour="new-chat"], [data-testid="mobile-new-chat"]')
          ?.click();
      // the words on the card go out from how far in they were; a step skipped before it could be read leaves the ones
      // before it to finish going
      const w = stage.words;
      if (w.now > 0.05) setOld(onCard.current);
      carried.current = w.now > 0.05 ? w.now : w.old;
      refocus.current = !!text.current?.contains(document.activeElement);
      near.current = close && (!at || path.current === at) && at !== '/';
      setMissing(false);
      setWhere({ is: 'step', lesson: l, step: to, run: ++runs.current });
    },
    [nav, stage],
  );
  /** whether messages went out since the made-up people were last set up: they cannot be written to again */
  const sent = useRef(false);
  if (step?.after) sent.current = true;
  const start = (l: number) => {
    if (!sent.current || !LESSONS[l]!.steps.some((x) => x.after)) return go(l, 0);
    sessionStorage.setItem(AGAIN_KEY, String(l));
    nav('/walkthrough');
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens
  useEffect(() => {
    const again = sessionStorage.getItem(AGAIN_KEY);
    sessionStorage.removeItem(AGAIN_KEY);
    if (again !== null && LESSONS[Number(again)]) go(Number(again), 0);
  }, []);
  const list = useCallback(() => {
    setWhere({ is: 'list' });
    // a panel left open would sit over the page the student is now free to use
    if (document.querySelector('[role="dialog"]')) nav(path.current.split('?')[0]!);
  }, [nav]);
  const next = useCallback(() => {
    if (where.is !== 'step') return;
    if (where.step + 1 < LESSONS[where.lesson]!.steps.length)
      return go(where.lesson, where.step + 1, false, !step?.press);
    const now = [...new Set([...done, LESSONS[where.lesson]!.id])];
    setDone(now);
    setMood('happy');
    if (now.length === LESSONS.length) {
      nav('/');
      setWhere({ is: 'end' });
    } else list();
  }, [where, step, done, go, list, nav]);
  const back = () =>
    where.is === 'step' && where.step > 0 && !step?.after && go(where.lesson, where.step - 1, true, true);

  // new words wait unseen on the card until it sets off with them
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for every step
  useLayoutEffect(() => {
    if (where.is !== 'step') return;
    stage.wait(carried.current);
  }, [run]);

  // the step itself: find what it is about, take everything there together, and see when it is done
  /** its words are still being typed in */
  const typing = useRef(false);
  const nextRef = useRef(next);
  nextRef.current = next;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new step starts this, not each redraw
  useEffect(() => {
    if (!step || where.is !== 'step') return;
    const here: At = { lesson: where.lesson, step: where.step };
    const close = near.current;
    const before = wasLit.current;
    let live = true;
    let frame = 0;
    let set = false;
    let typed = false;
    let played = false;
    // a question still being typed cannot be sent half way
    let typedAll = !step.type;
    typing.current = !typedAll;
    // room was kept under a field for its answers: once they are there, the card looks for its place once more
    let settled = !step.type;
    let pressed = false;
    let marked: HTMLElement | undefined;
    let litEl: HTMLElement | undefined;
    let heldToast: HTMLElement | undefined;
    let said = false;
    let lostAt = 0;
    let calm: ReturnType<typeof setTimeout> | undefined;
    // once the button is pressed the page is on its way to the next step: the card holds still until then
    // (a press that led nowhere lets it go again after a moment)
    let clickedAt = 0;
    let clickedOn: Box | undefined;
    let clicked: HTMLElement | undefined;
    let closed = false;
    const onPress = () => {
      clickedAt = performance.now();
      clickedOn = lit;
      clicked = marked;
    };
    // the finger was scrolling, not pressing
    const onCancel = () => {
      clickedAt = 0;
    };
    window.addEventListener('pointercancel', onCancel, true);
    let scrolledAt = 0;
    const onScroll = () => {
      scrolledAt = performance.now();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    const began = performance.now();
    let still = 0;
    let last: Box | undefined;
    /** what is lit, with its margin, as of the last frame */
    let lit: Box | undefined;
    /** where the card sits, what it covers there and how far off it is */
    let seat:
      | { x: number; y: number; side: Side; cover: number; gap: number; as: string; h: number }
      | undefined;
    /** the page scrolling to what is lit, on the same clock as everything else */
    let rolls: { el: Element; x0: number; y0: number; x: number; y: number }[] = [];
    let rolling = false;
    /** where what is lit will be once it has */
    let rollTo: Box | undefined;
    /** what the page keeps over the edges of what is lit, looked up now and then */
    let over: { top?: HTMLElement; bottom?: HTMLElement } = {};
    let overAt = 0;

    const mark = (target: HTMLElement | undefined) => {
      if (target === marked) return;
      marked?.removeAttribute('data-walk-press');
      marked?.removeEventListener('click', onPress, true);
      marked?.removeEventListener('pointerdown', onPress, true);
      target?.setAttribute('data-walk-press', '');
      target?.addEventListener('click', onPress, true);
      // some controls answer as the finger goes down, before there is a click
      target?.addEventListener('pointerdown', onPress, true);
      marked = target;
    };
    const light = (el: HTMLElement) => {
      if (el === litEl) return;
      litEl?.removeAttribute('data-walk-lit');
      el.setAttribute('data-walk-lit', '');
      litEl = el;
      wasLit.current = el;
      // a notice that is being explained does not go away while it is read
      const toast =
        el.closest<HTMLElement>('[role="status"]') ?? el.querySelector<HTMLElement>('[role="status"]');
      if (toast && toast !== heldToast) {
        heldToast = toast;
        toast.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      }
    };
    /** Works out how the page has to scroll for `el` to be seen, without scrolling it yet. */
    const planScroll = (el: HTMLElement, viewH: number) => {
      const up: Element[] = [];
      for (let n = el.parentElement; n; n = n.parentElement)
        if (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1) up.push(n);
      const was = up.map((n) => ({ el: n, x0: n.scrollLeft, y0: n.scrollTop }));
      const h = el.getBoundingClientRect().height;
      if (!inSight(el) && h < viewH * 0.55)
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      // something tall is read from its first line
      else if (!inSight(el) && measure(el).box.y > el.getBoundingClientRect().top + 4)
        el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
      // out from under what stays in place over it
      const top = coverAt(el, measure(el).box, 'top');
      const roll =
        up.find((n) => /auto|scroll/.test(getComputedStyle(n).overflowY)) ?? document.scrollingElement;
      if (top) {
        const under = top.getBoundingClientRect().bottom + PAD * 2 - el.getBoundingClientRect().top;
        if (under > 0) roll?.scrollBy({ top: -under, behavior: 'instant' });
      } else {
        const box = measure(el).box;
        const low = coverAt(el, box, 'bottom');
        const hid = low ? el.getBoundingClientRect().bottom + PAD * 2 - low.getBoundingClientRect().top : 0;
        const spare = box.y - (roll?.getBoundingClientRect().top ?? 0) - PAD * 2;
        if (hid > 0 && spare > 0) roll?.scrollBy({ top: Math.min(hid, spare), behavior: 'instant' });
      }
      rolls = was
        .map((r) => ({ ...r, x: r.el.scrollLeft, y: r.el.scrollTop }))
        .filter((r) => Math.abs(r.x - r.x0) + Math.abs(r.y - r.y0) > 1);
      if (reduced()) rolls = [];
      // read at the end of the way: from here, part of it may still be cut off by the edge of what scrolls
      const there = measure(el).box;
      over = { top: coverAt(el, there, 'top'), bottom: coverAt(el, there, 'bottom') };
      overAt = performance.now();
      rollTo = clear(there, over);
      for (const r of rolls) r.el.scrollTo({ left: r.x0, top: r.y0, behavior: 'instant' });
      rolling = rolls.length > 0;
    };
    /** What is lit, with its margin, where it will be once the page has scrolled. */
    const read = (el: HTMLElement): Box => {
      if (rolling && rollTo) return grown(rollTo, PAD);
      const box = measure(el).box;
      const t = performance.now();
      if (t - overAt > 200) {
        overAt = t;
        over = { top: coverAt(el, box, 'top'), bottom: coverAt(el, box, 'bottom') };
      }
      return grown(clear(box, over), PAD);
    };
    const cardSize = () => ({ w: say.current!.offsetWidth, h: Math.max(text.current!.offsetHeight, 84) });
    const roomNow = () => {
      const v = viewNow();
      return { x: v.x + 14, y: v.y + 14, w: v.w - 28, h: v.h - 28 - BAR };
    };
    const how = (at: { x: number; y: number }, size: { w: number; h: number }, box: Box) => ({
      cover: shared({ ...at, ...size }, box) / (size.w * size.h),
      gap:
        Math.max(0, box.x - at.x - size.w, at.x - box.x - box.w) +
        Math.max(0, box.y - at.y - size.h, at.y - box.y - box.h),
    });
    const sit = (box: Box) => {
      const size = cardSize();
      const room = roomNow();
      // what is typed is answered under the field: the card leaves that room free from the start
      const p = placeWords(
        step.type && !typedAll ? { ...box, h: box.h + (step.type.room ?? 130) } : box,
        size,
        room,
      );
      // Orbi stays at the end of the card it is at: changing ends would take it across the words
      const orbi = seat?.side ?? p.orbi;
      seat = {
        x: p.x,
        y: p.y,
        side: orbi,
        ...how(p, size, box),
        as: `${size.w} ${room.w} ${room.h}`,
        h: size.h,
      };
      setSide(orbi);
    };
    /** The whole picture as it should be for `box`. With nothing to light, the card stands alone in the dark. */
    const goal = (box: Box | undefined): Pose => {
      const size = cardSize();
      const room = roomNow();
      const at = seat ?? {
        x: room.x + (room.w - size.w) / 2,
        y: room.y + (room.h - size.h) / 2,
        side: 'left' as Side,
      };
      return {
        box: box ?? stage.pose!.box,
        x: clamp(at.x, room.x, room.x + room.w - size.w),
        y: clamp(at.y, room.y, room.y + room.h - size.h),
        h: size.h,
        side: sideOf(at.side),
        scale: ORBI_SCALE,
        card: 1,
        hole: box ? 1 : 0,
      };
    };
    const leave = (t: number, to: Pose, fresh: boolean) => {
      const ms = reduced() ? 1 : timeFor(stage.pose!, to);
      // a scroll still under way goes on from where it is
      for (const r of rolls) {
        r.x0 = r.el.scrollLeft;
        r.y0 = r.el.scrollTop;
      }
      root.current?.style.setProperty('--move', `${Math.round(ms)}ms`);
      stage.leave(t, ms, fresh);
    };
    /** Everything sets off for this step in this one frame: the light, the card, its words, Orbi, the strip. */
    const setOff = (t: number, el: HTMLElement | undefined) => {
      set = true;
      if (el) {
        planScroll(el, viewNow().h);
        lit = read(el);
        light(el);
      }
      if (lit) sit(lit);
      const to = goal(lit);
      const now = stage.pose!;
      if (now.card < 0.02) {
        stage.wait(0);
        // the card was closed: it opens out of Orbi, whichever end of it Orbi is going to be at
        const w = say.current!.offsetWidth;
        const orbi = orbiOn(now, w);
        stage.set({
          ...now,
          x: orbi.x - (to.side ? w - ORBI.x : ORBI.x),
          y: orbi.y - ORBI.y,
          h: to.h,
          side: to.side,
          box: now.hole < 0.02 && !now.box.w ? grown(to.box, 24) : now.box,
        });
      }
      leave(t, to, true);
      setShown(here);
      setMood('talk');
      calm = setTimeout(() => live && setMood('idle'), 1700);
    };

    const tick = () => {
      if (!live) return;
      frame = requestAnimationFrame(tick);
      const t = performance.now();
      const el = step.on();
      const waited = t - began;
      if (el && typeof step.say === 'function') setWords(step.say());
      // what was pressed may take the lit thing away with it (a panel that closes): still a press that worked
      if (set && step.press && !pressed && step.press.until()) {
        pressed = true;
        mark(undefined);
        setMood('happy');
        setTimeout(() => live && nextRef.current(), 60);
      }
      if (pressed) {
        stage.shut(t, reduced());
        return;
      }
      // with nothing to press in sight for a while, Next stands in, so a step can never leave the student stuck
      const lost = !el || (!!step.press && !step.press.on());
      const held = clickedAt > 0 && t - clickedAt < 2500;
      if (!lost) lostAt = 0;
      else lostAt ||= t;
      if (lost && !said && !held && t - lostAt > 6000) {
        said = true;
        setMissing(true);
        if (!set) setOff(t, el);
      } else if (!lost && said) {
        said = false;
        setMissing(false);
      }

      if (!set) {
        // gone back to: what it asks for was done already, so it is put back to be done again
        if (step.undo && el && step.press?.until()) step.undo();
        // the page is about to change, or is slow to: everything closes at once and opens again on the new place.
        // A step on the same page is glided to, with nothing closing on the way
        if (!close || waited > 200 || !before?.isConnected) stage.shut(t, reduced());
        if (!el) return;
        const m = measure(el).box;
        still = last && apart(m, last) < 1 ? still + 1 : 0;
        last = m;
        // a step that asks for a press waits for its button too: what is lit often changes as the button comes in
        const whole = !step.press || !!step.type || !!step.press.on() || waited > 2600;
        if ((still >= (close ? 3 : 10) && whole) || waited > 3200) setOff(t, el);
        else return;
      }

      if (rolling) {
        const k = stage.along(t);
        for (const r of rolls)
          r.el.scrollTo({ left: r.x0 + (r.x - r.x0) * k, top: r.y0 + (r.y - r.y0) * k, behavior: 'instant' });
        if (k >= 1) {
          rolling = false;
          rolls = [];
        }
      }
      if (el) {
        // it was moved to another place on the page (a card to its next column): the page goes along if it has to
        const moved = !!litEl && litEl !== el && !held && !rolling;
        light(el);
        if (moved && !inSight(el)) {
          planScroll(el, viewNow().h);
          lit = read(el);
          sit(lit);
          leave(t, goal(lit), false);
        }
        const now = read(el);
        // what was pressed is on its way somewhere else: nothing chases it, the light and the card close together
        if (held && clickedOn && apart(now, clickedOn) > 12) {
          closed = true;
          still = last && apart(now, last) < 1 ? still + 1 : 0;
          last = now;
          // a step of two presses goes on as soon as its second button is there
          const more = step.press?.on();
          if (!(more && more !== clicked && still >= 10)) {
            stage.shut(t, reduced());
            return;
          }
          clickedAt = 0;
        }
        if (closed && !(clickedAt && held)) {
          // the press led nowhere: everything opens again on where the thing is now
          closed = false;
          lit = undefined;
          seat = undefined;
        }
        if (lit && seat && !rolling) {
          const dx = now.x - lit.x;
          const dy = now.y - lit.y;
          const grew = Math.abs(now.w - lit.w) + Math.abs(now.h - lit.h);
          // it moved as it is: the card goes with it
          if (grew < 1) {
            seat.x += dx;
            seat.y += dy;
          }
          const jumped = Math.max(Math.abs(dx), Math.abs(dy), grew) > 24;
          const size = cardSize();
          const room = roomNow();
          const at = {
            x: clamp(seat.x, room.x, room.x + room.w - size.w),
            y: clamp(seat.y, room.y, room.y + room.h - size.h),
          };
          const is = how(at, size, now);
          // the card stays put while it can; when it would be in the way, or left behind, it goes to a better place
          still = last && apart(last, now) < 1 ? still + 1 : 0;
          last = now;
          const again = typedAll && !settled && still > 6;
          if (again) settled = true;
          const off =
            (again && is.cover > 0) || is.cover > seat.cover + 0.04 || (typedAll && is.gap > seat.gap + 110);
          if (seat.as !== `${size.w} ${room.w} ${room.h}`) {
            // the window is being resized: everything follows it, and only a real change of place is a move
            sit(now);
            const to = goal(now);
            if (!stage.moving && Math.hypot(to.x - stage.pose!.x, to.y - stage.pose!.y) > 60)
              leave(t, to, false);
          } else if (seat.h !== size.h) {
            // the card says more or less than it did: it grows, it does not snap
            seat.h = size.h;
            leave(t, goal(now), false);
          } else if (off && !held) {
            sit(now);
            leave(t, goal(now), false);
          } else if (jumped && !(grew < 1 && t - scrolledAt < 120)) leave(t, goal(now), false);
        } else if (!seat) {
          sit(now);
          leave(t, goal(now), false);
        }
        lit = now;
        eyes.current = { x: now.x + now.w / 2, y: now.y + now.h / 2 };
      } else if (held) {
        closed = true;
        stage.shut(t, reduced());
        return;
      } else if (closed) {
        closed = false;
        lit = undefined;
        seat = undefined;
        leave(t, goal(undefined), false);
      }
      const landed = stage.draw(t, goal(lit));

      const view = viewNow();
      if (block.current && lit)
        block.current.style.clipPath = `path(evenodd, "M0 0H${view.w + 40}V${view.h + 40}H0ZM${lit.x} ${lit.y}h${lit.w}v${lit.h}h${-lit.w}Z")`;
      const target = typedAll ? step.press?.on() : undefined;
      mark(target);
      // the strip gives way to what it would cover
      const strip = bar.current?.getBoundingClientRect();
      const under = (hit: { left: number; top: number; right: number; bottom: number } | undefined) =>
        !!hit &&
        !!strip &&
        hit.bottom > strip.top &&
        hit.top < strip.bottom &&
        hit.right > strip.left &&
        hit.left < strip.right;
      bar.current?.toggleAttribute(
        'data-aside',
        under(target?.getBoundingClientRect()) ||
          (!!lit && under({ left: lit.x, top: lit.y, right: lit.x + lit.w, bottom: lit.y + lit.h })),
      );
      if (step.play && !played && landed && el) {
        played = true;
        void Promise.resolve(step.play()).catch(() => undefined);
      }
      if (step.type && !typed && landed && el) {
        typed = true;
        void typeInto(step.type.into, step.type.text, () => live).then(() => {
          typedAll = true;
          typing.current = false;
        });
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      live = false;
      typing.current = false;
      step.leave?.();
      cancelAnimationFrame(frame);
      clearTimeout(calm);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('pointercancel', onCancel, true);
      mark(undefined);
      litEl?.removeAttribute('data-walk-lit');
      if (block.current) block.current.style.clipPath = '';
      heldToast?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    };
  }, [run, stage]);

  // on the screens of its own, Orbi stands by what it says; it goes there on the same clock, as the card closes
  // biome-ignore lint/correctness/useExhaustiveDependencies: the screen decides, not each redraw
  useEffect(() => {
    if (where.is === 'step') return;
    const big = where.is !== 'list';
    wasLit.current = undefined;
    eyes.current = undefined;
    setShown(undefined);
    setMood(where.is === 'end' ? 'happy' : 'talk');
    const calm = setTimeout(() => setMood('idle'), 2200);
    const goal = (): Pose => {
      // measured without its own coming in, so Orbi heads for where it is going to be
      const p = panel.current;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const at = !p
        ? { x: w - 60, y: h - 50 }
        : big
          ? { x: w / 2, y: p.getBoundingClientRect().top + 72 }
          : { x: p.offsetLeft + p.offsetWidth - 54, y: p.offsetTop - 16 };
      const now = stage.pose;
      return {
        box: now?.box ?? { x: w / 2, y: h / 2, w: 0, h: 0 },
        ...cardAt(at),
        h: now?.h ?? 0,
        side: 0,
        scale: big ? 1.5 : 0.9,
        card: 0,
        // over the list the dark lifts as a whole (walk.css); closing it first would be a flash of black
        hole: big || inWalkFrame ? 0 : (now?.hole ?? 0),
      };
    };
    let frame = 0;
    let rest = 0;
    const tick = () => {
      const t = performance.now();
      if (stage.draw(t, goal())) rest++;
      // the lean and the ring come to rest a little after the rest of it
      if (rest < 70) frame = requestAnimationFrame(tick);
    };
    const go = () => {
      rest = 0;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
    };
    if (!stage.pose) stage.set(goal());
    else {
      const ms = reduced() ? 1 : timeFor(stage.pose, goal());
      root.current?.style.setProperty('--move', `${Math.round(ms)}ms`);
      stage.leave(performance.now(), ms, false);
    }
    go();
    window.addEventListener('resize', go);
    return () => {
      clearTimeout(calm);
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', go);
      // a lesson started from the list opens from the dark, not from where the last one ended
      if (stage.pose) stage.set({ ...stage.pose, card: 0, hole: 0, box: { x: 0, y: 0, w: 0, h: 0 } });
    };
  }, [key, away, stage]);

  // During a step the page has one thing to press: the button the step asks for. Every other button and link is faded
  // and does nothing (walk.css), so a step that explains has only Next, and one that asks has only its button.
  useEffect(() => {
    if (where.is !== 'step') return;
    const html = document.documentElement;
    html.setAttribute('data-walk-step', '');
    return () => html.removeAttribute('data-walk-step');
  }, [where.is]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (where.is !== 'step') {
        if (e.key === 'Escape' && inWalkFrame) leave();
        return;
      }
      // the keyboard cannot press a faded button either
      const on = e.target as HTMLElement | null;
      // nor send the words before they are all there
      if (e.key === 'Enter' && typing.current && !on?.closest?.('.walk')) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (
        (e.key === 'Enter' || e.key === ' ') &&
        on?.closest?.('button, a[href], [role="button"]') &&
        !on.closest('.walk, [data-walk-press]')
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const inField = (e.target as HTMLElement | null)?.closest?.('input,textarea,[contenteditable="true"]');
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        list();
      } else if (!inField && e.key === 'ArrowRight' && !step?.press) next();
      else if (!inField && e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  /** back to the student's own Orbit; on the server that shows only this, the made-up one stays to look around in */
  const leave = () => {
    if (inWalkFrame) return tellPage(done.length === LESSONS.length ? 'done' : 'skipped');
    setAway(true);
    list();
  };
  // up and drawn: the page it lies over can show it
  useEffect(() => {
    let two = 0;
    const one = requestAnimationFrame(() => {
      two = requestAnimationFrame(() => tellPage('ready'));
    });
    return () => {
      cancelAnimationFrame(one);
      cancelAnimationFrame(two);
    };
  }, []);
  // between the parts there is nothing to use on the made-up student's page
  useEffect(() => {
    if (!inWalkFrame || where.is === 'step') return;
    const page = document.getElementById('root');
    page?.toggleAttribute('inert', true);
    return () => void page?.toggleAttribute('inert', false);
  }, [where.is]);

  const upNext = LESSONS.findIndex((l) => !done.includes(l.id));

  // a screen that is left fades out while everything sets off from it
  const out = where.is === 'step';
  const up = where.is === 'step' || (where.is === 'list' && away) ? undefined : where.is;
  const faces = useRef<{ up?: Face; left?: Face }>({});
  if (faces.current.up !== up) faces.current = { up, left: faces.current.up };
  const leaving = faces.current.left;
  const bigs = (['hello', 'end'] as const).filter((f) => f === up || f === leaving);
  // the card keeps its words while it closes
  const lastAt = useRef<At | undefined>(undefined);
  if (where.is === 'step') lastAt.current = { lesson: where.lesson, step: where.step };
  const card = lastAt.current;
  const cardStep = card && LESSONS[card.lesson]!.steps[card.step];
  const bars = shown ?? card;
  if (card && cardStep)
    onCard.current = {
      title: cardStep.title,
      text: typeof cardStep.say === 'string' ? cardStep.say : words,
      side,
      next:
        !cardStep.press || missing
          ? card.step === LESSONS[card.lesson]!.steps.length - 1
            ? 'Done'
            : 'Next'
          : undefined,
      back: card.step > 0 && !cardStep?.after,
    };

  return createPortal(
    <div className="walk" ref={root} data-mascot data-testid="walk" data-at={key}>
      {(where.is !== 'list' || inWalkFrame) && (
        <div className="walk-block" ref={block} onMouseDown={keepCursor} aria-hidden />
      )}
      <div
        className="walk-veil"
        ref={veil}
        data-off={(where.is === 'list' && !inWalkFrame) || undefined}
        aria-hidden
      />
      <div
        ref={say}
        className="walk-say"
        data-testid="walk-say"
        inert={!out}
        style={{ visibility: 'hidden' }}
      >
        <div className="walk-shell">
          {old && (
            <div className="walk-text walk-old" data-orbi={old.side} aria-hidden inert>
              <h2 className="walk-title">{old.title}</h2>
              <p className="walk-words">{old.text}</p>
              {(old.next || old.back) && (
                <div className="walk-acts">
                  {old.next && <span className="walk-next">{old.next}</span>}
                  {old.back && <span className="walk-quiet">Back</span>}
                </div>
              )}
            </div>
          )}
          {card && cardStep && (
            <div className="walk-text" ref={text} data-orbi={side} key={`${card.lesson}.${card.step}`}>
              <h2 className="walk-title">{cardStep.title}</h2>
              <p className="walk-words">{typeof cardStep.say === 'string' ? cardStep.say : words}</p>
              {/* a step that asks for a press has one thing to press: the real button, lit on the page. Next shows
                  only on a step that explains, or if the button cannot be found */}
              {(!cardStep.press || missing || (card.step > 0 && !cardStep.after)) && (
                <div className="walk-acts">
                  {(!cardStep.press || missing) && (
                    <button type="button" className="walk-next" onClick={next} data-testid="walk-next">
                      {card.step === LESSONS[card.lesson]!.steps.length - 1 ? 'Done' : 'Next'}
                    </button>
                  )}
                  {card.step > 0 && !cardStep.after && (
                    <button type="button" className="walk-quiet" onClick={back} data-testid="walk-back">
                      Back
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {bars && (
        <nav
          ref={bar}
          className="walk-bar"
          aria-label="Walkthrough"
          data-testid="walk-bar"
          data-off={!out || !shown || undefined}
          inert={!out || !shown}
        >
          <b>{LESSONS[bars.lesson]!.name}</b>
          <span className="walk-parts">
            {LESSONS.map((l, i) => (
              <button
                key={l.id}
                type="button"
                title={l.name}
                aria-label={l.name}
                aria-current={i === bars.lesson || undefined}
                onClick={() => start(i)}
              >
                <i
                  style={
                    {
                      '--done':
                        i === bars.lesson ? (bars.step + 1) / l.steps.length : done.includes(l.id) ? 1 : 0,
                    } as React.CSSProperties
                  }
                />
              </button>
            ))}
          </span>
          <button
            type="button"
            className="walk-quiet"
            onClick={list}
            aria-label="All three"
            title="All three"
            data-testid="walk-list-open"
          >
            <List size={17} aria-hidden />
          </button>
        </nav>
      )}

      {bigs.map((f) => (
        <div
          className="walk-mid"
          ref={f === up ? panel : undefined}
          key={f}
          data-testid={`walk-${f}`}
          data-out={f !== up || undefined}
          inert={f !== up}
        >
          <h2>{f === 'hello' ? 'Hi, I’m Orbi' : 'That’s Orbit'}</h2>
          <p>
            {f === 'hello'
              ? 'Let’s try three things together. The people are made up and nothing gets sent.'
              : !inWalkFrame || orbiStays
                ? 'I’ll be asleep in the corner. Tap me to ask something, or to have me do it for you.'
                : 'Now try it with your own people.'}
          </p>
          <div className="walk-acts">
            {f === 'hello' ? (
              <>
                <button type="button" className="walk-next" onClick={() => go(0, 0)} data-testid="walk-start">
                  Start
                </button>
                <button type="button" className="walk-quiet" onClick={leave} data-testid="walk-later">
                  Not now
                </button>
              </>
            ) : (
              <>
                <button type="button" className="walk-next" onClick={leave} data-testid="walk-leave">
                  {inWalkFrame ? 'Go to my Orbit' : 'Look around'}
                </button>
                <button
                  type="button"
                  className="walk-quiet"
                  onClick={() => nav('/walkthrough')}
                  data-testid="walk-again"
                >
                  Play it again
                </button>
              </>
            )}
          </div>
        </div>
      ))}

      {(up === 'list' || leaving === 'list') && (
        <div
          className="walk-list"
          ref={up === 'list' ? panel : undefined}
          data-testid="walk-list"
          data-out={up !== 'list' || undefined}
          inert={up !== 'list'}
        >
          <h2>
            {done.length === LESSONS.length
              ? 'All three done'
              : done.length
                ? 'What next?'
                : 'Pick one to try'}
          </h2>
          <p>
            {done.length} of {LESSONS.length} done
          </p>
          {LESSONS.map((l, i) => (
            <button
              key={l.id}
              type="button"
              className="walk-item"
              data-next={i === upNext || undefined}
              onClick={() => start(i)}
              data-testid={`walk-item-${l.id}`}
            >
              <span className="walk-tick" data-done={done.includes(l.id) || undefined}>
                {done.includes(l.id) && <Check size={12} strokeWidth={3} aria-label="Done" />}
              </span>
              <span>
                <b>{l.name}</b>
                <small>{l.gain}</small>
              </span>
            </button>
          ))}
          <div className="walk-foot">
            <button type="button" className="walk-quiet" onClick={leave} data-testid="walk-away">
              {inWalkFrame ? 'Go to my Orbit' : 'Look around'}
            </button>
          </div>
        </div>
      )}
      <div
        className="mascot-root"
        data-guide
        data-up="true"
        style={gone ? { visibility: 'hidden' } : undefined}
      >
        <svg ref={lines} className="mascot-lines" aria-hidden />
        <div ref={none} />
        <Body ref={bot} mood={mood} id="walk-orbi" />
      </div>
    </div>,
    document.body,
  );
}
