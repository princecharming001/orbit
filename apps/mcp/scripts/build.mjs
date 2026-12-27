#!/usr/bin/env node
/**
 * Bundles the connector into dist/server.mjs, with Orbit's own code (@orbit/core and supabase/functions/_shared) inside
 * and npm packages left in node_modules.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = path.resolve(here, '../../packages/core/src');

await build({
  entryPoints: [path.join(here, 'src/main.ts')],
  outfile: path.join(here, 'dist/server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  logLevel: 'info',
  // some of the packages inside are CommonJS and ask for `require`
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  // koa, under the sign-in library, loads files beside itself
  external: ['oidc-provider', '@modelcontextprotocol/server'],
  plugins: [
    {
      name: 'orbit-core',
      setup(b) {
        b.onResolve({ filter: /^@orbit\/core(\/.*)?$/ }, (a) => {
          const sub = a.path.slice('@orbit/core'.length).replace(/^\//, '');
          const file =
            sub === 'search-places'
              ? path.join(core, 'search/places.data.ts')
              : [`${sub || 'index'}.ts`, `${sub}/index.ts`].map((f) => path.join(core, f)).find(existsSync);
          return file ? { path: file } : { errors: [{ text: `${a.path} does not exist` }] };
        });
      },
    },
  ],
});
