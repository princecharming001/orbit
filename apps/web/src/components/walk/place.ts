/** Where Orbi and its words go: beside what is lit, off it, wholly on screen. Worked out from the boxes alone. */
import { type Box, shared } from '../mascot/geometry';

/** The least room between the card and what is lit, where the screen allows it. */
export const AIR = 14;
export type Side = 'left' | 'right';
export interface Placed {
  x: number;
  y: number;
  /** which end of the words Orbi is at: the one nearest what is lit */
  orbi: Side;
}

export function placeWords(lit: Box, size: { w: number; h: number }, view: Box, gap = 30): Placed {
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
  const aired = { x: lit.x - AIR, y: lit.y - AIR, w: lit.w + AIR * 2, h: lit.h + AIR * 2 };
  let best: Placed | undefined;
  let least = Number.POSITIVE_INFINITY;
  for (const [i, [tx, ty, orbi]] of tries.entries()) {
    const x = Math.max(view.x, Math.min(tx, view.x + view.w - size.w));
    const y = Math.max(view.y, Math.min(ty, view.y + view.h - size.h));
    // touching it is as bad as covering a little of it: there is always air between the two
    const covers = shared({ x, y, ...size }, aired) / (size.w * size.h);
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
