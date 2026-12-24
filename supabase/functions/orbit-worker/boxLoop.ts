/**
 * Plan 51, the always-on worker's loop. It says it is alive every few seconds and is told its lanes (how many jobs of
 * each to run side by side); a lane with work due gets one more run each time it is looked at, up to its number, and
 * a run that finds nothing ends. Nothing here knows about Deno: box.ts gives it the database, a run and the clock.
 */
import { knownQueues, type QueueName } from '../_shared/queue.ts';
import type { TickSummary } from './worker.ts';

export interface BoxLane {
  lane: string;
  queues: QueueName[];
  /** jobs of this lane at once */
  slots: number;
  /** the lane's work is CPU: each slot is a thread of its own */
  thread: boolean;
}

export interface BoxBeat {
  /** false: this box lacks a setting the Edge worker holds, and runs nothing */
  ok: boolean;
  missing: string[];
  lanes: BoxLane[];
}

/** What orbit.worker_box_beat answered, with anything this build does not know dropped. */
export function parseBeat(raw: unknown): BoxBeat {
  let given = raw;
  if (typeof given === 'string') {
    try {
      given = JSON.parse(given);
    } catch {
      given = undefined;
    }
  }
  const r = (given && typeof given === 'object' ? given : {}) as Record<string, unknown>;
  const lanes: BoxLane[] = [];
  for (const l of Array.isArray(r.lanes) ? r.lanes : []) {
    const o = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>;
    const queues = knownQueues(o.queues);
    const slots = Number.isInteger(o.slots) ? Math.min(BOX_SLOTS_MAX, Math.max(0, o.slots as number)) : 0;
    if (typeof o.lane !== 'string' || !/^[a-z][a-z_]{0,23}$/.test(o.lane) || !queues.length || slots < 1)
      continue;
    lanes.push({ lane: o.lane, queues, slots, thread: o.thread === true });
  }
  const missing = Array.isArray(r.missing) ? r.missing.filter((m): m is string => typeof m === 'string') : [];
  const ok = r.ok === true && missing.length === 0;
  return { ok, missing, lanes: ok ? lanes : [] };
}

/** no lane runs more than this at once, whatever its row says */
export const BOX_SLOTS_MAX = 16;
/** how often the box says it is alive; the database counts it gone after 60 seconds */
export const BEAT_MS = 15_000;
/** how often an idle lane is looked at: a lane a student waits on (it sends), and the rest */
export const IDLE_FAST_MS = 1_000;
export const IDLE_MS = 2_000;
/** the wait after a run that threw (the database away, usually) */
export const ERROR_MS = 5_000;

export interface BoxThread {
  /** asks the thread to finish its job and end; resolves when it has */
  stop(): Promise<void>;
}

export interface BoxDeps {
  /** says the box is alive (`running`: jobs at work) and learns its lanes */
  beat: (running: number) => Promise<unknown>;
  /** true while a job is due now in these queues */
  waiting: (queues: readonly QueueName[]) => Promise<boolean>;
  /** one run on these queues; it starts no further job once `stop` is true */
  tick: (queues: readonly QueueName[], stop: () => boolean) => Promise<TickSummary>;
  /** starts a thread for one slot of a lane that wants threads. Without it such a lane runs here like any other. */
  thread?: (lane: BoxLane) => BoxThread;
  sleep: (ms: number) => Promise<void>;
  log: (line: Record<string, unknown>) => void;
  /** true once the process was told to stop */
  stopped: () => boolean;
  beatMs?: number;
  idleMs?: (lane: BoxLane) => number;
  errorMs?: number;
}

/** a short reason for a log line: the driver's or the system's code when there is one, never a message */
export const why = (e: unknown): string => {
  const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code)) return code;
  return e instanceof Error ? e.name : 'error';
};

const idleFor = (lane: BoxLane) => (lane.queues.includes('orbit_send') ? IDLE_FAST_MS : IDLE_MS);
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** One lane in this thread: looked at while it has a free slot, and given one more run when work is due. */
export class LaneRunner {
  active = 0;
  private off = false;
  private readonly looking: Promise<void>;
  private readonly runs = new Set<Promise<void>>();

  constructor(
    private readonly deps: BoxDeps,
    public lane: BoxLane,
  ) {
    this.looking = this.look();
  }

  private readonly stop = () => this.off || this.deps.stopped();

  private async look() {
    const wait = (this.deps.idleMs ?? idleFor)(this.lane);
    while (!this.stop()) {
      try {
        if (this.active < this.lane.slots && (await this.deps.waiting(this.lane.queues))) this.start();
      } catch (e) {
        this.deps.log({
          step: 'box_look',
          lane: this.lane.lane,
          error: why(e),
        });
        await this.deps.sleep(this.deps.errorMs ?? ERROR_MS);
      }
      await this.deps.sleep(wait);
    }
  }

  private start() {
    this.active++;
    const run = (async () => {
      try {
        // a run that did something goes again at once; one that found nothing ends, and look() starts the next
        while (!this.stop()) {
          const s = await this.deps.tick(this.lane.queues, this.stop);
          if (s.processed === 0) break;
        }
      } catch (e) {
        this.deps.log({
          step: 'box_run',
          lane: this.lane.lane,
          error: why(e),
        });
        await this.deps.sleep(this.deps.errorMs ?? ERROR_MS);
      } finally {
        this.active--;
      }
    })();
    this.runs.add(run);
    run.finally(() => this.runs.delete(run));
  }

  /** no further job is started; resolves when the ones at work have finished */
  async end(): Promise<void> {
    this.off = true;
    await this.looking;
    await Promise.all([...this.runs]);
  }
}

/** Runs until told to stop: beats, and keeps the lanes and threads as the last beat said. */
export async function runBox(deps: BoxDeps): Promise<void> {
  const lanes = new Map<string, LaneRunner>();
  const threads = new Map<string, { lane: BoxLane; all: BoxThread[] }>();
  const ending: Promise<void>[] = [];
  const running = () =>
    [...lanes.values()].reduce((n, l) => n + l.active, 0) +
    [...threads.values()].reduce((n, t) => n + t.all.length, 0);
  let lastMissing = '';

  const apply = (beat: BoxBeat) => {
    const missing = beat.missing.join(', ');
    if (missing !== lastMissing) {
      deps.log(
        missing
          ? { step: 'box_settings', status: 'missing', missing: beat.missing }
          : { step: 'box_settings', status: 'ok', lanes: beat.lanes.map((l) => `${l.lane}:${l.slots}`) },
      );
      lastMissing = missing;
    }
    const wanted = new Map(beat.lanes.map((l) => [l.lane, l]));
    // lanes that run here
    for (const [name, runner] of lanes) {
      const w = wanted.get(name);
      if (!w || (w.thread && deps.thread) || !same(w.queues, runner.lane.queues)) {
        lanes.delete(name);
        ending.push(runner.end());
      } else runner.lane = w;
    }
    for (const w of wanted.values())
      if (!(w.thread && deps.thread) && !lanes.has(w.lane)) lanes.set(w.lane, new LaneRunner(deps, w));
    // lanes on threads: one a slot
    for (const [name, t] of threads) {
      const w = wanted.get(name);
      const keep = w?.thread && same(w.queues, t.lane.queues) ? w.slots : 0;
      while (t.all.length > keep) ending.push(t.all.pop()!.stop());
      if (!keep) threads.delete(name);
    }
    if (deps.thread)
      for (const w of wanted.values()) {
        if (!w.thread) continue;
        const t = threads.get(w.lane) ?? { lane: w, all: [] };
        while (t.all.length < w.slots) t.all.push(deps.thread(w));
        threads.set(w.lane, t);
      }
  };

  while (!deps.stopped()) {
    try {
      apply(parseBeat(await deps.beat(running())));
    } catch (e) {
      // the database is away: what runs keeps running (its runs fail and wait), and the next beat tries again
      deps.log({ step: 'box_beat', error: why(e) });
    }
    await deps.sleep(deps.beatMs ?? BEAT_MS);
  }
  for (const runner of lanes.values()) ending.push(runner.end());
  for (const t of threads.values()) for (const one of t.all) ending.push(one.stop());
  await Promise.all(ending);
}

/** A lane's slot on a thread of its own: the same runner with one slot, until told to stop. */
export async function runThread(deps: BoxDeps, lane: BoxLane): Promise<void> {
  const runner = new LaneRunner(deps, { ...lane, slots: 1, thread: false });
  while (!deps.stopped()) await deps.sleep(deps.beatMs ?? BEAT_MS);
  await runner.end();
}
