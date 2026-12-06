/**
 * Draws one frame of the wait game on a canvas: the stars, the lane, the obstacles, the ship and a pixel score in the
 * top right corner, all in one colour (the text's), squares snapped to whole pixels with smoothing off. In the manner
 * of 404game's Renderer (src/core/Renderer.ts, MIT, see ./LICENSE), redrawn as pixel art.
 */
import { type Game, GROUND, HEIGHT, SHIP_X } from './game';
import { cells, GLYPHS, type Grid, PX, SHIP } from './sprites';

/**
 * Each sprite drawn once per colour onto a small canvas of its own, then stamped with one drawImage a frame instead of
 * one fillRect per square (a rock is twenty squares, the score line well over a hundred). Where a canvas cannot be
 * made (tests), the squares are filled one by one as before.
 */
const stamps = new Map<string, WeakMap<Grid, HTMLCanvasElement | null>>();
function stamp(grid: Grid, ink: string): HTMLCanvasElement | null {
  let byGrid = stamps.get(ink);
  if (!byGrid) {
    if (stamps.size > 4) stamps.clear();
    byGrid = new WeakMap();
    stamps.set(ink, byGrid);
  }
  if (byGrid.has(grid)) return byGrid.get(grid) ?? null;
  let out: HTMLCanvasElement | null = null;
  try {
    const cv = document.createElement('canvas');
    cv.width = (grid[0]?.length ?? 0) * PX;
    cv.height = grid.length * PX;
    const cx = cv.getContext('2d');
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
function sprite(c: CanvasRenderingContext2D, grid: Grid, x: number, y: number): void {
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
function text(c: CanvasRenderingContext2D, s: string, x: number, y: number): number {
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

export function draw(c: CanvasRenderingContext2D, g: Game, ink: string, now: number): void {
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
  const score = g.phase === 'idle' ? '' : pad(g.score);
  const best = g.best > 0 ? `HI ${pad(g.best)}` : '';
  const line = [best, score].filter(Boolean).join(' ');
  if (!line) return;
  let x = g.width - 6 - textWidth(line);
  if (best) {
    c.globalAlpha = 0.45;
    x += text(c, `${best} `, x, y);
    c.globalAlpha = 1;
  }
  if (score) text(c, score, x, y);
}
