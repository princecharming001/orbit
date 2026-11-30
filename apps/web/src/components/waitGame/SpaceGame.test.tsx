/**
 * The space game on the page: it waits for the first press, takes Space only while it has focus (never from the chat's
 * composer or the page), starts on a tap, counts the score, pauses when it loses focus or the tab is hidden, honours
 * reduced motion, and leaves nothing running when it unmounts.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BEST_KEY, seeded } from './game';
import SpaceGame, { GAME_LABEL } from './SpaceGame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let frames: Map<number, FrameRequestCallback>;
let frameId = 0;
let clock = 0;
let cancel: ReturnType<typeof vi.fn>;
let hidden = false;

/** A 2D context that accepts every call and draws nothing (jsdom has no canvas). */
function fakeContext(): CanvasRenderingContext2D {
  return new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) => (k in t ? t[k] : () => {}),
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  localStorage.removeItem(BEST_KEY);
  frames = new Map();
  clock = performance.now();
  hidden = false;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => fakeContext() as unknown as ReturnType<HTMLCanvasElement['getContext']>,
  );
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++frameId, cb);
    return frameId;
  });
  cancel = vi.fn((id: number) => frames.delete(id));
  vi.stubGlobal('cancelAnimationFrame', cancel);
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** Runs `n` animation frames of about 16 ms each. */
function play(n: number) {
  act(() => {
    for (let i = 0; i < n; i++) {
      clock += 16.7;
      const due = [...frames.values()];
      frames.clear();
      for (const cb of due) cb(clock);
    }
  });
}

async function render(random = seeded(3)) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<SpaceGame random={random} />));
  return host.querySelector<HTMLElement>('[data-testid="wait-game"]')!;
}

const caption = () => host.querySelector('[data-testid="wait-game-caption"]')?.textContent ?? '';
const key = (target: EventTarget, k = ' ') => {
  const e = new KeyboardEvent('keydown', {
    key: k,
    code: k === ' ' ? 'Space' : k,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
};

describe('the space game', () => {
  it('mounts idle, labelled, with the quiet line, and does nothing by itself', async () => {
    const game = await render();
    expect(game.getAttribute('role')).toBe('application');
    expect(game.getAttribute('aria-label')).toBe(GAME_LABEL);
    expect(game.tabIndex).toBe(0);
    expect(game.dataset.phase).toBe('idle');
    expect(caption()).toBe('Press Space or tap to play while Orbit works');
    play(120);
    expect(game.dataset.phase).toBe('idle');
    expect(game.dataset.score).toBe('0');
  });

  it('ignores Space while it does not have focus: the page and the composer keep their keys', async () => {
    const game = await render();
    const composer = document.createElement('textarea');
    document.body.appendChild(composer);
    composer.focus();
    const typed = key(composer);
    expect(typed.defaultPrevented).toBe(false);
    key(document.body);
    key(window, 'ArrowUp');
    expect(game.dataset.phase).toBe('idle');

    game.focus();
    const pressed = key(game);
    expect(pressed.defaultPrevented).toBe(true);
    expect(game.dataset.phase).toBe('running');
  });

  it('starts with the Up arrow too', async () => {
    const game = await render();
    game.focus();
    key(game, 'ArrowUp');
    expect(game.dataset.phase).toBe('running');
  });

  it('starts on a tap or a click, and takes focus so Space works after', async () => {
    const game = await render();
    act(() => {
      game.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(document.activeElement).toBe(game);
    expect(game.dataset.phase).toBe('running');
    expect(caption()).toBe('');
  });

  it('counts the score up while running, then a crash shows the score and the best', async () => {
    const game = await render();
    game.focus();
    key(game);
    play(60);
    const early = Number(game.dataset.score);
    expect(early).toBeGreaterThan(5);
    play(60);
    expect(Number(game.dataset.score)).toBeGreaterThan(early);
    // no more hops: the first obstacle ends the run
    play(600);
    expect(game.dataset.phase).toBe('crashed');
    const score = Number(game.dataset.score);
    expect(caption()).toBe(`Score ${score} · Best ${score} · tap to go again`);
    expect(localStorage.getItem(BEST_KEY)).toBe(String(score));
    // the crash stops the frames
    expect(frames.size).toBe(0);
  });

  it('pauses when it loses focus, and goes on with the next press', async () => {
    const game = await render();
    game.focus();
    key(game);
    play(10);
    act(() => game.blur());
    expect(game.dataset.phase).toBe('paused');
    expect(caption()).toBe('Paused. Press Space or tap to go on.');
    const score = game.dataset.score;
    play(60);
    expect(game.dataset.score).toBe(score);
    game.focus();
    key(game);
    expect(game.dataset.phase).toBe('running');
  });

  it('pauses when the tab is hidden and stops asking for frames', async () => {
    const game = await render();
    game.focus();
    key(game);
    play(5);
    hidden = true;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(game.dataset.phase).toBe('paused');
    expect(frames.size).toBe(0);
  });

  it('stops at once and leaves nothing running when it unmounts', async () => {
    const removed = vi.spyOn(document, 'removeEventListener');
    const game = await render();
    game.focus();
    key(game);
    play(5);
    expect(frames.size).toBe(1);
    const pending = [...frames.keys()][0];
    act(() => root!.unmount());
    root = undefined;
    expect(cancel).toHaveBeenCalledWith(pending);
    expect(frames.size).toBe(0);
    expect(removed.mock.calls.some(([type]) => type === 'visibilitychange')).toBe(true);
    // a stray frame after unmount schedules nothing more
    play(5);
    expect(frames.size).toBe(0);
  });

  it('under reduced motion, draws one still frame and runs nothing until the student starts', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('reduce'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const game = await render();
    expect(caption()).toBe('Press Space to play');
    expect(frames.size).toBe(0);
    game.focus();
    key(game);
    expect(game.dataset.phase).toBe('running');
    expect(frames.size).toBe(1);
  });
});
