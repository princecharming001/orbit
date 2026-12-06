/**
 * The space game itself: one canvas, a ship that hops over asteroids, satellites and comets, and one quiet line of
 * words over it. Loaded on its own (see WaitGame.tsx), so it never weighs on the first page load.
 *
 * The frame loop follows 404game's Engine (src/core/Engine.ts of https://github.com/x1n-Q/404game, v0.1.0, commit
 * a23d0e6c36e1b4301c8d7e16828eb9b9adcc2422, MIT, see ./LICENSE): requestAnimationFrame and a canvas sized for the screen's pixel ratio. Orbit's changes: it takes keys only while it has focus (Space and
 * the Up arrow; a click or a tap focuses it), never from the window, so the chat's composer keeps its Space; it waits
 * for the first press; it pauses when it loses focus or the tab is hidden; it draws one still frame under reduced
 * motion until the student starts; it moves in fixed small steps so a late frame never slows or skips the run (see
 * FIXED_STEP); and it cleans up everything it started when it unmounts.
 */
import {
  type KeyboardEvent,
  type MutableRefObject,
  memo,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { draw } from './draw';
import { createGame, drift, HEIGHT, loadBest, type Phase, pause, press, resize, step } from './game';

const matches = (q: string) => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches;

export const GAME_LABEL = 'Space game while Orbit works. Press Space to play.';

export interface SpaceGameProps {
  /** The last run's score once the student has played (undefined until then), for the line shown when Orbit is done. */
  scoreRef?: MutableRefObject<number | undefined>;
  /** The obstacles' random source (the tests pass a seeded one). */
  random?: () => number;
  /**
   * Fill the box it is given (the chat's wait): the same pixel world drawn bigger, in whole steps so the squares stay
   * crisp, and as wide as the box. Without it, the game is one strip at its own size.
   */
  fill?: boolean;
}

/**
 * The run moves in fixed steps of this long, however uneven the frames are: a frame that comes late (the page busy
 * drawing the chat's answer) catches up in several small steps instead of slowing the game down or jumping through a
 * rock, and a fast screen (120 Hz) moves exactly as a 60 Hz one does.
 */
export const FIXED_STEP = 1 / 120;
/** The most a single late frame catches up: past this the game slows for a moment rather than leaping ahead. */
export const MAX_CATCH_UP = 0.25;

export default memo(SpaceGame);

function SpaceGame({ scoreRef, random, fill = false }: SpaceGameProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controls = useRef<{ press: () => void; pause: () => void } | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>('idle');
  const [result, setResult] = useState<{ score: number; best: number }>();
  const [reduced] = useState(() => matches('(prefers-reduced-motion: reduce)'));
  const [touch] = useState(() => matches('(pointer: coarse)'));
  // filled: how many screen pixels a game pixel is, and where the drawing starts, for the caption over it
  const [frame, setFrame] = useState({ scale: 1, top: 0 });

  useEffect(() => {
    const box = boxRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;
    const g = createGame(box.clientWidth || 320, { best: loadBest(), random });
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    let raf = 0;
    let last = 0;
    let acc = 0;
    let shown: Phase = 'idle';
    let alive = true;
    // the ink is read from the page only when it can change (a resize, a theme switch, the tab coming back), never once
    // a frame: reading a computed style each frame makes the browser redo the whole page's styles while the chat writes
    let ink = '#0a0a0a';
    const readInk = () => {
      ink = getComputedStyle(box).color || '#0a0a0a';
    };
    let scoreSeen = '';

    const size = () => {
      const w = Math.round(box.clientWidth || 320);
      const h = Math.round(box.clientHeight || HEIGHT);
      // filled: as tall as the box allows, in whole steps, and never so big the world is too narrow to play
      const scale = fill ? Math.max(1, Math.min(Math.floor(h / HEIGHT), Math.floor(w / 200))) : 1;
      resize(g, Math.max(160, Math.floor(w / scale)));
      // a whole number of device pixels per CSS pixel keeps every square the same size
      const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
      canvas.width = g.width * scale * dpr;
      canvas.height = HEIGHT * scale * dpr;
      canvas.style.width = `${g.width * scale}px`;
      canvas.style.height = `${HEIGHT * scale}px`;
      if (ctx) {
        ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
        ctx.imageSmoothingEnabled = false;
      }
      const top = fill ? Math.max(0, Math.floor((h - HEIGHT * scale) / 2)) : 0;
      setFrame((f) => (f.scale === scale && f.top === top ? f : { scale, top }));
    };
    const render = (now: number) => {
      if (ctx) draw(ctx, g, ink, now);
      // the score is written to the page only when it changes (a write each frame dirties the page's styles too)
      const sc = String(g.score);
      if (sc !== scoreSeen) {
        scoreSeen = sc;
        box.dataset.score = sc;
      }
    };
    const sync = () => {
      if (!alive) return;
      if (g.phase !== 'idle' && scoreRef) scoreRef.current = g.score;
      if (g.phase === shown) return;
      shown = g.phase;
      setPhase(g.phase);
      if (g.phase === 'crashed') setResult({ score: g.score, best: g.best });
    };
    const wantsFrames = () => !document.hidden && (g.phase === 'running' || (g.phase === 'idle' && !reduced));
    const tick = (now: number) => {
      raf = 0;
      if (!alive) return;
      const dt = Math.min(MAX_CATCH_UP, Math.max(0, (now - last) / 1000));
      last = now;
      if (g.phase === 'running') {
        acc += dt;
        while (acc >= FIXED_STEP && g.phase === 'running') {
          acc -= FIXED_STEP;
          if (step(g, FIXED_STEP, now)) acc = 0;
        }
      } else {
        acc = 0;
        if (g.phase === 'idle') drift(g, Math.min(0.05, dt));
      }
      render(now);
      sync();
      if (wantsFrames()) raf = requestAnimationFrame(tick);
    };
    const kick = () => {
      if (raf || !wantsFrames()) return;
      last = performance.now();
      acc = 0;
      raf = requestAnimationFrame(tick);
    };
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    controls.current = {
      press: () => {
        if (!press(g, performance.now())) return;
        render(performance.now());
        sync();
        kick();
      },
      pause: () => {
        pause(g);
        render(performance.now());
        sync();
      },
    };
    const onVisibility = () => {
      if (document.hidden) {
        pause(g);
        stop();
        sync();
      } else {
        readInk();
        kick();
      }
    };
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onScheme = () => {
      readInk();
      render(performance.now());
    };

    readInk();
    size();
    render(performance.now());
    kick();
    const ro =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => {
            readInk();
            size();
            render(performance.now());
          });
    ro?.observe(box);
    document.addEventListener('visibilitychange', onVisibility);
    scheme?.addEventListener?.('change', onScheme);
    return () => {
      alive = false;
      stop();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      scheme?.removeEventListener?.('change', onScheme);
      controls.current = undefined;
    };
  }, [random, reduced, scoreRef, fill]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== ' ' && e.key !== 'ArrowUp' && e.code !== 'Space') return;
    // only while the game has focus: the key is the game's, so the page does not scroll
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) controls.current?.press();
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    boxRef.current?.focus({ preventScroll: true });
    controls.current?.press();
  };

  const caption =
    phase === 'idle'
      ? reduced
        ? touch
          ? 'Tap to play'
          : 'Press Space to play'
        : touch
          ? 'Tap to play while Orbit works'
          : 'Press Space or tap to play while Orbit works'
      : phase === 'paused'
        ? touch
          ? 'Paused. Tap to go on.'
          : 'Paused. Press Space or tap to go on.'
        : phase === 'crashed' && result
          ? `Score ${result.score} · Best ${result.best} · tap to go again`
          : '';

  return (
    <div
      ref={boxRef}
      role="application"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the game is a focus stop of its own; it takes keys only while focused
      tabIndex={0}
      aria-label={GAME_LABEL}
      data-testid="wait-game"
      data-phase={phase}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onBlur={() => controls.current?.pause()}
      className={`relative ${fill ? 'flex h-full items-center justify-center' : 'h-[90px]'} w-full cursor-pointer touch-manipulation select-none overflow-hidden text-ink outline-none motion-safe:transition-opacity motion-safe:duration-300 starting:opacity-0`}
    >
      <canvas ref={canvasRef} aria-hidden className="block [image-rendering:pixelated]" />
      {caption ? (
        <p
          className={`pointer-events-none absolute inset-x-2 text-center leading-tight text-ink-3 ${fill && frame.scale > 1 ? 'text-[15px]' : 'top-[26px] text-[12.5px]'}`}
          style={fill && frame.scale > 1 ? { top: frame.top + 26 * frame.scale } : undefined}
          aria-live="polite"
          data-testid="wait-game-caption"
        >
          {caption}
        </p>
      ) : null}
    </div>
  );
}
