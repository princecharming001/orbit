/**
 * Moves the mascot. It is always heading for a place read from the page this very frame: the thing it points at
 * (which may be scrolling, growing or moving), or its corner. So a flight lands where the thing is when it gets
 * there, the outline stays on it, and what the mascot says stays beside it. Nothing runs while it rests.
 */
import { type RefObject, useCallback, useEffect, useMemo, useRef } from 'react';
import { controlsAt, find, type Look, measure, OWN, takenAt, visible } from './find';
import {
  along,
  arc,
  around,
  type Box,
  bestStand,
  type Corner,
  cornerOf,
  far,
  flightMs,
  freeSpot,
  nearestCorner,
  outline,
  placeNear,
  type Spot,
  shared,
  standsBy,
} from './geometry';

/** The drawing's size at rest; the box it takes is this times its scale. */
const SIZE = { w: 86, h: 66 };
const ASLEEP = 0.72;
const AWAKE = 0.9;
/** A lost target (the page redrew it) is looked for this long before it is let go. */
const LOST_MS = 1500;

export const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The part of the window that can be seen (a phone's keyboard takes the rest). */
export function viewNow(): Box {
  const v = window.visualViewport;
  return v
    ? { x: v.offsetLeft, y: v.offsetTop, w: v.width, h: v.height }
    : { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
}
const pad = (b: Box, by: number): Box => ({ x: b.x + by, y: b.y + by, w: b.w - by * 2, h: b.h - by * 2 });

const CORNER_KEY = 'orbit:mascot:corner';
const savedCorner = (): Corner => {
  try {
    const c = localStorage.getItem(CORNER_KEY);
    if (c === 'br' || c === 'bl' || c === 'tr' || c === 'tl') return c;
  } catch {
    // no storage: it starts where it always does
  }
  return 'br';
};

interface Target {
  el: HTMLElement;
  looks: Look[];
  ring: boolean;
  lostAt?: number;
  /** which side of it the mascot stands on: kept while there is room, so it does not hop about */
  side?: number;
}

export function useMotion(parts: {
  bot: RefObject<HTMLButtonElement | null>;
  lines: RefObject<SVGSVGElement | null>;
  float: RefObject<HTMLDivElement | null>;
}) {
  const s = useRef({
    pos: undefined as Spot | undefined,
    scale: ASLEEP,
    awake: false,
    corner: 'br' as Corner,
    home: { x: 0, y: 0 } as Spot,
    target: undefined as Target | undefined,
    flight: undefined as
      | { from: Spot; at: number; ms: number; done: () => void; trail?: SVGPathElement }
      | undefined,
    held: undefined as Spot | undefined,
    ring: undefined as SVGRectElement | undefined,
    frame: 0,
    until: 0,
    lean: 0,
  });
  const loop = useRef<(now: number) => void>(() => undefined);

  const run = useCallback((ms = 400) => {
    const m = s.current;
    m.until = Math.max(m.until, performance.now() + ms);
    if (!m.frame) m.frame = requestAnimationFrame((t) => loop.current(t));
  }, []);

  const api = useMemo(() => {
    const m = s.current;
    const size = () => {
      const k = m.awake ? AWAKE : ASLEEP;
      return { w: SIZE.w * k, h: SIZE.h * k };
    };
    const roomy = () => pad(viewNow(), 8);
    const readHome = () => {
      const view = viewNow();
      // its size awake, so waking never puts it over the thing it stepped off
      const me = { w: SIZE.w * AWAKE, h: SIZE.h * AWAKE };
      const small = view.w < 768;
      const at = cornerOf(m.corner, me, view, small ? { x: 8, y: 10 } : { x: 26, y: 22 });
      m.home = freeSpot(at, me, view, takenAt);
      run();
    };
    const dest = (): Spot => {
      if (m.held) return m.held;
      if (!m.target) return m.home;
      const t = m.target;
      const { box } = measure(t.el);
      const me = size();
      const view = roomy();
      const covers = (at: Spot) => shared(around(at, me.w, me.h), box) > me.w * me.h * 0.15;
      if (t.side === undefined || covers(standsBy(box, me, view)[t.side]!))
        t.side = bestStand(box, me, view, m.flight?.from ?? m.pos ?? m.home, (b) => controlsAt(b, t.el));
      return standsBy(box, me, view)[t.side]!;
    };
    const dropRing = () => {
      const r = m.ring;
      m.ring = undefined;
      if (!r) return;
      if (reduced() || !r.animate) return r.remove();
      r.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' }).onfinish = () =>
        r.remove();
    };
    const land = () => {
      const f = m.flight;
      if (!f) return;
      m.flight = undefined;
      if (f.trail) {
        const t = f.trail;
        if (t.animate)
          t.animate([{ opacity: 0.5 }, { opacity: 0 }], { duration: 260 }).onfinish = () => t.remove();
        else t.remove();
      }
      f.done();
    };
    /** Heads for wherever it should be now; resolves when it is there. */
    const fly = (): Promise<void> => {
      land();
      const to = dest();
      const from = m.pos ?? to;
      const d = far(from, to);
      if (reduced() || d < 8) {
        m.pos = to;
        run();
        return Promise.resolve();
      }
      return new Promise((done) => {
        const trail = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        trail.setAttribute('pathLength', '1');
        parts.lines.current?.append(trail);
        m.flight = { from, at: performance.now(), ms: flightMs(d), done, trail };
        run();
      });
    };
    const holds = (t: Target, now: number): boolean => {
      if (t.el.isConnected && visible(t.el)) {
        t.lostAt = undefined;
        return true;
      }
      for (const l of t.looks) {
        if (l.title) continue;
        const again = find(l);
        if (again) {
          t.el = again;
          t.lostAt = undefined;
          return true;
        }
      }
      t.lostAt ??= now;
      return false;
    };
    loop.current = (now) => {
      m.frame = 0;
      const bot = parts.bot.current;
      if (!bot) return;
      if (m.target && !holds(m.target, now)) {
        dropRing();
        if (now - (m.target.lostAt ?? now) > LOST_MS) {
          m.target = undefined;
          void fly();
        } else return void (m.frame = requestAnimationFrame((t) => loop.current(t)));
      }
      const to = dest();
      let settled = true;
      if (!m.pos) m.pos = to;
      if (m.flight) {
        const f = m.flight;
        const u = Math.min(1, (now - f.at) / f.ms);
        const e = u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2;
        const top = arc(f.from, to, viewNow());
        m.pos = along(f.from, top, to, e);
        m.lean = Math.sin(u * Math.PI) * (to.x < f.from.x ? -16 : 16);
        const tail = Math.max(0, e - 0.3);
        f.trail?.setAttribute('d', `M${f.from.x} ${f.from.y}Q${top.x} ${top.y} ${to.x} ${to.y}`);
        f.trail?.setAttribute('stroke-dasharray', `0 ${tail} ${e - tail} 2`);
        settled = false;
        if (u >= 1) {
          m.lean = 0;
          if (!m.held) {
            bot.dataset.landed = '';
            setTimeout(() => delete bot.dataset.landed, 430);
          }
          land();
        }
      } else {
        const d = far(m.pos, to);
        // stays on what it points at as the page scrolls; drifts to a corner that moved
        const k = m.held || m.target || reduced() || d < 0.5 ? 1 : 0.2;
        m.pos = { x: m.pos.x + (to.x - m.pos.x) * k, y: m.pos.y + (to.y - m.pos.y) * k };
        if (d > 0.5) settled = false;
      }
      const want = m.awake ? AWAKE : ASLEEP;
      m.scale = reduced() ? want : m.scale + (want - m.scale) * 0.18;
      if (Math.abs(want - m.scale) > 0.003) settled = false;
      bot.style.transform = `translate3d(${m.pos.x}px,${m.pos.y}px,0) rotate(${m.lean}deg) scale(${m.scale})`;
      // the outline
      if (m.target?.ring) {
        const { box, radius } = measure(m.target.el);
        const o = outline(box, radius, viewNow());
        const gone = box.w < 2 || box.h < 2 || o.w < 4 || o.h < 4;
        if (gone) dropRing();
        else {
          if (!m.ring) {
            const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            r.setAttribute('pathLength', '1');
            r.dataset.new = '';
            r.dataset.testid = 'mascot-ring';
            parts.lines.current?.append(r);
            m.ring = r;
          }
          for (const [k, v] of [
            ['x', o.x],
            ['y', o.y],
            ['width', o.w],
            ['height', o.h],
            ['rx', o.r],
          ] as const)
            m.ring.setAttribute(k, v.toFixed(1));
        }
      } else if (m.ring) dropRing();
      // what it says, beside it and off what it points at
      const float = parts.float.current;
      if (float?.firstElementChild) {
        // on its way, its words wait where it is going to be
        const me = around(m.flight ? to : m.pos, SIZE.w * m.scale, SIZE.h * m.scale);
        const clear = m.target ? [outline(measure(m.target.el).box, 0, viewNow(), 8)] : [];
        const at = placeNear(me, { w: float.offsetWidth, h: float.offsetHeight }, roomy(), clear);
        float.style.transform = `translate3d(${Math.round(at.x)}px,${Math.round(at.y)}px,0)`;
        const box = float.firstElementChild as HTMLElement;
        // the way it opens is set once: changing it would play the opening again
        box.dataset.side ??= at.side;
        settled = false;
      }
      if (!settled || m.target || now < m.until) m.frame = requestAnimationFrame((t) => loop.current(t));
    };
    return {
      run,
      readHome,
      /** goes to stand beside something, and stays on it */
      async to(el: HTMLElement, looks: Look[] = [], ring = false) {
        dropRing();
        m.target = { el, looks, ring: false };
        await fly();
        if (m.target?.el === el) m.target.ring = ring;
        run();
      },
      async home() {
        dropRing();
        m.target = undefined;
        readHome();
        await fly();
      },
      unring() {
        if (m.target) m.target.ring = false;
        run();
      },
      setAwake(on: boolean) {
        m.awake = on;
        run();
      },
      pointing: () => m.target?.el,
      hold(at: Spot | undefined) {
        land();
        m.held = at;
        if (at) m.pos = at;
        run();
      },
      /** let go after a drag: it settles in the nearest corner */
      drop(at: Spot) {
        m.held = undefined;
        m.target = undefined;
        m.corner = nearestCorner(at, viewNow());
        try {
          localStorage.setItem(CORNER_KEY, m.corner);
        } catch {
          // it goes back to its first corner next time
        }
        readHome();
        return fly();
      },
      at: () => m.pos ?? m.home,
      stop() {
        cancelAnimationFrame(m.frame);
        m.frame = 0;
        land();
      },
    };
  }, [run, parts.bot, parts.lines, parts.float]);

  // its corner is read again when the page changes under it: a tab bar, a message box, a toast, another size
  useEffect(() => {
    const m = s.current;
    m.corner = savedCorner();
    api.readHome();
    let later: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      later ??= setTimeout(() => {
        later = undefined;
        api.readHome();
      }, 160);
    };
    const own = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest(OWN);
    const watch =
      typeof MutationObserver === 'undefined'
        ? undefined
        : new MutationObserver((all) => all.some((x) => !own(x.target)) && again());
    watch?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', again);
    window.visualViewport?.addEventListener('resize', again);
    return () => {
      clearTimeout(later);
      watch?.disconnect();
      window.removeEventListener('resize', again);
      window.visualViewport?.removeEventListener('resize', again);
      api.stop();
    };
  }, [api]);
  return api;
}
export type Motion = ReturnType<typeof useMotion>;
