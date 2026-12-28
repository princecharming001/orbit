/**
 * Orbit's real server for one end-to-end test: orbit-api's own handler and the worker's own jobs, over a Postgres in
 * this process with every migration applied. realServer.ts is that server; it is written against supabase/, so
 * setup.ts bundles it with supabase/tests' packages and this file loads the bundle.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export interface RealOrbit {
  start(): Promise<number>;
  stop(): Promise<void>;
  /** runs the worker until nothing waits, as the server's clock does every few seconds */
  work(): Promise<void>;
  sql<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** the student in front of the browser, and their friend on Orbit, who knows Bo Ek well */
  student: { userId: string };
  friend: { userId: string; bo: string };
  /**
   * Uses up this many of the token's posts in a minute that has just begun. The minute then passes quickly: whenever
   * the server says "wait", its clock jumps on by what it asked for and the extension is told one second.
   */
  spend(token: string, posts: number): Promise<void>;
  /** what the server says to someone holding this extension token */
  opens(token: string): Promise<number>;
  /** every call the extension or the connect page made, with what the server said */
  calls: {
    path: string;
    origin?: string;
    status: number;
    limit?: string;
    body?: unknown;
    answer?: unknown;
  }[];
  /** anything the server tried to reach outside this machine; nothing gets there, a member's LinkedIn is made up */
  outside: string[];
}

const root = path.resolve(import.meta.dirname, '../../..');
const OUT = path.resolve(import.meta.dirname, '../dist-e2e-server/server.mjs');

/** entries of @orbit/core that are not named after their file */
const ENTRIES: Record<string, string> = {
  vader: 'scoring/vader.ts',
  'search-places': 'search/places.data.ts',
};

export async function bundleRealOrbit() {
  const core = path.join(root, 'packages/core/src');
  const tests = path.join(root, 'supabase/tests');
  await build({
    entryPoints: [path.join(import.meta.dirname, 'realServer.ts')],
    outfile: OUT,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as r__ } from 'node:module'; const require = r__(import.meta.url);",
    },
    plugins: [
      {
        name: 'orbit',
        setup(b) {
          // the same names supabase/tests/vitest.config.ts gives the package
          b.onResolve({ filter: /^@orbit\/core(\/.*)?$/ }, async ({ path: p, resolveDir }) => {
            const name = p.slice('@orbit/core/'.length);
            const at = path.join(core, ENTRIES[name] ?? (name || 'index.ts'));
            const got = await b.resolve(at, { resolveDir, kind: 'import-statement' });
            return got.errors.length ? { errors: got.errors } : { path: got.path };
          });
          // the database is WebAssembly read from beside its own code, so it stays where it is
          b.onResolve({ filter: /^@electric-sql\// }, ({ path: p }) => ({
            path: pathToFileURL(path.join(tests, 'node_modules', p, 'dist/index.js')).href,
            external: true,
          }));
          // the helpers find the migrations from where they are, which the bundle is not
          b.onLoad({ filter: /supabase\/tests\/helpers\/pglite\.ts$/ }, async ({ path: p }) => {
            const source = await readFile(p, 'utf8');
            return {
              loader: 'ts',
              contents: source.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(p).href)),
            };
          });
        },
      },
    ],
  });
}

/** `member`: the student has a membership and LinkedIn connected to Orbit itself, and knows Mia Chen well. */
export async function realOrbit(o: { member?: boolean } = {}): Promise<RealOrbit> {
  const { createRealOrbit } = (await import(pathToFileURL(OUT).href)) as {
    createRealOrbit: (o: { member?: boolean }) => Promise<RealOrbit>;
  };
  return createRealOrbit(o);
}
