/**
 * The wait game's frame loop, with no React and no page: it owns one Game, asks its host for frames, moves the run in
 * small equal steps each frame and draws it. The same loop runs in a worker of its own (gameWorker.ts, on an offscreen
 * canvas) where the browser allows it, so the chat writing its answer on the page never holds a frame back, and on the
 * page itself where it does not (and in the tests).
 */
import { type Ctx2D, draw } from './draw';
import {
  CRASH_FADE_MS,
  createGame,
  drift,
  type Game,
  HEIGHT,
  type Phase,
  pause,
  press,
  resize,
  step,
} from './game';

/**
 * No step of a run is longer than this. Each frame's time is cut into equal steps no longer than this, so every frame
 * moves the run (a 144 Hz screen never shows a frame where nothing moved, which reads as a stutter), a late frame
 * catches up in several small steps instead of jumping through a rock, and a fast screen plays as a 60 Hz one does.
 */
export const MAX_STEP = 1 / 120;
/** The most a single late frame catches up: past this the game slows for a moment rather than leaping ahead. */
export const MAX_CATCH_UP = 0.25;

export interface LoopState {
  phase: Phase;
  score: number;
  best: number;
}

export interface LoopHost {
  ctx: Ctx2D | null;
  /** The canvas the context draws on (its pixel size is set here); none in the tests. */
  canvas?: { width: number; height: number } | null;
  now: () => number;
  frame: (cb: (now: number) => void) => number;
  cancel: (id: number) => void;
  /** Told whenever the phase or the score changes (and once at the start). */
  report: (s: LoopState) => void;
}

export interface Loop {
  start: () => void;
  press: () => void;
  pause: () => void;
  setHidden: (hidden: boolean) => void;
  setInk: (ink: string) => void;
  /** The world's width in game pixels, how many screen pixels a game pixel is, and the device pixel ratio. */
  layout: (width: number, scale: number, dpr: number) => void;
  destroy: () => void;
  readonly game: Game;
}

export function createLoop(
  host: LoopHost,
  opts: { width: number; best: number; reduced: boolean; random?: () => number },
): Loop {
  const g = createGame(opts.width, { best: opts.best, random: opts.random });
  let raf = 0;
  let last = 0;
  let hidden = false;
  let alive = true;
  let ink = '#0a0a0a';
  let seenPhase: Phase | undefined;
  let seenScore = -1;

  let drawnAt = 0;

  const render = (now: number) => {
    drawnAt = now;
    if (host.ctx) draw(host.ctx, g, ink, now);
  };
  const sync = () => {
    if (!alive || (g.phase === seenPhase && g.score === seenScore)) return;
    seenPhase = g.phase;
    seenScore = g.score;
    host.report({ phase: g.phase, score: g.score, best: g.best });
  };
  const wantsFrames = () =>
    alive &&
    !hidden &&
    (g.phase === 'running' ||
      (g.phase === 'idle' && !opts.reduced) ||
      (g.phase === 'crashed' && drawnAt - g.crashedAt < CRASH_FADE_MS));
  const tick = (now: number) => {
    raf = 0;
    if (!alive) return;
    const dt = Math.min(MAX_CATCH_UP, Math.max(0, (now - last) / 1000));
    last = now;
    if (g.phase === 'running') {
      const n = Math.max(1, Math.ceil(dt / MAX_STEP - 1e-6));
      const h = dt / n;
      for (let i = 0; i < n && g.phase === 'running'; i++) step(g, h, now);
    } else if (g.phase === 'idle') drift(g, Math.min(0.05, dt));
    render(now);
    sync();
    if (wantsFrames()) raf = host.frame(tick);
  };
  const kick = () => {
    if (raf || !wantsFrames()) return;
    last = host.now();
    raf = host.frame(tick);
  };
  const stop = () => {
    if (raf) host.cancel(raf);
    raf = 0;
  };

  return {
    game: g,
    start: () => {
      render(host.now());
      sync();
      kick();
    },
    press: () => {
      const now = host.now();
      if (!press(g, now)) return;
      render(now);
      sync();
      kick();
    },
    pause: () => {
      pause(g);
      render(host.now());
      sync();
    },
    setHidden: (h) => {
      hidden = h;
      if (h) {
        pause(g);
        stop();
        sync();
      } else kick();
    },
    setInk: (c) => {
      ink = c;
      render(host.now());
    },
    layout: (width, scale, dpr) => {
      resize(g, width);
      if (host.canvas) {
        host.canvas.width = g.width * scale * dpr;
        host.canvas.height = HEIGHT * scale * dpr;
      }
      if (host.ctx) {
        host.ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
        host.ctx.imageSmoothingEnabled = false;
      }
      render(host.now());
    },
    destroy: () => {
      alive = false;
      stop();
    },
  };
}
