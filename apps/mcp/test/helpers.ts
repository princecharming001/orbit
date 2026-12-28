import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { decideRequest } from '../../../supabase/functions/_shared/connect/apps.ts';
import { noSpendEnv, noSpendFetch } from '../../../supabase/functions/_shared/connect/noSpend.ts';
import { memoryTake } from '../../../supabase/functions/_shared/ratelimit.ts';
import { ALL_KEYS, agentConfig, fakeNet, SECRET } from '../../../supabase/tests/helpers/agents.ts';
import type { TestDb } from '../../../supabase/tests/helpers/pglite.ts';
import type { Deps } from '../src/deps.ts';
import { makeHttp } from '../src/http.ts';

export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
export const APP_URL = 'https://tryorbit.today';

export interface Running {
  deps: Deps;
  server: Server;
  net: ReturnType<typeof fakeNet>;
  logs: Record<string, unknown>[];
  /** paid providers something tried to call */
  refused: string[];
  clock: { offset: number };
  settle(): Promise<void>;
  stop(): Promise<void>;
}

/** The connector on a free port, on a test database, with every paid key taken out as in production. */
export async function start(t: TestDb, net = fakeNet(), over: Partial<Deps> = {}): Promise<Running> {
  const logs: Record<string, unknown>[] = [];
  const refused: string[] = [];
  const work = new Set<Promise<unknown>>();
  const clock = { offset: 0 };
  const now = () => new Date(Date.now() + clock.offset);
  const agent = agentConfig(net, noSpendEnv(ALL_KEYS));
  const deps: Deps = {
    db: t.db,
    url: 'http://127.0.0.1:0',
    appUrl: APP_URL,
    cookieSecret: SECRET,
    api: { sessionSecret: SECRET, unipileKey: ALL_KEYS.unipileKey, unipileBase: ALL_KEYS.unipileBase },
    agent: { ...agent, fetch: noSpendFetch(net.fetch, (h) => refused.push(h)) },
    take: memoryTake(() => now().getTime()),
    salt: 'test',
    now,
    behind: (p) => {
      const kept = p
        .catch((e) => logs.push({ step: 'behind', error: String(e) }))
        .finally(() => work.delete(kept));
      work.add(kept);
    },
    log: (l) => logs.push(l),
    ...over,
  };
  // the address is part of every token, so the port has to be known first
  const probe = (await import('node:http')).createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  deps.url = `http://127.0.0.1:${port}`;
  const server = makeHttp(deps);
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const settle = async () => {
    while (work.size) await Promise.all([...work]);
  };
  return {
    deps,
    server,
    net,
    logs,
    refused,
    clock,
    settle,
    stop: async () => {
      await settle();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

export class Browser {
  readonly jar = new Map<string, { value: string; path: string }>();

  async get(url: string) {
    const u = new URL(url);
    const cookie = [...this.jar]
      .filter(([, c]) => u.pathname === c.path || u.pathname.startsWith(c.path.replace(/\/?$/, '/')))
      .map(([k, c]) => `${k}=${c.value}`)
      .join('; ');
    const r = await fetch(u, { redirect: 'manual', headers: { cookie } });
    for (const c of r.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(/;\s*/);
      const [k, ...v] = pair!.split('=');
      const path = attrs.find((a) => /^path=/i.test(a))?.slice(5) ?? '/';
      if (v.join('=')) this.jar.set(k!, { value: v.join('='), path });
      else this.jar.delete(k!);
    }
    return { status: r.status, location: r.headers.get('location') ?? undefined, text: await r.text() };
  }
}

export async function register(r: Running, redirect = CLAUDE_CALLBACK, name = 'Claude') {
  const res = await fetch(`${r.deps.url}/reg`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  if (res.status !== 201) throw new Error(`register ${res.status} ${await res.text()}`);
  return ((await res.json()) as { client_id: string }).client_id;
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
  scope: string;
  expires_in: number;
}

export async function token(r: Running, body: Record<string, string>) {
  const res = await fetch(`${r.deps.url}/token`, { method: 'POST', body: new URLSearchParams(body) });
  return { status: res.status, body: (await res.json()) as Tokens & { error?: string } };
}

/** Starts a sign-in as an assistant would, up to Orbit's own page. */
export async function begin(
  r: Running,
  o: {
    redirect?: string;
    scope?: string | null;
    clientId?: string;
    browser?: Browser;
    resource?: string;
  } = {},
) {
  const redirect = o.redirect ?? CLAUDE_CALLBACK;
  const clientId = o.clientId ?? (await register(r, redirect));
  const verifier = randomBytes(32).toString('base64url');
  const browser = o.browser ?? new Browser();
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirect,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'st4te',
    resource: o.resource ?? `${r.deps.url}/mcp`,
  });
  if (o.scope !== null) q.set('scope', o.scope ?? 'read draft send offline_access');
  const first = await browser.get(`${r.deps.url}/auth?${q}`);
  if (!first.location) return { browser, clientId, verifier, redirect, first, uid: '' };
  const second = await browser.get(new URL(first.location, r.deps.url).href);
  const uid = new URL(second.location ?? 'x:').searchParams.get('request') ?? '';
  return { browser, clientId, verifier, redirect, first, second, uid };
}

/** Follows the browser from the student's answer back to the app; the address it ends at. */
export async function finish(r: Running, browser: Browser, uid: string, ticket: string) {
  let next = `${r.deps.url}/connect/i/${uid}/finish?ticket=${ticket}`;
  for (let i = 0; i < 5; i++) {
    const step = await browser.get(next);
    if (!step.location) return { status: step.status, text: step.text };
    next = new URL(step.location, r.deps.url).href;
    if (!next.startsWith(r.deps.url)) return { url: new URL(next) };
  }
  throw new Error('too many redirects');
}

/** The whole sign-in, for a student who says yes. */
export async function connect(
  r: Running,
  userId: string,
  o: Parameters<typeof begin>[1] = {},
): Promise<Tokens & { clientId: string }> {
  const b = await begin(r, o);
  const { ticket } = await decideRequest(r.deps.db, userId, b.uid, true, r.deps.now());
  const end = await finish(r, b.browser, b.uid, ticket);
  const code = end.url?.searchParams.get('code');
  if (!code) throw new Error(`no code: ${end.url ?? `${end.status} ${end.text}`}`);
  const t = await token(r, {
    grant_type: 'authorization_code',
    client_id: b.clientId,
    code,
    redirect_uri: b.redirect,
    code_verifier: b.verifier,
    resource: o.resource ?? `${r.deps.url}/mcp`,
  });
  if (t.status !== 200) throw new Error(`token ${t.status} ${JSON.stringify(t.body)}`);
  return { ...t.body, clientId: b.clientId };
}

export interface CallResult {
  text: string;
  card?: Record<string, never> & Record<string, unknown>;
  isError: boolean;
}

/** An assistant connected with a token. `era` picks the newer or the older protocol. */
export async function assistant(r: Running, accessToken: string, era: 'new' | 'old' = 'new') {
  const client = new Client(
    { name: 'test', version: '1' },
    era === 'new' ? { versionNegotiation: { mode: 'auto' } } : {},
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${r.deps.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    }),
  );
  return {
    client,
    async call(name: string, args: Record<string, unknown> = {}): Promise<CallResult> {
      const out = await client.callTool({ name, arguments: args });
      const content = out.content as { type: string; text?: string }[];
      return {
        text: content.map((x) => x.text ?? '').join('\n'),
        card: out._meta?.['orbit/card'] as CallResult['card'],
        isError: out.isError === true,
      };
    },
  };
}
