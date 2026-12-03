/**
 * Counts what a piece of engine code asks of IndexedDB, for tests that keep that work within a budget
 * (engine/startupWork.test.ts). Counting, not timing: the same code asks for the same things on any machine, however
 * busy, so a budget on these numbers does not flake the way a time limit does.
 *
 * - `transactions`: transactions opened
 * - `reads`: read requests (a get, a getAll, a count, a cursor opened)
 * - `rowsRead`: rows those reads brought back (every row of a getAll, every step of a cursor): what a pass that reads
 *   whole tables shows up in
 * - `writes`: rows put, added or deleted (and a table cleared)
 *
 * The counters sit on the IndexedDB classes themselves (fake-indexeddb in the unit tests), under Dexie.
 */
export interface IdbWork {
  transactions: number;
  reads: number;
  rowsRead: number;
  writes: number;
}

let counting: IdbWork | undefined;
let installed = false;

type Proto = Record<string, (...args: unknown[]) => unknown>;
type Req = { result: unknown; addEventListener(type: 'success', fn: () => void): void };

function install(): void {
  if (installed) return;
  installed = true;
  const g = globalThis as unknown as Record<string, { prototype: Proto } | undefined>;
  const wrap = (cls: string, method: string, note: (result: unknown) => void) => {
    const proto = g[cls]?.prototype;
    const original = proto?.[method];
    if (!proto || !original) throw new Error(`IndexedDB has no ${cls}.${method} to count`);
    proto[method] = function (this: unknown, ...args: unknown[]) {
      const result = original.apply(this, args);
      if (counting) note(result);
      return result;
    };
  };
  wrap('IDBDatabase', 'transaction', () => {
    counting!.transactions++;
  });
  // a read counts when it is asked for, and its rows when they arrive: a cursor's request succeeds once per row
  const read = (rows: (result: unknown) => number) => (request: unknown) => {
    const into = counting!;
    into.reads++;
    const req = request as Req;
    req.addEventListener('success', () => {
      into.rowsRead += rows(req.result);
    });
  };
  const one = (result: unknown) => (result === undefined || result === null ? 0 : 1);
  const many = (result: unknown) => (Array.isArray(result) ? result.length : 0);
  for (const cls of ['IDBObjectStore', 'IDBIndex']) {
    for (const m of ['get', 'getKey', 'openCursor', 'openKeyCursor']) wrap(cls, m, read(one));
    for (const m of ['getAll', 'getAllKeys']) wrap(cls, m, read(many));
    wrap(
      cls,
      'count',
      read(() => 0),
    );
  }
  const write = () => {
    counting!.writes++;
  };
  for (const m of ['put', 'add', 'delete', 'clear']) wrap('IDBObjectStore', m, write);
  for (const m of ['update', 'delete']) wrap('IDBCursor', m, write);
}

/** Runs `work` and gives back what it asked of IndexedDB, beside its own result. */
export async function countIdbWork<T>(work: () => Promise<T>): Promise<{ result: T; work: IdbWork }> {
  install();
  if (counting) throw new Error('countIdbWork is already counting');
  const into: IdbWork = { transactions: 0, reads: 0, rowsRead: 0, writes: 0 };
  counting = into;
  try {
    return { result: await work(), work: into };
  } finally {
    counting = undefined;
  }
}
