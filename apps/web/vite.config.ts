import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { allowPostHogIn, postHogSettings } from './src/lib/postHogConfig';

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
 * Counting how Orbit is used (posthog.json, docs/plan/57-posthog.md): the page may call that one PostHog host.
 * Without a key the policy is left exactly as written, and nothing of PostHog is in the build.
 */
function allowPostHog(): Plugin {
  return {
    name: 'orbit-allow-posthog',
    transformIndexHtml: (html) =>
      allowPostHogIn(html, process.env.VITE_POSTHOG_KEY, process.env.VITE_POSTHOG_HOST),
  };
}

/**
 * The PostHog key this build counts with. It is kept in posthog.json (scripts/posthog-key.sh writes it), and read only
 * for the site itself: a build with Orbit accounts, so the end-to-end tests' build, the unit tests and the dev server
 * never have it. A VITE_POSTHOG_KEY in the environment wins over the file. Every VITE_ value is written into the public
 * files, so one that is not a project key (a personal key can read the whole PostHog account) is emptied here first.
 */
function setPostHog(mode: string, command: string): void {
  const site = command === 'build' && !!process.env.VITE_ORBIT_API?.trim();
  const file = path.resolve(__dirname, 'posthog.json');
  const { key, host, problem } = postHogSettings(
    loadEnv(mode, __dirname, 'VITE_POSTHOG_'),
    site && existsSync(file) ? readFileSync(file, 'utf8') : undefined,
  );
  if (problem) console.warn(problem);
  process.env.VITE_POSTHOG_KEY = key ?? '';
  process.env.VITE_POSTHOG_HOST = host;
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

export default defineConfig(({ mode, command }) => {
  setPostHog(mode, command);
  return {
    base: process.env.ORBIT_BASE ?? (mode === 'production' ? '/orbit/' : '/'),
    plugins: [react(), tailwindcss(), stripCspInDev(), allowOrbitApi(), allowPostHog(), openEarly()],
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
            if (
              /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)
            )
              return 'react';
            if (/[\\/]node_modules[\\/]dexie[\\/]/.test(id)) return 'dexie';
            // the big libraries the signed-in app uses and the landing page does not: each in a file of its own, so a
            // deploy of the app's own code leaves them cached for a student who comes back
            if (/[\\/]node_modules[\\/]zod[\\/]/.test(id)) return 'zod';
            if (/[\\/]node_modules[\\/]libphonenumber-js[\\/]/.test(id)) return 'phone';
            if (/[\\/]node_modules[\\/]tldts(-core)?[\\/]/.test(id)) return 'tldts';
            if (/[\\/]node_modules[\\/]minisearch[\\/]/.test(id)) return 'minisearch';
            if (process.env.VITE_POSTHOG_KEY && /[\\/]node_modules[\\/](posthog-js|@posthog)[\\/]/.test(id))
              return 'posthog';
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
  };
});
