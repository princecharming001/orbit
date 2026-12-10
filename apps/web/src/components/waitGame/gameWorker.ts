/**
 * The wait game in a worker of its own: it draws on the offscreen canvas the page hands it, on the worker's own
 * animation frames, so a busy page (the chat writing its answer) never holds a frame back. The page sends it the
 * presses, the size, the ink and whether the tab is hidden; it sends back the phase and the score when they change.
 */
import { createLoop, type Loop, type LoopState } from './loop';

export type ToWorker =
  | {
      type: 'init';
      canvas: OffscreenCanvas;
      width: number;
      scale: number;
      dpr: number;
      best: number;
      reduced: boolean;
      ink: string;
      hidden: boolean;
    }
  | { type: 'layout'; width: number; scale: number; dpr: number }
  | { type: 'press' }
  | { type: 'pause' }
  | { type: 'hidden'; hidden: boolean }
  | { type: 'ink'; ink: string }
  | { type: 'stop' };

export type FromWorker = LoopState;

interface WorkerScope {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage: (m: FromWorker) => void;
  requestAnimationFrame?: (cb: (now: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  close: () => void;
}

const scope = self as unknown as WorkerScope;
let loop: Loop | undefined;

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    const ctx = m.canvas.getContext('2d');
    // a worker without animation frames of its own (older browsers) ticks on a timer at the screen's usual pace
    const raf = scope.requestAnimationFrame?.bind(scope);
    const caf = scope.cancelAnimationFrame?.bind(scope);
    loop = createLoop(
      {
        ctx,
        canvas: m.canvas,
        now: () => performance.now(),
        frame: raf ?? ((cb) => setTimeout(() => cb(performance.now()), 1000 / 60) as unknown as number),
        cancel: caf ?? ((id) => clearTimeout(id)),
        report: (s) => scope.postMessage(s),
      },
      { width: m.width, best: m.best, reduced: m.reduced },
    );
    loop.setInk(m.ink);
    loop.layout(m.width, m.scale, m.dpr);
    if (m.hidden) loop.setHidden(true);
    loop.start();
    return;
  }
  if (!loop) return;
  if (m.type === 'layout') loop.layout(m.width, m.scale, m.dpr);
  else if (m.type === 'press') loop.press();
  else if (m.type === 'pause') loop.pause();
  else if (m.type === 'hidden') loop.setHidden(m.hidden);
  else if (m.type === 'ink') loop.setInk(m.ink);
  else if (m.type === 'stop') {
    loop.destroy();
    loop = undefined;
    scope.close();
  }
};
