/**
 * The space game on the page: it waits for the first press, takes Space without a click first (from the
 * page, an empty box, or what sending left focused; never from a box with words in it), starts on a tap, counts the score, keeps running when focus moves, pauses only when the
 * student leaves the window or the tab, honours reduced motion, runs in a worker where the browser allows it, and
 * leaves nothing running when it unmounts.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BEST_KEY, seeded } from './game';
import SpaceGame, { GAME_LABEL, type LeftFocus } from './SpaceGame';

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

const startKey = () => host.querySelector('[data-testid="wait-game-key"]')?.textContent ?? '';
const end = () => host.querySelector('[data-testid="wait-game-end"]')?.textContent ?? '';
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
  it('mounts idle, labelled, with the key to press, and does nothing by itself', async () => {
    const game = await render();
    expect(game.getAttribute('role')).toBe('application');
    expect(game.getAttribute('aria-label')).toBe(GAME_LABEL);
    expect(game.tabIndex).toBe(0);
    expect(game.dataset.phase).toBe('idle');
    expect(startKey()).toBe('space');
    play(120);
    expect(game.dataset.phase).toBe('idle');
    expect(game.dataset.score).toBe('0');
  });

  it('starts on Space without a click, from the empty composer the message was sent from', async () => {
    const game = await render();
    const composer = document.createElement('textarea');
    document.body.appendChild(composer);
    composer.focus();
    expect(key(composer).defaultPrevented).toBe(true);
    expect(game.dataset.phase).toBe('running');
    // and hops from there too
    expect(key(composer).defaultPrevented).toBe(true);
    // after a crash, Space goes again
    play(900);
    expect(game.dataset.phase).toBe('crashed');
    key(composer);
    expect(game.dataset.phase).toBe('running');
  });

  it('starts on Space from the page; the Up arrow still scrolls it', async () => {
    const game = await render();
    expect(key(document.body, 'ArrowUp').defaultPrevented).toBe(false);
    expect(game.dataset.phase).toBe('idle');
    expect(key(document.body).defaultPrevented).toBe(true);
    expect(game.dataset.phase).toBe('running');
  });

  it('leaves Space to a message being typed, a button, and a panel', async () => {
    const game = await render();
    const composer = document.createElement('textarea');
    composer.value = 'hello';
    const button = document.createElement('button');
    const panel = document.createElement('div');
    panel.tabIndex = -1;
    document.body.append(composer, button, panel);
    for (const el of [composer, button, panel]) expect(key(el).defaultPrevented).toBe(false);
    expect(game.dataset.phase).toBe('idle');
  });

  it('takes Space from what starting the wait left focused, until the student uses it', async () => {
    const stop = document.createElement('button');
    const query = document.createElement('input');
    query.value = 'investors';
    document.body.append(stop, query);
    const leftRef = { current: { el: stop, value: undefined } as LeftFocus | undefined };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<SpaceGame random={seeded(3)} leftRef={leftRef} />));
    const game = host.querySelector<HTMLElement>('[data-testid="wait-game"]')!;
    // the button that is now Stop: neither the press nor its release reaches it
    expect(key(stop).defaultPrevented).toBe(true);
    const up = new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    stop.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(game.dataset.phase).toBe('running');
    // a search box keeps its words; once the student edits, Space is theirs
    leftRef.current = { el: query, value: 'investors' };
    expect(key(query).defaultPrevented).toBe(true);
    key(query, 'ArrowLeft');
    expect(key(query).defaultPrevented).toBe(false);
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
    expect(startKey()).toBe('');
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
    expect(end()).toBe(`Score ${score}New best`);
    expect(startKey()).toBe('');
    expect(localStorage.getItem(BEST_KEY)).toBe(String(score));
    // the crash stops the frames
    expect(frames.size).toBe(0);
    // Enter on the button goes again
    act(() => host.querySelector<HTMLElement>('[data-testid="wait-game-again"]')!.click());
    expect(game.dataset.phase).toBe('running');
    expect(end()).toBe('');
  });

  it('keeps running when the page moves focus away (a panel opening), and Space still hops', async () => {
    const game = await render();
    game.focus();
    key(game);
    play(10);
    // a panel takes focus mid-answer: the run goes on, nothing pauses
    const panel = document.createElement('div');
    panel.tabIndex = -1;
    document.body.appendChild(panel);
    act(() => panel.focus());
    expect(game.dataset.phase).toBe('running');
    const score = Number(game.dataset.score);
    play(30);
    expect(Number(game.dataset.score)).toBeGreaterThan(score);
    // Space on the panel (it takes no keys of its own) is the game's
    const hop = key(panel);
    expect(hop.defaultPrevented).toBe(true);
    // Space in a message being typed or on a button stays theirs, even mid-run
    const composer = document.createElement('textarea');
    composer.value = 'next question';
    const button = document.createElement('button');
    document.body.append(composer, button);
    composer.focus();
    expect(key(composer).defaultPrevented).toBe(false);
    expect(key(button).defaultPrevented).toBe(false);
    expect(game.dataset.phase).toBe('running');
  });

  it('pauses when the student leaves the window, and goes on with the next press', async () => {
    const game = await render();
    game.focus();
    key(game);
    play(10);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(game.dataset.phase).toBe('paused');
    expect(startKey()).toBe('space');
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
    expect(startKey()).toBe('space');
    expect(frames.size).toBe(0);
    game.focus();
    key(game);
    expect(game.dataset.phase).toBe('running');
    expect(frames.size).toBe(1);
  });

  it('runs in a worker on an offscreen canvas where the browser allows it, and stops it on unmount', async () => {
    const sent: { type: string; [k: string]: unknown }[] = [];
    let worker:
      | { onmessage?: (e: { data: unknown }) => void; terminate: ReturnType<typeof vi.fn> }
      | undefined;
    class FakeWorker {
      onmessage?: (e: { data: unknown }) => void;
      onerror?: () => void;
      terminate = vi.fn();
      constructor() {
        worker = this;
      }
      postMessage(m: { type: string }) {
        sent.push(m);
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('OffscreenCanvas', class {});
    const offscreen = {};
    Object.defineProperty(HTMLCanvasElement.prototype, 'transferControlToOffscreen', {
      configurable: true,
      value: () => offscreen,
    });
    try {
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => root!.render(<SpaceGame />));
      const game = host.querySelector<HTMLElement>('[data-testid="wait-game"]')!;
      expect(sent[0]).toMatchObject({ type: 'init', canvas: offscreen, reduced: false });
      // the page draws nothing itself and asks for no frames
      expect(frames.size).toBe(0);
      game.focus();
      key(game);
      expect(sent.at(-1)).toEqual({ type: 'press' });
      // the worker says how the run is going
      act(() => worker!.onmessage!({ data: { phase: 'running', score: 7, best: 0 } }));
      expect(game.dataset.phase).toBe('running');
      expect(game.dataset.score).toBe('7');
      act(() => worker!.onmessage!({ data: { phase: 'crashed', score: 12, best: 12 } }));
      expect(end()).toBe('Score 12New best');
      expect(localStorage.getItem(BEST_KEY)).toBe('12');
      act(() => root!.unmount());
      root = undefined;
      expect(sent.at(-1)).toEqual({ type: 'stop' });
      expect(worker!.terminate).toHaveBeenCalled();
    } finally {
      delete (HTMLCanvasElement.prototype as { transferControlToOffscreen?: unknown })
        .transferControlToOffscreen;
    }
  });
});
