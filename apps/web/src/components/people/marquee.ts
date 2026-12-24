/**
 * The sums behind selecting cards by dragging a box over them (useMarquee.ts), kept apart from the page so they can
 * be tested on their own: which cards a box touches, what a drag does to what was already picked, and how fast the
 * page scrolls while the pointer is held near an edge.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The box between two corners, whichever way it was dragged. */
export const boxFrom = (ax: number, ay: number, bx: number, by: number): Box => ({
  left: Math.min(ax, bx),
  top: Math.min(ay, by),
  right: Math.max(ax, bx),
  bottom: Math.max(ay, by),
});

/** A card is picked as soon as the box touches it, like icons on a desktop; it need not be covered. */
export const touches = (a: Box, b: Box): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** The part of a box that shows inside another (the box is drawn within the page, however far it reaches). */
export const clip = (a: Box, b: Box): Box => {
  const left = Math.min(Math.max(a.left, b.left), b.right);
  const top = Math.min(Math.max(a.top, b.top), b.bottom);
  return {
    left,
    top,
    right: Math.max(left, Math.min(a.right, b.right)),
    bottom: Math.max(top, Math.min(a.bottom, b.bottom)),
  };
};

/** `replace`: a plain drag. `add`: with Shift. `toggle`: with Cmd (Ctrl elsewhere), so a second pass lets go. */
export type PickMode = 'replace' | 'add' | 'toggle';

/** What is picked when the box touches `hit` and `base` was picked before the drag began. */
export function picksOf(base: ReadonlySet<string>, hit: Iterable<string>, mode: PickMode): Set<string> {
  if (mode === 'replace') return new Set(hit);
  const next = new Set(base);
  for (const id of hit)
    if (mode === 'toggle' && base.has(id)) next.delete(id);
    else next.add(id);
  return next;
}

/** How close to an edge the pointer starts to scroll the page, and the most it scrolls, in pixels a second. */
export const EDGE_PX = 44;
export const EDGE_MAX = 2200;
/** A drag that begins beside an edge scrolls only once it heads for that edge. */
const TOWARDS_PX = 8;

/**
 * How fast to scroll, in pixels a second: nothing away from the edges, gently as the pointer comes near one, and
 * faster the further past it goes. Negative is up or left.
 */
export function edgeSpeed(at: number, from: number, lo: number, hi: number): number {
  const ramp = (inside: number) => {
    const p = Math.min(1, Math.max(0, (EDGE_PX - inside) / (2 * EDGE_PX)));
    return EDGE_MAX * p * p;
  };
  if (at > from + TOWARDS_PX && hi - at < EDGE_PX) return ramp(hi - at);
  if (at < from - TOWARDS_PX && at - lo < EDGE_PX) return -ramp(at - lo);
  return 0;
}

/** Scrolls by a speed and the time that passed, so a slow screen and a fast one scroll the same distance. */
export function edgeScroller() {
  const left = { x: 0, y: 0 };
  return (el: HTMLElement | null | undefined, axis: 'x' | 'y', speed: number, ms: number): void => {
    if (!el || !speed) {
      left[axis] = 0;
      return;
    }
    // what is less than a pixel waits for the next frame, or a gentle scroll would never move at all
    const want = left[axis] + (speed * Math.min(ms, 50)) / 1000;
    const whole = Math.trunc(want);
    left[axis] = want - whole;
    if (!whole) return;
    if (axis === 'x') el.scrollLeft += whole;
    else el.scrollTop += whole;
  };
}
