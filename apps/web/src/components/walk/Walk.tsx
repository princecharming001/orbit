/**
 * The guided walkthrough: Orbi shows six things Orbit does, on Orbit's own pages, with a made-up student's people. The
 * student presses the real buttons; Orbi says what to press and then what the page answered. The page stays in view
 * under a light veil that opens softly over what is being shown.
 */
import { Check, List } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Body } from '../mascot/Body';
import type { Mood } from '../mascot/Face';
import { inSight, measure } from '../mascot/find';
import { type Box, far } from '../mascot/geometry';
import { setGuiding } from '../mascot/guiding';
import { reduced, useMotion, viewNow } from '../mascot/useMotion';
import { LESSONS, type WalkStep } from './lessons';
import { type Placed, placeWords } from './place';
import { setWalking, WALK_KEY } from './walking';
import './walk.css';

type Where = { is: 'hello' | 'list' | 'end' } | { is: 'step'; lesson: number; step: number };
const DONE_KEY = `${WALK_KEY}:done`;
const PAD = 8;
const BAR = 70;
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

/** Something stuck to the top of the page (a map that stays put) sits over the top of `el`. */
function coveredTop(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  const x = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
  const y = r.top + 6;
  if (y < 0 || y > window.innerHeight) return false;
  const top = document
    .elementsFromPoint(x, y)
    .find((e) => !(e as HTMLElement).closest('.walk, .mascot-root'));
  return !!top && !el.contains(top) && !top.contains(el);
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
  const [ready, setReady] = useState(false);
  const [missing, setMissing] = useState(false);
  const [placed, setPlaced] = useState<Placed>();
  const [mood, setMood] = useState<Mood>('idle');
  const [away, setAway] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const bot = useRef<HTMLSpanElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const none = useRef<HTMLDivElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const block = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  // the opening glides from one step's place to the next; Orbi stays where it last stood until it has somewhere to go
  const lastBox = useRef<Box | undefined>(undefined);
  const lastSpot = useRef<{ x: number; y: number } | undefined>(undefined);
  const [glide, setGlide] = useState(false);
  const [words, setWords] = useState('');
  const say = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const motion = useMotion({ bot, lines, float: none }, { guide: true });

  const lesson = where.is === 'step' ? LESSONS[where.lesson]! : undefined;
  const step: WalkStep | undefined = where.is === 'step' ? lesson!.steps[where.step] : undefined;
  const key = where.is === 'step' ? `${where.lesson}.${where.step}` : where.is;
  const path = useRef('');
  path.current = loc.pathname + loc.search;

  useEffect(() => {
    // a reload in the middle comes back to the list, not to the hello
    const first = setTimeout(() => sessionStorage.setItem(WALK_KEY, 'on'), 500);
    setGuiding(true);
    setWalking(true);
    return () => {
      clearTimeout(first);
      setGuiding(false);
      setWalking(false);
    };
  }, []);
  useEffect(() => sessionStorage.setItem(DONE_KEY, JSON.stringify(done)), [done]);

  /** Opens a step on its page. A step with no page of its own goes on from what is open, or from the one before it. */
  const go = useCallback(
    (l: number, s: number, back = false) => {
      const steps = LESSONS[l]!.steps;
      let to = s;
      if (back) while (to > 0 && !steps[to]!.at) to--;
      const at = steps[to]!.at;
      if (at && path.current !== at) nav(at);
      if (at === '/')
        document
          .querySelector<HTMLElement>('[data-tour="new-chat"], [data-testid="mobile-new-chat"]')
          ?.click();
      setReady(false);
      setMissing(false);
      setPlaced(undefined);
      setGlide(false);
      setWhere({ is: 'step', lesson: l, step: to });
    },
    [nav],
  );
  const list = useCallback(() => {
    setWhere({ is: 'list' });
    // a panel left open would sit over the page the student is now free to use
    if (document.querySelector('[role="dialog"]')) nav(path.current.split('?')[0]!);
  }, [nav]);
  const next = useCallback(() => {
    if (where.is !== 'step') return;
    if (where.step + 1 < LESSONS[where.lesson]!.steps.length) return go(where.lesson, where.step + 1);
    const now = [...new Set([...done, LESSONS[where.lesson]!.id])];
    setDone(now);
    setMood('happy');
    if (now.length === LESSONS.length) {
      nav('/');
      setWhere({ is: 'end' });
    } else list();
  }, [where, done, go, list, nav]);
  const back = () => where.is === 'step' && where.step > 0 && go(where.lesson, where.step - 1, true);

  // the step itself: find what it is about, keep the opening, and the words on it, and see when it is done
  const nextRef = useRef(next);
  nextRef.current = next;
  useEffect(() => {
    if (!step) return;
    let live = true;
    let frame = 0;
    let typed = false;
    let pressed = false;
    let marked: HTMLElement | undefined;
    let litEl: HTMLElement | undefined;
    let heldToast: HTMLElement | undefined;
    // a question still being typed cannot be sent half way
    let typedAll = !step.type;
    // once the button is pressed the page is on its way to the next step: Orbi and the words hold still until then
    // (a press that led nowhere lets them go again after a moment)
    let clickedAt = 0;
    const onPress = () => {
      clickedAt = performance.now();
    };
    let said = false;
    let box: Box | undefined;
    let put: { p: Placed; box: Box; w: number; h: number; vw: number; vh: number } | undefined;
    let scrolled: HTMLElement | undefined;
    const began = performance.now();
    let still = 0;
    let last: Box | undefined;
    setMood('talk');
    const calm = setTimeout(() => live && setMood('idle'), 1700);

    const tick = () => {
      if (!live) return;
      frame = requestAnimationFrame(tick);
      const el = step.on();
      const view = viewNow();
      if (el && typeof step.say === 'function') setWords(step.say());
      // with nothing to press in sight for a while, Next stands in, so a step can never leave the student stuck
      const lost = !el || (!!step.press && !pressed && !step.press.on());
      if (lost) {
        if (!said && performance.now() - began > 6000) {
          said = true;
          setMissing(true);
        }
        if (!el) return;
      } else if (said) {
        said = false;
        setMissing(false);
      }
      if (scrolled !== el) {
        scrolled = el;
        const r = el.getBoundingClientRect();
        if (!inSight(el) && r.height < view.h * 0.8)
          el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        else if (coveredTop(el) && r.height < view.h * 0.6)
          el.scrollIntoView({ block: 'end', behavior: 'instant' });
      }
      const m = measure(el).box;
      still =
        last &&
        Math.abs(m.x - last.x) + Math.abs(m.y - last.y) + Math.abs(m.w - last.w) + Math.abs(m.h - last.h) < 1
          ? still + 1
          : 0;
      last = m;
      if (still < 4 && !box) return;
      const want: Box = { x: m.x - PAD, y: m.y - PAD, w: m.w + PAD * 2, h: m.h + PAD * 2 };
      // the opening grows out of what is lit, then stays on it
      const from = box ??
        lastBox.current ?? { x: want.x - 30, y: want.y - 30, w: want.w + 60, h: want.h + 60 };
      const k = reduced() ? 1 : 0.2;
      const near = (a: number, b: number) => (Math.abs(b - a) < 0.4 ? b : a + (b - a) * k);
      box = {
        x: near(from.x, want.x),
        y: near(from.y, want.y),
        w: near(from.w, want.w),
        h: near(from.h, want.h),
      };
      lastBox.current = box;
      const v = veil.current;
      if (v)
        for (const p of ['x', 'y', 'w', 'h'] as const)
          v.style.setProperty(`--${p}`, `${box[p].toFixed(1)}px`);
      const b = want;
      if (block.current)
        block.current.style.clipPath = `path(evenodd, "M0 0H${view.w + 40}V${view.h + 40}H0ZM${b.x} ${b.y}h${b.w}v${b.h}h${-b.w}Z")`;
      // the strip gives way to a button it would cover
      if (el !== litEl) {
        litEl?.removeAttribute('data-walk-lit');
        el.setAttribute('data-walk-lit', '');
        litEl = el;
        // a notice that is being explained does not go away while it is read
        const toast =
          el.closest<HTMLElement>('[role="status"]') ?? el.querySelector<HTMLElement>('[role="status"]');
        if (toast && toast !== heldToast) {
          heldToast = toast;
          toast.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
        }
      }
      const target = typedAll ? step.press?.on() : undefined;
      if (target !== marked) {
        marked?.removeAttribute('data-walk-press');
        marked?.removeEventListener('click', onPress, true);
        target?.setAttribute('data-walk-press', '');
        target?.addEventListener('click', onPress, true);
        marked = target;
      }
      const strip = bar.current?.getBoundingClientRect();
      const over = (hit: { left: number; top: number; right: number; bottom: number } | undefined) =>
        !!hit &&
        !!strip &&
        hit.bottom > strip.top &&
        hit.top < strip.bottom &&
        hit.right > strip.left &&
        hit.left < strip.right;
      bar.current?.toggleAttribute(
        'data-aside',
        over(target?.getBoundingClientRect()) ||
          over({ left: want.x, top: want.y, right: want.x + want.w, bottom: want.y + want.h }),
      );
      const words = say.current;
      // placed once what is lit has come to rest (or after a moment, for something that never rests): placed while
      // the page was still moving, the words and Orbi went to one place and then to another
      const waited = performance.now() - began;
      // a step that asks for a press waits for its button too: what is lit often changes as the button comes in
      const settled = still >= 14 && (!step.press || !!marked || waited > 2600);
      const held = pressed || (clickedAt > 0 && performance.now() - clickedAt < 2500);
      if (words && typedAll && !held && (settled || (!put && waited > 3200))) {
        const w = words.offsetWidth;
        const h = Math.max(words.offsetHeight, 62);
        if (
          !put ||
          put.w !== w ||
          put.h !== h ||
          put.vw !== view.w ||
          put.vh !== view.h ||
          far(put.box, want) > 20 ||
          Math.abs(put.box.w - want.w) + Math.abs(put.box.h - want.h) > 30
        ) {
          const room = { x: view.x + 14, y: view.y + 14, w: view.w - 28, h: view.h - 28 - BAR };
          setGlide(!!put);
          put = { p: placeWords(want, { w, h }, room), box: want, w, h, vw: view.w, vh: view.h };
          setPlaced(put.p);
          setReady(true);
          const p = put.p;
          const spot = { x: p.orbi === 'left' ? p.x + 44 : p.x + w - 44, y: p.y + 36 };
          lastSpot.current = spot;
          void motion.spot(() => spot, 0.82);
        }
      }
      if (step.type && !typed) {
        typed = true;
        void typeInto(step.type.into, step.type.text, () => live).then(() => {
          typedAll = true;
        });
      }
      if (step.press && !pressed && step.press.until()) {
        pressed = true;
        setMood('happy');
        setTimeout(() => live && nextRef.current(), 380);
      }
    };
    frame = requestAnimationFrame(tick);
    // what was pressed may take the lit thing away with it (a panel that closes): still a press that worked
    const gone = setInterval(() => {
      if (live && box && !pressed && step.press && !step.on() && step.press.until()) {
        pressed = true;
        setMood('happy');
        nextRef.current();
      }
    }, 150);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      clearTimeout(calm);
      clearInterval(gone);
      marked?.removeAttribute('data-walk-press');
      marked?.removeEventListener('click', onPress, true);
      litEl?.removeAttribute('data-walk-lit');
      heldToast?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    };
  }, [step, motion]);

  // on the screens of its own, Orbi stands by what it says
  // biome-ignore lint/correctness/useExhaustiveDependencies: the screen decides, not each redraw
  useEffect(() => {
    if (where.is === 'step') return;
    lastBox.current = undefined;
    const big = where.is !== 'list';
    setMood(where.is === 'end' ? 'happy' : 'talk');
    const calm = setTimeout(() => setMood('idle'), 2200);
    void motion.spot(
      () => {
        const r = panel.current?.getBoundingClientRect();
        // its panel has gone (a step is starting): it waits where it was, never off to a corner and back
        if (!r) return lastSpot.current ?? { x: window.innerWidth - 60, y: window.innerHeight - 50 };
        const at = big ? { x: r.left + r.width / 2, y: r.top + 62 } : { x: r.right - 50, y: r.top - 14 };
        lastSpot.current = at;
        return at;
      },
      big ? 1.5 : 0.9,
    );
    return () => clearTimeout(calm);
  }, [key, away, motion]);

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
      if (where.is !== 'step') return;
      // the keyboard cannot press a faded button either
      const on = e.target as HTMLElement | null;
      if (
        (e.key === 'Enter' || e.key === ' ') &&
        on?.closest?.('button, a[href], [role="button"]') &&
        !on.closest('.walk, [data-walk-press]')
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const typing = (e.target as HTMLElement | null)?.closest?.('input,textarea,[contenteditable="true"]');
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        list();
      } else if (!typing && e.key === 'ArrowRight' && !step?.press) next();
      else if (!typing && e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const upNext = LESSONS.findIndex((l) => !done.includes(l.id));
  const lastStep = where.is === 'step' && where.step === lesson!.steps.length - 1;

  return createPortal(
    <div
      className="walk"
      ref={root}
      data-mascot
      data-testid="walk"
      data-at={key}
      data-ready={ready || undefined}
    >
      {where.is === 'step' && (
        <>
          <div className="walk-block" ref={block} onMouseDown={keepCursor} aria-hidden />
          <div className="walk-veil" ref={veil} aria-hidden />
          <div
            ref={say}
            className="walk-say"
            data-testid="walk-say"
            data-orbi={placed?.orbi}
            data-glide={glide || undefined}
            style={{
              transform: placed && `translate(${placed.x}px,${placed.y}px)`,
              visibility: placed || missing ? undefined : 'hidden',
            }}
          >
            <div key={key}>
              <div aria-live="polite">
                <h2 className="walk-title">{step!.title}</h2>
                <p className="walk-words">{typeof step!.say === 'string' ? step!.say : words}</p>
              </div>
              <div className="walk-acts">
                {/* a step that asks for a press has one thing to press: the real button, lit on the page. Next shows
                    only on a step that explains, or if the button cannot be found */}
                {(!step!.press || missing) && (
                  <button type="button" className="walk-next" onClick={next} data-testid="walk-next">
                    {lastStep ? 'Done' : 'Next'}
                  </button>
                )}
                {where.step > 0 && (
                  <button type="button" className="walk-quiet" onClick={back} data-testid="walk-back">
                    Back
                  </button>
                )}
              </div>
            </div>
          </div>
          <nav ref={bar} className="walk-bar" aria-label="Walkthrough" data-testid="walk-bar">
            <b>{lesson!.name}</b>
            <span className="walk-parts">
              {LESSONS.map((l, i) => (
                <button
                  key={l.id}
                  type="button"
                  title={l.name}
                  aria-label={l.name}
                  aria-current={i === where.lesson || undefined}
                  onClick={() => go(i, 0)}
                >
                  <i
                    style={
                      {
                        '--done':
                          i === where.lesson
                            ? (where.step + 1) / l.steps.length
                            : done.includes(l.id)
                              ? 1
                              : 0,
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
              aria-label="All six"
              title="All six"
              data-testid="walk-list-open"
            >
              <List size={17} aria-hidden />
            </button>
          </nav>
        </>
      )}

      {(where.is === 'hello' || where.is === 'end') && (
        <>
          <div className="walk-block" aria-hidden />
          <div className="walk-veil" data-whole="true" aria-hidden />
          <div className="walk-mid" ref={panel} key={where.is} data-testid={`walk-${where.is}`}>
            <h2>{where.is === 'hello' ? 'Hi, I’m Orbi' : 'That’s Orbit'}</h2>
            <p>
              {where.is === 'hello'
                ? 'Let’s try six things together. The people are made up and nothing gets sent.'
                : 'You found a way in, wrote to someone, and got ready for a call. Now do it with people you know.'}
            </p>
            <div className="walk-acts">
              {where.is === 'hello' ? (
                <>
                  <button
                    type="button"
                    className="walk-next"
                    onClick={() => go(0, 0)}
                    data-testid="walk-start"
                  >
                    Start
                  </button>
                  <button type="button" className="walk-quiet" onClick={list}>
                    Let me pick
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="walk-next"
                    onClick={() => nav('/walkthrough')}
                    data-testid="walk-again"
                  >
                    Play it again
                  </button>
                  <button type="button" className="walk-quiet" onClick={list}>
                    Look around
                  </button>
                </>
              )}
            </div>
          </div>
        </>
      )}

      {where.is === 'list' && !away && (
        <div className="walk-list" ref={panel} data-testid="walk-list">
          <h2>
            {done.length === LESSONS.length ? 'All six done' : done.length ? 'What next?' : 'Pick one to try'}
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
              onClick={() => go(i, 0)}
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
            <button
              type="button"
              className="walk-quiet"
              onClick={() => setAway(true)}
              data-testid="walk-away"
            >
              Look around
            </button>
          </div>
        </div>
      )}
      {where.is === 'list' && away && (
        <button
          type="button"
          onClick={() => setAway(false)}
          aria-label="Show the list"
          data-testid="walk-return"
          style={{ position: 'absolute', right: 12, bottom: 8, width: 96, height: 84, pointerEvents: 'auto' }}
        />
      )}

      <div className="mascot-root" data-guide data-up="true">
        <svg ref={lines} className="mascot-lines" aria-hidden />
        <div ref={none} />
        <Body ref={bot} mood={mood} id="walk-orbi" />
      </div>
    </div>,
    document.body,
  );
}
