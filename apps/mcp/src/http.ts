/**
 * The web server: sign-in, the MCP endpoint, a health check, and the addresses clients look for before they sign in.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { clientIp } from '../../../supabase/functions/_shared/origins.ts';
import { ipBuckets } from '../../../supabase/functions/_shared/ratelimit.ts';
import { callerOf } from './auth.ts';
import { sha256Hex } from './db.ts';
import type { Deps } from './deps.ts';
import { finishInteraction, makeProvider, resourceOf, SCOPE, startInteraction } from './oauth/provider.ts';
import { page } from './page.ts';
import { makeMcp } from './server.ts';

const MAX_BODY = 1_000_000;
/** Sign-in requests a minute from one address. Claude's and ChatGPT's servers each come from a few, so it is high. */
const SIGN_IN_PER_MINUTE = 1200;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers':
    'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, last-event-id',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id',
  'access-control-max-age': '86400',
};

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...CORS, ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (Number(req.headers['content-length'] ?? 0) > 8 * MAX_BODY) return undefined;
  const parts: Buffer[] = [];
  let size = 0;
  // what is over the limit is read and dropped, up to a point: hung up on, the sender would never see why
  for await (const p of req) {
    size += (p as Buffer).length;
    if (size > 8 * MAX_BODY) return undefined;
    if (size <= MAX_BODY) parts.push(p as Buffer);
  }
  return size > MAX_BODY ? undefined : Buffer.concat(parts);
}

function headersOf(req: IncomingMessage): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(req.headers))
    if (v !== undefined && !k.startsWith(':')) h.set(k, Array.isArray(v) ? v.join(', ') : v);
  return h;
}

export function makeHttp(deps: Deps): Server {
  const provider = makeProvider(deps);
  const signIn = provider.callback();
  const mcp = makeMcp(deps);
  const resource = resourceOf(deps);
  const metadata = `${deps.url}/.well-known/oauth-protected-resource/mcp`;

  async function answerMcp(req: IncomingMessage, res: ServerResponse) {
    const caller = await callerOf(deps, req.headers.authorization ?? null);
    if (!caller) {
      const had = !!req.headers.authorization;
      return json(
        res,
        401,
        { error: had ? 'invalid_token' : 'unauthorized' },
        {
          'www-authenticate': `Bearer ${had ? 'error="invalid_token", ' : ''}resource_metadata="${metadata}", scope="${SCOPE} offline_access"`,
        },
      );
    }
    // each request stands alone, so there is nothing to listen to or to end
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
    const body = await readBody(req);
    if (!body) return json(res, 413, { error: 'too_large' }, { connection: 'close' });
    const stop = new AbortController();
    res.on('close', () => stop.abort());
    const out = await mcp.fetch(
      new Request(resource, {
        method: req.method,
        headers: headersOf(req),
        body: body as BodyInit,
        signal: stop.signal,
      }),
      {
        authInfo: { token: 'checked', clientId: caller.clientId, scopes: caller.scopes, extra: { caller } },
      },
    );
    res.writeHead(out.status, { ...Object.fromEntries(out.headers), ...CORS });
    if (!out.body) return res.end();
    const stream = Readable.fromWeb(out.body as Parameters<typeof Readable.fromWeb>[0]);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  async function limited(req: IncomingMessage): Promise<boolean> {
    // the address the platform says, never one the caller typed
    const said = clientIp({ headers: headersOf(req) });
    const ip = said === 'unknown' ? (req.socket.remoteAddress ?? '') : said;
    const visitor = (await sha256Hex(`${deps.salt}:${ip}`)).slice(0, 32);
    const verdict = await deps.take(ipBuckets('mcpauth', visitor, deps.now(), SIGN_IN_PER_MINUTE));
    return !verdict.allowed;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', deps.url);
    } catch {
      return json(res, 400, { error: 'bad_request' });
    }
    const path = url.pathname.replace(/(.)\/+$/, '$1');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      return res.end();
    }
    if (path === '/healthz') {
      await deps.db.sql`select 1`;
      return json(res, 200, { ok: true });
    }
    if (path === '/mcp') return answerMcp(req, res);
    if (
      path === '/.well-known/oauth-protected-resource' ||
      path === '/.well-known/oauth-protected-resource/mcp'
    )
      return json(
        res,
        200,
        {
          resource,
          authorization_servers: [deps.url],
          scopes_supported: [...SCOPE.split(' '), 'offline_access'],
          bearer_methods_supported: ['header'],
          resource_name: 'Orbit',
          resource_documentation: `${deps.appUrl}/claude`,
          resource_policy_uri: `${deps.appUrl}/privacy`,
        },
        { 'cache-control': 'public, max-age=300' },
      );
    if (path === '/.well-known/openai-apps-challenge' && deps.openaiChallenge) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(deps.openaiChallenge);
    }
    if (path === '/') {
      res.writeHead(302, { location: `${deps.appUrl}/claude` });
      return res.end();
    }
    if (await limited(req)) return json(res, 429, { error: 'slow_down' }, { 'retry-after': '30' });
    const step = /^\/connect\/i\/([A-Za-z0-9_-]{10,100})(\/finish)?$/.exec(path);
    if (step && req.method === 'GET') {
      const [, uid, finish] = step;
      return finish
        ? finishInteraction(deps, provider, uid!, url.searchParams.get('ticket') ?? '', req, res)
        : startInteraction(deps, provider, uid!, req, res);
    }
    // an app that asks for nothing in particular is asking for what Orbit offers
    if (path === '/auth' && !url.searchParams.get('scope')) {
      url.searchParams.set('scope', `${SCOPE} offline_access`);
      req.url = url.pathname + url.search;
    }
    // some apps look for the sign-in's description under the endpoint's own path
    if (path === '/.well-known/oauth-authorization-server/mcp')
      req.url = '/.well-known/oauth-authorization-server';
    // the library writes its addresses from what the caller says this server is called: it is told instead
    req.headers.host = new URL(deps.url).host;
    delete req.headers['x-forwarded-host'];
    if (deps.url.startsWith('https://')) req.headers['x-forwarded-proto'] = 'https';
    return signIn(req, res);
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      deps.log({ step: 'http_error', error: e instanceof Error ? e.name : 'error' });
      if (res.headersSent) return res.destroy();
      res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page('Something went wrong', 'Try again in a moment.'));
    });
  });
}
