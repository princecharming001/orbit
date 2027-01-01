/**
 * Draws one frame of the wait game on a canvas: the stars, the lane, the obstacles, the ship and a pixel score in the
 * top right corner; once a run ends, all of it fades and the score stands alone, large, in the middle, all in one colour (the text's), squares snapped to whole pixels with smoothing off. In the manner
 * of 404game's Renderer (src/core/Renderer.ts, MIT, see ./LICENSE), redrawn as pixel art.
 */
import { CRASH_FADE_MS, type Game, GROUND, HEIGHT, SHIP_X } from './game';
import { cells, GLYPHS, type Grid, PX, SHIP } from './sprites';

/** A 2D context on the page's canvas, or on the offscreen one the game's worker draws on. */
export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Stamp = HTMLCanvasElement | OffscreenCanvas;

/**
 * Each sprite drawn once per colour onto a small canvas of its own, then stamped with one drawImage a frame instead of
 * one fillRect per square (a rock is twenty squares, the score line well over a hundred). In the game's worker there is
 * no page, so the stamp is an offscreen canvas. Where neither can be made (tests), the squares are filled one by one.
 */
const stamps = new Map<string, WeakMap<Grid, Stamp | null>>();
function makeCanvas(w: number, h: number): Stamp {
  if (typeof document !== 'undefined') {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    return cv;
  }
  return new OffscreenCanvas(w, h);
}
function stamp(grid: Grid, ink: string): Stamp | null {
  let byGrid = stamps.get(ink);
  if (!byGrid) {
    if (stamps.size > 4) stamps.clear();
    byGrid = new WeakMap();
    stamps.set(ink, byGrid);
  }
  if (byGrid.has(grid)) return byGrid.get(grid) ?? null;
  let out: Stamp | null = null;
  try {
    const cv = makeCanvas((grid[0]?.length ?? 0) * PX, grid.length * PX);
    const cx = cv.getContext('2d') as Ctx2D | null;
    if (cx && cv.width && cv.height) {
      cx.fillStyle = ink;
      for (const [i, j] of cells(grid)) cx.fillRect(i * PX, j * PX, PX, PX);
      out = cv;
    }
  } catch {
    out = null;
  }
  byGrid.set(grid, out);
  return out;
}

let inkNow = '#0a0a0a';
function sprite(c: Ctx2D, grid: Grid, x: number, y: number): void {
  const ox = Math.round(x);
  const oy = Math.round(y);
  const s = stamp(grid, inkNow);
  if (s) {
    c.drawImage(s, ox, oy);
    return;
  }
  for (const [i, j] of cells(grid)) c.fillRect(ox + i * PX, oy + j * PX, PX, PX);
}

/** The run's score once it ended: how far down it starts and how big a square is, in game pixels. */
export const END_SCORE = { y: 18, px: 5 };

/** Pixel digits from the 3 by 5 font, `px` pixels a square. */
function digits(c: Ctx2D, s: string, x: number, y: number, px: number): void {
  let cx = x;
  for (const ch of s) {
    const g = GLYPHS[ch];
    if (g) {
      if (px === PX) sprite(c, g, cx, y);
      else for (const [i, j] of cells(g)) c.fillRect(cx + i * px, y + j * px, px, px);
    }
    cx += 4 * px;
  }
}

export const digitsWidth = (s: string, px = PX) => s.length * 4 * px - px;

// the score's words are made only when it changes, not as a new string every frame
let scoreOf = -1;
let scoreText = '';
function scoreWords(score: number): string {
  if (score !== scoreOf) {
    scoreOf = score;
    scoreText = String(score);
  }
  return scoreText;
}

export function draw(c: Ctx2D, g: Game, ink: string, now: number): void {
  c.clearRect(0, 0, g.width, HEIGHT);
  c.fillStyle = ink;
  inkNow = ink;
  const ended = g.phase === 'crashed';
  // how much of the run still shows: all of it until the crash, then it goes and leaves the score
  const shown = ended ? Math.max(0, 1 - Math.max(0, now - g.crashedAt) / CRASH_FADE_MS) : 1;
  const score = scoreWords(g.score);

  if (ended) {
    c.globalAlpha = 1 - shown;
    const x = Math.round((g.width - digitsWidth(score, END_SCORE.px)) / 2);
    digits(c, score, x, END_SCORE.y, END_SCORE.px);
  }
  if (shown > 0) {
    for (const s of g.stars) {
      c.globalAlpha = (s.far ? 0.22 : 0.5) * shown;
      c.fillRect(Math.round(s.x), s.y, 1, 1);
    }

    // the lane: short dashes that slide with the distance flown
    c.globalAlpha = 0.3 * shown;
    const off = Math.round(g.distance) % 12;
    for (let x = -off; x < g.width; x += 12) c.fillRect(x, GROUND, 6, 1);
    c.globalAlpha = shown;

    for (const o of g.obstacles) sprite(c, o.grid, o.x, o.y);

    sprite(c, SHIP, SHIP_X, g.shipY);
    if (g.phase === 'running') {
      // the engine's flame flickers between one and two squares behind the ship
      const n = 1 + (Math.floor(now / 90) % 2);
      c.fillRect(SHIP_X - n * PX, Math.round(g.shipY) + 3 * PX, n * PX, PX);
    }
    if (g.phase === 'running' || g.phase === 'paused')
      digits(c, score, g.width - 6 - digitsWidth(score), 6, PX);
  }
  c.globalAlpha = 1;
}
