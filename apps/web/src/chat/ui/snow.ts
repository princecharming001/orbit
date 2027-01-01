/**
 * The snow on the chat home. Every flake moves a little on every frame the screen draws. What lands on a ledge (the
 * message box, the buttons under it) stays: a ledge keeps one height for every 2 px, a landing adds a low mound, and a
 * slope that gets too steep slides down to its neighbours. The mouse brushes the snow aside. Nothing here touches the
 * page: `HomeSnow` measures it and draws.
 */
export type Rect = { left: number; right: number; top: number; bottom: number };
/** Somewhere snow lies: the top edge of something on the page, `key` naming it from one look to the next. */
export type LedgeAt = { key: string; x: number; y: number; width: number; radius: number; deepest: number };

/** How wide one column of a pile is, in px. */
export const COL = 2;
/** Flakes for each square px of page. */
const DENSITY = 0.000238;
/** The steepest a pile stands, in px from one column to the next. */
const STEEPEST = 0.5;
/** A frame later than this (a tab coming back) moves the snow no further than this, in seconds. */
const LONGEST = 0.05;
const LOOSE_MAX = 160;

type Flake = {
  x: number;
  y: number;
  radius: number;
  fall: number;
  swayRate: number;
  swayWidth: number;
  phase: number;
};
type Loose = { x: number; y: number; vx: number; vy: number; radius: number; alpha: number };
type Ledge = LedgeAt & {
  /** how deep the snow is, by column */
  depth: Float32Array;
  /** how far under the ledge's top its rounded corner is, by column */
  drop: Float32Array;
  /** the deepest this column gets: none on the steep of a corner, and a little uneven along the top */
  most: Float32Array;
};

export type Snow = {
  /** The page's size in px. Flakes already falling stay where they are. */
  resize(width: number, height: number): void;
  /** What snow lies on now. A ledge that only moved keeps its snow. */
  setLedges(ledges: LedgeAt[]): void;
  /** Lays snow on every bare ledge, this share of the deepest, so the page never opens without any. */
  settle(share: number): void;
  /** Moves everything on by this many seconds. */
  step(seconds: number): void;
  /** The mouse went through here, `across` px since the last time. */
  brush(x: number, y: number, across: number): void;
  flakes(): readonly { x: number; y: number; radius: number }[];
  /** Flakes the mouse threw up, fading as they fall. */
  loose(): readonly { x: number; y: number; radius: number; alpha: number }[];
  /** The top of each pile, softened, as px on the page by column, over the edge it lies on. */
  piles(): { x: number; y: number; deepest: number; top: Float32Array; edge: Float32Array }[];
};

export function createSnow(random: () => number = Math.random): Snow {
  const between = (a: number, b: number) => a + random() * (b - a);
  let width = 0;
  let height = 0;
  let clock = 0;
  let gust = { at: between(3, 5), lasts: 2.6, top: between(30, 46) };
  let flakes: Flake[] = [];
  let ledges: Ledge[] = [];
  let loose: Loose[] = [];

  const born = (y: number): Flake => {
    const big = random() < 0.26;
    return {
      x: between(0, width),
      y,
      radius: big ? between(1.25, 1.7) : between(0.7, 1),
      fall: big ? between(30, 54) : between(20, 38),
      swayRate: between(0.5, 1.2),
      swayWidth: between(5, 15),
      phase: between(0, 6.28),
    };
  };

  const build = (at: LedgeAt): Ledge => {
    const n = Math.max(1, Math.floor(at.width / COL) + 1);
    const ledge = {
      ...at,
      depth: new Float32Array(n),
      drop: new Float32Array(n),
      most: new Float32Array(n),
    };
    const r = Math.max(1, at.radius);
    for (let i = 0; i < n; i++) {
      const fromEnd = Math.min(i, n - 1 - i) * COL;
      const inCorner = Math.max(0, r - fromEnd);
      const level = Math.sqrt(Math.max(0, r * r - inCorner * inCorner)) / r;
      ledge.drop[i] = r - level * r;
      const e = Math.min(1, fromEnd / (r * 2.4));
      const uneven = 0.82 + 0.13 * Math.sin(i * COL * 0.017 + at.x) + 0.07 * Math.sin(i * COL * 0.043 + 1);
      ledge.most[i] = level > 0.55 ? at.deepest * e * e * (3 - 2 * e) * uneven : 0;
    }
    return ledge;
  };

  const land = (l: Ledge, x: number, size: number) => {
    const at = x / COL;
    const spread = size * 4.2;
    const to = Math.min(l.depth.length - 1, at + spread * 2);
    for (let i = Math.max(0, Math.floor(at - spread * 2)); i <= to; i++) {
      const room = Math.max(0, 1 - l.depth[i]! / (l.most[i]! || 1e-6));
      l.depth[i]! += size * 0.8 * Math.exp(-(((i - at) / spread) ** 2)) * Math.min(1, room * 1.6);
    }
  };

  const slide = ({ depth }: Ledge) => {
    for (let i = 1; i < depth.length; i++) {
      const d = depth[i]! - depth[i - 1]!;
      if (Math.abs(d) <= STEEPEST) continue;
      const moved = (Math.abs(d) - STEEPEST) * 0.25 * Math.sign(d);
      depth[i]! -= moved;
      depth[i - 1]! += moved;
    }
  };

  const move = (f: Flake, wind: number, dt: number) => {
    const was = f.y;
    const sway = f.swayWidth * f.swayRate * Math.cos(f.swayRate * clock + f.phase);
    f.x += (2.5 + sway + wind * (0.6 + f.radius * 0.35)) * dt;
    f.y += f.fall * dt;
    if (f.x < -4) f.x += width + 8;
    else if (f.x > width + 4) f.x -= width + 8;
    for (const l of ledges) {
      const x = f.x - l.x;
      if (x < 0 || x > l.width) continue;
      const i = Math.min(l.depth.length - 1, Math.round(x / COL));
      const top = l.y + l.drop[i]! - l.depth[i]!;
      if (was > top + 1 || f.y <= top) continue;
      land(l, x, l.deepest < 12 ? f.radius * 0.7 : f.radius);
      Object.assign(f, born(between(-30, -4)));
      return;
    }
    if (f.y > height + 4) Object.assign(f, born(between(-30, -4)));
  };

  /** A pile's depth drawn as one drift and not as single landings: each column with the five on either side of it. */
  const soften = ({ depth, most }: Ledge): Float32Array => {
    const R = 5;
    const out = new Float32Array(depth.length);
    let sum = 0;
    for (let i = -R; i < depth.length; i++) {
      if (i + R < depth.length) sum += depth[i + R]!;
      if (i - R - 1 >= 0) sum -= depth[i - R - 1]!;
      if (i >= 0) out[i] = Math.max(0, sum / (2 * R + 1)) * Math.min(1, most[i]! / 3);
    }
    return out;
  };

  return {
    resize(w, h) {
      width = w;
      height = h;
      flakes = flakes.filter((f) => f.x <= w + 4 && f.y <= h + 4);
      const wanted = Math.round(w * h * DENSITY);
      flakes.length = Math.min(flakes.length, wanted);
      while (flakes.length < wanted) flakes.push(born(between(0, h)));
    },
    setLedges(next) {
      ledges = next.map((at) => {
        const had = ledges.find(
          (l) =>
            l.key === at.key &&
            Math.abs(l.width - at.width) < 1 &&
            l.radius === at.radius &&
            l.deepest === at.deepest,
        );
        return had ? Object.assign(had, { x: at.x, y: at.y }) : build(at);
      });
    },
    settle(share) {
      for (const l of ledges)
        if (l.depth.every((d) => d === 0))
          for (let i = 0; i < l.depth.length; i++)
            l.depth[i] = l.most[i]! * share * (0.8 + 0.2 * Math.sin(i * 0.09));
    },
    step(seconds) {
      const dt = Math.min(LONGEST, Math.max(0, seconds));
      clock += dt;
      if (clock > gust.at + gust.lasts)
        gust = { at: gust.at + between(9, 11), lasts: between(2.3, 3), top: between(30, 46) };
      const through = (clock - gust.at) / gust.lasts;
      const wind = through > 0 && through < 1 ? -gust.top * Math.sin(Math.PI * through) ** 2 : 0;
      for (const f of flakes) move(f, wind, dt);
      for (const l of ledges) slide(l);
      if (!loose.length) return;
      for (const g of loose) {
        g.vy += 420 * dt;
        g.x += g.vx * dt;
        g.y += g.vy * dt;
        g.alpha -= 1.1 * dt;
      }
      // gone once faded, or once back down on a ledge: never over the words inside it
      loose = loose.filter(
        (g) => g.alpha > 0 && !ledges.some((l) => g.vy > 0 && g.x > l.x && g.x < l.x + l.width && g.y > l.y),
      );
    },
    brush(x, y, across) {
      for (const l of ledges) {
        const at = (x - l.x) / COL;
        const n = l.depth.length;
        if (at < -8 || at > n + 8 || y < l.y - l.deepest - 14 || y > l.y + 12) continue;
        for (let i = Math.max(0, Math.floor(at - 7)); i <= Math.min(n - 1, at + 7); i++) {
          const taken = l.depth[i]! * 0.55 * Math.exp(-(((i - at) / 4) ** 2));
          if (taken < 0.05) continue;
          l.depth[i]! -= taken;
          if (loose.length < LOOSE_MAX && random() < taken * 0.5)
            loose.push({
              x: l.x + i * COL,
              y: l.y - l.depth[i]! - 2,
              vx: across * between(3, 9) + between(-25, 25),
              vy: between(-110, -40),
              radius: between(0.7, 1.6),
              alpha: 1,
            });
          // most of it is pushed along, in front of the mouse
          const to = Math.round(i + Math.sign(across || 1) * between(8, 16));
          if (to >= 0 && to < n && l.depth[to]! < l.most[to]! * 1.25) l.depth[to]! += taken * 0.7;
        }
      }
    },
    flakes: () => flakes,
    loose: () => loose,
    piles: () =>
      ledges.map((l) => {
        const top = soften(l);
        const edge = new Float32Array(top.length);
        for (let i = 0; i < top.length; i++) {
          edge[i] = l.y + l.drop[i]!;
          top[i] = edge[i]! - top[i]!;
        }
        return { x: l.x, y: l.y, deepest: l.deepest, top, edge };
      }),
  };
}
