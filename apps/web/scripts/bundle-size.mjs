#!/usr/bin/env node
/**
 * What opening Orbit costs in downloads, held to a limit. Reads the build in apps/web/dist and adds up, following the
 * import statements of the built files (an `import(...)` made later, on demand, is not followed):
 *
 * - the front door: what index.html itself asks for (everyone downloads this);
 * - the landing page: that, and the page a visitor who is not signed in sees at "/" (it must never hold the app);
 * - the first open: the front door, and the signed-in app's shell with the chat at "/" (what a student waits for);
 * - the largest single files, wherever they are asked for.
 *
 * Sizes are gzip, as GitHub Pages sends them. Exits with 1 when one is over its limit, so a change that puts a big
 * list or a page back into the first download is caught on the pull request that does it (docs/plan/48-speed.md).
 *
 * usage: node apps/web/scripts/bundle-size.mjs [dist dir]      (after pnpm build)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/** In kB (1000 bytes) after gzip. A little above today's numbers: raise one only on purpose, and say why. */
const LIMITS = {
  frontDoor: 215,
  landing: 240,
  firstOpen: 560,
  largestChunk: 290,
};
/** Files allowed to be bigger than `largestChunk`: loaded only by the one feature that needs them. */
const BIG_ON_PURPOSE = [];

const dist = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '../dist');
const assets = join(dist, 'assets');
const files = new Map();
for (const name of readdirSync(assets))
  if (/\.(js|css)$/.test(name)) {
    const body = readFileSync(join(assets, name));
    files.set(name, {
      raw: body.length,
      gzip: gzipSync(body).length,
      text: name.endsWith('.js') ? body.toString() : '',
    });
  }

/** The files this one cannot run without: `import … from "./x.js"` and `import "./x.js"`, never `import("./x.js")`. */
function needs(name) {
  const text = files.get(name)?.text ?? '';
  return [...text.matchAll(/(?:\bfrom|\bimport)\s*"\.\/([\w.-]+\.js)"/g)].map((m) => m[1]);
}

function closure(roots) {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const name = queue.pop();
    if (seen.has(name) || !files.has(name)) continue;
    seen.add(name);
    queue.push(...needs(name));
  }
  return seen;
}

const sum = (names, key) => [...names].reduce((n, name) => n + (files.get(name)?.[key] ?? 0), 0);
const kb = (n) => `${Math.round(n / 1000)} kB`;

const html = readFileSync(join(dist, 'index.html'), 'utf8');
const front = closure([...html.matchAll(/assets\/([\w.-]+\.(?:js|css))/g)].map((m) => m[1]));
const app = [...files.keys()].filter((n) => /^AppShellRoot-.*\.(js|css)$/.test(n));
if (!app.some((n) => n.endsWith('.js'))) {
  console.error(
    'bundle-size: no AppShellRoot file in the build; tell this script what the signed-in app is called now',
  );
  process.exit(1);
}
const first = new Set([...front, ...closure(app)]);
const landingPage = [...files.keys()].filter((n) => /^Landing-.*\.js$/.test(n));
if (!landingPage.length) {
  console.error(
    'bundle-size: no Landing file in the build; tell this script what the landing page is called now',
  );
  process.exit(1);
}
const landing = new Set([...front, ...closure(landingPage)]);

const over = [];
function check(label, gzip, limit) {
  const bad = gzip / 1000 > limit;
  if (bad) over.push(`${label} is ${kb(gzip)} after gzip, the limit is ${limit} kB`);
  return bad ? 'OVER' : 'ok';
}

console.log(
  `front door:  ${front.size} files, ${kb(sum(front, 'raw'))}, ${kb(sum(front, 'gzip'))} gzip (limit ${LIMITS.frontDoor}) ${check('the front door', sum(front, 'gzip'), LIMITS.frontDoor)}`,
);
console.log(
  `landing:     ${landing.size} files, ${kb(sum(landing, 'raw'))}, ${kb(sum(landing, 'gzip'))} gzip (limit ${LIMITS.landing}) ${check('the landing page', sum(landing, 'gzip'), LIMITS.landing)}`,
);
// a visitor who only reads the landing page never downloads the signed-in app
const appInLanding = app.filter((n) => landing.has(n));
if (appInLanding.length)
  over.push(`the landing page downloads the signed-in app (${appInLanding.join(', ')})`);
console.log(
  `first open:  ${first.size} files, ${kb(sum(first, 'raw'))}, ${kb(sum(first, 'gzip'))} gzip (limit ${LIMITS.firstOpen}) ${check('the first open', sum(first, 'gzip'), LIMITS.firstOpen)}`,
);
console.log('\nlargest in the first open:');
const bySize = (names) => [...names].sort((a, b) => files.get(b).gzip - files.get(a).gzip);
for (const n of bySize(first).slice(0, 12))
  console.log(
    `  ${n.padEnd(36)} ${kb(files.get(n).raw).padStart(8)} ${kb(files.get(n).gzip).padStart(8)} gzip`,
  );
console.log('\nlargest files in the build:');
for (const n of bySize(files.keys()).slice(0, 12)) {
  const f = files.get(n);
  const allowed = BIG_ON_PURPOSE.some((re) => re.test(n));
  const state = allowed ? 'big on purpose' : check(n, f.gzip, LIMITS.largestChunk);
  console.log(`  ${n.padEnd(36)} ${kb(f.raw).padStart(8)} ${kb(f.gzip).padStart(8)} gzip  ${state}`);
}
if (over.length) {
  console.error(`\nbundle-size: over the limit\n- ${over.join('\n- ')}`);
  process.exit(1);
}
