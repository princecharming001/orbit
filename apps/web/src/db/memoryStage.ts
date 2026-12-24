/**
 * The browser's database, held in memory while a lot of small work is done on it, then written to disk once.
 *
 * The demo is built by replaying a season of mail through the real engine (engine/demo.ts): thousands of small reads
 * and writes, each a trip to the browser's database and back, and nearly all of the wait. Here the same code runs over
 * tables in memory. It sits below everything Dexie does (hooks, live queries, compound keys), so nothing above it can
 * tell, and what is written at the end is what the engine made. The disk holds none of it until the end, when all of
 * it goes down in one transaction: a tab closed half way leaves an empty Orbit and never half a demo.
 *
 * It behaves as IndexedDB does where the engine can notice: rows are copied on the way in and out, results come in key
 * order, writers to the same table take turns, and a transaction that fails is put back.
 */
import Dexie, {
  cmp,
  type DBCore,
  type DBCoreCursor,
  type DBCoreIndex,
  type DBCoreKeyRange,
  type DBCoreMutateRequest,
  type DBCoreMutateResponse,
  type DBCoreTable,
  type DBCoreTransaction,
  type Middleware,
  RangeSet,
} from 'dexie';
import { writesUntold } from './rowStore';

type Key = unknown;
type Row = Record<string, unknown>;
const NAME = 'memoryStage';
const ABOVE = 'memoryStageAbove';
// Dexie's kinds of range (DBCoreRangeType)
const EQUAL = 1;
const ANY = 3;
const NEVER = 4;

// ---------- keys and rows ----------

const validKey = (k: unknown): boolean =>
  typeof k === 'string' ||
  (typeof k === 'number' && !Number.isNaN(k)) ||
  (Array.isArray(k) && k.every(validKey)) ||
  (k instanceof Date && !Number.isNaN(k.getTime()));

/** A key as text, one text per key, so equal keys meet in a Map. */
const text = (k: Key): string =>
  typeof k === 'string'
    ? `s${k}`
    : Array.isArray(k)
      ? `a${JSON.stringify(k.map(text))}`
      : k instanceof Date
        ? `d${k.getTime()}`
        : `n${Object.is(k, -0) ? 0 : String(k)}`;

const order = (a: Key, b: Key): number =>
  typeof a === 'string' && typeof b === 'string' ? (a < b ? -1 : a > b ? 1 : 0) : cmp(a, b);

/** A copy, as IndexedDB makes one: rows are plain data, and anything else goes to the browser's own copier. */
function copy<T>(v: T): T {
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'function' || typeof v === 'symbol') return structuredClone(v); // throws, as the browser does
    return v;
  }
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = copy(v[i]);
    return out as T;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return structuredClone(v);
  const out: Row = {};
  for (const k of Object.keys(v)) out[k] = copy((v as Row)[k]);
  return out as T;
}

function within(k: Key, r: DBCoreKeyRange): boolean {
  if ((r.type as number) === NEVER) return false;
  if ((r.type as number) === ANY) return true;
  if (r.lower !== undefined) {
    const c = order(k, r.lower);
    if (c < 0 || (c === 0 && r.lowerOpen)) return false;
  }
  if (r.upper !== undefined) {
    const c = order(k, r.upper);
    if (c > 0 || (c === 0 && r.upperOpen)) return false;
  }
  return true;
}

/** The keys a row has in an index: none when the field is missing, one for each value of a list index. */
function keysIn(index: DBCoreIndex, row: Row): Key[] {
  const k = index.extractKey!(row);
  if (index.multiEntry && Array.isArray(k)) {
    const seen = new Set<string>();
    return k.filter((x) => validKey(x) && !seen.has(text(x)) && !!seen.add(text(x)));
  }
  return validKey(k) ? [k] : [];
}

interface Entry {
  key: Key;
  pk: Key;
  row: Row;
}

class Table {
  /** what the disk does not have yet */
  readonly changed = new Map<string, Key>();
  readonly rows = new Map<string, { pk: Key; row: Row }>();
  /** index name → key → the rows that have it, for the "equals" reads that are most of the work */
  private readonly equal = new Map<string, Map<string, Map<string, { pk: Key; row: Row }>>>();

  constructor(private readonly schema: DBCoreTable['schema']) {}

  private file(id: string, at: { pk: Key; row: Row }, add: boolean): void {
    for (const [name, map] of this.equal) {
      const index = this.schema.indexes.find((i) => i.name === name)!;
      for (const k of keysIn(index, at.row)) {
        const t = text(k);
        if (add) {
          const same = map.get(t);
          if (same) same.set(id, at);
          else map.set(t, new Map([[id, at]]));
        } else map.get(t)?.delete(id);
      }
    }
  }

  set(id: string, next: { pk: Key; row: Row } | undefined): void {
    const was = this.rows.get(id);
    this.changed.set(id, (next ?? was)?.pk ?? this.changed.get(id));
    if (was) this.file(id, was, false);
    if (next) {
      this.rows.set(id, next);
      this.file(id, next, true);
    } else this.rows.delete(id);
  }

  /** The entries of an index (or of the table) inside a range, in the order the browser gives them. */
  find(index: DBCoreIndex, range: DBCoreKeyRange, reverse = false): Entry[] {
    const out: Entry[] = [];
    const exact = (range.type as number) === EQUAL && !range.lowerOpen && !range.upperOpen;
    if (index.isPrimaryKey) {
      if (exact) {
        const at = this.rows.get(text(range.lower));
        if (at) out.push({ key: at.pk, ...at });
      } else for (const at of this.rows.values()) if (within(at.pk, range)) out.push({ key: at.pk, ...at });
    } else if (exact) {
      let map = this.equal.get(index.name!);
      if (!map) {
        map = new Map();
        for (const [id, at] of this.rows)
          for (const k of keysIn(index, at.row)) {
            const t = text(k);
            const same = map.get(t);
            if (same) same.set(id, at);
            else map.set(t, new Map([[id, at]]));
          }
        this.equal.set(index.name!, map);
      }
      for (const at of map.get(text(range.lower))?.values() ?? []) out.push({ key: range.lower, ...at });
    } else {
      for (const at of this.rows.values())
        for (const key of keysIn(index, at.row)) if (within(key, range)) out.push({ key, ...at });
    }
    out.sort((a, b) => order(a.key, b.key) || order(a.pk, b.pk));
    return reverse ? out.reverse() : out;
  }
}

// ---------- transactions ----------

interface StageTransaction extends DBCoreTransaction, EventTarget {
  oncomplete?: ((ev: unknown) => void) | null;
  onabort?: ((ev: unknown) => void) | null;
  /** what it changed, noted by Dexie for the live queries */
  mutatedParts?: unknown;
}

class Turn {
  started = false;
  /** opened by the app, not by Dexie for one request */
  own = false;
  finished = false;
  /** something was asked since the last look, so it is still at work */
  busy = true;
  waiting: (() => void)[] = [];
  /** how to put back what it wrote */
  undo: (() => void)[] = [];
  constructor(
    readonly names: readonly string[],
    readonly write: boolean,
    readonly idb: StageTransaction,
    readonly alone: boolean,
  ) {}
}

class Stage {
  on = true;
  /** the work is still going on: nobody is told about each write */
  quietly = true;
  readonly tables = new Map<string, Table>();
  private readonly turns = new WeakMap<object, Turn>();
  private readonly writers: Turn[] = [];
  private readonly readers: Turn[] = [];
  private looking = false;
  private closing = false;
  private backstop?: ReturnType<typeof setTimeout>;
  private readonly bell = new MessageChannel();
  private quiet: (() => void)[] = [];

  constructor(readonly down: DBCore) {
    for (const t of down.schema.tables) {
      if (t.primaryKey.outbound || t.primaryKey.autoIncrement || t.indexes.some((i) => i.unique))
        throw new Error(`the memory stage cannot hold the table ${t.name}`);
      this.tables.set(t.name, new Table(t));
    }
    this.bell.port1.onmessage = () => {
      this.looking = false;
      this.look();
    };
  }

  /** Done with, once the last transaction over it has ended. */
  close(): void {
    this.closing = true;
    if (!this.writers.length && !this.readers.length) this.bell.port1.close();
  }

  /** `alone`: begun above Dexie's own layers, so nobody but Dexie's transaction itself hears it end. */
  begin(names: string | string[], mode: 'readonly' | 'readwrite', alone = false): DBCoreTransaction {
    // Dexie listens to it as to the browser's own, by handler and by event
    const idb = Object.assign(new EventTarget(), {
      commit: () => this.finish(turn),
      abort: () => {
        if (turn.finished) return;
        for (const back of turn.undo.reverse()) back();
        this.end(turn);
        this.tell(turn, 'abort');
      },
    }) as StageTransaction;
    const turn = new Turn(typeof names === 'string' ? [names] : [...names], mode === 'readwrite', idb, alone);
    this.turns.set(idb, turn);
    // Dexie marks a transaction the app opened itself. Only that one ends by itself, once nothing more is asked of it
    Object.defineProperty(idb, '_explicit', {
      get: () => turn.own,
      set: (own: boolean) => {
        turn.own = own;
        if (!own) return;
        if (!turn.write && !this.readers.includes(turn)) this.readers.push(turn);
        this.ring();
      },
    });
    (turn.write ? this.writers : this.readers).push(turn);
    this.start();
    // Dexie ends its own single write as soon as it is done; one that failed on the way is found here
    if (turn.write)
      this.backstop ??= setTimeout(() => {
        this.backstop = undefined;
        this.look();
      });
    return idb;
  }

  turnOf(trans: DBCoreTransaction): Turn | undefined {
    return this.turns.get(trans);
  }

  /** Runs a request on its transaction, once the writers before it on the same tables are done. */
  ask<T>(turn: Turn, run: () => T): PromiseLike<T> {
    turn.busy = true;
    if (turn.finished) return Dexie.Promise.reject(new Dexie.TransactionInactiveError());
    if (turn.started) {
      try {
        return Dexie.Promise.resolve(run());
      } catch (e) {
        return Dexie.Promise.reject(e);
      }
    }
    return new Dexie.Promise<T>((resolve, reject) => {
      turn.waiting.push(() => {
        try {
          resolve(run());
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  private start(): void {
    const before: Turn[] = [];
    const blocked = (t: Turn) => before.some((b) => b.names.some((n) => t.names.includes(n)));
    const go = (t: Turn) => {
      t.started = true;
      // Dexie never waits for the end of a single read
      if (!t.write && !t.own) this.readers.splice(this.readers.indexOf(t), 1);
      for (const run of t.waiting.splice(0)) run();
    };
    for (const t of [...this.writers]) {
      if (!t.started && !blocked(t)) go(t);
      before.push(t);
    }
    // a read waits for the writers that hold its tables, and holds nobody up itself
    const writing = this.writers.filter((w) => w.started);
    for (const t of [...this.readers])
      if (!t.started && !writing.some((w) => w.names.some((n) => t.names.includes(n)))) go(t);
  }

  private end(turn: Turn): void {
    turn.finished = true;
    const list = turn.write ? this.writers : this.readers;
    const i = list.indexOf(turn);
    if (i >= 0) list.splice(i, 1);
    this.start();
    if (!this.writers.length) for (const f of this.quiet.splice(0)) f();
  }

  private finish(turn: Turn): void {
    if (turn.finished) return;
    this.end(turn);
    this.tell(turn, 'complete');
  }

  private tell({ idb, alone }: Turn, what: 'complete' | 'abort'): void {
    const ev = new Event(what);
    if (!alone) idb.dispatchEvent(ev);
    // Dexie tells every page and tab what each write changed; here they hear once, when it is all there (`inMemory`)
    if (this.quietly) delete idb.mutatedParts;
    idb[`on${what}`]?.(ev);
  }

  /** A transaction the app opened ends when nothing more was asked of it, as in the browser: looked at in turns. */
  private ring(): void {
    if (this.looking) return;
    this.looking = true;
    this.bell.port2.postMessage(0);
  }

  private look(): void {
    for (const t of [...this.writers, ...this.readers]) {
      if (!t.started) continue;
      if (t.busy) t.busy = false;
      else this.finish(t);
    }
    if (this.writers.length || this.readers.length) this.ring();
    else if (this.closing) this.close();
  }

  /**
   * Everything to disk, in one transaction, while the tables in memory go on answering. What is written to them in the
   * meantime goes down after it, and once the disk has it all, every new read and write goes to the disk.
   */
  async write(): Promise<void> {
    for (;;) {
      while (this.writers.length) await new Promise<void>((r) => this.quiet.push(r));
      // nothing may come between that look and the end of this step: a write in between would be missed
      const changed = [...this.tables].filter(([, t]) => t.changed.size);
      if (!changed.length) {
        this.on = false;
        return;
      }
      const work = changed.map(([name, t]) => {
        const ids = [...t.changed.values()];
        t.changed.clear();
        const rows = ids.map((pk) => t.rows.get(text(pk))?.row);
        return { name, puts: rows.filter((r) => !!r), gone: ids.filter((_, k) => !rows[k]) };
      });
      const trans = this.down.transaction(
        work.map((w) => w.name),
        'readwrite',
      ) as DBCoreTransaction & IDBTransaction;
      const done = new Promise<void>((resolve, reject) => {
        trans.oncomplete = () => resolve();
        trans.onabort = () => reject(trans.error ?? new Error('the demo could not be saved'));
      });
      done.catch(() => undefined);
      for (const { name, puts, gone } of work) {
        const table = this.down.table(name);
        const ask = async (req: DBCoreMutateRequest) => {
          if ((await table.mutate(req)).numFailures) trans.abort();
        };
        if (gone.length) await ask({ type: 'delete', trans, keys: gone as never });
        // a hundred at a time: the page is drawing beside this
        for (let k = 0; k < puts.length; k += 100)
          await ask({ type: 'put', trans, values: puts.slice(k, k + 100) });
      }
      await done;
    }
  }
}

// ---------- Dexie's side ----------

function stageTable(stage: Stage, real: DBCoreTable): DBCoreTable {
  const table = stage.tables.get(real.name)!;
  const pkOf = real.schema.primaryKey.extractKey!;
  const read = (pk: Key) => {
    const at = table.rows.get(text(pk));
    return at && copy(at.row);
  };
  const mutate = (turn: Turn, req: DBCoreMutateRequest): DBCoreMutateResponse => {
    const write = (id: string, next: { pk: Key; row: Row } | undefined) => {
      const was = table.rows.get(id);
      turn.undo.push(() => table.set(id, was));
      table.set(id, next);
    };
    const failures: Record<number, Error> = {};
    let numFailures = 0;
    if (req.type === 'deleteRange') {
      for (const e of table.find(real.schema.primaryKey, req.range)) write(text(e.pk), undefined);
      return { numFailures, failures, results: [], lastResult: undefined };
    }
    if (req.type === 'delete') {
      for (const k of req.keys) write(text(k), undefined);
      return { numFailures, failures, results: req.keys as unknown[], lastResult: undefined };
    }
    const results = req.values.map((v, i) => {
      const row = copy(v) as Row;
      const pk = pkOf(row);
      if (!validKey(pk)) throw new DOMException('The row has no valid key', 'DataError');
      const id = text(pk);
      if (req.type === 'add' && table.rows.has(id)) {
        failures[i] = new DOMException('Key already exists in the object store.', 'ConstraintError');
        numFailures++;
        return undefined;
      }
      write(id, { pk, row });
      return pk;
    });
    return { numFailures, failures, results, lastResult: results[results.length - 1] };
  };
  return {
    ...real,
    mutate: (req) => {
      const turn = stage.turnOf(req.trans);
      return turn
        ? (stage.ask(turn, () => mutate(turn, req)) as Promise<DBCoreMutateResponse>)
        : real.mutate(req);
    },
    get: (req) => {
      const turn = stage.turnOf(req.trans);
      return turn ? (stage.ask(turn, () => read(req.key)) as Promise<unknown>) : real.get(req);
    },
    getMany: (req) => {
      const turn = stage.turnOf(req.trans);
      return turn
        ? (stage.ask(turn, () =>
            req.keys.map((k) => (k === undefined || k === null ? undefined : read(k))),
          ) as Promise<unknown[]>)
        : real.getMany(req);
    },
    query: (req) => {
      const turn = stage.turnOf(req.trans);
      if (!turn) return real.query(req);
      const reverse = (req as { direction?: string }).direction?.startsWith('prev') ?? false;
      return stage.ask(turn, () => {
        const found = table.find(req.query.index, req.query.range, reverse);
        const some = req.limit !== undefined && req.limit < found.length ? found.slice(0, req.limit) : found;
        return { result: some.map((e) => (req.values ? copy(e.row) : e.pk)) };
      }) as Promise<{ result: unknown[] }>;
    },
    count: (req) => {
      const turn = stage.turnOf(req.trans);
      return turn
        ? (stage.ask(turn, () => table.find(req.query.index, req.query.range).length) as Promise<number>)
        : real.count(req);
    },
    openCursor: (req) => {
      const turn = stage.turnOf(req.trans);
      if (!turn) return real.openCursor(req);
      return stage.ask(turn, () => {
        let found = table.find(req.query.index, req.query.range, req.reverse);
        // one row for each key: the first by its own key, whichever way the keys are read
        if (req.unique) {
          const first = new Map<string, Entry>();
          for (const e of found) {
            const k = text(e.key);
            if (!first.has(k) || req.reverse) first.set(k, e);
          }
          found = [...first.values()];
        }
        return found.length ? cursor(turn, req.trans, found, !!req.reverse, !!req.values) : null;
      }) as Promise<DBCoreCursor | null>;
    },
  };
}

/** Steps through what was found, as Dexie drives the browser's own cursor: one callback for each row, until stopped. */
function cursor(
  turn: Turn,
  trans: DBCoreTransaction,
  found: Entry[],
  reverse: boolean,
  values: boolean,
): DBCoreCursor {
  let at = 0;
  let moved = false;
  let running = false;
  let step = () => {};
  const to = (next: number) => {
    turn.busy = true;
    at = next;
    moved = true;
    if (!running) step();
  };
  const past = (a: Key, b: Key) => (reverse ? order(a, b) <= 0 : order(a, b) >= 0);
  const c = {
    trans,
    done: false,
    get key() {
      return found[at]?.key;
    },
    get primaryKey() {
      return found[at]?.pk;
    },
    get value() {
      return values && found[at] ? copy(found[at]!.row) : undefined;
    },
    continue: (key?: Key) => {
      let i = at + 1;
      if (key !== undefined) while (i < found.length && !past(found[i]!.key, key)) i++;
      to(i);
    },
    continuePrimaryKey: (key: Key, pk: Key) => {
      let i = at + 1;
      while (i < found.length) {
        const same = order(found[i]!.key, key) === 0;
        if (same ? past(found[i]!.pk, pk) : past(found[i]!.key, key)) break;
        i++;
      }
      to(i);
    },
    advance: (count: number) => to(at + count),
    stop: (_value?: unknown) => {},
    fail: (_e: Error) => {},
    next: () => {
      let one = 1;
      return c
        .start(() => {
          if (one-- > 0) c.continue();
          else c.stop();
        })
        .then(() => c);
    },
    start: (callback: () => void) =>
      new Dexie.Promise<unknown>((resolve, reject) => {
        let over = false;
        c.stop = (value) => {
          over = true;
          resolve(value);
        };
        c.fail = (e) => {
          over = true;
          reject(e);
        };
        step = () => {
          running = true;
          try {
            do {
              moved = false;
              if (at >= found.length) {
                c.done = true;
                c.stop();
              } else callback();
            } while (moved && !over);
          } catch (e) {
            c.fail(e as Error);
          } finally {
            running = false;
          }
        };
        step();
      }),
  };
  return c as unknown as DBCoreCursor;
}

/**
 * Empties the database (`wipe` deletes and opens it again), runs `work` over tables in memory, and writes the result to
 * disk. When `work` fails nothing reaches the disk, and the database is left empty and working.
 *
 * With `behind` it answers as soon as the work is done: the app goes on over the tables in memory, and `behind` gets
 * the write that finishes beside it. When that fails the app still has everything until its tab is closed.
 */
export async function inMemory<T>(
  db: Dexie,
  wipe: () => Promise<void>,
  work: () => Promise<T>,
  behind?: (saved: Promise<void>) => void,
): Promise<T> {
  let stage: Stage | undefined;
  const middleware: Middleware<DBCore> = {
    stack: 'dbcore',
    name: NAME,
    level: -100, // right above the browser's own store
    create: (down) => {
      stage?.close(); // opening can build this twice; the last one is used
      const s = new Stage(down);
      stage = s;
      return {
        ...down,
        transaction: (names, mode, options) =>
          s.on ? s.begin(names, mode) : down.transaction(names, mode, options),
        table: (name) => stageTable(s, down.table(name)),
      };
    },
  };
  // the live queries hear once, about everything
  const tell = () => Dexie.on('storagemutated').fire({ all: new RangeSet(-Infinity, [[]]) });
  // Dexie's result cache listens to every write's end, to keep the live queries' answers up to date: while nobody is
  // told of the writes there is nothing to keep, and the transactions are begun above it
  const above: Middleware<DBCore> = {
    stack: 'dbcore',
    name: ABOVE,
    level: 100,
    create: (down) => ({
      ...down,
      transaction: (names, mode, options) =>
        stage?.on && stage.quietly ? stage.begin(names, mode, true) : down.transaction(names, mode, options),
    }),
  };
  db.use(middleware);
  db.use(above);
  try {
    await wipe();
  } finally {
    // a later opening (another reset) is a plain one
    db.unuse({ stack: 'dbcore', name: NAME });
    db.unuse({ stack: 'dbcore', name: ABOVE });
  }
  const s = stage as Stage | undefined;
  if (!s) throw new Error('the database did not open');
  writesUntold(true);
  try {
    const done = await work();
    if (behind) behind(s.write().finally(() => !s.on && s.close()));
    else {
      await s.write();
      s.close();
    }
    return done;
  } catch (e) {
    s.on = false;
    s.close();
    throw e;
  } finally {
    s.quietly = false;
    writesUntold(false);
    tell();
  }
}
