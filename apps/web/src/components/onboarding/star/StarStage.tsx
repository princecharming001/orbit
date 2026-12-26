/**
 * The star behind setup: one canvas over the whole page, under the form. It is told where setup is (`target`) and where
 * the star belongs on the page (`slot`), and gets there from wherever it happens to be, so Back, a click made before
 * the last string has arrived and a jump over several steps all just change where it is heading.
 *
 * With less motion asked for, the star is a still that changes with the step. Without a graphics card (or once the
 * browser takes it away) a picture of the same moment stands in.
 */
import { type RefObject, useEffect, useRef, useState } from 'react';
import type { StarView } from './engine';
import { finaleShown, type StarTarget, starAt, starOpening, stepStar } from './motion';
import still0 from './stills/0.webp';
import still1 from './stills/1.webp';
import still2 from './stills/2.webp';
import still3 from './stills/3.webp';
import still4 from './stills/4.webp';
import still5 from './stills/5.webp';
import still6 from './stills/6.webp';
import stillEnd from './stills/end.webp';

const STILLS = [still0, still1, still2, still3, still4, still5, still6];
/** the shape of the star's designed picture, and how far past a short slot it may reach */
const SHAPE = 3 / 4;
const REACH = 1.3;
/** frames slower than this on average (ms) ask for fewer pixels */
const SLOW_MS = 24;
/** a screen that draws faster than this many ms a frame draws every other one: the strings look no smoother */
const SOON_MS = 12;

const lessMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** The star in the middle of its slot, as large as the slot's width allows. */
function starView(slot: HTMLElement): StarView {
  const r = slot.getBoundingClientRect();
  return {
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    height: Math.min(r.width / SHAPE, r.height * REACH),
  };
}

/** Where the rings open: the middle of a wide screen, the upper part of a phone's. */
function endView(w: number, h: number): StarView {
  return w >= 768
    ? { x: w / 2, y: h * 0.46, height: Math.max(h, w * 0.5625) }
    : { x: w / 2, y: h * 0.37, height: h * 0.46 };
}

export function StarStage({
  target,
  slot,
  onShown,
}: {
  target: StarTarget;
  slot: RefObject<HTMLElement | null>;
  /** the ending has opened: true once its words can come in (at once where nothing moves), false on the way back */
  onShown: (shown: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [picture, setPicture] = useState(false);
  const live = useRef({ target, onShown });
  live.current = { target, onShown };
  // a still is only drawn again when it is told that something changed
  const redraw = useRef<() => void>(undefined);
  const { colors, finale } = target;
  useEffect(() => {
    void colors;
    void finale;
    redraw.current?.();
  }, [colors, finale]);
  useEffect(() => {
    if (picture) onShown(finale);
  }, [picture, finale, onShown]);

  useEffect(() => {
    const box = host.current!;
    if (typeof WebGL2RenderingContext === 'undefined') {
      setPicture(true);
      return;
    }
    let gone = false;
    let stop = () => {};
    void import('./engine')
      .then(({ createStar }) => {
        if (gone) return;
        // a canvas of its own each time: one that has given its graphics back cannot be started again
        const canvas = document.createElement('canvas');
        canvas.className = 'block h-full w-full';
        canvas.addEventListener('webglcontextlost', () => !gone && setPicture(true));
        box.append(canvas);
        const engine = createStar(canvas);
        if (!engine) {
          canvas.remove();
          setPicture(true);
          return;
        }
        const quiet = window.matchMedia?.('(prefers-reduced-motion: reduce)');
        let still = lessMotion();
        let state = still ? starAt(live.current.target) : starOpening(live.current.target);
        let shown: boolean | undefined;
        let seen: StarView | undefined;
        let last = 0;
        let frame = 0;
        let counted = 0;
        let spent = 0;

        const tell = () => {
          const now = live.current.target.finale && finaleShown(state);
          if (now !== shown) live.current.onShown((shown = now));
        };
        const paint = (dt: number) => {
          const w = box.clientWidth;
          const h = box.clientHeight;
          if (!w || !h) return;
          // the ending leaves from where the star was: the form is gone, and its slot has another shape by then
          if (slot.current && !(seen && live.current.target.finale)) {
            // the slot changes size with the form: the star eases to its new place, and scrolls with the page at once
            const now = starView(slot.current);
            now.y += window.scrollY;
            const k = seen && !still ? 1 - Math.exp(-dt / 0.22) : 1;
            const was = seen ?? now;
            seen = {
              x: was.x + (now.x - was.x) * k,
              y: was.y + (now.y - was.y) * k,
              height: was.height + (now.height - was.height) * k,
            };
          }
          const end = endView(w, h);
          engine.draw(state, seen ? { ...seen, y: seen.y - window.scrollY } : end, end);
        };
        const tick = (t: number) => {
          frame = requestAnimationFrame(tick);
          const ms = t - last;
          if (last && ms < SOON_MS) return;
          last = t;
          // a tab that was away carries on from where it was
          const dt = Math.min(0.05, ms / 1000);
          state = stepStar(state, live.current.target, dt);
          tell();
          paint(dt);
          if (ms > 250) return;
          spent += ms;
          if (++counted < 40) return;
          const slow = spent / counted > SLOW_MS;
          counted = spent = 0;
          // too slow even at its smallest: a still star is better than one that stutters
          if (slow && !engine.easier()) start(true);
        };
        const start = (asStill: boolean) => {
          cancelAnimationFrame(frame);
          still = asStill;
          last = 0;
          if (still) redraw.current!();
          else frame = requestAnimationFrame(tick);
        };
        redraw.current = () => {
          if (!still) return;
          state = starAt(live.current.target);
          tell();
          // once the page has its new shape
          requestAnimationFrame(() => !gone && still && paint(0));
        };
        const size = new ResizeObserver(() => {
          engine.resize(box.clientWidth, box.clientHeight);
          redraw.current?.();
        });
        engine.resize(box.clientWidth, box.clientHeight);
        size.observe(box);
        const scrolled = () => still && paint(0);
        window.addEventListener('scroll', scrolled, { passive: true });
        const changed = () => start(lessMotion());
        quiet?.addEventListener?.('change', changed);
        start(still);
        stop = () => {
          cancelAnimationFrame(frame);
          size.disconnect();
          window.removeEventListener('scroll', scrolled);
          quiet?.removeEventListener?.('change', changed);
          redraw.current = undefined;
          engine.destroy();
          canvas.remove();
        };
      })
      .catch(() => !gone && setPicture(true));
    return () => {
      gone = true;
      stop();
    };
  }, [slot]);

  return (
    <div
      ref={host}
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 h-lvh overflow-hidden"
      data-testid="ob-star"
      data-colors={colors}
      data-finale={finale || undefined}
      data-picture={picture || undefined}
    >
      {picture ? (
        <img
          src={finale ? stillEnd : STILLS[colors]}
          alt=""
          className={
            finale
              ? 'absolute inset-x-0 top-[14%] mx-auto h-[46%] max-w-none object-cover md:top-0 md:h-full md:w-full'
              : 'absolute left-1/2 top-0 h-[52%] -translate-x-1/2 object-contain md:left-3/4 md:h-full'
          }
        />
      ) : null}
    </div>
  );
}
