/** Fixtures for the Chrome extension's tests: orbit-api with a network that must not be touched, and a paired student. */
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { type ApiDeps, type ApiEnv, makeApiHandler } from '../../functions/orbit-api/api.ts';
import { defaultHandlers, runTick } from '../../functions/orbit-worker/worker.ts';
import { APP, agentConfig, BASE, fakeNet, SECRET, signedInUser } from './agents.ts';
import type { TestDb } from './pglite.ts';

export const EXTENSION_ORIGIN = 'chrome-extension://pdmhkehonjlgilmpbggnljkhoihmific';

/** A member id as LinkedIn writes them, one per number. */
export const memberId = (n: number | string) => `ACoAA${String(n).padStart(30, '0')}`;

export function extensionApi(t: TestDb, over: Partial<ApiDeps> & { api?: Partial<ApiEnv> } = {}) {
  const { api, ...rest } = over;
  // any call outside is recorded and refused
  const net = fakeNet((c) => {
    throw new Error(`outside call: ${c.url}`);
  });
  const handler = makeApiHandler({
    env: {
      googleClientId: 'client-id-placeholder.apps.googleusercontent.com',
      googleClientSecret: 'client-secret-placeholder',
      googleRedirectUri: `${BASE}/auth/google/callback`,
      sessionSecret: SECRET,
      appUrl: APP,
      ...api,
    },
    db: t.db,
    fetch: net.fetch,
    take: memoryTake(),
    agent: agentConfig(net),
    ...rest,
  });
  const call = async <T = Record<string, unknown>>(
    path: string,
    token: string | undefined,
    body?: unknown,
    o: { origin?: string; method?: string } = {},
  ) => {
    const method = o.method ?? (body === undefined ? 'GET' : 'POST');
    const r = await handler(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(o.origin ? { origin: o.origin } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const raw = await r.text();
    return {
      status: r.status,
      headers: r.headers,
      body: (raw ? JSON.parse(raw) : undefined) as T & { error?: { code: string; message: string } },
    };
  };
  return { handler, call, net };
}
export type Call = ReturnType<typeof extensionApi>['call'];

/** A signed-in student with the extension connected. */
export async function paired(t: TestDb, call: Call, firstName = 'Maya') {
  const u = await signedInUser(t, { firstName });
  const code = (await call<{ code: string }>('/extension/pair', u.token, {})).body.code;
  const got = await call<{ token: string }>('/extension/token', undefined, { code, version: '1.0.0' });
  return { ...u, ext: got.body.token };
}

export async function refreshShares(t: TestDb, ...userIds: string[]) {
  for (const userId of userIds)
    await defaultHandlers({}).friend_shares_refresh!(
      { queue: 'orbit_score', msgId: 1, readCt: 1, kind: 'friend_shares_refresh', userId, payload: {} },
      { db: t.db, queue: null as never, now: () => new Date() },
    );
}

/** The two friends of each other on Orbit, sharing everyone. */
export async function befriend(
  t: TestDb,
  call: Call,
  a: { userId: string; token: string },
  b: { userId: string; token: string; email: string },
) {
  const inv = await call<{ code: string }>('/friends/invite', a.token, { email: b.email });
  await call('/friends/accept', b.token, { code: inv.body.code, mode: 'all' });
  await refreshShares(t, a.userId, b.userId);
}

/** Worker runs until nothing waits (each run takes one import job). */
export async function drain(t: TestDb, max = 12) {
  for (let i = 0; i < max; i++) {
    const s = await runTick({ db: t.db, handlers: defaultHandlers({}) });
    if (!s.processed) return;
  }
}
