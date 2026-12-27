/**
 * One clock for the whole picture. The opening in the dark, the card, its words and Orbi are all worked out from the
 * same moment and drawn in the same frame, so they leave together, travel together and land together, even on a busy
 * page. Between moves they are fixed to what is lit: it scrolls, they scroll.
 */
import { type Box, clamp } from '../mascot/geometry';
import type { Side } from './place';

export interface Pose {
  /** the opening */
  box: Box;
  /** the card */
  x: number;
  y: number;
  h: number;
  /** which end of the card Orbi is at: 0 left, 1 right */
  side: number;
  scale: number;
  /** how much of the card is there, and how open the opening is */
  card: number;
  hole: number;
}
/** Where Orbi stands on the card, from its nearest corner. */
export const ORBI = { x: 54, y: 48 };
export const ORBI_SCALE = 0.82;
/** Everything closes this fast when the page is about to change. */
const SHUT_MS = 170;

/** cubic-bezier(0.5, 0, 0.15, 1): the same curve walk.css uses, so what CSS moves keeps time with this. */
export function ease(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const at = (a: number, b: number, s: number) =>
    3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (at(0.5, 0.15, mid) < t) lo = mid;
    else hi = mid;
  }
  return at(0, 1, (lo + hi) / 2);
}
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const mixPose = (a: Pose, b: Pose, k: number): Pose => ({
  box: {
    x: mix(a.box.x, b.box.x, k),
    y: mix(a.box.y, b.box.y, k),
    w: mix(a.box.w, b.box.w, k),
    h: mix(a.box.h, b.box.h, k),
  },
  x: mix(a.x, b.x, k),
  y: mix(a.y, b.y, k),
  h: mix(a.h, b.h, k),
  side: mix(a.side, b.side, k),
  scale: mix(a.scale, b.scale, k),
  card: mix(a.card, b.card, k),
  hole: mix(a.hole, b.hole, k),
});
export const orbiOn = (p: Pose, w: number) => ({ x: p.x + mix(ORBI.x, w - ORBI.x, p.side), y: p.y + ORBI.y });
/** A card put so that Orbi, on its left end, is exactly where Orbi is now: how a card grows out of it. */
export const cardAt = (orbi: { x: number; y: number }) => ({ x: orbi.x - ORBI.x, y: orbi.y - ORBI.y });
export const sideOf = (s: Side) => (s === 'left' ? 0 : 1);
/** Further takes a little longer, never long. */
export const timeFor = (a: Pose, b: Pose) => {
  const card = Math.hypot(a.x - b.x, a.y - b.y);
  const box =
    Math.hypot(a.box.x - b.box.x, a.box.y - b.box.y) +
    Math.abs(a.box.w - b.box.w) / 2 +
    Math.abs(a.box.h - b.box.h) / 2;
  return clamp(420 + Math.max(card, box) * 0.32, 420, 720);
};

/** How much of the outgoing words and of the new ones can be read. */
export interface Words {
  old: number;
  now: number;
}

export function makeStage(paint: (p: Pose, words: Words) => void) {
  let now: Pose | undefined;
  let from: Pose | undefined;
  let began = 0;
  let lasts = 0;
  let words: Words = { old: 0, now: 0 };
  // the words change on a time of their own: a move that is turned on its way does not cut them short
  let change: { at: number; ms: number; old: number } | undefined;
  let shutting: { at: number; card: number; hole: number } | undefined;
  return {
    get pose() {
      return now;
    },
    get words() {
      return words;
    },
    set(p: Pose) {
      now = p;
      from = undefined;
    },
    get moving() {
      return !!from;
    },
    /** 0 to 1 along the move under way, already eased */
    along: (t: number) => (from ? ease((t - began) / lasts) : 1),
    /** New words are on the card but not to be read yet; `old` is how much of the ones before them still is. */
    wait(old: number) {
      change = undefined;
      words = { old, now: 0 };
      if (now) paint(now, words);
    },
    /** Sets off from what is on screen this very moment. `fresh`: the card says something new on the way. */
    leave(t: number, ms: number, fresh: boolean) {
      if (!now) return;
      from = now;
      began = t;
      lasts = Math.max(1, ms);
      if (fresh) change = { at: t, ms: lasts, old: words.old };
      shutting = undefined;
    },
    /** Draws this frame of the move towards `to`, which may itself be moving. */
    draw(t: number, to: Pose) {
      const part = from ? (t - began) / lasts : 1;
      now = from ? mixPose(from, to, ease(part)) : to;
      if (to.card === 0) {
        // what goes away does it at once, not all along the way, and with the words it had
        change = undefined;
        if (from) now.card = from.card * clamp(1 - part / 0.3, 0, 1);
      }
      if (part >= 1) from = undefined;
      if (change) {
        // the old words are gone before the new ones come: two texts are never read through each other
        const w = (t - change.at) / change.ms;
        words = { old: change.old * clamp(1 - w / 0.28, 0, 1), now: clamp((w - 0.34) / 0.4, 0, 1) };
        if (w >= 1) change = undefined;
      }
      paint(now, words);
      return part >= 1;
    },
    /** The card and the opening close together; Orbi waits where it is. True once they are closed. */
    shut(t: number, instant: boolean): boolean {
      if (!now) return true;
      from = undefined;
      shutting ??= { at: t, card: now.card, hole: now.hole };
      const k = instant ? 0 : clamp(1 - (t - shutting.at) / SHUT_MS, 0, 1);
      now = { ...now, card: shutting.card * k, hole: shutting.hole * k };
      paint(now, words);
      return k === 0;
    },
  };
}
export type Stage = ReturnType<typeof makeStage>;
