/**
 * The import of the student's LinkedIn connections: which request comes next, how long to wait before it, and when
 * to stop. It starts only when the student presses Import, runs one at a time over every tab and window, and makes
 * one request at a time with a wait before each.
 *
 * It stops at the first thing out of the ordinary: any answer from LinkedIn but a plain 200, an answer it does not
 * know, two requests in a row that never arrived. It never tries again on its own after that; the student's next
 * press goes on from where it stopped, for two weeks. Reading some rows twice is harmless, since the server knows them
 * by LinkedIn's id, so a run that is picked up goes back one batch to cover what moved in the meantime.
 *
 * Where it stands is saved after every step. Chrome may put the background to sleep between two of them; the next
 * wake (an alarm, a message) reads the same place and carries on. Everything it touches is handed in, so the tests
 * run it against a clock and a LinkedIn of their own.
 */
import {
  EXTENSION_BATCH_MAX,
  type ExtensionConnection,
  type ExtensionConnectionsRequest,
  type ExtensionConnectionsResponse,
  type ExtensionReaderSettings,
  READER_DEFAULTS,
} from '@orbit/core/extension';
import type { ImportState } from '../shared/bridge';
import type { LinkedInSelf, PageResult, ReadError, SelfResult } from '../shared/messages';
import type { ApiFailure, ApiResult } from './api';

export type Why = Extract<ImportState, { phase: 'paused' }>['why'];

export interface Run {
  id: string;
  userId: string;
  mode: 'full' | 'update';
  phase: 'running' | 'paused' | 'done';
  why?: Why;
  /** the next place in LinkedIn's list */
  offset: number;
  /** connections read so far */
  read: number;
  /** listed without a profile, and so not read */
  skipped: number;
  total?: number;
  /** whose list this is: a run never goes on with another account's */
  self?: LinkedInSelf;
  selfChecked: boolean;
  /**
   * Everyone an update has handed over, or tried to. An update ends at the first batch Orbit already had, and Orbit
   * has these because of this very run, which says nothing about the people further down.
   */
  mine?: string[];
  /** requests in a row that never arrived */
  fails: number;
  /** times in a row LinkedIn's session was not the one just checked */
  rechecks: number;
  /** no request before this time */
  nextAt: number;
  savedAt: number;
  settings: ExtensionReaderSettings;
}

/** What the server says before a run: how to pace it, and whether it still holds what was imported before. */
export interface Terms {
  reader: ExtensionReaderSettings;
  /** false once the student took the import out; undefined from a server that does not say */
  imported?: boolean;
}

export interface ImporterDeps {
  now(): number;
  random(): number;
  newId(): string;
  /** resolves after `ms`, or early when the signal fires */
  wait(ms: number, signal: AbortSignal): Promise<void>;
  load(): Promise<Run | undefined>;
  save(run: Run | undefined): Promise<void>;
  readSelf(): Promise<SelfResult>;
  readPage(start: number, count: number): Promise<PageResult>;
  post(req: ExtensionConnectionsRequest): Promise<ApiResult<ExtensionConnectionsResponse>>;
  settings(): Promise<ApiResult<Terms>>;
  /** whether this computer is on a network at all */
  online(): boolean;
  /** whether this student's whole list was read here, and nothing left unfinished since */
  fullDone(userId: string): Promise<boolean>;
  setFullDone(userId: string, at: number): Promise<void>;
  dropFullDone(): Promise<void>;
  selfKnown(userId: string, self: LinkedInSelf): Promise<void>;
  /** told of every change, running or not */
  changed(run: Run | undefined): void;
  minGapMs: number;
}

/** a stopped run can be picked up for two weeks: "tomorrow" is what LinkedIn and Orbit ask for, and people take longer */
export const RESUME_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_GAP = 60_000;
/** tries to hand a batch to Orbit when it cannot be reached or stumbles, and the longest wait between two */
const POST_TRIES = 3;
const POST_WAIT = 20_000;
/** Orbit's limit a minute: how long to wait when it does not say, at most, and how often in a row */
const MINUTE_WAIT = 30_000;
const MINUTE_WAIT_MAX = 60_000;
const MINUTE_WAITS = 5;

const num = (v: unknown, or: number) => (typeof v === 'number' && Number.isFinite(v) ? v : or);
const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The server's settings inside the extension's own limits: it can slow an import down, never speed it up. */
export function clampSettings(s: unknown, minGapMs: number): ExtensionReaderSettings {
  const o = (typeof s === 'object' && s !== null ? s : {}) as Partial<ExtensionReaderSettings>;
  const gap: unknown[] = Array.isArray(o.gapMs) ? o.gapMs : READER_DEFAULTS.gapMs;
  const lo = within(num(gap[0], READER_DEFAULTS.gapMs[0]), minGapMs, MAX_GAP);
  const hi = within(num(gap[1], READER_DEFAULTS.gapMs[1]), lo, MAX_GAP);
  return {
    on: o.on !== false,
    gapMs: [lo, hi],
    batch: Math.floor(within(num(o.batch, READER_DEFAULTS.batch), 1, 40)),
    max: Math.floor(within(num(o.max, READER_DEFAULTS.max), 1, 10_000)),
  };
}

const WHY: Record<Exclude<ReadError, 'network' | 'check_self'>, Why> = {
  linkedin_signed_out: 'linkedin_signed_out',
  linkedin_said_no: 'linkedin_said_no',
  changed: 'changed',
  no_tab: 'no_linkedin_tab',
};

/** Why a run stops when Orbit did not take something. */
function orbitWhy(res: ApiFailure): Why {
  if (res.code === 'other_linkedin') return 'other_linkedin';
  if (res.code === 'import_off') return 'off';
  if (res.error === 'rate_limited' || res.error === 'day_limit') return 'orbit_limit';
  // anything else it refuses, it will refuse again
  if (res.error === 'signed_out' || refused(res)) return 'stopped';
  return res.error === 'offline' ? 'offline' : 'orbit_down';
}
const refused = (res: ApiFailure) => !!res.status && res.status >= 400 && res.status < 500;

export function importState(run: Run | undefined, userId: string | undefined): ImportState {
  if (!run || run.userId !== userId) return { phase: 'idle' };
  const total = run.total ? { total: run.total } : {};
  if (run.phase === 'running') return { phase: 'running', read: run.read, ...total };
  if (run.phase === 'paused') return { phase: 'paused', read: run.read, ...total, why: run.why ?? 'stopped' };
  return { phase: 'done', read: run.read, at: new Date(run.savedAt).toISOString() };
}

export class Importer {
  private run?: Run;
  private loaded?: Promise<void>;
  private starting?: Promise<void>;
  /** the one loop there is; a new one waits for the old one's last request to come back */
  private loop: Promise<void> = Promise.resolve();
  private halt = new AbortController();
  private driving = false;
  /** no request to LinkedIn before this time, whichever run it is for */
  private notBefore = 0;

  constructor(private d: ImporterDeps) {}

  get current(): Run | undefined {
    return this.run;
  }
  get running(): boolean {
    return this.run?.phase === 'running';
  }

  load(): Promise<void> {
    this.loaded ??= this.d.load().then((r) => {
      this.run = r;
    });
    return this.loaded;
  }

  /** After a sleep: a run that was on its way carries on. */
  async wake(): Promise<void> {
    await this.load();
    if (this.running && !this.driving) this.drive();
  }

  /**
   * Whether an import may start now, asked before LinkedIn is opened for it. When it may not, the run is left stopped
   * with the reason; otherwise what comes back goes into start().
   */
  async check(userId: string, wanted: () => boolean): Promise<ApiResult<Terms> | undefined> {
    const got = await this.d.settings();
    // stopped or signed out while it was asked
    if (!wanted()) return undefined;
    if (got.ok && clampSettings(got.value.reader, this.d.minGapMs).on) return got;
    if (got.ok || got.error !== 'signed_out') await this.start(userId, got);
    return undefined;
  }

  /** The student pressed Import, or Resume. A second press while one runs does nothing. */
  start(userId: string, asked?: ApiResult<Terms>): Promise<void> {
    this.starting ??= this.begin(userId, asked).finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async begin(userId: string, asked?: ApiResult<Terms>): Promise<void> {
    await this.load();
    if (this.running && this.run!.userId === userId) return;
    const now = this.d.now();
    const got = asked ?? (await this.d.settings());
    // the import was taken out of Orbit: there is no place to go on from, and no one Orbit is known to have
    const gone = got.ok && got.value.imported === false;
    const old = this.run?.userId === userId && !gone ? this.run : undefined;
    const settings = clampSettings(got.ok ? got.value.reader : old?.settings, this.d.minGapMs);

    let run: Run;
    if (old?.phase === 'paused' && now - old.savedAt < RESUME_MS) {
      run = { ...old, offset: Math.max(0, old.offset - settings.batch) };
    } else {
      // a run that was left unfinished may have a hole behind it, which only a whole read fills
      const update = !gone && old?.phase !== 'paused' && (await this.d.fullDone(userId));
      run = {
        id: this.d.newId(),
        userId,
        mode: update ? 'update' : 'full',
        phase: 'running',
        offset: 0,
        read: 0,
        skipped: 0,
        selfChecked: false,
        fails: 0,
        rechecks: 0,
        nextAt: 0,
        savedAt: now,
        settings,
      };
    }
    run = { ...run, phase: 'running', why: undefined, settings, selfChecked: false };
    run.fails = 0;
    run.rechecks = 0;
    run.nextAt = Math.max(this.notBefore, this.run?.nextAt ?? 0);
    this.run = run;
    if (!got.ok) return this.pause(orbitWhy(got));
    if (!settings.on) return this.pause('off');
    // from here to its end this run is a hole in what was read, however it stops
    await this.d.dropFullDone();
    await this.keep();
    this.drive();
  }

  async stop(why: Why = 'stopped'): Promise<void> {
    await this.starting;
    await this.load();
    if (this.running) await this.pause(why);
  }

  /** Signing out forgets the run altogether, and that there ever was one. */
  async forget(): Promise<void> {
    await this.stop();
    this.run = undefined;
    await this.d.save(undefined);
    await this.d.dropFullDone();
    this.d.changed(undefined);
  }

  /** Orbit no longer holds this student's import: a stopped or finished one here means nothing any more. */
  async removed(userId: string): Promise<void> {
    await this.load();
    if (this.starting || this.running) return;
    // one that never handed anything over is as true as it was
    if (this.run?.userId !== userId || !this.run.offset) return;
    await this.forget();
  }

  private async pause(why: Why): Promise<void> {
    if (!this.run) return;
    this.run = { ...this.run, phase: 'paused', why };
    // this LinkedIn is not the one the run belongs to: what was read of it is no place to go on from
    if (why === 'other_linkedin') {
      this.run = { ...this.run, offset: 0, read: 0, skipped: 0, self: undefined, total: undefined };
    }
    this.halt.abort();
    await this.keep();
  }

  private async keep(): Promise<void> {
    if (!this.run) return;
    this.run = { ...this.run, savedAt: this.d.now() };
    await this.d.save(this.run);
    this.d.changed(this.run);
  }

  private drive() {
    this.halt = new AbortController();
    const { signal } = this.halt;
    this.driving = true;
    this.loop = this.loop.then(async () => {
      try {
        while (!signal.aborted && this.running) {
          const ms = this.run!.nextAt - this.d.now();
          if (ms > 0) await this.d.wait(ms, signal);
          if (signal.aborted) break;
          await this.step(signal);
        }
      } catch {
        if (!signal.aborted) await this.pause('stopped').catch(() => undefined);
      } finally {
        if (this.halt.signal === signal) this.driving = false;
      }
    });
  }

  private gap(): number {
    const [lo, hi] = this.run!.settings.gapMs;
    return Math.round(lo + this.d.random() * (hi - lo));
  }

  /** The next request waits its turn, counted from now. Called around every request, even one nobody waits for. */
  private rest() {
    this.notBefore = this.d.now() + (this.run ? this.gap() : this.d.minGapMs);
    if (this.run) this.run = { ...this.run, nextAt: this.notBefore };
  }

  /** One request to LinkedIn, and what follows from it. */
  private async step(signal: AbortSignal): Promise<void> {
    // counted from before the request, and saved first, so not even a sleep in the middle brings two close together
    this.rest();
    await this.d.save(this.run);
    if (signal.aborted || !this.run) return;

    if (!this.run.selfChecked) {
      const got = await this.d.readSelf();
      this.rest();
      if (signal.aborted) return;
      if (!got.ok) return this.failed(got.error);
      const known = this.run.self;
      if (known && known.memberId !== got.self.memberId) return this.pause('other_linkedin');
      this.run = { ...this.run, self: got.self, selfChecked: true, fails: 0 };
      await this.d.selfKnown(this.run.userId, got.self);
      return this.keep();
    }

    const { offset, settings } = this.run;
    const count = Math.min(settings.batch, settings.max - offset);
    if (count <= 0) return this.finish(signal);
    const got = await this.d.readPage(offset, count);
    this.rest();
    if (signal.aborted) return;
    if (!got.ok) return this.failed(got.error);

    const { listed, connections, total } = got.page;
    this.run = { ...this.run, fails: 0, rechecks: 0, ...(total ? { total } : {}) };
    // LinkedIn can list fewer than it was asked for in the middle of the list: only an empty answer is the end of it
    if (listed === 0) return this.finish(signal);

    const next = offset + count;
    const last = next >= settings.max || (!!total && next >= total);
    // counts only when Orbit had every one of them before this run handed over anyone
    let nothingNew = this.run.mode === 'update' && connections.length > 0;
    if (this.run.mode === 'update') {
      const mine = new Set(this.run.mine);
      if (connections.some((c) => mine.has(c.memberId))) nothingNew = false;
      for (const c of connections) mine.add(c.memberId);
      this.run = { ...this.run, mine: [...mine] };
      // saved before they go: the background may be stopped between Orbit having them and the answer
      await this.d.save(this.run);
      if (signal.aborted) return;
    }
    for (let i = 0; i < connections.length; i += EXTENSION_BATCH_MAX) {
      const part = connections.slice(i, i + EXTENSION_BATCH_MAX);
      const res = await this.post(part, last && i + EXTENSION_BATCH_MAX >= connections.length, signal);
      if (signal.aborted || !res) return;
      if (res.again || res.value.known < part.length) nothingNew = false;
    }

    const skipped = this.run.skipped + (listed - connections.length);
    this.run = {
      ...this.run,
      offset: next,
      skipped,
      read: Math.max(this.run.read, offset + listed - skipped),
    };
    if (last && connections.length) return this.finished();
    if (last || nothingNew) return this.finish(signal);
    return this.keep();
  }

  private async failed(error: ReadError): Promise<void> {
    const run = this.run!;
    if (error === 'network') {
      // on a network and still no answer, twice: LinkedIn is not talking to this student for now
      if (run.fails + 1 >= 2) return this.pause(this.d.online() ? 'linkedin_said_no' : 'offline');
      this.run = { ...run, fails: run.fails + 1 };
      return this.keep();
    }
    if (error === 'check_self') {
      if (run.rechecks + 1 > 3) return this.pause('changed');
      this.run = { ...run, selfChecked: false, rechecks: run.rechecks + 1 };
      return this.keep();
    }
    return this.pause(WHY[error]);
  }

  /**
   * Hands connections to Orbit. A hiccup there is waited out without asking LinkedIn for the same list again. Every
   * post says whose LinkedIn it is: any of them can be the first the server sees of a run, or the first it still
   * remembers (the import taken out, or another Chrome's run, in between), and it refuses one of those without it.
   * `again`: it was sent more than once, so Orbit may know these people only from the first time.
   */
  private async post(
    connections: ExtensionConnection[],
    done: boolean,
    signal: AbortSignal,
  ): Promise<{ value: ExtensionConnectionsResponse; again: boolean } | undefined> {
    const run = this.run!;
    const req: ExtensionConnectionsRequest = {
      runId: run.id,
      mode: run.mode,
      ...(run.self ? { self: run.self } : {}),
      connections,
      ...(done ? { done } : {}),
    };
    let tries = 0;
    let waits = 0;
    for (;;) {
      const res = await this.d.post(req);
      if (signal.aborted) return undefined;
      if (res.ok) return { value: res.value, again: tries + waits > 0 };
      let ms: number;
      if (res.error === 'rate_limited' || res.error === 'day_limit') {
        // over in a minute, or not before tomorrow: a limit that does not say which is taken for the longer one
        const minute = res.limit === 'minute' || (!res.limit && !!res.retryAfter);
        if (res.error === 'day_limit' || !minute || ++waits > MINUTE_WAITS)
          return void (await this.pause('orbit_limit'));
        ms = Math.min(MINUTE_WAIT_MAX, res.retryAfter ?? MINUTE_WAIT);
      } else {
        if (res.error === 'signed_out' || refused(res) || ++tries >= POST_TRIES)
          return void (await this.pause(orbitWhy(res)));
        ms = Math.min(POST_WAIT, res.retryAfter ?? this.d.minGapMs * tries);
      }
      await this.d.wait(ms, signal);
      if (signal.aborted) return undefined;
    }
  }

  /** Tells Orbit the run is over, then says so. */
  private async finish(signal: AbortSignal): Promise<void> {
    const res = await this.post([], true, signal);
    if (res && !signal.aborted) await this.finished();
  }

  private async finished(): Promise<void> {
    const run = this.run!;
    this.run = { ...run, phase: 'done', why: undefined, mine: undefined };
    await this.keep();
    // unless the student signed out meanwhile
    if (this.run?.id === run.id) await this.d.setFullDone(run.userId, this.d.now());
  }
}
