/**
 * What Orbit does once the page the student opened is up: watchers, repairs, downloads for later. All of it goes
 * through this one queue, so nothing starts beside the first page and nothing starts beside something else: one job
 * at a time, each in an idle moment, and none while a page is still drawing its outline (`holdOpen`) or an answer is
 * being worked out (`setAfterOpenBusy`). A job that waits for something (a download, a read) is waited for, but never
 * longer than JOB_MAX_MS, so one slow call cannot keep the rest back.
 */
type Job = { run: () => unknown; dropped?: boolean };

/** how long the queue waits for one job before it goes on to the next */
const JOB_MAX_MS = 8_000;
/** a page that never finishes loading does not hold the queue for ever */
const HOLD_MAX_MS = 6_000;
const RECHECK_MS = 150;

const queue: Job[] = [];
let running = false;
let holds = 0;
let heldSince = 0;
let busy: () => boolean = () => false;

/** One idle moment of the browser, or `wait` milliseconds where it does not say when it is idle. */
export function idle(fn: () => void, timeout = 2000, wait = 1): void {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout });
  else setTimeout(fn, wait);
}

/** Runs `run` in turn, after the first page. Returns a way to drop it if it has not started. */
export function afterOpen(run: () => unknown): () => void {
  const job: Job = { run };
  queue.push(job);
  if (!running) {
    running = true;
    idle(next);
  }
  return () => {
    job.dropped = true;
  };
}

/** A page is still loading: nothing starts until the returned function is called. */
export function holdOpen(): () => void {
  if (!holds++) heldSince = Date.now();
  let held = true;
  return () => {
    if (held) holds--;
    held = false;
  };
}

/** What else keeps the queue waiting: an answer being worked out in the chat. */
export function setAfterOpenBusy(fn: () => boolean): void {
  busy = fn;
}

/** Whether an answer is being worked out right now. */
export function afterOpenBusy(): boolean {
  return busy();
}

function next(): void {
  while (queue[0]?.dropped) queue.shift();
  if (!queue.length) {
    running = false;
    return;
  }
  if (busy() || (holds > 0 && Date.now() - heldSince < HOLD_MAX_MS))
    return void setTimeout(() => idle(next), RECHECK_MS);
  const job = queue.shift()!;
  let done = false;
  const on = () => {
    if (done) return;
    done = true;
    clearTimeout(limit);
    idle(next);
  };
  const limit = setTimeout(on, JOB_MAX_MS);
  try {
    Promise.resolve(job.run()).then(on, on);
  } catch (e) {
    console.error(e);
    on();
  }
}
