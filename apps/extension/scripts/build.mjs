/**
 * Builds the extension.
 *
 *   node scripts/build.mjs           dist/, and orbit-extension-<version>.zip for the Chrome Web Store
 *   node scripts/build.mjs --dev     dist-dev/: also accepts a web app and a server on this machine
 *   … --out <folder>                 somewhere else
 *   --dev … --panel <page.html>      another page as the sidebar (the end-to-end tests use a bare one)
 *
 * ORBIT_APP and ORBIT_API name the web app and the server (Orbit's own by default). The sidebar is built by Vite
 * as separate files (Chrome refuses inline scripts), the background as one module and LinkedIn's script as one
 * plain file, because Chrome loads content scripts that way.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build as esbuild } from 'esbuild';
import { build as vite } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const dev = argv.includes('--dev');
const outArg = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : undefined;
const panel = dev && argv.includes('--panel') ? argv[argv.indexOf('--panel') + 1] : 'panel.html';
const out = path.resolve(root, outArg ?? (dev ? 'dist-dev' : 'dist'));

const api = (
  process.env.ORBIT_API || 'https://nxibeiykcgxpbmkeadth.supabase.co/functions/v1/orbit-api'
).replace(/\/+$/, '');
const app = (process.env.ORBIT_APP || 'https://tryorbit.today').replace(/\/+$/, '');
// the end-to-end tests cannot wait seconds between requests to their stand-in; every other build waits at least 2
const gap = dev && process.env.ORBIT_TEST_GAP_MS ? Number(process.env.ORBIT_TEST_GAP_MS) : 2000;

function stop(why) {
  console.error(`build: ${why}`);
  process.exit(1);
}
if (!dev && process.env.ORBIT_TEST_GAP_MS) stop('ORBIT_TEST_GAP_MS is for --dev builds only');
if (!dev && !(api.startsWith('https://') && app.startsWith('https://')))
  stop('the store build needs https addresses');
if (!path.relative(root, out) || path.relative(root, out).startsWith('..'))
  stop('--out must be inside apps/extension');
if (!existsSync(path.join(root, panel))) stop(`${panel} is missing`);

const define = {
  __ORBIT_API__: JSON.stringify(api),
  __ORBIT_APP__: JSON.stringify(app),
  __ORBIT_DEV__: String(dev),
  __ORBIT_MIN_GAP_MS__: String(gap),
  'process.env.NODE_ENV': JSON.stringify('production'),
};
const started = Date.now();
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const script = (entry, file, format) =>
  esbuild({
    entryPoints: [path.join(root, entry)],
    outfile: path.join(out, file),
    bundle: true,
    format,
    target: 'chrome116',
    define,
    minifySyntax: !dev,
    minifyWhitespace: !dev,
    legalComments: 'none',
    logLevel: 'warning',
  });

await Promise.all([
  script('src/background/index.ts', 'background.js', 'esm'),
  script('src/content/index.ts', 'content.js', 'iife'),
  vite({
    root,
    configFile: false,
    base: './',
    publicDir: path.join(root, 'public'),
    logLevel: 'warn',
    define,
    plugins: [react(), tailwindcss()],
    build: {
      outDir: out,
      emptyOutDir: false,
      target: 'chrome116',
      modulePreload: false,
      assetsInlineLimit: 0,
      sourcemap: false,
      reportCompressedSize: false,
      minify: dev ? false : 'esbuild',
      rollupOptions: {
        input: path.join(root, panel),
        // as the web app builds it: the parts of @orbit/core the sidebar does not use stay out, their data included
        treeshake: { moduleSideEffects: (id) => !/[\\/]packages[\\/]core[\\/]src[\\/]/.test(id) },
      },
    },
  }),
]);

// ---- the manifest ----
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
manifest.version = version;
manifest.side_panel.default_path = panel;
// Orbit's server answers Orbit's own pages only; this lets the background, and nothing else, reach it
manifest.host_permissions.push(`${new URL(api).protocol}//${new URL(api).hostname}/*`);
const pages = new Set(manifest.externally_connectable.matches);
if (app !== 'https://tryorbit.today') pages.add(`${new URL(app).protocol}//${new URL(app).hostname}/*`);
if (dev) {
  for (const host of ['http://localhost/*', 'http://127.0.0.1/*']) {
    pages.add(host);
    if (!manifest.host_permissions.includes(host)) manifest.host_permissions.push(host);
  }
}
manifest.externally_connectable.matches = [...pages];
// the extension's pages run only what is in the package and reach only Orbit's server
manifest.content_security_policy = {
  extension_pages: `script-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'self' ${new URL(api).origin}`,
};
writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// ---- checks: what must never be in the store's build ----
const files = readdirSync(out, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => path.join(f.parentPath ?? f.path, f.name));
for (const f of files.filter((f) => f.endsWith('.html'))) {
  const html = readFileSync(f, 'utf8');
  if (/<script(?![^>]*\bsrc=)[^>]*>\s*\S/.test(html)) stop(`${path.relative(out, f)} has an inline script`);
  if (/<(?:script|link)[^>]+(?:src|href)="(?:https?:)?\/\//.test(html))
    stop(`${path.relative(out, f)} loads remote code`);
}
if (!dev) {
  for (const f of files.filter((f) => /\.(?:js|json|html|css)$/.test(f))) {
    const found = readFileSync(f, 'utf8').match(/localhost|127\.0\.0\.1|\.test\b(?=[/:"'])/);
    if (found) stop(`${path.relative(out, f)} names ${found[0]}`);
  }
}

// ---- the store's zip ----
if (!dev && !outArg) {
  // the store gives the extension its own key and refuses one in the package
  const staged = path.join(root, 'dist-store');
  rmSync(staged, { recursive: true, force: true });
  cpSync(out, staged, { recursive: true });
  const { key: _key, ...store } = manifest;
  writeFileSync(path.join(staged, 'manifest.json'), `${JSON.stringify(store, null, 2)}\n`);
  const zip = path.join(root, `orbit-extension-${version}.zip`);
  rmSync(zip, { force: true });
  execFileSync('zip', ['-r', '-q', '-X', zip, '.'], { cwd: staged });
  rmSync(staged, { recursive: true, force: true });
  console.log(`zip: ${path.relative(process.cwd(), zip)}`);
}
console.log(`${dev ? 'dev ' : ''}build: ${path.relative(process.cwd(), out)} in ${Date.now() - started} ms`);
