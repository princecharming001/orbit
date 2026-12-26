/** Where Orbi and its words go: beside what is lit, off it, wholly on screen. Worked out from the boxes alone. */
import { type Box, shared } from '../mascot/geometry';

export type Side = 'left' | 'right';
export interface Placed {
  x: number;
  y: number;
  /** which end of the words Orbi is at: the one nearest what is lit */
  orbi: Side;
}

export function placeWords(lit: Box, size: { w: number; h: number }, view: Box, gap = 54): Placed {
  const midY = lit.y + lit.h / 2 - size.h / 2;
  const midX = lit.x + lit.w / 2 - size.w / 2;
  const right = lit.x + lit.w + gap;
  const left = lit.x - gap - size.w;
  const under = lit.y + lit.h + gap * 0.7;
  const over = lit.y - gap * 0.7 - size.h;
  const endX = lit.x + lit.w - size.w;
  const low = view.y + view.h - size.h;
  const far = view.x + view.w - size.w;
  const tries: [number, number, Side][] = [
    [right, midY, 'left'],
    [left, midY, 'right'],
    [right, lit.y, 'left'],
    [left, lit.y, 'right'],
    [midX, under, 'left'],
    [lit.x, under, 'left'],
    [endX, under, 'left'],
    [midX, over, 'left'],
    [lit.x, over, 'left'],
    [endX, over, 'left'],
    // something nearly as big as the window: in a corner of it
    [far, low, 'left'],
    [view.x, low, 'left'],
    [midX, low, 'left'],
  ];
  let best: Placed | undefined;
  let least = Number.POSITIVE_INFINITY;
  for (const [i, [tx, ty, orbi]] of tries.entries()) {
    const x = Math.max(view.x, Math.min(tx, view.x + view.w - size.w));
    const y = Math.max(view.y, Math.min(ty, view.y + view.h - size.h));
    const covers = shared({ x, y, ...size }, lit) / (size.w * size.h);
    const away =
      Math.max(0, lit.x - x - size.w, x - lit.x - lit.w) + Math.max(0, lit.y - y - size.h, y - lit.y - lit.h);
    const cost = covers * 900 + (Math.abs(x - tx) + Math.abs(y - ty)) * 0.35 + i * 3 + away * 0.18;
    if (cost < least) {
      least = cost;
      best = { x: Math.round(x), y: Math.round(y), orbi };
    }
  }
  return best!;
}

/** A soft line from Orbi to the edge of what is lit, or nothing when they are too close for one. */
export function lineTo(from: { x: number; y: number }, lit: Box, start = 34): string {
  const to = {
    x: Math.max(lit.x, Math.min(from.x, lit.x + lit.w)),
    y: Math.max(lit.y, Math.min(from.y, lit.y + lit.h)),
  };
  // the middle of a small thing, not its corner
  if (lit.w < 260 && to.x !== from.x) to.y = lit.y + lit.h / 2;
  if (lit.h < 80 && lit.w < 260 && to.x === lit.x + lit.w / 2) to.x = lit.x + lit.w / 2;
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  if (d < start + 16) return '';
  const u = { x: (to.x - from.x) / d, y: (to.y - from.y) / d };
  const a = { x: from.x + u.x * start, y: from.y + u.y * start };
  const b = { x: to.x - u.x * 7, y: to.y - u.y * 7 };
  const bend = Math.min(26, d * 0.16);
  const c = { x: (a.x + b.x) / 2 - u.y * bend, y: (a.y + b.y) / 2 + u.x * bend };
  const n = (v: number) => v.toFixed(1);
  return `M${n(a.x)} ${n(a.y)}Q${n(c.x)} ${n(c.y)} ${n(b.x)} ${n(b.y)}`;
}
