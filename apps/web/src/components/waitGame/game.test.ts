/**
 * The wait game's rules: a run starts on the first press, the ship hops, the score counts up, a hit ends the run and
 * keeps the best, and the run is fair (the first obstacle comes after a couple of seconds, a graze is forgiven, and a
 * player who hops in time survives a long run).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BEST_KEY,
  CRASH_LOCK_MS,
  createGame,
  type Game,
  loadBest,
  MAX_SPEED,
  onGround,
  pause,
  press,
  SHIP_REST,
  SHIP_X,
  seeded,
  step,
  touches,
} from './game';
import { BOULDER, gridHeight, gridWidth, ROCK, SHIP } from './sprites';

const FRAME = 1 / 60;

/** Runs the game for `seconds` at 60 frames a second; stops early on a crash. Returns the clock at the end. */
function run(g: Game, seconds: number, t0 = 0, onFrame?: (g: Game, now: number) => void): number {
  let now = t0;
  for (let i = 0; i < Math.round(seconds / FRAME); i++) {
    now += FRAME * 1000;
    onFrame?.(g, now);
    if (step(g, FRAME, now)) break;
  }
  return now;
}

beforeEach(() => localStorage.removeItem(BEST_KEY));
afterEach(() => vi.restoreAllMocks());

describe('starting', () => {
  it('waits in idle until the first press, which starts the run and hops', () => {
    const g = createGame(320, { random: seeded(1) });
    expect(g.phase).toBe('idle');
    run(g, 2);
    // nothing runs by itself
    expect(g.phase).toBe('idle');
    expect(g.score).toBe(0);
    expect(g.obstacles).toHaveLength(0);
    expect(press(g, 0)).toBe(true);
    expect(g.phase).toBe('running');
    expect(g.velocity).toBeLessThan(0);
    run(g, 0.15);
    expect(g.shipY).toBeLessThan(SHIP_REST - 20);
    run(g, 0.6);
    expect(onGround(g)).toBe(true);
  });

  it('hops only from the lane, not in the air', () => {
    const g = createGame(320, { random: seeded(1) });
    press(g, 0);
    run(g, 0.1);
    const v = g.velocity;
    expect(press(g, 100)).toBe(false);
    expect(g.velocity).toBe(v);
  });

  it('peaks high enough to clear the tallest rock with room to spare', () => {
    const g = createGame(320, { random: seeded(1) });
    press(g, 0);
    let top = SHIP_REST;
    run(g, 0.6, 0, (x) => {
      top = Math.min(top, x.shipY);
    });
    const shipBottomAtPeak = top + gridHeight(SHIP);
    expect(SHIP_REST - top).toBeGreaterThan(30);
    expect(shipBottomAtPeak).toBeLessThan(SHIP_REST + gridHeight(SHIP) - gridHeight(BOULDER) - 10);
  });
});

describe('score', () => {
  it('counts ten points a second while running', () => {
    const g = createGame(320, { random: seeded(2) });
    press(g, 0);
    g.spawnIn = 99; // nothing to hit
    run(g, 1);
    expect(g.score).toBe(10);
    run(g, 2);
    expect(g.score).toBe(30);
  });

  it('ramps the speed slowly and caps it', () => {
    const g = createGame(320, { random: seeded(3) });
    press(g, 0);
    g.spawnIn = 1e9;
    run(g, 10);
    expect(g.speed).toBeGreaterThan(130);
    expect(g.speed).toBeLessThan(160);
    run(g, 200);
    expect(g.speed).toBe(MAX_SPEED);
  });
});

describe('collision', () => {
  it('ends the run when the ship meets a rock, and keeps the best in localStorage', () => {
    const g = createGame(320, { random: seeded(4) });
    press(g, 0);
    g.spawnIn = 1e9;
    run(g, 1);
    g.velocity = 0;
    g.shipY = SHIP_REST;
    g.obstacles.push({ kind: 'rock', grid: ROCK, x: SHIP_X + 4, y: SHIP_REST + gridHeight(SHIP) + 2 - 12 });
    expect(step(g, FRAME, 2000)).toBe(true);
    expect(g.phase).toBe('crashed');
    expect(g.best).toBe(g.score);
    expect(localStorage.getItem(BEST_KEY)).toBe(String(g.score));
    expect(loadBest()).toBe(g.score);
  });

  it('keeps the higher best: a worse run does not overwrite it', () => {
    localStorage.setItem(BEST_KEY, '500');
    const g = createGame(320, { best: loadBest(), random: seeded(5) });
    press(g, 0);
    g.spawnIn = 1e9;
    run(g, 1);
    g.obstacles.push({ kind: 'boulder', grid: BOULDER, x: SHIP_X, y: g.shipY });
    step(g, FRAME, 1000);
    expect(g.phase).toBe('crashed');
    expect(g.best).toBe(500);
    expect(localStorage.getItem(BEST_KEY)).toBe('500');
  });

  it('forgives a graze: sprites whose corners overlap by less than a pixel do not collide', () => {
    const w = gridWidth(ROCK);
    // ROCK's lit squares: side by side, overlapping by 0.8 of a pixel on the widest row
    expect(touches(0, 0, ROCK, w - 0.8, 0, ROCK)).toBe(false);
    expect(touches(0, 0, ROCK, w - 2, 0, ROCK)).toBe(true);
    // the bounding boxes overlap but only empty corners meet
    expect(touches(0, 0, ROCK, w - 2, gridHeight(ROCK) - 2, ROCK)).toBe(false);
  });

  it('ignores presses just after a crash, then starts a new run', () => {
    const g = createGame(320, { random: seeded(6) });
    press(g, 0);
    g.spawnIn = 1e9;
    run(g, 1);
    g.obstacles.push({ kind: 'boulder', grid: BOULDER, x: SHIP_X, y: g.shipY });
    step(g, FRAME, 1000);
    expect(g.phase).toBe('crashed');
    expect(press(g, 1000 + CRASH_LOCK_MS / 2)).toBe(false);
    expect(g.phase).toBe('crashed');
    expect(press(g, 1000 + CRASH_LOCK_MS + 1)).toBe(true);
    expect(g.phase).toBe('running');
    expect(g.score).toBe(0);
    expect(g.obstacles).toHaveLength(0);
  });
});

describe('pause', () => {
  it('freezes the run until the next press', () => {
    const g = createGame(320, { random: seeded(7) });
    press(g, 0);
    run(g, 0.5);
    pause(g);
    expect(g.phase).toBe('paused');
    const before = { score: g.score, y: g.shipY, xs: g.obstacles.map((o) => o.x) };
    run(g, 2);
    expect({ score: g.score, y: g.shipY, xs: g.obstacles.map((o) => o.x) }).toEqual(before);
    press(g, 3000);
    expect(g.phase).toBe('running');
  });
});

describe('fairness', () => {
  it('brings the first obstacle to the ship no sooner than two and a half seconds in', () => {
    for (const width of [320, 358, 640]) {
      const g = createGame(width, { random: seeded(width) });
      press(g, 0);
      let reached = 0;
      run(g, 10, 0, (x, now) => {
        if (!reached && x.obstacles.some((o) => o.x <= SHIP_X + gridWidth(SHIP))) reached = now;
      });
      expect(reached).toBeGreaterThan(2500);
      // on a 320 pixel strip it comes at about three seconds; a wider strip gives a little longer
      expect(reached).toBeLessThan(width <= 360 ? 3600 : 6000);
    }
  });

  it('can be played for two minutes without a crash by hopping in time', () => {
    for (const seed of [11, 12, 13, 14, 15]) {
      const g = createGame(320, { random: seeded(seed) });
      press(g, 0);
      const shipRight = SHIP_X + gridWidth(SHIP);
      run(g, 120, 0, (x, now) => {
        if (!onGround(x)) return;
        // hop when a low obstacle is a short way ahead, unless a high comet would meet the ship in the air
        const ahead = x.obstacles.filter((o) => o.x + gridWidth(o.grid) > SHIP_X);
        const next = ahead[0];
        if (!next || next.kind === 'high-comet') return;
        const lead = next.x - shipRight;
        const airtime = 0.54;
        const highSoon = ahead.some(
          (o) => o.kind === 'high-comet' && o.x - shipRight < x.speed * airtime + gridWidth(o.grid),
        );
        if (lead < x.speed * 0.12 && lead > -4 && !highSoon) press(x, now);
      });
      expect({ seed, phase: g.phase }).toEqual({ seed, phase: 'running' });
      expect(g.score).toBeGreaterThanOrEqual(1195);
    }
  });
});

describe('storage', () => {
  it('reads 0 when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(loadBest()).toBe(0);
  });
});
