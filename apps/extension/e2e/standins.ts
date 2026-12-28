/**
 * A LinkedIn and an Orbit of the tests' own. Nothing here or in the tests reaches the real ones: every request to
 * www.linkedin.com is answered from this file, Orbit is a small server on this machine, and the browser is started
 * unable to look up any other name.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ExtensionConnectionsRequest } from '@orbit/core/extension';
import type { BrowserContext, Route } from '@playwright/test';

export const EXTENSION_ID = 'pdmhkehonjlgilmpbggnljkhoihmific';
export const APP = 'http://orbit.test:4979';

/** a made-up member id, as long as LinkedIn's */
export const member = (n: number) => `ACoAA${String(n).padStart(24, '0')}`;

// ---- LinkedIn -----------------------------------------------------------------------------------------------------

const PEOPLE: Record<
  string,
  { name: string; headline: string; own?: boolean; mutual?: string; row?: string; id?: string }
> = {
  'ana-li': {
    name: 'Ana Li',
    headline: 'Investment Banking Analyst at Beacon Partners',
    mutual: 'Harris Rao, Mia Chen and 12 other mutual connections',
  },
  'bo-ek': {
    name: 'Bo Ek',
    headline: 'Software Engineer at Harbor',
    mutual: 'Harris Rao is a mutual connection',
  },
  'kim-oh': { name: 'Kim Oh', headline: 'Student at Stanford University', own: true },
  // the page names no one the two of them share, only how many
  'dana-lee': {
    name: 'Dana Lee',
    headline: 'Partner at Northstar Capital',
    mutual: '1 mutual connection',
    id: member(777_001),
  },
  'no-row': { name: 'Nora Row', headline: 'Nobody can press anything here', row: 'none' },
};

/** The page LinkedIn sends: the person's card with its row of buttons, a bar that sticks, posts, people at the side. */
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LinkedIn</title><style nonce="n">
* { box-sizing: border-box; }
html { --bg: #f4f2ee; --card: #fff; --ink: rgba(0,0,0,.9); --soft: rgba(0,0,0,.6); --line: rgba(0,0,0,.6); --blue: #0a66c2; --on: #fff; }
html.theme--dark { --bg: #000; --card: #1b1f23; --ink: rgba(255,255,255,.9); --soft: rgba(255,255,255,.6); --line: rgba(255,255,255,.6); --blue: #71b7fb; --on: #000; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/1.4 -apple-system, system-ui, "Segoe UI", sans-serif; }
button, a.btn { all: unset; cursor: pointer; }
svg { display: none; }
span { letter-spacing: 0; }
header { position: sticky; top: 0; height: 52px; background: var(--card); z-index: 5; display: flex; gap: 24px; align-items: center; padding: 0 24px; }
.stuck { position: fixed; top: 52px; left: 0; right: 0; background: var(--card); padding: 8px 24px; display: none; gap: 8px; z-index: 4; }
.scrolled .stuck { display: flex; }
.wrap { max-width: 1128px; margin: 24px auto; padding: 0 16px; display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 24px; }
@media (max-width: 800px) { .wrap { grid-template-columns: minmax(0, 1fr); } aside { display: none; } }
section { background: var(--card); border-radius: 8px; margin-bottom: 8px; overflow: hidden; }
section > button { margin: 0 24px 24px; }
.cover { height: 160px; background: #a0b4b7; } .body { padding: 0 24px 24px; }
.face { width: 152px; height: 152px; border-radius: 50%; border: 4px solid var(--card); margin-top: -100px; background: #c9b8a8; display: block; }
h1 { font-size: 24px; font-weight: 600; margin: 12px 0 0; display: inline; } h2 { font-size: 20px; margin: 0; padding: 24px; }
.hl { font-size: 16px; } .soft { color: var(--soft); } .soft a, .mut { color: var(--soft); text-decoration: none; }
.row { display: flex; margin-top: 12px; }
.pill { display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 16px; border-radius: 1600px; font-size: 16px; font-weight: 600; white-space: nowrap; margin-right: 8px; }
.main { background: var(--blue); color: var(--on); } .line { box-shadow: inset 0 0 0 1px var(--line); color: var(--soft); }
.drop { position: relative; display: inline-flex; } .menu { display: none; }
.tall { height: 1600px; }
</style></head><body><header><a href="/feed/">Home</a><button aria-label="More">More</button></header><div id="app"></div>
<script nonce="n">
const PEOPLE = ${JSON.stringify(PEOPLE)};
const params = new URLSearchParams(location.search);
if (params.get('theme') === 'dark') document.documentElement.classList.add('theme--dark');
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...kids); return e; };
const pill = (kind, label, text) => el('button', { class: 'pill ' + kind, 'aria-label': label }, el('span', {}, text));
function card(slug) {
  const p = PEOPLE[slug];
  const actions = el('div', { class: 'row' });
  if (p.own) actions.append(pill('main', 'Open to', 'Open to'), pill('line', 'Add profile section', 'Add profile section'), el('div', { class: 'drop' }, pill('line', 'More actions', 'More')));
  else if (p.row !== 'none') actions.append(pill('main', 'Message ' + p.name, 'Message'), pill('line', 'Follow ' + p.name, 'Follow'),
    el('div', { class: 'drop' }, pill('line', 'More actions', 'More'), el('div', { class: 'menu', 'aria-hidden': 'true' }, el('div', { role: 'button' }, 'Report / Block'))));
  const body = el('div', { class: 'body' }, el('span', { class: 'face' }), el('h1', {}, p.name), ' ', el('span', { class: 'soft' }, p.own ? '' : '· 2nd'),
    el('div', { class: 'hl' }, p.headline),
    el('div', { class: 'soft' }, el('span', {}, 'Boston, Massachusetts'), ' · ', el('a', { href: '/in/' + slug + '/overlay/contact-info/' }, 'Contact info')));
  if (p.mutual) body.append(el('a', { class: 'mut', href: '/search/results/people/' + (p.id ? '?connectionOf=' + encodeURIComponent(JSON.stringify([p.id])) : '') }, p.mutual));
  body.append(actions);
  const post = el('section', {}, el('h2', {}, 'Activity'), pill('line', 'More', 'More'), el('div', { class: 'tall' }));
  return [el('div', { class: 'stuck' }, el('h2', {}, p.name), pill('main', 'Message', 'Message'), pill('line', 'More actions', 'More')),
    el('div', { class: 'wrap' }, el('main', {}, el('section', { id: 'card' }, el('div', { class: 'cover' }), body), post), el('aside', {}, el('section', {}, el('h2', {}, 'People you may know'), pill('line', 'More', 'More'))))];
}
function draw() {
  const m = location.pathname.match(/^\\/in\\/([^/]+)/);
  const app = document.getElementById('app');
  if (!m) { app.replaceChildren(el('main', {}, el('section', {}, el('h2', {}, 'Feed'), pill('line', 'More', 'More')))); document.title = 'Feed | LinkedIn'; return; }
  app.replaceChildren(...card(decodeURIComponent(m[1])));
  document.title = PEOPLE[m[1]].name + ' | LinkedIn';
}
window.redraw = draw;
/* the address first, the page a moment later, as LinkedIn does it */
window.go = (path) => { history.pushState(null, '', path); setTimeout(draw, 250); };
addEventListener('popstate', () => setTimeout(draw, 100));
addEventListener('scroll', () => document.body.classList.toggle('scrolled', scrollY > 400));
setTimeout(draw, 150);
</script></body></html>`;

export class LinkedIn {
  people = Array.from({ length: 230 }, (_, i) => i);
  /** the paths asked of LinkedIn's data, with their headers */
  asked: { path: string; headers: Record<string, string>; at: number }[] = [];
  /** answers the next list requests get instead of the list */
  trouble: ('429' | '500' | 'signin' | 'odd' | 'down')[] = [];
  /** list requests from this place on wait until it is lifted */
  hold = Number.POSITIVE_INFINITY;
  /** names for some of them; the rest are "Person Number n" */
  named: Record<number, { firstName: string; lastName: string; slug: string }> = {};
  me = 'ACoAAKIM0001aaaaaaaaaaaaaaaaaa';

  async attach(context: BrowserContext) {
    await context.addCookies([
      { name: 'JSESSIONID', value: '"ajax:4242"', domain: 'www.linkedin.com', path: '/', secure: true },
      {
        name: 'li_at',
        value: 'the-secret-session',
        domain: 'www.linkedin.com',
        path: '/',
        secure: true,
        httpOnly: true,
      },
    ]);
    await context.route('https://www.linkedin.com/**', (r) => this.answer(r));
  }

  lists() {
    return this.asked.filter((a) => a.path.includes('/connections'));
  }

  private async answer(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/voyager/')) {
      return route.fulfill({
        contentType: 'text/html',
        body: PAGE,
        // as strict as a page can be: the button must need nothing of it
        headers: {
          'content-security-policy':
            "default-src 'none'; script-src 'nonce-n'; style-src 'nonce-n'; connect-src 'self'; img-src https:; require-trusted-types-for 'script'",
        },
      });
    }
    this.asked.push({ path: url.pathname + url.search, headers: await req.allHeaders(), at: Date.now() });
    if (url.pathname === '/voyager/api/me') {
      const urn = `urn:li:fs_miniProfile:${this.me}`;
      return route.fulfill({
        json: {
          data: { plainId: 7, '*miniProfile': urn },
          included: [{ entityUrn: urn, publicIdentifier: 'kim-oh', firstName: 'Kim', lastName: 'Oh' }],
        },
      });
    }
    const start = Number(url.searchParams.get('start'));
    while (start >= this.hold) await new Promise((r) => setTimeout(r, 20));
    const trouble = this.trouble.shift();
    if (trouble === 'down') return route.abort('failed');
    if (trouble === 'signin')
      return route.fulfill({ status: 302, headers: { location: 'https://www.linkedin.com/login' } });
    if (trouble === 'odd') return route.fulfill({ json: { data: { something: 'else' } } });
    if (trouble) return route.fulfill({ status: Number(trouble), body: 'no' });

    const rows = this.people.slice(start, start + Number(url.searchParams.get('count')));
    return route.fulfill({
      json: {
        data: {
          '*elements': rows.map((n) => `urn:li:fsd_connection:${member(n)}`),
          paging: { start, count: 40, links: [] },
        },
        included: rows.flatMap((n) => [
          {
            $type: 'com.linkedin.voyager.dash.relationships.Connection',
            entityUrn: `urn:li:fsd_connection:${member(n)}`,
            createdAt: Date.UTC(2026, 10, 1) - n * 86_400_000,
            connectedMember: `urn:li:fsd_profile:${member(n)}`,
            '*connectedMemberResolutionResult': `urn:li:fsd_profile:${member(n)}`,
          },
          {
            $type: 'com.linkedin.voyager.dash.identity.profile.Profile',
            entityUrn: `urn:li:fsd_profile:${member(n)}`,
            publicIdentifier: this.named[n]?.slug ?? `person-${n}`,
            firstName: this.named[n]?.firstName ?? 'Person',
            lastName: this.named[n]?.lastName ?? `Number ${n}`,
            headline: `Analyst ${n}`,
          },
        ]),
      },
    });
  }
}

// ---- Orbit --------------------------------------------------------------------------------------------------------

/** The web app's connect page, as far as the extension can tell. */
const CONNECT = `<!doctype html><title>Orbit</title><button id="connect">Connect</button><button id="import">Import</button><pre id="out"></pre><script>
const say = (m) => chrome.runtime.sendMessage('${EXTENSION_ID}', m, (r) => { document.getElementById('out').textContent = JSON.stringify(r ?? chrome.runtime.lastError); });
document.getElementById('connect').onclick = () => say({ type: 'orbit:connect', code: 'code-' + (new URLSearchParams(location.search).get('code') ?? 'good') });
document.getElementById('import').onclick = () => say({ type: 'orbit:import' });
say({ type: 'orbit:hello' });
</script>`;

export class Orbit {
  /** everything asked of the server, in order */
  asked: { route: string; auth?: string; body?: unknown }[] = [];
  had = new Set<string>();
  token = 'oext_test-token';
  /** what the server says to any token from now on */
  refuse = false;
  importError?: string;
  private server!: Server;

  async start(): Promise<number> {
    this.server = createServer((req, res) => {
      const url = new URL(req.url!, APP);
      if (!url.pathname.startsWith('/api/')) {
        res.setHeader('content-type', 'text/html');
        return res.end(url.pathname === '/extension' ? CONNECT : '<title>Orbit</title>');
      }
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        const route = url.pathname.slice('/api'.length);
        const body = raw ? JSON.parse(raw) : undefined;
        this.asked.push({ route, auth: req.headers.authorization, body });
        const [status, json] = this.answer(route, req.headers.authorization, body);
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(json === undefined ? undefined : JSON.stringify(json));
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return (this.server.address() as AddressInfo).port;
  }
  stop() {
    this.server.closeAllConnections();
    this.server.close();
  }

  to(route: string) {
    return this.asked.filter((a) => a.route === route);
  }

  private answer(route: string, auth: string | undefined, body: unknown): [number, unknown] {
    const error = (status: number, code: string): [number, unknown] => [
      status,
      { error: { code, message: code } },
    ];
    if (route === '/extension/token') {
      return (body as { code: string }).code === 'code-good'
        ? [200, { token: this.token, userId: 'u1' }]
        : error(400, 'bad_code');
    }
    if (this.refuse || auth !== `Bearer ${this.token}`) return error(401, 'unauthorized');
    const me = { id: 'u1', displayName: 'Ana Li', firstName: 'Ana', strength: 0, inOrbit: false };
    switch (route) {
      case '/extension/state':
        return [
          200,
          {
            user: { id: 'u1', name: 'Kim Oh', firstName: 'Kim' },
            network: { connections: this.had.size, from: this.had.size ? 'extension' : null, waiting: 0 },
            friends: 3,
            reader: { on: true, gapMs: [0, 0], batch: 40, max: 10_000 },
          },
        ];
      case '/extension/lookup':
        return [200, { target: me, routes: [], people: {} }];
      case '/extension/ask':
        return [200, { at: new Date().toISOString() }];
      case '/extension/connections': {
        if (this.importError) return error(409, this.importError);
        const { connections } = body as ExtensionConnectionsRequest;
        const known = connections.filter((c) => this.had.has(c.memberId)).length;
        for (const c of connections) this.had.add(c.memberId);
        return [200, { queued: connections.length - known, known }];
      }
      case '/extension/signout':
        return [204, undefined];
      default:
        return error(404, 'not_found');
    }
  }
}
