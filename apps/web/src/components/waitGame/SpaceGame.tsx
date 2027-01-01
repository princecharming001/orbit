/**
 * The space game itself: one canvas, a ship that hops over asteroids, satellites and comets, and at the start one
 * key to press. Loaded on its own (see WaitGame.tsx), so it never weighs on the first page load.
 *
 * The frame loop follows 404game's Engine (src/core/Engine.ts of https://github.com/x1n-Q/404game, v0.1.0, commit
 * a23d0e6c36e1b4301c8d7e16828eb9b9adcc2422, MIT, see ./LICENSE): requestAnimationFrame and a canvas sized for the
 * screen's pixel ratio. Orbit's changes: the loop (loop.ts) runs in a worker of its own on an offscreen canvas where
 * the browser allows it, so the chat writing its answer never makes the game lag or freeze (on the page otherwise); it
 * waits for the first press; it takes keys while it has focus (Space and the Up arrow; a click or a tap focuses it);
 * without it, Space still plays from the page, from an empty box, and from whatever was left focused by starting the
 * wait (see LeftFocus), never from a box with words being typed or a button the student moved to; it keeps running when focus moves and pauses only when the student leaves the tab or
 * the window; it draws one still frame under reduced motion until the student starts; it moves in small equal steps
 * every frame (see MAX_STEP); and it cleans up everything it started when it unmounts.
 */
import { RotateCcw } from 'lucide-react';
import {
  type KeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  memo,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { END_SCORE } from './draw';
import { HEIGHT, loadBest, type Phase, saveBest } from './game';
import type { FromWorker, ToWorker } from './gameWorker';
import { createLoop, type LoopState } from './loop';

export { MAX_CATCH_UP, MAX_STEP } from './loop';

const matches = (q: string) => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches;

export const GAME_LABEL = 'Space game while Orbit works. Press Space to play.';

export interface SpaceGameProps {
  /** The last run's score once the student has played (undefined until then), for the line shown when Orbit is done. */
  scoreRef?: MutableRefObject<number | undefined>;
  /** The obstacles' random source (the tests pass a seeded one). It keeps the game on the page, out of the worker. */
  random?: () => number;
  /**
   * Fill the box it is given (the chat's wait): the same pixel world drawn bigger, in whole steps so the squares stay
   * crisp, and as wide as the box. Without it, the game is one strip at its own size.
   */
  fill?: boolean;
  /** What had focus when the wait began: Space there is the game's until the student uses it again. */
  leftRef?: MutableRefObject<LeftFocus | undefined>;
}

/**
 * The element left focused by starting the wait (the box the message was sent from, the button that was pressed and has
 * since become Stop), and the words in it then.
 */
export interface LeftFocus {
  el: Element;
  value: string | undefined;
}

const isField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type));
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel']);
export const fieldValue = (el: Element) => (isField(el) ? el.value : undefined);

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

const isGameKey = (e: { key: string; code: string }) =>
  e.key === ' ' || e.key === 'ArrowUp' || e.code === 'Space';

/** What takes keys of its own: Space there is the student's (typing, pressing a button), never the game's. */
const TAKES_KEYS =
  'input,textarea,select,button,a[href],summary,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="button"],[role="link"],[role="menuitem"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="slider"],[role="application"]';
export const takesNoKeys = (t: EventTarget | null) => !(t instanceof Element) || !t.closest(TAKES_KEYS);

/** Whether the browser can run the game in a worker on an offscreen canvas. */
const canUseWorker = () =>
  typeof Worker !== 'undefined' &&
  typeof OffscreenCanvas !== 'undefined' &&
  typeof HTMLCanvasElement !== 'undefined' &&
  'transferControlToOffscreen' in HTMLCanvasElement.prototype;

interface Driver {
  press: () => void;
  pause: () => void;
  setHidden: (hidden: boolean) => void;
  setInk: (ink: string) => void;
  layout: (width: number, scale: number, dpr: number) => void;
  destroy: () => void;
}

export default memo(SpaceGame);

function SpaceGame({ scoreRef, random, fill = false, leftRef }: SpaceGameProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const controls = useRef<{ press: () => void } | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>('idle');
  const [result, setResult] = useState<{ score: number; best: number; record: boolean }>();
  const [reduced] = useState(() => matches('(prefers-reduced-motion: reduce)'));
  const [touch] = useState(() => matches('(pointer: coarse)'));
  // filled: how many screen pixels a game pixel is, and where the drawing starts, for what is laid over it
  const [frame, setFrame] = useState({ scale: 1, top: 0 });

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let alive = true;
    let shown: Phase = 'idle';
    let scoreSeen = '';
    // the best before this run: on the page the run has saved its own by the time it reports
    let bestBefore = loadBest();
    // the ink is read from the page only when it can change (a resize, a theme switch, the tab coming back), never once
    // a frame: reading a computed style each frame makes the browser redo the whole page's styles while the chat writes
    const readInk = () => getComputedStyle(box).color || '#0a0a0a';
    const report = (s: LoopState) => {
      if (!alive) return;
      if (s.phase !== 'idle' && scoreRef) scoreRef.current = s.score;
      // the score is written to the page only when it changes (a write each frame dirties the page's styles too)
      const sc = String(s.score);
      if (sc !== scoreSeen) {
        scoreSeen = sc;
        box.dataset.score = sc;
      }
      if (s.phase === shown) return;
      shown = s.phase;
      setPhase(s.phase);
      if (s.phase === 'crashed') {
        setResult({ score: s.score, best: s.best, record: s.best > bestBefore });
        bestBefore = s.best;
        saveBest(s.best);
      }
    };
    const measure = () => {
      const w = Math.round(box.clientWidth || 320);
      const h = Math.round(box.clientHeight || HEIGHT);
      // filled: as tall as the box allows, in whole steps, and never so big the world is too narrow to play
      const scale = fill ? Math.max(1, Math.min(Math.floor(h / HEIGHT), Math.floor(w / 200))) : 1;
      const width = Math.max(160, Math.floor(w / scale));
      // a whole number of device pixels per CSS pixel keeps every square the same size
      const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
      const top = fill ? Math.max(0, Math.floor((h - HEIGHT * scale) / 2)) : 0;
      return { width, scale, dpr, top };
    };

    // a canvas of this mount's own: one handed to a worker can never be drawn on from the page again
    let canvas = document.createElement('canvas');
    const fitCanvas = (m: ReturnType<typeof measure>) => {
      canvas.style.width = `${m.width * m.scale}px`;
      canvas.style.height = `${HEIGHT * m.scale}px`;
      setFrame((f) => (f.scale === m.scale && f.top === m.top ? f : { scale: m.scale, top: m.top }));
    };
    const newCanvas = () => {
      canvas.remove();
      canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      canvas.className = 'block [image-rendering:pixelated]';
      box.prepend(canvas);
    };

    let driver: Driver;
    const onPage = (): Driver => {
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
      const m = measure();
      const loop = createLoop(
        {
          ctx,
          canvas,
          now: () => performance.now(),
          frame: (cb) => requestAnimationFrame(cb),
          cancel: (id) => cancelAnimationFrame(id),
          report,
        },
        { width: m.width, best: loadBest(), reduced, random },
      );
      loop.setInk(readInk());
      loop.layout(m.width, m.scale, m.dpr);
      fitCanvas(m);
      if (document.hidden) loop.setHidden(true);
      loop.start();
      return loop;
    };

    const inWorker = (): Driver => {
      const worker = new Worker(new URL('./gameWorker.ts', import.meta.url), { type: 'module' });
      const send = (msg: ToWorker, transfer: Transferable[] = []) => worker.postMessage(msg, transfer);
      const offscreen = canvas.transferControlToOffscreen();
      const m = measure();
      worker.onmessage = (e: MessageEvent<FromWorker>) => report(e.data);
      // the worker could not start (blocked or broken): the game carries on on the page, from the start
      worker.onerror = () => {
        worker.terminate();
        if (!alive) return;
        newCanvas();
        driver = onPage();
      };
      send(
        {
          type: 'init',
          canvas: offscreen,
          width: m.width,
          scale: m.scale,
          dpr: m.dpr,
          best: loadBest(),
          reduced,
          ink: readInk(),
          hidden: document.hidden,
        },
        [offscreen],
      );
      fitCanvas(m);
      return {
        press: () => send({ type: 'press' }),
        pause: () => send({ type: 'pause' }),
        setHidden: (hidden) => send({ type: 'hidden', hidden }),
        setInk: (ink) => send({ type: 'ink', ink }),
        layout: (width, scale, dpr) => send({ type: 'layout', width, scale, dpr }),
        destroy: () => {
          send({ type: 'stop' });
          worker.terminate();
        },
      };
    };

    newCanvas();
    if (!random && canUseWorker()) {
      try {
        driver = inWorker();
      } catch {
        newCanvas();
        driver = onPage();
      }
    } else driver = onPage();

    controls.current = { press: () => driver.press() };
    const onVisibility = () => {
      if (!document.hidden) driver.setInk(readInk());
      driver.setHidden(document.hidden);
    };
    // the student went to another window or app: the run waits for them
    const onWindowBlur = () => driver.pause();
    // whether a key pressed outside the game is the game's (the student should never have to click it first)
    const isOurs = (t: EventTarget | null) => {
      if (!(t instanceof Element)) return shown === 'running';
      // a box with nothing in it has no use for a space; with words in it, it is being typed in
      const value = fieldValue(t);
      if (value === '') return !t.closest('[role="dialog"]');
      const left = leftRef?.current;
      if (left?.el === t && left.value === value) return true;
      if (!takesNoKeys(t)) return false;
      // before a run, only the page around the game: a focused panel or dialog keeps Space for scrolling
      return shown === 'running' || t.contains(box);
    };
    const inView = () => {
      const r = box.getBoundingClientRect();
      return r.bottom >= 0 && r.top <= window.innerHeight;
    };
    let held = false;
    const onWindowKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || !isGameKey(e)) return;
      if (box.contains(e.target as Node) || !isOurs(e.target)) return;
      // the Up arrow scrolls the page until a run is going
      if (shown !== 'running' && (e.key === 'ArrowUp' || !inView())) return;
      e.preventDefault();
      held = true;
      if (!e.repeat) driver.press();
    };
    // some browsers press a focused button when Space comes up, whatever happened when it went down
    const onWindowKeyUp = (e: globalThis.KeyboardEvent) => {
      if (!held || !isGameKey(e)) return;
      held = false;
      e.preventDefault();
    };
    // the student uses what was left focused again, or moves on from it: its keys are its own from then on
    const onUse = (e: Event) => {
      const left = leftRef?.current;
      if (!left || !(e.target instanceof Node) || !left.el.contains(e.target)) return;
      if (e instanceof globalThis.KeyboardEvent && (isGameKey(e) || MODIFIERS.has(e.key))) return;
      // the whole window losing focus is not the student moving on
      if (e.type === 'focusout' && !document.hasFocus()) return;
      leftRef.current = undefined;
    };
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onScheme = () => driver.setInk(readInk());

    const ro =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => {
            const m = measure();
            driver.setInk(readInk());
            driver.layout(m.width, m.scale, m.dpr);
            fitCanvas(m);
          });
    ro?.observe(box);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('keydown', onWindowKey);
    window.addEventListener('keyup', onWindowKeyUp);
    document.addEventListener('pointerdown', onUse, true);
    document.addEventListener('keydown', onUse, true);
    document.addEventListener('focusout', onUse, true);
    scheme?.addEventListener?.('change', onScheme);
    return () => {
      alive = false;
      driver.destroy();
      canvas.remove();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('keydown', onWindowKey);
      window.removeEventListener('keyup', onWindowKeyUp);
      document.removeEventListener('pointerdown', onUse, true);
      document.removeEventListener('keydown', onUse, true);
      document.removeEventListener('focusout', onUse, true);
      scheme?.removeEventListener?.('change', onScheme);
      controls.current = undefined;
    };
  }, [random, reduced, scoreRef, fill, leftRef]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!isGameKey(e)) return;
    // the key is the game's, so the page does not scroll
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

  const replay = (e: MouseEvent) => {
    // a mouse or a finger already pressed through the box; this is Enter on the button
    if (e.detail !== 0) return;
    boxRef.current?.focus({ preventScroll: true });
    controls.current?.press();
  };
  const under =
    frame.top +
    (END_SCORE.y + END_SCORE.px * 5) * frame.scale +
    (frame.scale > 1 ? 22 : Math.min(16, 3 + frame.top));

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
      className={`relative ${fill ? 'flex h-full items-center justify-center' : 'h-[90px]'} w-full cursor-pointer touch-manipulation select-none overflow-hidden text-ink outline-none motion-safe:transition-opacity motion-safe:duration-300 starting:opacity-0`}
    >
      {/* the canvas is added by the effect: a fresh one each mount, since one handed to the game's worker stays its */}
      {phase === 'idle' || phase === 'paused' ? (
        <kbd
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-[7px] border border-b-[3px] border-ink bg-page px-7 py-1 font-sans text-[15px] font-medium leading-snug"
          style={{ top: frame.top + 20 * frame.scale }}
          data-testid="wait-game-key"
        >
          {touch ? 'tap' : 'space'}
        </kbd>
      ) : null}
      {phase === 'crashed' && result ? (
        <div
          className="absolute inset-x-0 flex items-center justify-center gap-3.5 text-[16px] text-ink-2 fade-in"
          style={{ top: under }}
          data-testid="wait-game-end"
        >
          <span className="sr-only" role="status">
            Score {result.score}
          </span>
          <span data-testid="wait-game-best">{result.record ? 'New best' : `Best ${result.best}`}</span>
          <button
            type="button"
            className="grid size-10 place-items-center rounded-full border border-[#cfccc6] bg-page text-ink hover:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            aria-label="Play again"
            onClick={replay}
            data-testid="wait-game-again"
          >
            <RotateCcw size={17} aria-hidden />
          </button>
        </div>
      ) : null}
    </div>
  );
}
