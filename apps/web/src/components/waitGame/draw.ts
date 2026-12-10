/**
 * Draws one frame of the wait game on a canvas: the stars, the lane, the obstacles, the ship and a pixel score in the
 * top right corner, all in one colour (the text's), squares snapped to whole pixels with smoothing off. In the manner
 * of 404game's Renderer (src/core/Renderer.ts, MIT, see ./LICENSE), redrawn as pixel art.
 */
import { type Game, GROUND, HEIGHT, SHIP_X } from './game';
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

/** Pixel text from the 3 by 5 font, two pixels a square; returns its width. */
function text(c: Ctx2D, s: string, x: number, y: number): number {
  let cx = x;
  for (const ch of s) {
    const g = GLYPHS[ch];
    if (g) sprite(c, g, cx, y);
    cx += 4 * PX;
  }
  return cx - x;
}

export const textWidth = (s: string) => s.length * 4 * PX - PX;
const pad = (n: number) => String(Math.min(99999, Math.max(0, Math.floor(n)))).padStart(5, '0');

// the score line is rebuilt only when the score or the best changes, not as new strings every frame
let lineScoreOf = Number.NaN;
let lineBestOf = Number.NaN;
let lineBest = '';
let lineScore = '';
function updateLine(g: Game): void {
  const sc = g.phase === 'idle' ? -1 : g.score;
  if (sc === lineScoreOf && g.best === lineBestOf) return;
  lineScoreOf = sc;
  lineBestOf = g.best;
  lineScore = sc < 0 ? '' : pad(sc);
  lineBest = g.best > 0 ? `HI ${pad(g.best)}` : '';
}

export function draw(c: Ctx2D, g: Game, ink: string, now: number): void {
  c.clearRect(0, 0, g.width, HEIGHT);
  c.fillStyle = ink;
  inkNow = ink;

  for (const s of g.stars) {
    c.globalAlpha = s.far ? 0.22 : 0.5;
    c.fillRect(Math.round(s.x), s.y, 1, 1);
  }

  // the lane: short dashes that slide with the distance flown
  c.globalAlpha = 0.3;
  const off = Math.round(g.distance) % 12;
  for (let x = -off; x < g.width; x += 12) c.fillRect(x, GROUND, 6, 1);
  c.globalAlpha = 1;

  for (const o of g.obstacles) sprite(c, o.grid, o.x, o.y);

  sprite(c, SHIP, SHIP_X, g.shipY);
  if (g.phase === 'running') {
    // the engine's flame flickers between one and two squares behind the ship
    const n = 1 + (Math.floor(now / 90) % 2);
    c.fillRect(SHIP_X - n * PX, Math.round(g.shipY) + 3 * PX, n * PX, PX);
  }

  // the score, and the best before it (fainter) once there is one: "HI 00120 00042"
  const y = 6;
  updateLine(g);
  const best = lineBest;
  const score = lineScore;
  if (!best && !score) return;
  const chars = best.length + score.length + (best && score ? 1 : 0);
  let x = g.width - 6 - (chars * 4 * PX - PX);
  if (best) {
    c.globalAlpha = 0.45;
    x += text(c, best, x, y) + (score ? 4 * PX : 0);
    c.globalAlpha = 1;
  }
  if (score) text(c, score, x, y);
}
