import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const core = fileURLToPath(new URL('../../packages/core/src/', import.meta.url));

export default defineConfig({
  // the functions import @orbit/core the way scripts/build-functions.mjs resolves it
  resolve: {
    alias: [
      { find: /^@orbit\/core$/, replacement: `${core}index.ts` },
      // the package's own named entries (packages/core/package.json "exports"), which the browser's code imports:
      // roles-contract.test.ts runs the browser's Roles engine against the real routes
      { find: /^@orbit\/core\/search$/, replacement: `${core}search/index.ts` },
      { find: /^@orbit\/core\/roles$/, replacement: `${core}roles/index.ts` },
      { find: /^@orbit\/core\/vader$/, replacement: `${core}scoring/vader.ts` },
      { find: /^@orbit\/core\/search-places$/, replacement: `${core}search/places.data.ts` },
      { find: /^@orbit\/core\/extension$/, replacement: `${core}extension/api.ts` },
      { find: /^@orbit\/core\/(.*)$/, replacement: `${core}$1.ts` },
    ],
  },
  test: {
    environment: 'node',
    // a local dev server is one of Orbit's origins only where this is set (functions/_shared/origins.ts); production
    // does not set it. The suite runs with it on, and origins-localhost.test.ts turns it off to check the default.
    env: { ORBIT_ALLOW_LOCALHOST: '1' },
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    // each test file boots its own PGlite (WASM, CPU-heavy), one file at a time. package.json lists @orbit/core and
    // @orbit/web so `pnpm -r test` starts this suite only after theirs, whose timed checks need the CPU to themselves
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
