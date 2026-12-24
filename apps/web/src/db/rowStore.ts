import Dexie, { type ObservabilitySet, RangeSet, type Table } from 'dexie';

/**
 * One shared copy of a whole table in memory, kept up to date row by row. The people and the companies are read by
 * nearly every page; each page used to load all of them again with its own live query, and one background write (a
 * photo, a logo) made every open page read thousands of rows again. Here the rows are read once, in pieces small
 * enough not to hold the page up, and after that only the rows a write touched are read.
 *
 * `emit` rules: a write that changed nothing is not told to anybody, and one that changed only `quiet` fields (a
 * photo, which its picture reads by itself through `one`) is told only to whoever watches that row.
 *
 * Which rows a write touched comes from Dexie's own "storagemutated" event, which also carries the writes of other
 * tabs. Dexie names every key only for small writes, so db/schema.ts adds the exact keys of the big ones (`exactPart`).
 */

/** The part of Dexie's change event that lists the exact keys written to a shared table. */
export const exactPart = (dbName: string, table: string) => `idb://${dbName}/${table}/:exact`;
const pkPart = (dbName: string, table: string) => `idb://${dbName}/${table}/`;

/**
 * While the demo is built over tables in memory (db/memoryStage.ts) nobody is told of its writes until the end, so
 * nothing held here can be trusted in the meantime: whoever asks reads the tables themselves.
 */
let untold = false;
export const writesUntold = (on: boolean): void => {
  untold = on;
};

/** Rows read in one go: small enough that taking them in is never a freeze, even on a slow laptop. */
const PIECE = 400;
/** Changed rows are asked for one by one up to this many, or a quarter of the table: past both, the pieces are cheaper. */
const PATCH_FEW = 64;

const SAFE_KEY = 'id';
type Row = { id: string };

/** Whether two values say the same (rows come back from the database as fresh copies, so objects are compared whole). */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 'none' nothing changed, 'quiet' only quiet fields did, 'loud' anything else. */
export function rowChange<T extends object>(
  before: T,
  after: T,
  quiet: ReadonlySet<string>,
): 'none' | 'quiet' | 'loud' {
  let found: 'none' | 'quiet' = 'none';
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (same(a[k], b[k])) continue;
    if (!quiet.has(k)) return 'loud';
    found = 'quiet';
  }
  return found;
}

/** Dexie's set of keys is a tree; in an event it is a plain copy of one, without its own iterator. */
interface RangeNode {
  from?: unknown;
  to?: unknown;
  l?: RangeNode | null;
  r?: RangeNode | null;
}
function eachRange(node: RangeNode | null | undefined, fn: (from: unknown, to: unknown) => void): void {
  if (!node || !('from' in node)) return;
  eachRange(node.l, fn);
  fn(node.from, node.to);
  eachRange(node.r, fn);
}

export interface RowSnapshot<T> {
  /** which student the rows were read for ('' for a table every student shares) */
  for: string;
  list: T[];
  byId: ReadonlyMap<string, T>;
}

export class RowStore<T extends Row> {
  /** the rows as they are now; the snapshot is what the pages were last told */
  private rows = new Map<string, T>();
  /** ids asked for one by one before the whole table was read, and not found: not asked again until written */
  private missing = new Set<string>();
  /** set once every row is here */
  private full: string | undefined;
  private loading: { for: string; done: Promise<void> } | undefined;
  private snap: RowSnapshot<T> | undefined;
  private stale = false;
  private listeners = new Set<() => void>();
  private rowListeners = new Map<string, Set<() => void>>();
  private anyListeners = new Set<() => void>();
  private wanted = new Set<string>();
  private dirty = new Set<string>();
  private reload = false;
  private flushing: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  /** goes up with every row that changed, quiet or not */
  version = 0;
  /** goes up only when something a list shows changed */
  loud = 0;

  constructor(
    private readonly dbName: string,
    private readonly name: string,
    private readonly table: () => Table<T, string>,
    private readonly opts: { userField?: keyof T & string; quiet?: ReadonlySet<string> } = {},
  ) {
    Dexie.on('storagemutated', (parts: ObservabilitySet) => this.changed(parts));
  }

  // ---- what changed ------------------------------------------------------------------------------------------------

  private get holdsAnything(): boolean {
    return this.full !== undefined || !!this.loading || this.rows.size > 0 || this.missing.size > 0;
  }

  private changed(parts: ObservabilitySet & { all?: unknown }): void {
    if (!this.holdsAnything) return;
    const set = parts[exactPart(this.dbName, this.name)] ?? parts[pkPart(this.dbName, this.name)];
    if (!set && !parts.all) return;
    if (parts.all || !set) this.reload = true;
    else
      eachRange(set as unknown as RangeNode, (from, to) => {
        if (from === to && typeof from === 'string') this.dirty.add(from);
        else this.reload = true;
      });
    // emptied or rewritten while no page is looking: read again when one is, not now
    if (this.reload && !this.watched) {
      this.reset();
      return;
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, 0);
  }

  private get watched(): boolean {
    return this.listeners.size > 0 || this.rowListeners.size > 0 || this.anyListeners.size > 0;
  }

  /** The database was closed, wiped or opened again: nothing held here can be trusted. */
  reset(): void {
    this.generation++;
    this.loud++;
    const again = this.full ?? this.loading?.for;
    this.rows = new Map();
    this.missing.clear();
    this.dirty.clear();
    this.reload = false;
    this.full = undefined;
    this.loading = undefined;
    // whoever is looking keeps what they see until the rows are read again
    if (this.listeners.size && again !== undefined) this.ensure(again);
    else this.snap = undefined;
    if (this.rowListeners.size) for (const id of this.rowListeners.keys()) this.want(id);
  }

  private flush(): Promise<void> {
    this.flushing ??= this.flushNow().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async flushNow(): Promise<void> {
    while (this.reload || this.dirty.size) {
      const gen = this.generation;
      if (this.full !== undefined && this.dirty.size > Math.max(PATCH_FEW, this.rows.size / 4))
        this.reload = true;
      if (this.reload) {
        this.reload = false;
        this.dirty.clear();
        const who = this.full ?? this.loading?.for;
        if (who === undefined) {
          this.rows = new Map();
          this.missing.clear();
          for (const id of this.rowListeners.keys()) this.want(id);
          continue;
        }
        const read = await this.readAll(who, gen).then(
          () => true,
          () => false,
        );
        if (read || gen !== this.generation) continue;
        // the database went away under it: still owed, for the next write or the next ask
        this.reload = true;
        return;
      }
      // before the whole table is here, only the rows somebody holds matter
      const ids = [...this.dirty].filter(
        (id) => this.full !== undefined || this.rows.has(id) || this.missing.has(id),
      );
      this.dirty.clear();
      if (!ids.length) continue;
      const got = await Dexie.ignoreTransaction(() => this.table().bulkGet(ids)).catch(() => undefined);
      if (gen !== this.generation) continue;
      if (!got) {
        for (const id of ids) this.dirty.add(id);
        return;
      }
      this.apply(ids, got);
    }
  }

  private mine(row: T): boolean {
    const f = this.opts.userField;
    return !f || this.full === undefined || (row[f] as unknown) === this.full;
  }

  private apply(ids: string[], got: (T | undefined)[]): void {
    let loud = false;
    let added = false;
    const touched: string[] = [];
    ids.forEach((id, i) => {
      const next = got[i];
      const prev = this.rows.get(id);
      if (!next || !this.mine(next)) {
        if (!next && this.full === undefined) this.missing.add(id);
        if (prev && this.rows.delete(id)) {
          loud = true;
          touched.push(id);
        }
        return;
      }
      this.missing.delete(id);
      const how = prev ? rowChange(prev, next, this.opts.quiet ?? new Set()) : 'loud';
      if (how === 'none') return;
      if (!prev) added = true;
      if (how === 'loud') loud = true;
      this.rows.set(id, keep(next));
      touched.push(id);
    });
    if (!touched.length) return;
    this.version++;
    // the order the database gives: by id
    if (added && this.full !== undefined) this.sort();
    this.stale = true;
    this.tell(loud, touched);
  }

  private sort(): void {
    this.rows = new Map([...this.rows].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
  }

  private tell(loud: boolean, touched?: string[]): void {
    if (loud) this.loud++;
    if (loud && this.full !== undefined) {
      this.take();
      for (const fn of [...this.listeners]) fn();
    }
    for (const id of touched ?? [...this.rowListeners.keys()])
      for (const fn of [...(this.rowListeners.get(id) ?? [])]) fn();
    for (const fn of [...this.anyListeners]) fn();
  }

  /** The rows as they are now, as the next answer for every page. */
  private take(): void {
    this.stale = false;
    this.snap = { for: this.full!, list: [...this.rows.values()], byId: new Map(this.rows) };
  }

  // ---- reading everything ------------------------------------------------------------------------------------------

  /** Read every row once, in pieces; a second call while it runs, or after, does nothing. */
  ensure(userId = ''): Promise<void> {
    if (this.full === userId) return Promise.resolve();
    if (this.loading?.for === userId) return this.loading.done;
    if (this.full !== undefined) {
      // somebody else signed in
      this.full = undefined;
      this.rows = new Map();
      this.missing.clear();
      this.snap = undefined;
    }
    const gen = this.generation;
    const load = { for: userId, done: Promise.resolve() };
    load.done = Dexie.ignoreTransaction(() => this.readAll(userId, gen))
      .catch(() => undefined)
      .then(() => {
        if (this.loading === load) this.loading = undefined;
      });
    this.loading = load;
    return load.done;
  }

  private async readAll(userId: string, gen: number): Promise<void> {
    const t = this.table();
    const f = this.opts.userField;
    const keys = (await (f
      ? t.where(f).equals(userId).primaryKeys()
      : t.toCollection().primaryKeys())) as string[];
    const next = new Map<string, T>();
    // asked for together, answered one piece at a time, so taking them in never holds the page up for long
    const pieces: Promise<T[]>[] = [];
    for (let i = 0; i < keys.length; i += PIECE)
      pieces.push(
        t
          .where(SAFE_KEY)
          .between(keys[i]!, keys[Math.min(i + PIECE, keys.length) - 1]!, true, true)
          .toArray(),
      );
    for (const rows of await Promise.all(pieces))
      for (const r of rows) if (!f || (r[f] as unknown) === userId) next.set(r.id, r);
    if (gen !== this.generation) return;
    const quiet = this.opts.quiet ?? new Set<string>();
    let loud = this.full !== userId || next.size !== this.rows.size;
    for (const [id, r] of next) {
      const prev = this.rows.get(id);
      const how = prev ? rowChange(prev, r, quiet) : 'loud';
      if (how === 'none') next.set(id, prev!);
      else {
        keep(r);
        if (how === 'loud') loud = true;
      }
    }
    this.rows = next;
    this.missing.clear();
    this.full = userId;
    this.version++;
    this.tell(loud);
    // written to while it was being read: those rows are read again
    if (this.dirty.size || this.reload)
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        void this.flush();
      }, 0);
  }

  // ---- what the pages use ------------------------------------------------------------------------------------------

  /** Every row as last told, or undefined until they are read. The same object until something they show changes. */
  snapshot(userId = ''): RowSnapshot<T> | undefined {
    if (this.full !== userId) return this.snap?.for === userId ? this.snap : undefined;
    // a photo changed while nobody was looking at the list: the next page to open has it
    if (!this.snap || (this.stale && !this.listeners.size)) this.take();
    return this.snap;
  }

  /** Whether every row is here. */
  ready(userId = ''): boolean {
    return this.full === userId;
  }

  /** Whether every row is here and no write is still being taken in. */
  settled(userId = ''): boolean {
    return this.full === userId && !this.timer && !this.dirty.size && !this.reload && !this.flushing;
  }

  /** The rows as they are now, quiet changes included, in the database's order. */
  rowsNow(): IterableIterator<T> {
    return this.rows.values();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** Told of every change, quiet ones too. */
  subscribeAny = (fn: () => void): (() => void) => {
    this.anyListeners.add(fn);
    return () => this.anyListeners.delete(fn);
  };

  /** One row by id, from memory; asked of the database (many at once) when it is not here yet. */
  one(id: string): T | undefined {
    return this.rows.get(id);
  }

  subscribeOne(id: string, fn: () => void): () => void {
    let set = this.rowListeners.get(id);
    if (!set) {
      set = new Set();
      this.rowListeners.set(id, set);
    }
    set.add(fn);
    if (!this.rows.has(id)) this.want(id);
    return () => {
      set.delete(fn);
      if (!set.size && this.rowListeners.get(id) === set) this.rowListeners.delete(id);
    };
  }

  private want(id: string): void {
    if (this.full !== undefined || this.missing.has(id)) return;
    if (!this.wanted.size)
      queueMicrotask(() => {
        const ids = [...this.wanted];
        this.wanted.clear();
        const gen = this.generation;
        Dexie.ignoreTransaction(() => this.table().bulkGet(ids))
          .then((got) => {
            if (gen === this.generation && this.full === undefined) this.apply(ids, got);
          })
          .catch(() => undefined);
      });
    this.wanted.add(id);
  }

  /**
   * Every row as it is in the database now, for code that is not a page: waits for the first read and for any write
   * still being taken in, so a write made just before is always seen. The rows are shared: read them, never change
   * them. Inside a transaction it is the caller's own read that counts, so ask the database there instead.
   */
  async now(userId = ''): Promise<{ list: T[]; byId: ReadonlyMap<string, T> }> {
    for (let i = 0; i < 20 && !untold; i++) {
      await this.ensure(userId);
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
      if (this.dirty.size || this.reload || this.flushing) await this.flush();
      if (this.full === userId && !this.dirty.size && !this.reload) break;
    }
    if (untold || this.full !== userId || this.dirty.size || this.reload) {
      // the database went away and came back in between, or is being built: a plain read answers
      const f = this.opts.userField;
      const t = this.table();
      const list = await (f ? t.where(f).equals(userId).toArray() : t.toArray());
      return { list, byId: new Map(list.map((r) => [r.id, r])) };
    }
    if (!this.snap || this.stale) {
      // the pages keep their own answer until something they show changes
      if (this.listeners.size) return { list: [...this.rows.values()], byId: new Map(this.rows) };
      this.take();
    }
    return this.snap!;
  }
}

/** The rows are shared by every page: a test that changes one is told so at once. */
const keep: <R extends object>(r: R) => R =
  import.meta.env.MODE === 'test' ? (r) => Object.freeze(r) : (r) => r;

/** Note the exact keys of a write to a shared table, for this tab and the others (called by db/schema.ts). */
export function noteExactKeys(
  dbName: string,
  table: string,
  req: {
    type: 'add' | 'put' | 'delete' | 'deleteRange';
    keys?: readonly unknown[];
    values?: readonly unknown[];
    range?: { lower?: unknown; upper?: unknown };
    mutatedParts?: ObservabilitySet;
  },
): void {
  req.mutatedParts ??= {};
  const part = exactPart(dbName, table);
  const set = new RangeSet();
  req.mutatedParts[part] = set;
  if (req.type === 'deleteRange') {
    set.add({ from: -Infinity, to: [[]] } as never);
    return;
  }
  const ids =
    req.type === 'delete'
      ? req.keys
      : (req.values ?? [])
          .map((v) => (v as { id?: unknown } | undefined)?.id)
          .filter((id) => id !== undefined);
  set.addKeys((ids ?? []) as string[]);
}
