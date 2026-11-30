/**
 * POST /client-error (launch audit item 3, the server half): a browser's crash report, taken without a session,
 * cut short, scrubbed, counted tightly per network, always answered 204, and written as the request's one log line
 * with `kind: 'client_error'`. Nothing is stored.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LogLine, makeLogger } from '../../functions/_shared/http.ts';
import { memoryTake } from '../../functions/_shared/ratelimit.ts';
import { makeApiHandler } from '../../functions/orbit-api/api.ts';
import {
  CLIENT_ERROR_MAX_BYTES,
  CLIENT_ERROR_PER_DAY,
  CLIENT_ERROR_PER_MINUTE,
  parseClientError,
  scrubText,
} from '../../functions/orbit-api/clientError.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const BASE = 'https://ref.supabase.co/functions/v1/orbit-api';
const APP = 'https://tryorbit.today';
const SECRET = 'c2Vzc2lvbi1zZWNyZXQtcGxhY2Vob2xkZXItMzItYnl0ZXMhIQ==';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

function harness(over: { db?: boolean; clock?: () => Date } = {}) {
  const lines: LogLine[] = [];
  const handler = makeApiHandler({
    env: { sessionSecret: SECRET, appUrl: APP },
    db: over.db === false ? undefined : t.db,
    take: memoryTake(() => (over.clock ?? (() => new Date()))().getTime()),
    now: over.clock,
    log: makeLogger('salt', (l) => lines.push(JSON.parse(l) as LogLine)),
  });
  const post = (body: unknown, init: { ip?: string; origin?: string | null; raw?: string } = {}) => {
    const headers = new Headers({ 'content-type': 'application/json', 'user-agent': 'TestBrowser/1.0' });
    if (init.origin !== null) headers.set('origin', init.origin ?? APP);
    headers.set('cf-connecting-ip', init.ip ?? '203.0.113.7');
    return handler(
      new Request(`${BASE}/client-error`, {
        method: 'POST',
        headers,
        body: init.raw ?? JSON.stringify(body),
      }),
    );
  };
  const reports = () => lines.filter((l) => l.kind === 'client_error');
  return { handler, post, lines, reports };
}

const REPORT = {
  name: 'TypeError',
  message: "Cannot read properties of undefined (reading 'map')",
  stack: [
    'at PeopleList (https://tryorbit.today/assets/index-DkJ3h2Lq.js:412:1880)',
    'at renderWithHooks (https://tryorbit.today/assets/index-DkJ3h2Lq.js:38:2011)',
  ],
  route: '/people',
  build: '2026-11-30.b2c8b8e',
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36',
};

describe('POST /client-error', () => {
  it('takes a report with no session, answers 204 with nothing, and writes one log line of kind client_error', async () => {
    const k = harness();
    const r = await k.post(REPORT);
    expect(r.status).toBe(204);
    expect(await r.text()).toBe('');
    // the site may read the answer: the same CORS as every other route
    expect(r.headers.get('access-control-allow-origin')).toBe(APP);
    expect(r.headers.get('x-request-id')).toBeTruthy();
    // one line for the request, and it is the report
    expect(k.lines).toHaveLength(1);
    expect(k.lines[0]).toMatchObject({
      fn: 'orbit-api',
      route: '/client-error',
      kind: 'client_error',
      status: 204,
      client: {
        name: 'TypeError',
        message: "Cannot read properties of undefined (reading 'map')",
        stack: REPORT.stack,
        route: '/people',
        build: '2026-11-30.b2c8b8e',
        ua: REPORT.userAgent,
      },
    });
    // no user and no address is on the line
    expect(k.lines[0]!.user_id_hash).toBeUndefined();
    expect(JSON.stringify(k.lines[0])).not.toContain('203.0.113.7');
  });

  it('answers the preflight for the site and refuses another origin, as the other routes do', async () => {
    const k = harness();
    const pre = await k.handler(
      new Request(`${BASE}/client-error`, {
        method: 'OPTIONS',
        headers: { origin: APP, 'access-control-request-headers': 'content-type' },
      }),
    );
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe(APP);
    expect(pre.headers.get('access-control-allow-methods')).toContain('POST');
    const evil = await k.post(REPORT, { origin: 'https://evil.test' });
    expect(evil.status).toBe(403);
    expect(k.reports()).toHaveLength(0);
    // a GET is not a report
    const get = await k.handler(new Request(`${BASE}/client-error`, { headers: { origin: APP } }));
    expect(get.status).toBe(405);
  });

  it('works before the database or the session secret is set up', async () => {
    const lines: LogLine[] = [];
    const bare = makeApiHandler({
      env: {},
      db: undefined,
      log: makeLogger('salt', (l) => lines.push(JSON.parse(l) as LogLine)),
    });
    const r = await bare(
      new Request(`${BASE}/client-error`, {
        method: 'POST',
        headers: { origin: APP, 'content-type': 'application/json' },
        body: JSON.stringify(REPORT),
      }),
    );
    expect(r.status).toBe(204);
    expect(lines.filter((l) => l.kind === 'client_error')).toHaveLength(1);
  });

  it('stores nothing: no table holds the report', async () => {
    const k = harness();
    const before = await t.db.sql<{ n: number }>`select count(*)::int as n from orbit.audit_log`;
    await k.post({ ...REPORT, message: 'a very particular marker 7781' });
    const after = await t.db.sql<{ n: number }>`select count(*)::int as n from orbit.audit_log`;
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(k.reports()).toHaveLength(1);
  });

  it('scrubs addresses, tokens, ids and the query part of links again on the server', async () => {
    const k = harness();
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
    await k.post({
      name: 'Error',
      message: `Failed for maya.chen@example.com with Bearer ${jwt} and api_key=abcd1234efgh5678 at +1 (415) 555-0134`,
      stack: [
        'at load (https://tryorbit.today/assets/index-DkJ3h2Lq.js:1:2?token=supersecretvalue&email=maya%40example.com)',
        `at person 0b9d6f0e-4c1a-4f6e-9d3a-2f1c5e7a8b90 key sk-ant-placeholder-1234567890abcdef`,
      ],
      route: '/people/0b9d6f0e-4c1a-4f6e-9d3a-2f1c5e7a8b90?q=maya+chen#notes',
      build: 'b2c8b8e',
      userAgent: 'TestBrowser/1.0',
    });
    const [line] = k.reports();
    const text = JSON.stringify(line!.client);
    for (const leak of [
      'maya',
      'example.com',
      jwt,
      'eyJ',
      'abcd1234efgh5678',
      '555-0134',
      'supersecretvalue',
      '0b9d6f0e',
      'sk-ant',
      'notes',
    ])
      expect(text).not.toContain(leak);
    expect(line!.client).toMatchObject({
      message: 'Failed for [email] with Bearer [token] and api_key=[redacted] at [number]',
      route: '/people/[id]',
      stack: ['at load (https://tryorbit.today/assets/index-DkJ3h2Lq.js:1:2)', 'at person [id] key [token]'],
    });
  });

  it('keeps what makes an error readable', () => {
    expect(
      scrubText('Minified React error #310; visit https://react.dev/errors/310 for the full message', 300),
    ).toBe('Minified React error #310; visit https://react.dev/errors/310 for the full message');
    expect(scrubText('ChunkLoadError: Loading chunk 412 failed (index-DkJ3h2Lq.js:38:2011)', 300)).toBe(
      'ChunkLoadError: Loading chunk 412 failed (index-DkJ3h2Lq.js:38:2011)',
    );
    expect(scrubText('Request failed with status code 503', 300)).toBe('Request failed with status code 503');
    expect(scrubText('line one\nline\ttwo\u0000', 300)).toBe('line one line two');
    expect(scrubText(42, 300)).toBe('');
  });

  it('cuts every field short and keeps at most five stack lines', async () => {
    const k = harness();
    await k.post({
      name: 'N'.repeat(200),
      message: 'm '.repeat(400),
      stack: Array.from({ length: 12 }, (_, i) => `at f${i} (${'x '.repeat(200)})`),
      route: `/${'r/'.repeat(200)}`,
      build: 'b'.repeat(200),
      userAgent: 'u '.repeat(300),
    });
    // such a report is over 4 KB in all, so it is dropped whole
    expect(k.reports()).toHaveLength(0);

    const cut = parseClientError(
      JSON.stringify({
        name: 'N'.repeat(200),
        message: 'm '.repeat(200),
        stack: Array.from({ length: 7 }, (_, i) => `at f${i} (${'x '.repeat(105)})`),
        route: `/${'r/'.repeat(100)}`,
        build: 'b'.repeat(100),
        userAgent: 'u '.repeat(150),
      }),
    )!;
    expect(cut.name.length).toBeLessThanOrEqual(80);
    expect(cut.message.length).toBeLessThanOrEqual(300);
    expect(cut.stack).toHaveLength(5);
    for (const f of cut.stack) expect(f.length).toBeLessThanOrEqual(200);
    expect(cut.route.length).toBeLessThanOrEqual(120);
    expect(cut.build.length).toBeLessThanOrEqual(64);
    expect(cut.ua.length).toBeLessThanOrEqual(200);
  });

  it('answers 204 and keeps nothing for a body that is too big, not JSON, not an object or empty', async () => {
    const k = harness();
    const big = JSON.stringify({ name: 'Error', message: 'x'.repeat(CLIENT_ERROR_MAX_BYTES) });
    for (const raw of [big, 'not json', '[1,2,3]', '"text"', '', '{}', '{"stack":["only a stack"]}']) {
      const r = await k.post(undefined, { raw, ip: `198.51.100.${raw.length % 250}` });
      expect(r.status).toBe(204);
    }
    expect(k.reports()).toHaveLength(0);
    // each was still one ordinary request line
    expect(k.lines).toHaveLength(7);
    // a body that grows past the cap while it is read (no length declared) is dropped too
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 6; i++) c.enqueue(new TextEncoder().encode('y'.repeat(1000)));
        c.close();
      },
    });
    const r = await k.handler(
      new Request(`${BASE}/client-error`, {
        method: 'POST',
        headers: { origin: APP, 'cf-connecting-ip': '198.51.100.251' },
        body: stream,
        duplex: 'half',
      } as RequestInit),
    );
    expect(r.status).toBe(204);
    expect(k.reports()).toHaveLength(0);
  });

  it('takes ten a minute and sixty a day from one network, and drops the rest silently with the same 204', async () => {
    let at = Date.parse('2026-11-30T10:00:05Z');
    const k = harness({ clock: () => new Date(at) });
    expect(CLIENT_ERROR_PER_MINUTE).toBe(10);
    expect(CLIENT_ERROR_PER_DAY).toBe(60);
    for (let i = 0; i < 14; i++) expect((await k.post(REPORT)).status).toBe(204);
    expect(k.reports()).toHaveLength(10);
    // another network is counted on its own
    await k.post(REPORT, { ip: '203.0.113.99' });
    expect(k.reports()).toHaveLength(11);
    // the next minutes: up to sixty in the day from the first network, then nothing more
    for (let minute = 1; minute <= 7; minute++) {
      at += 60_000;
      for (let i = 0; i < 10; i++) expect((await k.post(REPORT)).status).toBe(204);
    }
    const mine = k.reports().length - 1;
    expect(mine).toBe(60);
    // the limit never shows: no 429, no header
    const over = await k.post(REPORT);
    expect(over.status).toBe(204);
    expect(over.headers.get('x-orbit-limit')).toBeNull();
    expect(over.headers.get('retry-after')).toBeNull();
  });

  it('answers 204 when the counter store is down, and keeps nothing', async () => {
    const lines: LogLine[] = [];
    const handler = makeApiHandler({
      env: { sessionSecret: SECRET, appUrl: APP },
      db: t.db,
      take: async () => {
        throw new Error('store down');
      },
      log: makeLogger('salt', (l) => lines.push(JSON.parse(l) as LogLine)),
    });
    const r = await handler(
      new Request(`${BASE}/client-error`, {
        method: 'POST',
        headers: { origin: APP, 'content-type': 'application/json' },
        body: JSON.stringify(REPORT),
      }),
    );
    expect(r.status).toBe(204);
    expect(lines.filter((l) => l.kind === 'client_error')).toHaveLength(0);
  });

  it('a request with no Origin (not a browser) is taken the same way, and the body names the browser or the header does', async () => {
    const k = harness();
    const { userAgent: _ua, ...noUa } = REPORT;
    const r = await k.post(noUa, { origin: null });
    expect(r.status).toBe(204);
    expect(k.reports()[0]!.client!.ua).toBe('TestBrowser/1.0');
  });
});
