/**
 * The circles behind the landing page's headline: up to five rings of colored string going round it, with people riding on
 * them, seen straight from above. This file is where everything stands at a moment; circlesGl.ts draws the strings
 * and Circles.tsx puts it on the page. Lengths are in units: the innermost circle is `UNITS` across from its middle.
 */
export const UNITS = 4.6;

/** From the innermost out: how many turns a second, and its colors. A small screen shows only the first few. */
const RINGS = [
  { pace: 0.029, colors: 'b32c67 c43172 d4367c db3880 ea3c89 f64492 f769ab f79ad7' },
  { pace: 0.0235, colors: '1c652a 217130 237733 267e37 28843a 2a8a3d 2f9041 5fac6a' },
  { pace: 0.019, colors: '6c298c 7a2f9e 8132a7 8735ae 8c37b4 9139ba 9c48c6 ca84f4' },
  { pace: 0.0155, colors: 'b88917 ce991b dca41e eaaf21 f6b823 f7c125 f7d148 f7e96c' },
  { pace: 0.0125, colors: '275894 2b60a2 2f68ad 336fb9 3573c0 387acb 4a88da 86b8f7' },
];
export const STRANDS_EACH = 60;

/** Who rides which circle, and where on it they start (radians, anticlockwise from the right). Made-up people. */
export const RIDERS: { ring: number; angle: number; name: string }[] = [
  { ring: 0, angle: 0.5, name: 'Maya' },
  { ring: 0, angle: 2.05, name: 'Kenji' },
  { ring: 0, angle: 3.75, name: 'Sofia' },
  { ring: 0, angle: 5.2, name: 'Noah' },
  { ring: 1, angle: 1.3, name: 'Priya' },
  { ring: 1, angle: 2.85, name: 'Theo' },
  { ring: 1, angle: 4.4, name: 'Amara' },
  { ring: 1, angle: 6, name: 'Jonah' },
  { ring: 2, angle: 0.15, name: 'Hannah' },
  { ring: 2, angle: 2.5, name: 'Marcus' },
  { ring: 2, angle: 3.6, name: 'Isabel' },
  { ring: 2, angle: 5.7, name: 'Kai' },
  { ring: 3, angle: 0.6, name: 'Omar' },
  { ring: 3, angle: 3.15, name: 'Clara' },
  { ring: 3, angle: 6.05, name: 'Daniel' },
  { ring: 4, angle: 2.75, name: 'Ruth' },
  { ring: 4, angle: 3.5, name: 'Lena' },
  { ring: 4, angle: 0.32, name: 'Alina' },
  { ring: 4, angle: 5.95, name: 'Tomas' },
];
export interface Ring {
  radius: number;
  thick: number;
  /** how far round it has gone, in turns */
  turned: number;
}

export interface Strand {
  ring: number;
  /** how far out of the middle of its bundle, how oval, and how far to one side */
  off: number;
  oval: number;
  aside: number;
  /** its ripple: where it starts, how high it is, how many waves go round */
  at: [number, number, number];
  wave: number;
  wave2: number;
  waves: number;
  /** the piece of the circle it covers, in radians */
  from: number;
  length: number;
  half: number;
  color: [number, number, number];
}

/** The same strands every time (a small seeded random), so the page looks the same on every visit. */
export function strands(): Strand[] {
  let seed = 7;
  const any = (lo = 0, hi = 1) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return lo + (hi - lo) * (((t ^ (t >>> 14)) >>> 0) / 4294967296);
  };
  // most near the middle, a few far out; never so far that one leaves its circle
  const near = (spread: number) =>
    Math.max(-2.4, Math.min(2.4, Math.sqrt(-2 * Math.log(1 - any())) * Math.cos(any(0, Math.PI * 2)))) *
    spread;
  return RINGS.flatMap(({ colors }, ring) => {
    const list = colors.split(' ');
    return Array.from({ length: STRANDS_EACH }, (): Strand => {
      const hex = Number.parseInt(list[Math.floor(any(0, list.length))]!, 16);
      return {
        ring,
        off: near(0.5),
        oval: 1 + near(0.015),
        aside: near(0.05),
        at: [any(0, 6.283), any(0, 6.283), any(0, 6.283)],
        wave: any(0.009, 0.025),
        wave2: any(0.0044, 0.0143),
        waves: Math.floor(any(1, 4)),
        from: any(0, 6.283),
        length: 6.283 * (0.3 + 0.67 * any() ** 2),
        half: 0.0045 + 0.0115 * any() ** 2.6,
        color: [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255],
      };
    });
  });
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const settle = (x: number) => 1 - (1 - clamp(x)) ** 3.2;
const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x));

export interface Moment {
  rings: Ring[];
  /** how far strings stray from their circle: less when the circles stand close together */
  loose: number;
  ripple: number;
  drawn: number;
  /** 0 to 1: how far in the faces have come */
  faces: number;
}

/**
 * Everything at `t` seconds, for `count` circles `gap` units apart: they close in and are drawn in the first two and
 * a half, then go round for good.
 */
export function moment(t: number, { count, gap }: { count: number; gap: number }): Moment {
  return {
    rings: RINGS.slice(0, count).map(({ pace }, k) => {
      const open = settle((t - 0.08 * k - 0.1) / 1.9);
      return {
        radius: (UNITS + k * gap) * (1.05 - 0.05 * open),
        thick: 0.24 * gap * (0.3 + 0.7 * open),
        turned: t * pace - 0.22 * (1 - settle(t / 2.8)),
      };
    }),
    loose: Math.min(1, gap / 1.3),
    ripple: t / 16,
    drawn: Math.max(0.01, settle(t / 2.4)),
    faces: smooth((t - 0.7) / 1.1),
  };
}
/** a moment well after the opening, for the one still picture */
export const STILL = 10;

/** Where a rider is, from the middle, in units: x to the right, y down. */
export function place(rider: { ring: number; angle: number }, rings: Ring[]): [number, number] {
  const r = rings[rider.ring]!;
  const a = rider.angle + r.turned * Math.PI * 2;
  return [r.radius * Math.cos(a), -r.radius * Math.sin(a)];
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** px between two circles: about what a screen gets, and the least and most there can be */
const GAP = { about: 36, least: 22, most: 64 };

/**
 * Whole circles, as many as there is room for: from just outside the words to the edges of `room`. Their middle is
 * where the most space is left between the two. The innermost clears the words by enough for the strings that stray.
 */
export function fit(words: Box[], room: Box) {
  const x = (room.left + room.right) / 2;
  let best = { y: 0, inner: 0, outer: 0, space: Number.NEGATIVE_INFINITY };
  for (let y = Math.round(room.top); y <= room.bottom; y++) {
    const reach = Math.max(
      ...words.map((b) => Math.hypot(Math.max(x - b.left, b.right - x), Math.max(y - b.top, b.bottom - y))),
    );
    const inner = reach / 0.94 + 14;
    const outer = Math.min(x - room.left, y - room.top, room.bottom - y);
    if (outer - inner > best.space) best = { y, inner, outer, space: outer - inner };
  }
  // half a face stands outside the last circle
  const face = (gap: number) => Math.min(52, Math.max(26, gap * 0.98));
  // on a big screen the first circle opens further, so they stay together
  const radius = Math.max(best.inner, best.outer * 0.64);
  const left = best.outer - radius;
  const count = Math.min(RINGS.length, Math.max(3, Math.round((left - 18) / GAP.about) + 1));
  const gap = Math.min(GAP.most, Math.max(GAP.least, left / (count - 0.51)));
  return { x, y: best.y, radius, count, gap, face: face(gap) };
}
