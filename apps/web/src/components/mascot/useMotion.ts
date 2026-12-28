/**
 * Moves the mascot. It is always heading for a place read from the page this very frame: the thing it points at
 * (which may be scrolling, growing or moving), or its corner. So a flight lands where the thing is when it gets
 * there, the outline stays on it, and what the mascot says stays beside it. Nothing runs while it rests.
 * How it moves on the way is `flight.ts`; the browser plays a flight by itself, so a page opening under it cannot
 * make it stutter.
 */
import { type RefObject, useCallback, useEffect, useMemo, useRef } from 'react';
import { controlsAt, find, type Look, measure, OWN, takenAt, visible } from './find';
import { type Body, bodyAt, carry, css, type Flight, plan, spotOf, still } from './flight';
import {
  around,
  type Box,
  bestStand,
  type Corner,
  clamp,
  cornerOf,
  far,
  freeSpot,
  middle,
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
  /** the page it is on: another page's title is not the one it came to */
  page: string;
  ring: boolean;
  lostAt?: number;
  /** which side of it the mascot stands on: kept while there is room, so it does not hop about */
  side?: number;
}
/** A place that is not beside something: worked out from the box its words are in, each time it is needed. */
type Place = (words: Box | undefined, view: Box) => Spot;

/** Where a mascot was last seen, so the next one to be drawn (after setup, after the tour) sets off from there. */
let seen: { body: Body; at: number } | undefined;
const SEEN_MS = 20_000;
export const lastSeen = (): Body | undefined =>
  seen && performance.now() - seen.at < SEEN_MS ? seen.body : undefined;

export function useMotion(
  parts: {
    bot: RefObject<HTMLButtonElement | HTMLSpanElement | null>;
    lines: RefObject<SVGSVGElement | null>;
    float: RefObject<HTMLDivElement | null>;
  },
  /** `guide`: its words travel with it, and what it stands by is never let go of. */
  { guide = false }: { guide?: boolean } = {},
) {
  const s = useRef({
    body: undefined as Body | undefined,
    awake: false,
    /** its size, when it is not the usual one */
    size: undefined as number | undefined,
    corner: 'br' as Corner,
    home: { x: 0, y: 0 } as Spot,
    target: undefined as Target | undefined,
    place: undefined as Place | undefined,
    flight: undefined as
      | { way: Flight; at: number; plays: Animation[]; done?: () => void; trail?: SVGPathElement }
      | undefined,
    held: undefined as Spot | undefined,
    ring: undefined as SVGRectElement | undefined,
    words: undefined as { to: Spot; play?: Animation } | undefined,
    middle: false,
    /** when it was last carried; undefined while it moves by itself */
    carried: undefined as number | undefined,
    /** when the last frame was drawn */
    drawn: 0,
    frame: 0,
    until: 0,
  });
  const loop = useRef<(now: number) => void>(() => undefined);

  const run = useCallback((ms = 400) => {
    const m = s.current;
    m.until = Math.max(m.until, performance.now() + ms);
    if (!m.frame) m.frame = requestAnimationFrame((t) => loop.current(t));
  }, []);

  const api = useMemo(() => {
    const m = s.current;
    const scaleNow = () => m.size ?? (m.awake ? AWAKE : ASLEEP);
    const size = () => ({ w: SIZE.w * scaleNow(), h: SIZE.h * scaleNow() });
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
    /** the box its words are in when they are in the middle of the view */
    const inMiddle = (): Box | undefined => {
      const f = parts.float.current;
      if (!f?.firstElementChild) return undefined;
      const view = viewNow();
      const w = f.offsetWidth;
      const h = f.offsetHeight;
      return { x: view.x + (view.w - w) / 2, y: view.y + Math.max(12, (view.h - h) / 2), w, h };
    };
    const dest = (): Spot => {
      if (m.held) return m.held;
      if (m.place) return m.place(inMiddle(), viewNow());
      if (!m.target) return m.home;
      const t = m.target;
      const { box } = measure(t.el);
      const me = size();
      const view = roomy();
      const f = parts.float.current;
      const covers = (at: Spot) => shared(around(at, me.w, me.h), box) > me.w * me.h * 0.15;
      if (t.side === undefined || covers(standsBy(box, me, view)[t.side]!))
        t.side = bestStand(
          box,
          me,
          view,
          m.body ? spotOf(m.body) : m.home,
          (b) => controlsAt(b, t.el),
          guide && f?.firstElementChild ? { w: f.offsetWidth, h: f.offsetHeight } : undefined,
        );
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
    const draw = (b: Body) => {
      m.body = b;
      seen = { body: b, at: performance.now() };
      const bot = parts.bot.current;
      if (!bot) return;
      bot.style.transform = css.bot(b);
      const body = bot.querySelector<HTMLElement>('[data-part="body"]');
      const ring = bot.querySelector<HTMLElement>('[data-part="ring"]');
      if (body) body.style.transform = css.body(b);
      if (ring) ring.style.transform = css.ring(b);
    };
    /**
     * How long it has been flying. The browser goes on playing a flight while the page is busy, so to the time of the
     * last frame is added what has passed since: a turn starts from where it really is by then. The two clocks are
     * only ever compared within a frame, since a browser may let them drift apart.
     */
    const since = () => Math.max(0, performance.now() - m.drawn);
    const seconds = () => {
      const f = m.flight!;
      const t = f.plays[0]?.currentTime;
      if (!f.plays.length) return (performance.now() - f.at) / 1000;
      return Math.max(0, typeof t === 'number' ? t + since() : 0) / 1000;
    };
    const there = () => {
      const done = m.flight?.done;
      if (m.flight) delete m.flight.done;
      done?.();
    };
    /** Stops the flight where it is; whoever waited for it is told. */
    const stopFlight = () => {
      const f = m.flight;
      if (!f) return;
      draw(bodyAt(f.way, seconds()));
      f.plays.forEach((p) => {
        p.cancel();
      });
      f.trail?.remove();
      there();
      m.flight = undefined;
    };
    const setOff = (to: Spot, done?: () => void) => {
      const kept = m.flight?.done;
      const flying = !!m.flight;
      if (m.flight) {
        delete m.flight.done;
        const trail = m.flight.trail;
        delete m.flight.trail;
        stopFlight();
        m.flight = undefined;
        trail?.remove();
      }
      const began = performance.now();
      const way = plan(m.body!, to, scaleNow(), middle(viewNow()));
      const bot = parts.bot.current;
      const plays: Animation[] = [];
      if (bot && typeof bot.animate === 'function') {
        const timing = { duration: ((way.frames.length - 1) / 60) * 1000, fill: 'both' as const };
        const body = bot.querySelector('[data-part="body"]');
        const ring = bot.querySelector('[data-part="ring"]');
        plays.push(
          bot.animate(
            way.frames.map((b) => ({ transform: css.bot(b) })),
            timing,
          ),
        );
        if (body)
          plays.push(
            body.animate(
              way.frames.map((b) => ({ transform: css.body(b) })),
              timing,
            ),
          );
        if (ring)
          plays.push(
            ring.animate(
              way.frames.map((b) => ({ transform: css.ring(b) })),
              timing,
            ),
          );
      }
      // from this moment, not from the next frame: that one may be a while away
      const clock = document.timeline?.currentTime;
      if (typeof clock === 'number' && flying) for (const p of plays) p.startTime = clock + (began - m.drawn);
      const trail = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      parts.lines.current?.append(trail);
      m.flight = { way, at: began, plays, trail };
      const tell = done ?? kept;
      if (tell) m.flight.done = tell;
      run();
    };
    /** Heads for wherever it should be now; resolves when it is there. */
    const fly = (): Promise<void> => {
      m.carried = undefined;
      there();
      const to = dest();
      m.body ??= still(to, scaleNow());
      if (reduced()) {
        stopFlight();
        draw(still(to, scaleNow()));
        run();
        return Promise.resolve();
      }
      if (!m.flight && far(spotOf(m.body), to) < 8) {
        run();
        return Promise.resolve();
      }
      return new Promise((done) => setOff(to, done));
    };
    const holds = (t: Target, now: number): boolean => {
      if (t.el.isConnected && visible(t.el)) {
        t.lostAt = undefined;
        return true;
      }
      for (const l of t.looks) {
        if (l.title && t.page !== window.location.pathname) continue;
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
    /** Its words, put where they go: at once, or, for a guide, carried along as it flies. */
    const putWords = (at: Spot) => {
      const float = parts.float.current!;
      const to = { x: Math.round(at.x), y: Math.round(at.y) };
      const w = m.words;
      if (w && far(w.to, to) < 1) return;
      const css = (p: Spot) => `translate3d(${p.x}px,${p.y}px,0)`;
      const from = float.getBoundingClientRect();
      w?.play?.cancel();
      m.words = { to };
      float.style.transform = css(to);
      if (!guide || !w || reduced() || typeof float.animate !== 'function') return;
      const d = far({ x: from.x, y: from.y }, to);
      m.words.play = float.animate([{ transform: css({ x: from.x, y: from.y }) }, { transform: css(to) }], {
        duration: Math.min(980, 260 + d * 1.6),
        easing: 'cubic-bezier(0.5, 0.05, 0.15, 1)',
      });
    };
    loop.current = (now) => {
      m.frame = 0;
      m.drawn = performance.now();
      const bot = parts.bot.current;
      if (!bot || m.carried !== undefined) return;
      const again = () => {
        m.frame = requestAnimationFrame((t) => loop.current(t));
      };
      if (m.target && !holds(m.target, now)) {
        dropRing();
        if (!guide && now - (m.target.lostAt ?? now) > LOST_MS) {
          m.target = undefined;
          void fly();
        } else return again();
      }
      const to = dest();
      const want = scaleNow();
      let settled = true;
      if (!m.body) draw(still(to, want));
      if (m.flight) {
        settled = false;
        let f = m.flight;
        // the thing moved while it was on its way: it turns towards where it is now
        if (far(f.way.to, to) > 3 || Math.abs(f.way.scale - want) > 0.01) {
          m.body = bodyAt(f.way, seconds());
          setOff(to);
          f = m.flight;
        }
        const t = seconds();
        const b = bodyAt(f.way, t);
        if (f.plays.length) m.body = b;
        else draw(b);
        const e = Math.floor(t * 60);
        const tail = f.way.frames.slice(Math.max(0, e - 15), Math.min(e, f.way.arrives) + 1);
        f.trail?.setAttribute(
          'd',
          tail.length > 2 ? `M${tail.map((x) => `${x.x[0].toFixed(1)} ${x.y[0].toFixed(1)}`).join('L')}` : '',
        );
        f.trail?.style.setProperty('opacity', String(Math.min(0.5, Math.hypot(b.x[1], b.y[1]) / 1600)));
        // it looks where it is going
        const v = Math.hypot(b.x[1], b.y[1]);
        if (v > 80) look({ x: b.x[1] / v, y: b.y[1] / v }, Math.min(1, v / 500));
        if (e >= f.way.arrives) there();
        if (e >= f.way.frames.length - 1) {
          stopFlight();
          if (m.target) glance();
        }
      } else if (m.body) {
        const at = spotOf(m.body);
        const d = far(at, to);
        // stays on what it points at as the page scrolls; anything further is a flight of its own
        if (!m.held && !reduced() && d > (m.target ? 90 : 8)) {
          setOff(to);
          settled = false;
        } else {
          const k = m.held || reduced() || d < 0.5 ? 1 : 0.45;
          const s0 = m.body.scale[0];
          const next = reduced() || Math.abs(want - s0) < 0.003 ? want : s0 + (want - s0) * 0.18;
          draw(still({ x: at.x + (to.x - at.x) * k, y: at.y + (to.y - at.y) * k }, next));
          if (d > 0.5 || next !== want) settled = false;
        }
      }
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
        const from = m.flight ? to : spotOf(m.body!);
        const k = m.flight ? want : m.body!.scale[0];
        const me = around(from, SIZE.w * k, SIZE.h * k);
        const clear = m.target ? [outline(measure(m.target.el).box, 0, viewNow(), 8)] : [];
        const at = m.middle
          ? { ...inMiddle()!, side: 'up' as const }
          : placeNear(me, { w: float.offsetWidth, h: float.offsetHeight }, roomy(), clear, guide ? 10 : 6);
        putWords(at);
        const box = float.firstElementChild as HTMLElement;
        // the way it opens is set once: changing it would play the opening again
        box.dataset.side ??= at.side;
        settled = false;
      } else m.words = undefined;
      if (!settled || m.target || now < m.until) again();
    };
    const look = (d: Spot, much: number) => {
      const bot = parts.bot.current;
      bot?.style.setProperty('--gx', `${(d.x * 38 * much).toFixed(1)}px`);
      bot?.style.setProperty('--gy', `${(d.y * 24 * much).toFixed(1)}px`);
    };
    /** a look at what it stands by, once it is there */
    const glance = () => {
      if (!m.target || !m.body) return;
      const at = spotOf(m.body);
      const c = middle(measure(m.target.el).box);
      const d = far(at, c) || 1;
      look({ x: (c.x - at.x) / d, y: (c.y - at.y) / d }, 0.8);
    };
    return {
      run,
      readHome,
      /** goes to stand beside something, and stays on it */
      async to(el: HTMLElement, looks: Look[] = [], ring = false, scale?: number) {
        dropRing();
        m.target = { el, looks, page: window.location.pathname, ring: false };
        m.place = undefined;
        m.middle = false;
        m.size = scale;
        await fly();
        if (m.target?.el === el) m.target.ring = ring;
        run();
      },
      /** goes to a place of its own; `middle` keeps its words in the middle of the view meanwhile */
      async spot(place: Place, scale?: number, middle = false) {
        dropRing();
        m.target = undefined;
        m.place = place;
        m.middle = middle;
        m.size = scale;
        await fly();
      },
      /**
       * Puts it at a place this very frame, for something that moves on a clock of its own and takes it along. It
       * leans and stretches with the way it is taken. `eyes`: what it looks at once it rests.
       */
      carry(at: Spot, scale: number, eyes?: Spot) {
        const t = performance.now();
        const first = m.carried === undefined;
        if (first) {
          stopFlight();
          dropRing();
          m.target = undefined;
        }
        const dt = clamp((t - (m.carried ?? t - 16)) / 1000, 0.004, 0.05);
        m.carried = t;
        const b = m.body && !first && !reduced() ? carry(m.body, at, scale, dt) : still(at, scale);
        draw(b);
        const v = Math.hypot(b.x[1], b.y[1]);
        if (v > 80) look({ x: b.x[1] / v, y: b.y[1] / v }, Math.min(1, v / 500));
        else if (eyes) {
          const d = far(at, eyes) || 1;
          look({ x: (eyes.x - at.x) / d, y: (eyes.y - at.y) / d }, 0.8);
        } else look({ x: 0, y: 0 }, 0);
      },
      async home() {
        dropRing();
        m.target = undefined;
        m.place = undefined;
        m.middle = false;
        m.size = undefined;
        readHome();
        await fly();
      },
      /** starts from where it was last seen (or `at`), before anything is drawn */
      from(at: Body) {
        stopFlight();
        draw(at);
      },
      unring() {
        if (m.target) m.target.ring = false;
        run();
      },
      setAwake(on: boolean) {
        m.awake = on;
        run();
      },
      look,
      pointing: () => m.target?.el,
      hold(at: Spot | undefined) {
        m.carried = undefined;
        stopFlight();
        m.held = at;
        if (at) draw(still(at, m.body?.scale[0] ?? scaleNow()));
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
      at: () => (m.body ? spotOf(m.body) : m.home),
      corner: () => m.corner,
      stop() {
        cancelAnimationFrame(m.frame);
        m.frame = 0;
        stopFlight();
      },
    };
  }, [run, guide, parts.bot, parts.lines, parts.float]);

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
