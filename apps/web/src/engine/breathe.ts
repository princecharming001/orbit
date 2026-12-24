/**
 * Long work done in short stretches, so the page can draw and answer clicks in between. A big network is ranked, scored
 * and laid out in the page itself (a worker would need the whole database, or a copy of it, on the other side), and in
 * one go that is a freeze of seconds on an ordinary laptop. Never inside a database transaction: the browser ends one
 * that is left waiting.
 */

/** The longest stretch, in milliseconds: a frame's worth, so nothing the student does waits noticeably. */
const STRETCH_MS = 12;

/** Tests run the work straight through: there is no page to keep alive, and some stop the clock. */
const straight = import.meta.env.MODE === 'test';

const channel = typeof MessageChannel === 'undefined' ? undefined : new MessageChannel();
const waiting: (() => void)[] = [];
if (channel) channel.port1.onmessage = () => waiting.shift()?.();

/**
 * Lets the browser do everything that is waiting (a click, a frame, an answer from the database), then carries on. Not
 * `scheduler.yield`: that puts the rest of the work ahead of whatever else waits, and the map stood still behind it for
 * the rows it had asked for.
 */
export function nextTask(): Promise<void> {
  const s = (
    globalThis as {
      scheduler?: { postTask?: (fn: () => void, o: { priority: 'background' }) => Promise<void> };
    }
  ).scheduler;
  if (s?.postTask) return s.postTask(() => undefined, { priority: 'background' });
  return new Promise((resolve) => {
    if (!channel) {
      setTimeout(resolve, 0);
      return;
    }
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });
}

/** For a loop in an async function: `if (pace.due()) await pace.rest();` */
export function pacer(): { due: () => boolean; rest: () => Promise<void> } {
  let since = performance.now();
  return {
    due: () => !straight && performance.now() - since >= STRETCH_MS,
    rest: async () => {
      await nextTask();
      since = performance.now();
    },
  };
}

/** Runs work written as steps (a generator that yields wherever it may be put down) to its end, a stretch at a time. */
export async function sliced<T>(steps: Generator<unknown, T>): Promise<T> {
  const pace = pacer();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (pace.due()) await pace.rest();
  }
}

/** The same steps with no breaks, for a caller that needs the answer now. */
export function atOnce<T>(steps: Generator<unknown, T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}
