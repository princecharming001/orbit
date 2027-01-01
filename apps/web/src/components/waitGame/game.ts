/**
 * The wait game's rules, with no DOM: a ship that hops over asteroids, satellites and comets while the stars drift by.
 *
 * Adapted from 404game v0.1.0 by x1n-Q, MIT License (https://github.com/x1n-Q/404game, commit
 * a23d0e6c36e1b4301c8d7e16828eb9b9adcc2422): the runner of src/games/Dino.ts (gravity and a hop off the ground, a
 * spawn timer that shortens as the speed ramps up, ten points a second, obstacles that scroll left and are dropped off
 * screen) and the best score of src/core/Storage.ts (localStorage, every access in try/catch). Orbit's changes: the
 * space theme and pixel sprites, a pixel-exact collision that forgives a graze, a gentler ramp for a 90 pixel tall
 * strip, idle, pause and crash states, and a seeded random so the tests can replay a run. See ./LICENSE.
 */
import {
  BOULDER,
  COMET,
  cells,
  type Grid,
  gridHeight,
  gridWidth,
  PX,
  ROCK,
  SATELLITE,
  SHIP,
} from './sprites';

/** The strip's height in CSS pixels (the width follows its box). */
export const HEIGHT = 88;
/** The lane the ship skims along. */
export const GROUND = HEIGHT - 10;
export const SHIP_X = 20;
/** The ship floats this far above the lane. */
const HOVER = 2;
export const SHIP_REST = GROUND - HOVER - gridHeight(SHIP);

const GRAVITY = 1000;
/** A hop peaks about 36 pixels up and lasts about half a second. */
const HOP_VELOCITY = -270;
export const BASE_SPEED = 130;
export const MAX_SPEED = 280;
/** Pixels a second the speed grows each second: slow, so a run takes a minute to get hard. */
const RAMP = 2.5;
/** The first obstacle is born a second in and needs two more to reach the ship. */
export const FIRST_SPAWN = 1;
/** After a crash, presses are ignored this long, so a hop meant for the last rock does not restart at once. */
export const CRASH_LOCK_MS = 450;
/** After a crash the run fades out over this long, and the score comes in its place. */
export const CRASH_FADE_MS = 350;
const STAR_FAR = 0.03;
const STAR_NEAR = 0.08;

export type Phase = 'idle' | 'running' | 'paused' | 'crashed';
export type ObstacleKind = 'rock' | 'boulder' | 'satellite' | 'comet' | 'high-comet';

export interface Obstacle {
  kind: ObstacleKind;
  grid: Grid;
  x: number;
  y: number;
}

export interface Star {
  x: number;
  y: number;
  far: boolean;
}

export interface Game {
  width: number;
  phase: Phase;
  shipY: number;
  velocity: number;
  obstacles: Obstacle[];
  spawnIn: number;
  speed: number;
  score: number;
  scoreAcc: number;
  best: number;
  /** seconds of this run */
  elapsed: number;
  /** pixels flown this run (the lane's dashes follow it) */
  distance: number;
  stars: Star[];
  crashedAt: number;
  random: () => number;
}

export const BEST_KEY = 'orbit:waitGame:best';

export function loadBest(): number {
  try {
    const v = Number.parseInt(localStorage.getItem(BEST_KEY) ?? '', 10);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

export function saveBest(score: number): void {
  try {
    if (score > loadBest()) localStorage.setItem(BEST_KEY, String(score));
  } catch {
    // storage blocked: the best lasts this visit only
  }
}

/** A small seeded random (mulberry32), so a test can replay the same run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStars(width: number, random: () => number): Star[] {
  return Array.from({ length: Math.max(8, Math.round(width / 10)) }, () => ({
    x: random() * width,
    y: 2 + Math.floor(random() * (GROUND - 8)),
    far: random() < 0.6,
  }));
}

export function createGame(width: number, opts: { best?: number; random?: () => number } = {}): Game {
  const random = opts.random ?? Math.random;
  return {
    width,
    phase: 'idle',
    shipY: SHIP_REST,
    velocity: 0,
    obstacles: [],
    spawnIn: FIRST_SPAWN,
    speed: BASE_SPEED,
    score: 0,
    scoreAcc: 0,
    best: opts.best ?? 0,
    elapsed: 0,
    distance: 0,
    stars: makeStars(width, random),
    crashedAt: 0,
    random,
  };
}

export function resize(g: Game, width: number): void {
  if (Math.abs(width - g.width) < 1) return;
  g.width = width;
  g.stars = makeStars(width, g.random);
}

function start(g: Game): void {
  g.phase = 'running';
  g.shipY = SHIP_REST;
  g.velocity = 0;
  g.obstacles = [];
  g.spawnIn = FIRST_SPAWN;
  g.speed = BASE_SPEED;
  g.score = 0;
  g.scoreAcc = 0;
  g.elapsed = 0;
  g.distance = 0;
}

export const onGround = (g: Game) => g.shipY >= SHIP_REST - 0.01;

/**
 * The one button: starts a run from idle (and hops), hops while running, goes on after a pause, and starts again after
 * a crash once the short lock has passed. Returns whether it did anything.
 */
export function press(g: Game, now: number): boolean {
  if (g.phase === 'paused') {
    g.phase = 'running';
    return true;
  }
  if (g.phase === 'crashed') {
    if (now - g.crashedAt < CRASH_LOCK_MS) return false;
    start(g);
  } else if (g.phase === 'idle') start(g);
  if (!onGround(g)) return false;
  g.velocity = HOP_VELOCITY;
  return true;
}

export function pause(g: Game): void {
  if (g.phase === 'running') g.phase = 'paused';
}

/** The stars drift at their own slow pace: while idle (unless motion is reduced) and while running. */
export function drift(g: Game, dt: number, speed = BASE_SPEED): void {
  for (const s of g.stars) {
    s.x -= speed * (s.far ? STAR_FAR : STAR_NEAR) * dt;
    if (s.x < 0) s.x += g.width;
  }
}

function spawn(g: Game): Obstacle {
  const r = g.random();
  const kind: ObstacleKind =
    g.score >= 250 && r < 0.15
      ? 'high-comet'
      : g.score >= 100 && r < 0.32
        ? 'comet'
        : r < 0.55
          ? 'rock'
          : r < 0.78
            ? 'boulder'
            : 'satellite';
  const grid = { rock: ROCK, boulder: BOULDER, satellite: SATELLITE, comet: COMET, 'high-comet': COMET }[
    kind
  ];
  const h = gridHeight(grid);
  // rocks sit on the lane, a satellite floats just above it, a low comet flies at the ship's height (hop it) and a
  // high one just over the ship's head (stay down)
  const y = {
    rock: GROUND - h,
    boulder: GROUND - h,
    satellite: GROUND - 2 - h,
    comet: GROUND - 3 - h,
    'high-comet': SHIP_REST - 6 - h,
  }[kind];
  return { kind, grid, x: g.width + 4, y };
}

/** Whether two sprites touch, square by square, with each square shrunk by half a pixel so a graze is forgiven. */
export function touches(ax: number, ay: number, a: Grid, bx: number, by: number, b: Grid): boolean {
  if (ax + gridWidth(a) <= bx || bx + gridWidth(b) <= ax) return false;
  if (ay + gridHeight(a) <= by || by + gridHeight(b) <= ay) return false;
  const inset = 0.5;
  const size = PX - inset * 2;
  for (const [i, j] of cells(a)) {
    const x1 = ax + i * PX + inset;
    const y1 = ay + j * PX + inset;
    for (const [k, l] of cells(b)) {
      const x2 = bx + k * PX + inset;
      const y2 = by + l * PX + inset;
      if (x1 < x2 + size && x2 < x1 + size && y1 < y2 + size && y2 < y1 + size) return true;
    }
  }
  return false;
}

/** One frame of a run. Returns true when the ship crashed in it. */
export function step(g: Game, dt: number, now: number): boolean {
  if (g.phase !== 'running') return false;
  g.elapsed += dt;
  g.speed = Math.min(MAX_SPEED, BASE_SPEED + RAMP * g.elapsed);
  g.distance += g.speed * dt;

  g.velocity += GRAVITY * dt;
  g.shipY += g.velocity * dt;
  if (g.shipY > SHIP_REST) {
    g.shipY = SHIP_REST;
    g.velocity = 0;
  }

  g.scoreAcc += dt * 10;
  // a hair of slack, so sixty frames of a sixtieth of a second make ten points, not nine
  if (g.scoreAcc >= 1 - 1e-9) {
    const inc = Math.floor(g.scoreAcc + 1e-9);
    g.scoreAcc -= inc;
    g.score += inc;
  }

  drift(g, dt, g.speed);

  g.spawnIn -= dt;
  if (g.spawnIn <= 0) {
    g.obstacles.push(spawn(g));
    // the gaps shrink as the speed grows, never below what a hop needs to land and take off again
    const minGap = Math.max(0.75, 1.3 - (g.speed - BASE_SPEED) / 300);
    g.spawnIn = minGap + g.random() * 0.9;
  }

  // moved and dropped in place: a new array every step (hundreds a second) made the garbage collector stop the game
  let kept = 0;
  for (const o of g.obstacles) {
    o.x -= g.speed * dt;
    if (o.x + gridWidth(o.grid) > -4) g.obstacles[kept++] = o;
  }
  g.obstacles.length = kept;

  for (const o of g.obstacles) {
    if (touches(SHIP_X, g.shipY, SHIP, o.x, o.y, o.grid)) {
      crash(g, now);
      return true;
    }
  }
  return false;
}

function crash(g: Game, now: number): void {
  g.phase = 'crashed';
  g.crashedAt = now;
  if (g.score > g.best) g.best = g.score;
  saveBest(g.best);
}
