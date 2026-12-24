import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** The dev server injects an inline HMR preamble that the production CSP blocks, so drop the CSP tag in dev only. */
function stripCspInDev(): Plugin {
  return {
    name: 'orbit-strip-csp-in-dev',
    apply: 'serve',
    transformIndexHtml: (html) =>
      html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>\s*/, ''),
  };
}

/**
 * Account mode (VITE_ORBIT_API): the page may call that orbit-api, so its origin joins the CSP's connect-src. Without
 * the variable the policy is left exactly as written.
 */
function allowOrbitApi(): Plugin {
  return {
    name: 'orbit-allow-orbit-api',
    transformIndexHtml: (html) => {
      const raw = process.env.VITE_ORBIT_API?.trim();
      if (!raw) return html;
      let origin: string;
      let live: string;
      try {
        origin = new URL(raw).origin;
        // the live channel (engine/liveChannel.ts) is a WebSocket to the same host
        live = origin.replace(/^http/, 'ws');
      } catch {
        return html;
      }
      return html.replace(/connect-src ([^;"]*)/, (_, list: string) => {
        const has = list.split(/\s+/);
        return `connect-src ${[list, ...[origin, live].filter((o) => !has.includes(o))].join(' ')}`;
      });
    },
  };
}

/**
 * What the first screen needs and the browser would only find late: the text font (named inside the style sheet) is
 * asked for with the page, and the connection to Orbit's server (account mode) is opened while the app downloads.
 */
function openEarly(): Plugin {
  let base = '/';
  return {
    name: 'orbit-open-early',
    apply: 'build',
    configResolved: (c) => {
      base = c.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler: (_html, ctx) => {
        const font = Object.keys(ctx.bundle ?? {}).find((f) =>
          /inter-latin-wght-normal-[^/]*\.woff2$/.test(f),
        );
        const api = process.env.VITE_ORBIT_API?.trim();
        const link = (attrs: Record<string, string | boolean>) => ({
          tag: 'link',
          attrs,
          injectTo: 'head' as const,
        });
        return [
          ...(font
            ? [
                link({
                  rel: 'preload',
                  as: 'font',
                  type: 'font/woff2',
                  href: `${base}${font}`,
                  crossorigin: true,
                }),
              ]
            : []),
          ...(api && URL.canParse(api)
            ? [link({ rel: 'preconnect', href: new URL(api).origin, crossorigin: true })]
            : []),
        ];
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: process.env.ORBIT_BASE ?? (mode === 'production' ? '/orbit/' : '/'),
  plugins: [react(), tailwindcss(), stripCspInDev(), allowOrbitApi(), openEarly()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // @orbit/core is a library of functions and tables with no work done on import: a module of it that nothing in a
      // bundle uses is left out of that bundle. Without this, one import from its index file (a label, an initials
      // helper) kept every module the index lists, about 1.5 MB, in the first download. (A module that is used keeps
      // everything in it, so its own set-up runs.)
      treeshake: { moduleSideEffects: (id) => !/[\\/]packages[\\/]core[\\/]src[\\/]/.test(id) },
      output: {
        // libraries that change rarely get chunks of their own, so a deploy leaves them cached
        manualChunks: (id: string) => {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id))
            return 'react';
          if (/[\\/]node_modules[\\/]dexie[\\/]/.test(id)) return 'dexie';
          // the big libraries the signed-in app uses and the landing page does not: each in a file of its own, so a
          // deploy of the app's own code leaves them cached for a student who comes back
          if (/[\\/]node_modules[\\/]zod[\\/]/.test(id)) return 'zod';
          if (/[\\/]node_modules[\\/]libphonenumber-js[\\/]/.test(id)) return 'phone';
          if (/[\\/]node_modules[\\/]tldts(-core)?[\\/]/.test(id)) return 'tldts';
          if (/[\\/]node_modules[\\/]minisearch[\\/]/.test(id)) return 'minisearch';
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./src/test/setup.ts'],
  },
}));
