/**
 * The ELO ranks as string: the one showing, big, and the one before it, small, in the corner. Moving to another rank,
 * the string comes loose, spins into an orbit, and winds into the next one. Still under reduced motion.
 *
 * Drawn on a canvas. Each strand starts on a dot of the picture it leaves and ends on a dot of the picture it makes.
 * Strands close in colour are stroked together: a few hundred strokes a frame instead of thousands.
 */
import { useEffect, useRef } from 'react';

const TAU = Math.PI * 2;
const STRANDS = 2200;
/** of them, how many make the small one */
const IN_CORNER = 0.14;
const MOVE_MS = 2000;
/** pictures are read at this size */
const READ = 140;

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const ease = (v: number) => {
  const x = clamp(v);
  return x * x * x * (x * (x * 6 - 15) + 10);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const still = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** x and y from -0.5 to 0.5, and a colour */
type Dot = [x: number, y: number, r: number, g: number, b: number];
type Art = { img: HTMLImageElement; dots: Dot[] };
type Box = { x: number; y: number; s: number };
interface Strand {
  from: Dot;
  to: Dot;
  angle: number;
  wait: number;
  reach: number;
  tail: number;
}
type Bundle = { a: number[]; b: number[]; width: number; strands: Strand[] };

const loaded = new Map<string, Promise<Art>>();
function load(src: string): Promise<Art> {
  let p = loaded.get(src);
  if (!p) {
    p = (async () => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = READ;
      c.height = READ;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(img, 0, 0, READ, READ);
      const d = g.getImageData(0, 0, READ, READ).data;
      const dots: Dot[] = [];
      for (let i = 0; i < READ * READ; i++)
        if (d[i * 4 + 3]! > 120)
          dots.push([
            ((i % READ) + 0.5) / READ - 0.5,
            (Math.floor(i / READ) + 0.5) / READ - 0.5,
            d[i * 4]!,
            d[i * 4 + 1]!,
            d[i * 4 + 2]!,
          ]);
      return { img, dots };
    })();
    p.catch(() => loaded.delete(src));
    loaded.set(src, p);
  }
  return p;
}

/** `n` dots of a picture, where they are on the canvas. */
const spread = (art: Art, n: number, at: Box): Dot[] =>
  Array.from({ length: n }, () => {
    const d = art.dots[Math.floor(Math.random() * art.dots.length)]!;
    return [at.x + d[0] * at.s, at.y + d[1] * at.s, d[2], d[3], d[4]];
  });

/** Strands whose two colours are close go in one bundle. */
function bundles(strands: Strand[]): Bundle[] {
  const by = new Map<number, Strand[]>();
  for (const s of strands) {
    let key = 0;
    for (const v of [s.from[2], s.from[3], s.from[4], s.to[2], s.to[3], s.to[4]])
      key = key * 6 + Math.floor(v / 43);
    const list = by.get(key);
    if (list) list.push(s);
    else by.set(key, [s]);
  }
  const mean = (list: Strand[], end: 'from' | 'to') =>
    [2, 3, 4].map((k) => list.reduce((a, s) => a + s[end][k]!, 0) / list.length);
  return [...by.values()].map((list, k) => ({
    a: mean(list, 'from'),
    b: mean(list, 'to'),
    width: 1 + (k % 4) * 0.3,
    strands: list,
  }));
}

export function StringRanks({ art, rank, className }: { art: string[]; rank: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const goTo = useRef<(k: number) => void>(() => {});
  const first = useRef(rank);
  const pictures = art.join('\n');

  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext?.('2d');
    if (!cv || !g) return;
    const srcs = pictures.split('\n');
    let arts: Art[] = [];
    let live = true;
    let raf = 0;
    let W = 0;
    let H = 0;
    let now = first.current;
    let move: { from: number; to: number; t0: number; bundles: Bundle[] } | undefined;

    const big = (): Box => ({ x: W / 2, y: H * 0.47, s: Math.min(W * 0.74, H * 0.88) });
    const small = (): Box => {
      const s = big().s * 0.24;
      return { x: s / 2, y: H - s / 2 - 2, s };
    };
    const picture = (k: number, at: Box, alpha: number) => {
      const a = arts[k];
      if (!a || alpha < 0.01) return;
      g.globalAlpha = alpha;
      g.drawImage(a.img, at.x - at.s / 2, at.y - at.s / 2, at.s, at.s);
      g.globalAlpha = 1;
    };
    const both = (k: number, alpha: number) => {
      picture(k, big(), alpha);
      picture(k - 1, small(), alpha);
    };
    /** every dot of a rank and of the one in its corner, in order around the middle */
    const around = (k: number): { dot: Dot; angle: number }[] => {
      const n = k > 0 ? Math.round(STRANDS * IN_CORNER) : 0;
      const b = big();
      return [...spread(arts[k]!, STRANDS - n, b), ...(n ? spread(arts[k - 1]!, n, small()) : [])]
        .map((dot) => ({ dot, angle: Math.atan2(dot[1] - b.y, dot[0] - b.x) }))
        .sort((x, y) => x.angle - y.angle);
    };

    const tilt = [Math.cos(-0.3), Math.sin(-0.3)] as const;
    const where = (s: Strand, t: number, b: Box, out: [number, number]) => {
      const p = clamp((t - s.wait * 0.8) / 0.84);
      const w0 = 1 - ease(p / 0.5);
      const w1 = ease((p - 0.48) / 0.52);
      const w = 1 - w0 - w1;
      const turn = s.angle + TAU * 1.05 * ease(p) + 0.5 * p;
      const rx = Math.min(W * 0.46, b.s * 0.66) * s.reach;
      const ox = Math.cos(turn) * rx;
      const oy = Math.sin(turn) * rx * 0.36;
      out[0] = s.from[0] * w0 + (b.x + ox * tilt[0] - oy * tilt[1]) * w + s.to[0] * w1;
      out[1] = s.from[1] * w0 + (b.y + ox * tilt[1] + oy * tilt[0]) * w + s.to[1] * w1;
    };
    const head: [number, number] = [0, 0];
    const mid: [number, number] = [0, 0];
    const tail: [number, number] = [0, 0];
    const strands = (all: Bundle[], t: number) => {
      const b = big();
      const e = clamp((t - 0.35) / 0.3);
      g.lineCap = 'round';
      for (const u of all) {
        g.strokeStyle = `rgb(${u.a.map((v, k) => Math.round(mix(v, u.b[k]!, e))).join()})`;
        g.lineWidth = u.width;
        g.beginPath();
        for (const s of u.strands) {
          where(s, t, b, head);
          where(s, t - s.tail, b, tail);
          const dx = head[0] - tail[0];
          const dy = head[1] - tail[1];
          if (dx * dx + dy * dy < 9) {
            // barely moving: a short thread lying where it is
            const x = Math.cos(s.angle * 7) * 2.5;
            const y = Math.sin(s.angle * 7) * 2.5;
            g.moveTo(head[0] - x, head[1] - y);
            g.lineTo(head[0] + x, head[1] + y);
          } else {
            where(s, t - s.tail / 2, b, mid);
            g.moveTo(tail[0], tail[1]);
            g.quadraticCurveTo(
              2 * mid[0] - (tail[0] + head[0]) / 2,
              2 * mid[1] - (tail[1] + head[1]) / 2,
              head[0],
              head[1],
            );
          }
        }
        g.stroke();
      }
    };

    const draw = (time: number) => {
      raf = 0;
      g.clearRect(0, 0, W, H);
      if (!arts.length) return;
      const t = move ? (time - move.t0) / MOVE_MS : 1;
      if (!move || t >= 1) {
        move = undefined;
        both(now, 1);
        return;
      }
      const a = 1 - ease(t / 0.16);
      const b = ease((t - 0.72) / 0.2);
      g.globalAlpha = Math.min(1, (1 - a) * 1.6) * (1 - b ** 4);
      if (g.globalAlpha > 0.01) strands(move.bundles, Math.max(0, t));
      g.globalAlpha = 1;
      both(move.from, a);
      both(move.to, b);
      raf = requestAnimationFrame(draw);
    };
    const redraw = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    const size = () => {
      const d = Math.min(2, window.devicePixelRatio || 1);
      W = cv.clientWidth;
      H = cv.clientHeight;
      cv.width = Math.round(W * d);
      cv.height = Math.round(H * d);
      g.setTransform(d, 0, 0, d, 0, 0);
      // the strands were laid out for the old size
      move = undefined;
      cancelAnimationFrame(raf);
      draw(performance.now());
    };
    goTo.current = (k) => {
      if (k === now) return;
      const from = now;
      now = k;
      if (arts.length && !still() && W && H) {
        const to = around(k);
        move = {
          from,
          to: k,
          t0: performance.now(),
          bundles: bundles(
            around(from).map(({ dot, angle }, i) => ({
              from: dot,
              to: to[i]!.dot,
              angle,
              wait: Math.random() * 0.2,
              reach: 0.7 + Math.random() * 0.3,
              tail: 0.02 + Math.random() * 0.035,
            })),
          ),
        };
      }
      redraw();
    };

    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(size);
    watch?.observe(cv);
    size();
    void Promise.all(srcs.map(load))
      .then((a) => {
        if (!live) return;
        arts = a;
        redraw();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      cancelAnimationFrame(raf);
      watch?.disconnect();
      goTo.current = () => {};
    };
  }, [pictures]);

  useEffect(() => {
    first.current = rank;
    goTo.current(rank);
  }, [rank]);

  // out of the flow, so the drawing never decides how big its box is
  return (
    <div className={className} aria-hidden>
      <canvas
        ref={ref}
        className="absolute inset-0 w-full h-full"
        data-testid="elo-intro-art"
        data-rank={rank}
      />
    </div>
  );
}
