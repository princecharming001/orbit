/**
 * Where the mascot and its words go. Plain arithmetic on boxes measured from the page at that moment: nothing here
 * knows a page, a button or a screen size, so it works the same beside a control nobody planned for.
 */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Spot {
  x: number;
  y: number;
}
export type Corner = 'br' | 'bl' | 'tr' | 'tl';

export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
export const around = (at: Spot, w: number, h: number): Box => ({ x: at.x - w / 2, y: at.y - h / 2, w, h });
export const middle = (b: Box): Spot => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const grow = (b: Box, by: number): Box => ({
  x: b.x - by,
  y: b.y - by,
  w: b.w + by * 2,
  h: b.h + by * 2,
});
export const far = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);

/** The area two boxes share. */
export function shared(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Pushes a box back inside the view. */
export const inside = (b: Box, view: Box): Box => ({
  ...b,
  x: clamp(b.x, view.x, view.x + view.w - b.w),
  y: clamp(b.y, view.y, view.y + view.h - b.h),
});

/** The part of a box that is on screen. */
export function onScreen(b: Box, view: Box): Box {
  const x = Math.max(b.x, view.x);
  const y = Math.max(b.y, view.y);
  return {
    x,
    y,
    w: Math.max(0, Math.min(b.x + b.w, view.x + view.w) - x),
    h: Math.max(0, Math.min(b.y + b.h, view.y + view.h) - y),
  };
}

/**
 * The places it could stand to point at something, each pushed back on screen: its four sides, their corners, and
 * inside it, for something as big as the page that leaves no side free.
 */
export function standsBy(target: Box, me: { w: number; h: number }, view: Box, gap = 12): Spot[] {
  const t = onScreen(target, view);
  const c = middle(t);
  const right = t.x + t.w + gap + me.w / 2;
  const left = t.x - gap - me.w / 2;
  const below = t.y + t.h + gap + me.h / 2;
  const above = t.y - gap - me.h / 2;
  const end = t.x + t.w - me.w / 2;
  const start = t.x + me.w / 2;
  return [
    { x: right, y: c.y },
    { x: left, y: c.y },
    { x: c.x, y: below },
    { x: c.x, y: above },
    { x: end, y: below },
    { x: end, y: above },
    { x: start, y: below },
    { x: start, y: above },
    { x: end, y: t.y + t.h - me.h / 2 },
    { x: end, y: t.y + me.h / 2 },
  ].map((s) => middle(inside(around(s, me.w, me.h), view)));
}

/** Which of those is best: off the thing, off other buttons (`taken`), and the nearest to where it is. */
export function bestStand(
  target: Box,
  me: { w: number; h: number },
  view: Box,
  from: Spot,
  taken: (b: Box) => boolean = () => false,
): number {
  const t = onScreen(target, view);
  let best = 0;
  let least = Number.POSITIVE_INFINITY;
  for (const [i, s] of standsBy(target, me, view).entries()) {
    const b = around(s, me.w, me.h);
    const cost = shared(b, t) * 10 + (taken(b) ? 600 : 0) + far(s, from) * 0.25;
    if (cost < least) {
      least = cost;
      best = i;
    }
  }
  return best;
}

/**
 * Where something the mascot says (a line, the list, a message to check) is drawn: next to it, on screen, off the
 * things in `clear`.
 */
export function placeNear(
  me: Box,
  size: { w: number; h: number },
  view: Box,
  clear: Box[] = [],
  gap = 6,
): Box & { side: 'left' | 'right' | 'up' | 'down' } {
  const c = middle(me);
  const midY = c.y - size.h / 2;
  const up = me.y - gap - size.h;
  const down = me.y + me.h + gap;
  const endX = me.x + me.w - size.w;
  const tries: ['left' | 'right' | 'up' | 'down', number, number][] = [
    ['left', me.x - gap - size.w, midY],
    ['right', me.x + me.w + gap, midY],
    ['up', endX, up],
    ['up', me.x, up],
    ['up', c.x - size.w / 2, up],
    ['down', endX, down],
    ['down', me.x, down],
    ['down', c.x - size.w / 2, down],
  ];
  // with no room beside it, over or under the thing it points at
  for (const k of clear) {
    tries.push(['up', c.x - size.w / 2, Math.min(k.y, me.y) - gap - size.h]);
    tries.push(['down', c.x - size.w / 2, Math.max(k.y + k.h, me.y + me.h) + gap]);
  }
  let best: (Box & { side: 'left' | 'right' | 'up' | 'down' }) | undefined;
  let least = Number.POSITIVE_INFINITY;
  for (const [i, [side, x, y]] of tries.entries()) {
    const b = inside({ x, y, ...size }, view);
    let cost = shared(b, me) * 6 + (Math.abs(b.x - x) + Math.abs(b.y - y)) * 3 + i * 2;
    for (const k of clear) cost += shared(b, k) * 12;
    if (cost < least) {
      least = cost;
      best = { ...b, side };
    }
  }
  return best!;
}

/** The outline drawn around something: a little outside it, in its own shape, never off the screen. */
export function outline(target: Box, radius: number, view: Box, pad = 6): Box & { r: number } {
  const b = onScreen(grow(target, pad), grow(view, -2));
  return { ...b, r: Math.min(radius ? radius + pad : 10, b.h / 2, b.w / 2) };
}

/** Where it sleeps: a corner of the view. */
export function cornerOf(corner: Corner, me: { w: number; h: number }, view: Box, margin: Spot): Spot {
  return {
    x: corner.endsWith('r') ? view.x + view.w - margin.x - me.w / 2 : view.x + margin.x + me.w / 2,
    y: corner.startsWith('b') ? view.y + view.h - margin.y - me.h / 2 : view.y + margin.y + me.h / 2,
  };
}

/** The corner nearest to where it was dropped. */
export function nearestCorner(at: Spot, view: Box): Corner {
  const c = middle(view);
  return `${at.y < c.y ? 't' : 'b'}${at.x < c.x ? 'l' : 'r'}` as Corner;
}

/** From its corner, the first place along that side that `taken` says is free (a send button, the tab bar, a toast). */
export function freeSpot(
  corner: Spot,
  me: { w: number; h: number },
  view: Box,
  taken: (b: Box) => boolean,
  step = 12,
): Spot {
  const dir = corner.y > view.y + view.h / 2 ? -1 : 1;
  for (let i = 0; i * step < view.h * 0.6; i++) {
    const at = { x: corner.x, y: corner.y + dir * i * step };
    if (!taken(around(at, me.w, me.h))) return at;
  }
  return corner;
}

/** The top of the arc it flies along. */
export function arc(from: Spot, to: Spot, view: Box): Spot {
  const d = far(from, to);
  return {
    x: (from.x + to.x) / 2,
    y: Math.max(view.y - 20, Math.min(from.y, to.y) - Math.min(130, d * 0.22)),
  };
}
export const flightMs = (d: number) => Math.min(1050, 420 + d * 0.55);
export function along(from: Spot, top: Spot, to: Spot, e: number): Spot {
  const q = 1 - e;
  return {
    x: q * q * from.x + 2 * q * e * top.x + e * e * to.x,
    y: q * q * from.y + 2 * q * e * top.y + e * e * to.y,
  };
}
