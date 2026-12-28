import { type RefObject, useEffect, useRef, useState } from 'react';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { STRING_COLORS } from './circlesLayout';
import { FadeImg } from './FadeImg';
import { prefersReducedMotion } from './motion';

const STRANDS_EACH = 26;
/** seconds the strings take to arrive, and a face takes to ride in along them */
const ARRIVE = 1.6;
const RIDE = 26;

/** Made-up people riding in: which way they come from, on which bundle, and how far along they start (0 to 1). */
const RIDERS: { side: 0 | 1; bundle: number; from: number; name: string }[] = [
  { side: 0, bundle: 0, from: 0.5, name: 'Hannah' },
  { side: 0, bundle: 2, from: 0.12, name: 'Marcus' },
  { side: 0, bundle: 4, from: 0.42, name: 'Priya' },
  { side: 0, bundle: 3, from: 0.82, name: 'Kai' },
  { side: 1, bundle: 0, from: 0.34, name: 'Theo' },
  { side: 1, bundle: 1, from: 0.86, name: 'Amara' },
  { side: 1, bundle: 3, from: 0.2, name: 'Sofia' },
  { side: 1, bundle: 4, from: 0.56, name: 'Omar' },
];

type Point = [x: number, y: number];
type Curve = [Point, Point, Point, Point];

interface Strand {
  side: 0 | 1;
  bundle: number;
  color: string;
  width: number;
  /** how far from the middle of its bundle at each of the curve's four points */
  off: [number, number, number, number];
  sway: number;
}

/** The same strands every time (a small seeded random), so the page looks the same on every visit. */
const STRANDS: Strand[] = (() => {
  let seed = 11;
  const any = (lo = 0, hi = 1) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return lo + (hi - lo) * (((t ^ (t >>> 14)) >>> 0) / 4294967296);
  };
  const near = () => any(-1, 1) * any(0.25, 1);
  return ([0, 1] as const).flatMap((side) =>
    STRING_COLORS.flatMap((colors, bundle) =>
      Array.from({ length: STRANDS_EACH }, () => ({
        side,
        bundle,
        color: colors[Math.floor(any(0, colors.length))]!,
        width: any() > 0.78 ? any(1.7, 2.6) : any(0.6, 1.3),
        off: [near() * 34, near() * 30, near() * 12, near() * 4.5] as Strand['off'],
        sway: any(0, Math.PI * 2),
      })),
    ),
  );
})();

/** Where a bundle's middle runs, from the edge of the page into the end of the box (or, on a phone, up into the button). */
function middle(
  side: 0 | 1,
  bundle: number,
  page: { width: number; height: number },
  into: { left: number; right: number; top: number; bottom: number },
  upward: boolean,
): Curve {
  const k = bundle - 2;
  if (upward) {
    // both sides share the way up: one takes the left half of each bundle's place, the other the right
    const x = page.width * (0.5 + k * 0.24 + (side ? 0.06 : -0.06));
    const end: Point = [(into.left + into.right) / 2 + k * 11, into.bottom - 12];
    const deep = page.height + 30 - end[1];
    return [[x, page.height + 30], [x, page.height + 30 - deep * 0.45], [end[0], end[1] + deep * 0.55], end];
  }
  const y = (into.top + into.bottom) / 2;
  const start: Point = [side ? page.width + 50 : -50, page.height * (0.5 + k * 0.235)];
  const end: Point = [side ? into.right - 30 : into.left + 30, y + k * 9.5];
  const far = end[0] - start[0];
  return [start, [start[0] + far * 0.5, start[1]], [end[0] - far * 0.42, end[1]], end];
}

const at = (c: Curve, t: number): Point => {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1].map((a) => c.reduce((n, p, i) => n + p[a as 0 | 1] * w[i]!, 0)) as Point;
};

/**
 * The hero's strings, run in from both sides of the page and plugged into the ends of the address box, with people
 * riding in along them. On a phone they come up from below into the button. Decoration only: hidden from screen
 * readers, still for anyone who asked for less motion, and at rest while off the screen.
 *
 * `section` holds the words; the box is the part marked `data-plug`, and on a phone `data-plug-up`.
 */
export function Cables({ section }: { section: RefObject<HTMLElement | null> }) {
  const layer = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLCanvasElement>(null);
  const faces = useRef<(HTMLSpanElement | null)[]>([]);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const box = layer.current;
    const words = section.current;
    const canvas = sheet.current;
    const pen = canvas?.getContext('2d');
    if (!box || !words || !canvas || !pen || typeof ResizeObserver === 'undefined') return;
    const still = prefersReducedMotion();
    let clock = still ? ARRIVE + 4 : 0;
    let page = { width: 0, height: 0 };
    let into = { left: 0, right: 0, top: 0, bottom: 0 };
    let upward = false;
    let frame = 0;
    let last = 0;
    let seen = false;

    const paint = () => {
      if (!page.width) return;
      const sharp = canvas.width / page.width;
      pen.setTransform(sharp, 0, 0, sharp, 0, 0);
      pen.clearRect(0, 0, page.width, page.height);
      pen.lineCap = 'round';
      const come = Math.min(1, clock / ARRIVE);
      const here = 1 - (1 - come) ** 3;
      const long = (page.width + page.height) * 0.9;
      const lines = [0, 1].map((side) =>
        STRING_COLORS.map((_, b) => middle(side as 0 | 1, b, page, into, upward)),
      );
      const across = upward ? 0 : 1;
      const thin = upward ? 0.55 : 1;
      for (const s of STRANDS) {
        const c = lines[s.side]![s.bundle]!.map((p, i) => {
          // the outer points drift a little, so the strings breathe; the plugged end holds still
          const drift = i === 1 || i === 2 ? Math.sin(clock * 0.45 + s.sway + i) * (i === 1 ? 9 : 4) : 0;
          const q: Point = [p[0], p[1]];
          q[across] += (s.off[i]! + drift) * thin;
          return q;
        });
        pen.strokeStyle = s.color;
        pen.lineWidth = s.width;
        if (here < 1) pen.setLineDash([long * here, long]);
        else pen.setLineDash([]);
        pen.beginPath();
        pen.moveTo(...(c[0] as Point));
        pen.bezierCurveTo(...(c[1] as Point), ...(c[2] as Point), ...(c[3] as Point));
        pen.stroke();
      }
      const wide = upward ? 38 : 52;
      RIDERS.forEach((r, i) => {
        const el = faces.current[i];
        if (!el) return;
        const way = (r.from + clock / RIDE) % 1;
        const t = way * 0.92;
        const [x, y] = at(lines[r.side]![r.bundle]!, t);
        // smaller as they near the box, and gone before they reach it
        const size = 1 - 0.45 * t;
        const seenAs = Math.min(1, (1 - way) * 5, Math.max(0, (clock - ARRIVE * 0.6) * 2));
        el.style.width = el.style.height = `${wide}px`;
        el.style.transform = `translate(${x - wide / 2}px,${y - wide / 2}px) scale(${size})`;
        el.style.opacity = `${seenAs}`;
      });
    };
    const step = (now: number) => {
      clock += last ? Math.min(50, now - last) / 1000 : 0.016;
      last = now;
      paint();
      frame = seen ? requestAnimationFrame(step) : 0;
    };
    const measure = () => {
      const all = box.getBoundingClientRect();
      upward = window.innerWidth < 1024;
      const plug = words.querySelector(upward ? '[data-plug-up]' : '[data-plug]')?.getBoundingClientRect();
      if (!all.width || !plug) return;
      page = { width: all.width, height: all.height };
      into = {
        left: plug.left - all.left,
        right: plug.right - all.left,
        top: plug.top - all.top,
        bottom: plug.bottom - all.top,
      };
      const sharp = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(all.width * sharp);
      canvas.height = Math.round(all.height * sharp);
      paint();
    };
    measure();
    setOn(true);
    const sizes = new ResizeObserver(measure);
    sizes.observe(words);
    for (const el of words.querySelectorAll('[data-plug], [data-plug-up]')) sizes.observe(el);
    const eyes = new IntersectionObserver(([e]) => {
      seen = !!e?.isIntersecting && !still;
      if (seen && !frame) {
        last = 0;
        frame = requestAnimationFrame(step);
      }
    });
    eyes.observe(box);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      eyes.disconnect();
    };
  }, [section]);
  return (
    <div
      ref={layer}
      className={cx(
        'pointer-events-none absolute inset-x-0 -top-[68px] bottom-0 overflow-hidden lg:-top-[92px]',
        !on && 'invisible',
      )}
      data-testid="api-cables"
      aria-hidden
    >
      <canvas ref={sheet} className="absolute inset-0 h-full w-full" />
      {RIDERS.map((r, i) => (
        <span
          key={r.name}
          ref={(el) => {
            faces.current[i] = el;
          }}
          className="absolute top-0 left-0 overflow-hidden rounded-full border-2 border-white bg-[#eceae7] opacity-0 will-change-transform"
        >
          <FadeImg src={demoFace(r.name)} loading="lazy" className="h-full w-full object-cover" />
        </span>
      ))}
    </div>
  );
}
