/*
 * Orbit's service worker: what makes opening Orbit again fast.
 *
 * The site's host lets a browser keep any file for ten minutes only. The app's own files carry a fingerprint of their
 * content in their name (assets/index-Ab12.js), so one that was downloaded once never changes: this worker keeps them
 * and answers from this device. index.html is always asked for from the network first, because it names the files of
 * the live version; when the network takes too long, or there is none, the page kept from last time opens instead.
 *
 * It touches nothing else. Orbit's servers, Google, any other address, any request that is not a plain read, and the
 * page's own check for a new version (/?v=...) all go to the network as if this file did not exist.
 *
 * TO SWITCH IT OFF for everyone: set OFF to true and deploy. Browsers look for a new sw.js by themselves when Orbit
 * opens; the new one deletes what was kept and removes itself. Do not delete this file to switch it off: a browser that
 * already has the worker would keep it.
 */
const OFF = false;

const FILES = 'orbit-files-1';
const PAGE = 'orbit-page-1';
/** how long an opening waits for the network before the kept page is shown */
const PAGE_WAIT_MS = 700;
/** a reload is asked for to get something newer: it waits longer */
const RELOAD_WAIT_MS = 5000;
/** files of versions gone by are let go, oldest first, once there are more than this */
const MOST_FILES = 900;
const KEEP_FILES = 600;

const root = new URL(self.registration.scope);
const assets = `${root.pathname}assets/`;
/** plain pages that live beside the app, each a file of its own */
const PLAIN = ['about', 'privacy', 'terms', 'claude', 'auth/google', 'demo-faces', 'logos'].map(
  (p) => root.pathname + p,
);

self.addEventListener('install', () => {
  // nothing here depends on the version a tab runs (a kept file never changes), so the new worker takes over at once
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const mine = OFF ? [] : [FILES, PAGE];
      for (const name of await caches.keys())
        if (name.startsWith('orbit-') && !mine.includes(name)) await caches.delete(name);
      if (OFF) await self.registration.unregister();
      else await self.clients.claim();
    })(),
  );
});

/** Keep a file that really is one: a missing file is answered by the host with a page, and is never kept as a script. */
async function keep(url, res) {
  if (!res.ok || res.type !== 'basic' || /text\/html/.test(res.headers.get('content-type') || '')) return;
  try {
    await (await caches.open(FILES)).put(url, res);
  } catch {
    // no room left: the app runs from the network as before
  }
}

const isAsset = (url) => url.origin === root.origin && url.pathname.startsWith(assets) && !url.search;

/** An address the app draws itself, as against a file or one of the plain pages. */
function isAppPage(url) {
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return false;
  if (PLAIN.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return false;
  return !/\.[a-z0-9]+$/i.test(url.pathname);
}

async function file(e, url) {
  const kept = await caches.match(url.href, { cacheName: FILES }).catch(() => undefined);
  if (kept) return kept;
  const res = await fetch(e.request);
  e.waitUntil(keep(url.href, res.clone()));
  return res;
}

async function dropOldFiles() {
  const cache = await caches.open(FILES);
  const names = await cache.keys();
  if (names.length > MOST_FILES)
    for (const old of names.slice(0, names.length - KEEP_FILES)) await cache.delete(old);
}

async function page(e) {
  // every address of the app is the same page; asked for by the root, the host answers it as a page and not as "404"
  const reload = e.request.cache !== 'default';
  const live = fetch(root.href, { cache: reload ? 'no-cache' : 'default', credentials: 'same-origin' }).then(
    async (res) => {
      if (!res.ok || res.redirected) return res;
      const copy = res.clone();
      e.waitUntil(
        (async () => {
          await (await caches.open(PAGE)).put(root.href, copy);
          await dropOldFiles();
        })().catch(() => undefined),
      );
      return res;
    },
  );
  e.waitUntil(live.catch(() => undefined));
  const kept = await caches.match(root.href, { cacheName: PAGE }).catch(() => undefined);
  if (!kept) return live.then((res) => (res.ok ? res : fetch(e.request)));
  const late = new Promise((done) => setTimeout(done, reload ? RELOAD_WAIT_MS : PAGE_WAIT_MS));
  const res = await Promise.race([live.catch(() => undefined), late]);
  return res?.ok ? res : kept;
}

if (!OFF)
  self.addEventListener('fetch', (e) => {
    if (e.request.method !== 'GET') return;
    const url = new URL(e.request.url);
    if (isAsset(url)) e.respondWith(file(e, url));
    else if (e.request.mode === 'navigate' && isAppPage(url)) e.respondWith(page(e));
  });

/** The page tells the worker what it had already downloaded before the worker was there, so the next opening has it. */
self.addEventListener('message', (e) => {
  const files = e.data?.type === 'keep' && Array.isArray(e.data.files) ? e.data.files.slice(0, 400) : [];
  if (OFF || !files.length) return;
  e.waitUntil(
    (async () => {
      const cache = await caches.open(FILES);
      for (const f of files) {
        const url = new URL(String(f), root);
        if (!isAsset(url) || (await cache.match(url.href))) continue;
        const res = await fetch(url.href).catch(() => undefined);
        if (res) await keep(url.href, res);
      }
      if (!(await caches.match(root.href, { cacheName: PAGE }))) {
        const res = await fetch(root.href).catch(() => undefined);
        if (res?.ok && !res.redirected) await (await caches.open(PAGE)).put(root.href, res);
      }
    })().catch(() => undefined),
  );
});
