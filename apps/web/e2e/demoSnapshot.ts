import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * The demo, built once and put back.
 *
 * "Try the demo" builds the sample account by replaying a season of mail through the real engine (src/engine/demo.ts),
 * which takes most of a minute on a CI machine. Nearly every test starts there, so the suite spent most of its time
 * building the same account several hundred times. Instead the first test that needs the demo builds it once, in a
 * browser context of its own, by pressing the real button; the moment the engine has finished and before the app opens
 * on it (the hook in src/pages/Landing.tsx), everything the browser holds for the app is saved: every IndexedDB
 * database with its tables, indexes and rows, localStorage and sessionStorage. Every later test puts that copy into
 * its own fresh browser before the app loads, and the app then starts on it exactly as it does after a reload.
 *
 * The copy belongs to one build of the app and one moment (the demo's dates are laid out around "now"), so the file
 * is named for both: another build or another pinned time gets its own copy, and a run on the same build uses the copy
 * the run before it made. A copy made by other code can therefore never stand in for this code's demo: a change to the
 * app that breaks the demo breaks the build of the copy, and every test that needs it fails with the reason. Set
 * E2E_FRESH_DEMO=1 to build the demo in every test, as before.
 */

/** The Tuesday morning the tests pin the browser to (helpers.ts prep). */
export const DEMO_TIME = '2026-10-06T10:00:00';

/** Bump when the saved file's shape or the way it is made changes: older copies are then left unused. */
const FORMAT = 1;
const DIR = path.join(os.tmpdir(), 'orbit-e2e-demo');
/** How long one build may take (a real load is about 10 seconds on a laptop and 45 on a shared CI machine). */
const BUILD_TIMEOUT = 180_000;

// ---------- in the page ----------
// Each of these runs inside the browser, so it is written to stand alone: nothing outside its own body is in reach.

/**
 * Everything the app has stored in this browser, as one JSON string. Values keep their types through a tagged form
 * (a Date, bytes, a Blob, a Map, a Set, undefined), and a value of a kind that cannot be saved stops the save.
 */
async function saveStorage(): Promise<string> {
  const pending: Promise<void>[] = [];
  const b64 = (bytes: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const enc = (v: unknown): unknown => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : { $t: 'number', v: String(v) };
    if (v === undefined) return { $t: 'undefined' };
    if (typeof v === 'bigint') return { $t: 'bigint', v: v.toString() };
    if (typeof v !== 'object') throw new Error(`the demo holds a ${typeof v}, which cannot be saved`);
    if (v instanceof Date) return { $t: 'date', v: Number.isNaN(v.getTime()) ? null : v.getTime() };
    if (Array.isArray(v)) return Array.from(v, enc);
    if (v instanceof ArrayBuffer) return { $t: 'buffer', v: b64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v))
      return {
        $t: 'view',
        kind: v.constructor.name,
        v: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)),
      };
    if (v instanceof Blob) {
      const out: Record<string, unknown> = { $t: 'blob', type: v.type, v: '' };
      if (v instanceof File) {
        out.name = v.name;
        out.lastModified = v.lastModified;
      }
      pending.push(
        v.arrayBuffer().then((b) => {
          out.v = b64(new Uint8Array(b));
        }),
      );
      return out;
    }
    if (v instanceof Map) return { $t: 'map', v: Array.from(v, ([k, x]) => [enc(k), enc(x)]) };
    if (v instanceof Set) return { $t: 'set', v: Array.from(v, enc) };
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null)
      throw new Error(`the demo holds a ${v.constructor?.name ?? 'value'} that cannot be saved`);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v)) out[k] = enc((v as Record<string, unknown>)[k]);
    return '$t' in out ? { $t: 'object', v: out } : out;
  };
  const done = <T>(r: IDBRequest<T>): Promise<T> =>
    new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  const databases = [];
  for (const info of await indexedDB.databases()) {
    if (!info.name) continue;
    const idb = await done(indexedDB.open(info.name));
    const names = Array.from(idb.objectStoreNames);
    const stores = [];
    if (names.length) {
      // one read of every table at once, so the copy is of a single moment
      const tx = idb.transaction(names, 'readonly');
      const reads = names.map(async (name) => {
        const store = tx.objectStore(name);
        const [rows, keys] = await Promise.all([done(store.getAll()), done(store.getAllKeys())]);
        return {
          name,
          keyPath: store.keyPath,
          autoIncrement: store.autoIncrement,
          indexes: Array.from(store.indexNames, (n) => {
            const i = store.index(n);
            return { name: n, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry };
          }),
          rows: rows.map(enc),
          // a table whose rows carry their own key needs no keys beside them
          keys: store.keyPath === null ? keys.map(enc) : undefined,
        };
      });
      stores.push(...(await Promise.all(reads)));
    }
    databases.push({ name: info.name, version: idb.version, stores });
    idb.close();
  }
  await Promise.all(pending);
  const entries = (s: Storage) =>
    Object.fromEntries(Array.from(s, (_, i) => [s.key(i)!, s.getItem(s.key(i)!)]));
  return JSON.stringify({
    databases,
    localStorage: entries(localStorage),
    sessionStorage: entries(sessionStorage),
  });
}

/** Puts a saved copy into this browser: the databases as they were (replacing any there), and both storages. */
async function restoreStorage(json: string): Promise<void> {
  const bytes = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const dec = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(dec);
    const o = v as Record<string, unknown>;
    if (typeof o.$t !== 'string') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(o)) out[k] = dec(o[k]);
      return out;
    }
    switch (o.$t) {
      case 'number':
        return Number(o.v);
      case 'undefined':
        return undefined;
      case 'bigint':
        return BigInt(o.v as string);
      case 'date':
        return new Date(o.v === null ? Number.NaN : (o.v as number));
      case 'buffer':
        return bytes(o.v as string).buffer;
      case 'view': {
        const buffer = bytes(o.v as string).buffer;
        const Kind = (globalThis as unknown as Record<string, new (b: ArrayBufferLike) => unknown>)[
          o.kind as string
        ]!;
        return new Kind(buffer);
      }
      case 'blob': {
        const part = bytes(o.v as string).buffer as ArrayBuffer;
        return typeof o.name === 'string'
          ? new File([part], o.name, { type: o.type as string, lastModified: o.lastModified as number })
          : new Blob([part], { type: o.type as string });
      }
      case 'map':
        return new Map((o.v as [unknown, unknown][]).map(([k, x]) => [dec(k), dec(x)]));
      case 'set':
        return new Set((o.v as unknown[]).map(dec));
      case 'object': {
        // a stored object that has a `$t` of its own
        const inner = o.v as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(inner)) out[k] = dec(inner[k]);
        return out;
      }
      default:
        throw new Error(`the saved demo holds a value this version cannot read (${o.$t})`);
    }
  };
  const saved = JSON.parse(json) as {
    databases: {
      name: string;
      version: number;
      stores: {
        name: string;
        keyPath: string | string[] | null;
        autoIncrement: boolean;
        indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[];
        rows: unknown[];
        keys?: unknown[];
      }[];
    }[];
    localStorage: Record<string, string>;
    sessionStorage: Record<string, string>;
  };
  for (const d of saved.databases) {
    await new Promise<void>((res, rej) => {
      const r = indexedDB.deleteDatabase(d.name);
      r.onsuccess = () => res();
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error(`the database ${d.name} is open elsewhere`));
    });
    await new Promise<void>((res, rej) => {
      const open = indexedDB.open(d.name, d.version);
      // the tables, their indexes and their rows all go in while the database is being made: nothing can open it
      // before every row is there
      open.onupgradeneeded = () => {
        for (const s of d.stores) {
          const store = open.result.createObjectStore(s.name, {
            keyPath: s.keyPath,
            autoIncrement: s.autoIncrement,
          });
          for (const i of s.indexes)
            store.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry });
          s.rows.forEach((row, n) => {
            if (s.keys) store.put(dec(row), dec(s.keys[n]) as IDBValidKey);
            else store.put(dec(row));
          });
        }
      };
      open.onsuccess = () => {
        open.result.close();
        res();
      };
      open.onerror = () => rej(open.error);
      open.onblocked = () => rej(new Error(`the database ${d.name} is open elsewhere`));
    });
  }
  localStorage.clear();
  for (const [k, v] of Object.entries(saved.localStorage)) localStorage.setItem(k, v);
  sessionStorage.clear();
  for (const [k, v] of Object.entries(saved.sessionStorage)) sessionStorage.setItem(k, v);
}

// ---------- in the test runner ----------

/** One copy per worker in memory, by file. */
const loaded = new Map<string, string>();
let build: string | undefined;

/**
 * Names what a saved copy is made from, so a copy is never used for anything else: the build of the app the server is
 * serving (its index page lists the hashed files it is made of), and the two files that decide how the demo is built
 * and saved (this one and helpers.ts). A change to any of them gets a copy of its own.
 */
async function buildId(page: Page): Promise<string> {
  if (build) return build;
  const res = await page.request.get('');
  if (!res.ok()) throw new Error(`the app's index page answered ${res.status()}`);
  const hash = createHash('sha256').update(await res.text());
  const dir = test.info().project.testDir;
  for (const f of ['demoSnapshot.ts', 'helpers.ts']) hash.update(fs.readFileSync(path.join(dir, f)));
  build = hash.digest('hex').slice(0, 16);
  return build;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Builds the demo by pressing the real button, in a browser context of its own, and gives back what it stored. */
async function buildDemo(page: Page, time: string): Promise<string> {
  const browser = page.context().browser();
  if (!browser) throw new Error('no browser to build the demo in');
  const use = test.info().project.use;
  const context = await browser.newContext({ baseURL: use.baseURL, viewport: use.viewport });
  try {
    const p = await context.newPage();
    await p.clock.install({ time: new Date(time) });
    await p.addInitScript(`
      window.open = () => null;
      window.__orbitDemoBuilt = async () => {
        try {
          window.__orbitDemoSaved = { json: await (${saveStorage.toString()})() };
        } catch (e) {
          window.__orbitDemoSaved = { error: String(e && e.message || e) };
        }
      };
    `);
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto('');
    const saved = () =>
      p.evaluate(
        () =>
          (window as unknown as { __orbitDemoSaved?: { json?: string; error?: string } }).__orbitDemoSaved,
      );
    const until = Date.now() + BUILD_TIMEOUT;
    let got: Awaited<ReturnType<typeof saved>>;
    for (;;) {
      // on a busy machine a click can land before the page answers to it: while the button is there, it is pressed
      const button = p.getByRole('button', { name: /^try the demo$/i }).first();
      if (await button.isVisible().catch(() => false))
        await button.click({ timeout: 10_000 }).catch(() => undefined);
      got = await saved();
      if (got) break;
      if (Date.now() > until)
        throw new Error(
          `the demo was not built within ${BUILD_TIMEOUT / 1000}s${errors.length ? ` (${errors.join('; ')})` : ''}`,
        );
      await p
        .waitForFunction(() => '__orbitDemoSaved' in window, undefined, { timeout: 10_000 })
        .catch(() => undefined);
    }
    if (!got.json) throw new Error(`the demo could not be saved: ${got.error}`);
    // the load is a real one: it ends on the chat home, as it does for a visitor
    await expect(p.getByTestId('greeting')).toContainText(/^Hey /, { timeout: 60_000 });
    return got.json;
  } finally {
    await context.close();
  }
}

/** The saved demo for this build and time, building it first when no worker has yet (one build, whoever asks). */
async function demoSnapshot(page: Page, time: string): Promise<string> {
  const file = path.join(DIR, `demo-v${FORMAT}-${await buildId(page)}-${time.replace(/\W/g, '')}.json`);
  const kept = loaded.get(file);
  if (kept) return kept;
  if (!fs.existsSync(file)) {
    // building (or waiting for the worker that is) takes longer than a test is given
    const info = test.info();
    if (info.timeout) info.setTimeout(info.timeout + 2 * BUILD_TIMEOUT + 60_000);
    fs.mkdirSync(DIR, { recursive: true });
    const lock = `${file}.lock`;
    // a build that failed in this run fails every test that needs it at once, with its reason, rather than one slow
    // build after another (a run is one parent process)
    const failed = `${file}.failed-${process.ppid}`;
    while (!fs.existsSync(file)) {
      if (fs.existsSync(failed))
        throw new Error(`The demo could not be built for this run: ${fs.readFileSync(failed, 'utf8')}`);
      let fd: number;
      try {
        fd = fs.openSync(lock, 'wx');
      } catch {
        // another worker is building: wait for it, unless it died holding the lock
        const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 2 * BUILD_TIMEOUT + 60_000) fs.rmSync(lock, { force: true });
        else await sleep(200);
        continue;
      }
      try {
        if (fs.existsSync(file)) break;
        // every test after this one depends on the build: one that fails is tried once more before the run is told
        const json = await buildDemo(page, time).catch(() => buildDemo(page, time));
        fs.writeFileSync(`${file}.tmp-${process.pid}`, json);
        fs.renameSync(`${file}.tmp-${process.pid}`, file);
        // copies of older builds are no use to anyone
        for (const f of fs.readdirSync(DIR)) {
          const p = path.join(DIR, f);
          if (p !== file && Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { force: true });
        }
      } catch (e) {
        fs.writeFileSync(failed, e instanceof Error ? e.message : String(e));
        throw e;
      } finally {
        fs.closeSync(fd);
        fs.rmSync(lock, { force: true });
      }
    }
  }
  const json = fs.readFileSync(file, 'utf8');
  loaded.set(file, json);
  return json;
}

/** Whether tests put the saved demo back (the default) or build it each time (E2E_FRESH_DEMO=1). */
export const savedDemoOn = () => !process.env.E2E_FRESH_DEMO || process.env.E2E_FRESH_DEMO === '0';

/**
 * Puts the saved demo into this page's browser, before the app has loaded in it: after this, the first `page.goto`
 * opens the app on the demo account. The page's clock must already be pinned to `time` (the demo's dates are laid out
 * around the moment it was built), and the page must not have opened the app yet.
 */
export async function restoreDemo(page: Page, time = DEMO_TIME): Promise<void> {
  const json = await demoSnapshot(page, time);
  // a blank page at the app's own address: its storage is the app's, and nothing of the app is running in it
  const blank = '__e2e-blank';
  await page.route(`**/${blank}`, (r) =>
    r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Orbit</title>' }),
  );
  await page.goto(blank);
  // the saved demo's "tomorrow" is the day after `time`: on any other clock the app would open on stale dates
  const clock = await page.evaluate(() => Date.now());
  if (Math.abs(clock - Date.parse(time)) > 10 * 60_000)
    throw new Error(
      `The saved demo is for ${time}, and this page's clock reads ${new Date(clock).toISOString()}. ` +
        'Pin the clock first (prep, or page.clock.install with DEMO_TIME), or load the demo with fresh: true.',
    );
  await page.evaluate(restoreStorage, json);
  await page.unroute(`**/${blank}`);
}
