import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const core = fileURLToPath(new URL('../../packages/core/src/', import.meta.url));

export default defineConfig({
  // @orbit/core as scripts/build.mjs resolves it
  resolve: {
    alias: [
      { find: /^@orbit\/core$/, replacement: `${core}index.ts` },
      { find: /^@orbit\/core\/search$/, replacement: `${core}search/index.ts` },
      { find: /^@orbit\/core\/search-places$/, replacement: `${core}search/places.data.ts` },
      { find: /^@orbit\/core\/(.*)$/, replacement: `${core}$1.ts` },
    ],
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // each file boots its own PGlite, one at a time
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
