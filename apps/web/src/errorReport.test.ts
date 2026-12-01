/**
 * Error visibility, the browser half (launch audit item 3): what a crash report holds, what it never holds, and that
 * a broken page cannot flood the server with it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetStorageHealthForTests, storageProblem } from './db/storageHealth';
import {
  buildReport,
  MAX_FRAMES,
  MAX_MESSAGE,
  MAX_REPORTS,
  reportError,
  resetErrorReportingForTests,
  routePattern,
  scrub,
  stackFrames,
} from './errorReport';
import { setOrbitApiBaseForTests } from './integrations/orbitApi';

const BASE = 'https://orbit.test/functions/v1/orbit-api';
let calls: { url: string; init: RequestInit }[];
let answer: () => Promise<Response>;

beforeEach(() => {
  calls = [];
  answer = async () => new Response(null, { status: 204 });
  setOrbitApiBaseForTests(BASE);
  resetStorageHealthForTests();
  resetErrorReportingForTests(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return answer();
  });
});
afterEach(() => {
  setOrbitApiBaseForTests(undefined);
  resetErrorReportingForTests();
  resetStorageHealthForTests();
});

const sentBody = (i = 0) => JSON.parse(String(calls[i]!.init.body)) as Record<string, unknown>;

describe('scrubbing', () => {
  it('replaces email addresses, tokens, keys and ids', () => {
    expect(scrub('could not write to priya.shah@evercore.com today')).toBe(
      'could not write to [email] today',
    );
    expect(scrub('mailto:sam%40cornell.edu failed')).toBe('mailto:[email] failed');
    expect(scrub('Authorization: Bearer abcdef0123456789abcdef')).not.toMatch(/abcdef0123456789/);
    expect(scrub('header eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-part_here')).toBe('header [token]');
    expect(scrub('key sk-ant-api03-AAAABBBBCCCCDDDD-0123456789 rejected')).toBe('key [token] rejected');
    expect(scrub('refresh_token=rt_live_0123456789abcdef; next')).toBe('refresh_token=[redacted]; next');
    expect(scrub('row 0b8f6a0e-1111-4c2e-8d1a-000000000001 missing')).toBe('row [id] missing');
    expect(scrub('opaque a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4 here')).toBe('opaque [token] here');
    expect(scrub('call +1 (415) 555-0199 now')).toBe('call [number] now');
  });

  it('cuts the query and fragment off every address and path', () => {
    expect(scrub('GET https://api.orbit.test/people?name=Priya+Shah&email=x failed')).toBe(
      'GET https://api.orbit.test/people failed',
    );
    expect(scrub('at /auth/done#code=abc123def456 line 3')).toBe('at /auth/done line 3');
    expect(scrub('loading /inbox?draft=out_17')).toBe('loading /inbox');
  });

  it('drops long quoted text, which is where something a person wrote would be', () => {
    const body = 'Hi Priya, I saw your note about the analyst program and wanted to ask';
    expect(scrub(`Unexpected token in "${body}" at position 3`)).toBe(
      'Unexpected token in "[text]" at position 3',
    );
    // a short quoted word is a property name: kept, it is what makes the error readable
    expect(scrub("Cannot read properties of undefined (reading 'displayName')")).toBe(
      "Cannot read properties of undefined (reading 'displayName')",
    );
  });

  it('trims the message to 500 characters', () => {
    expect(scrub('x '.repeat(2000))).toHaveLength(MAX_MESSAGE);
    expect(scrub(`${'word '.repeat(300)}`).length).toBeLessThanOrEqual(MAX_MESSAGE);
    expect(scrub(undefined)).toBe('');
    expect(scrub(42)).toBe('');
  });
});

describe('the route', () => {
  it('is the path as a pattern: no query, no fragment, no ids or codes', () => {
    expect(routePattern('/people/p_8f2c11aa')).toBe('/people/:id');
    expect(routePattern('/friends/join/Zx81Qq')).toBe('/friends/join/:id');
    expect(routePattern('/settings/integrations')).toBe('/settings/integrations');
    expect(routePattern('/onboarding/2')).toBe('/onboarding/2');
    expect(routePattern('/inbox?draft=out_1#top')).toBe('/inbox');
    expect(routePattern('/')).toBe('/');
    // the app under a base path reports the same routes
    expect(routePattern('/orbit/people/abc123', '/orbit/')).toBe('/people/:id');
    expect(routePattern('/orbit/', '/orbit/')).toBe('/');
    // a person's handle typed into an address is not a plain word either
    expect(routePattern('/companies/Goldman%20Sachs')).toBe('/companies/:id');
  });
});

describe('the stack', () => {
  const chrome = [
    'TypeError: Cannot read properties of undefined (reading "id")',
    '    at PersonRow (https://tryorbit.today/assets/index-D3kq9.js:812:44)',
    '    at renderWithHooks (https://tryorbit.today/assets/react-Bx1.js:11:9)',
    '    at a (https://tryorbit.today/assets/react-Bx1.js:12:9)',
    '    at b (https://tryorbit.today/assets/react-Bx1.js:13:9)',
    '    at c (https://tryorbit.today/assets/react-Bx1.js:14:9)',
    '    at d (https://tryorbit.today/assets/react-Bx1.js:15:9)',
    '    at e (https://tryorbit.today/assets/react-Bx1.js:16:9)',
  ].join('\n');

  it('keeps the top five frames, with addresses cut to their path', () => {
    const frames = stackFrames(chrome);
    expect(frames).toHaveLength(MAX_FRAMES);
    expect(frames[0]).toBe('at PersonRow (/assets/index-D3kq9.js:812:44)');
    // the message line (which may quote data) is not a frame
    expect(frames.join(' ')).not.toContain('Cannot read');
  });

  it("reads Firefox's and Safari's frames too, without their query strings", () => {
    const frames = stackFrames(
      'PersonRow@https://tryorbit.today/assets/index-D3kq9.js?v=secret%40x.com:812:44\nrender@https://tryorbit.today/assets/react.js:1:2',
    );
    expect(frames[0]).toBe('PersonRow@/assets/index-D3kq9.js');
    expect(frames.join(' ')).not.toMatch(/secret|x\.com/);
    expect(stackFrames(undefined)).toEqual([]);
  });
});

describe('a report', () => {
  it('holds the name, message, frames, route, build and browser, and nothing else', () => {
    const e = new TypeError('Failed for priya@evercore.com at /people/p1?tab=notes');
    const r = buildReport(e, {
      pathname: '/people/p_123',
      base: '/',
      userAgent: 'Mozilla/5.0 Test',
      build: 'D3kq9',
    })!;
    expect(Object.keys(r).sort()).toEqual(['build', 'message', 'name', 'route', 'stack', 'userAgent']);
    expect(r).toMatchObject({
      name: 'TypeError',
      message: 'Failed for [email] at /people/p1',
      route: '/people/:id',
      build: 'D3kq9',
      userAgent: 'Mozilla/5.0 Test',
    });
    expect(r.stack.length).toBeLessThanOrEqual(MAX_FRAMES);
    expect(JSON.stringify(r)).not.toMatch(/evercore|tab=notes|p_123/);
  });

  it('is not made for what is not a bug of ours', () => {
    // a tab open across a deploy, the student pressing Stop, a browser's own noise, an extension
    expect(
      buildReport(new TypeError('Failed to fetch dynamically imported module: /assets/x.js')),
    ).toBeUndefined();
    expect(
      buildReport(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })),
    ).toBeUndefined();
    expect(
      buildReport(new Error('ResizeObserver loop completed with undelivered notifications.')),
    ).toBeUndefined();
    expect(buildReport({ name: 'Error', message: 'Script error.' })).toBeUndefined();
    const ext = Object.assign(new Error('boom'), {
      stack: 'Error: boom\n    at x (chrome-extension://abcdef/content.js:1:1)',
    });
    expect(buildReport(ext)).toBeUndefined();
    expect(buildReport(undefined)).toBeUndefined();
    expect(buildReport({})).toBeUndefined();
    // a rejected promise may carry a plain string
    expect(buildReport('something broke')).toMatchObject({ name: 'Error', message: 'something broke' });
  });
});

describe('sending', () => {
  it('posts JSON to /client-error with keepalive, no session header and no cookies', () => {
    expect(reportError(new Error('boom'))).toBe(true);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(`${BASE}/client-error`);
    expect(init.method).toBe('POST');
    expect(init.keepalive).toBe(true);
    expect(init.credentials).toBe('omit');
    const headers = init.headers as Record<string, string>;
    expect(Object.keys(headers).map((h) => h.toLowerCase())).toEqual(['content-type']);
    expect(sentBody()).toMatchObject({ name: 'Error', message: 'boom' });
    // the server takes at most 4096 bytes: even the longest report fits
    const long = new Error('y'.repeat(5000));
    long.stack = `Error\n${Array.from({ length: 30 }, (_, i) => `    at f${i} (https://x.test/assets/${'a'.repeat(400)}.js:1:1)`).join('\n')}`;
    reportError(long);
    expect(new TextEncoder().encode(String(calls[1]!.init.body)).length).toBeLessThan(4096);
  });

  it('reports the same error once, however often it is thrown', () => {
    for (let i = 0; i < 10; i++) reportError(new Error('same thing every render'));
    expect(calls).toHaveLength(1);
    // a different error is another report
    reportError(new TypeError('same thing every render'));
    expect(calls).toHaveLength(2);
  });

  it(`sends at most ${MAX_REPORTS} reports in one page load`, () => {
    const sent = Array.from({ length: 20 }, (_, i) => reportError(new Error(`failure number ${i}`)));
    expect(sent.filter(Boolean)).toHaveLength(MAX_REPORTS);
    expect(calls).toHaveLength(MAX_REPORTS);
  });

  it('a server without the route (404), a refusal or no network changes nothing and throws nothing', async () => {
    answer = async () => new Response('not found', { status: 404 });
    expect(reportError(new Error('one'))).toBe(true);
    answer = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(() => reportError(new Error('two'))).not.toThrow();
    await new Promise((r) => setTimeout(r, 5));
    expect(calls).toHaveLength(2);
  });

  it('sends nothing from a copy of Orbit with no server', () => {
    setOrbitApiBaseForTests(null);
    expect(reportError(new Error('boom'))).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('out of space is not a crash report: the app says it in its own words', () => {
    const e = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
    expect(reportError(e)).toBe(false);
    expect(calls).toHaveLength(0);
    expect(storageProblem()).toBe('quota');
  });

  it('never carries what the student typed, their email or a token, wherever it sat in the error', () => {
    const e = new Error(
      'send failed for dana.lee@jpmorgan.com with token=ghp_abcdefghijklmnop1234 body "Hi Dana, thank you so much for making time on Thursday" at https://api.x.test/drafts/send?to=dana.lee%40jpmorgan.com#frag',
    );
    reportError(e);
    const text = String(calls[0]!.init.body);
    expect(text).not.toMatch(/dana|jpmorgan|ghp_|Thursday|to=|frag/);
    expect(sentBody().message).toContain('[email]');
  });
});

describe('installed handlers', () => {
  it('an error nothing handled and a promise nothing handled are both reported', async () => {
    vi.resetModules();
    const mod = await import('./errorReport');
    const api = await import('./integrations/orbitApi');
    api.setOrbitApiBaseForTests(BASE);
    const seen: string[] = [];
    mod.resetErrorReportingForTests(async (_input, init) => {
      seen.push(JSON.parse(String(init?.body)).message as string);
      return new Response(null, { status: 204 });
    });
    mod.installErrorReporting();
    // installing twice listens once
    mod.installErrorReporting();
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('thrown in a handler'), message: 'x' }));
    const rejection = new Event('unhandledrejection') as Event & { reason?: unknown };
    rejection.reason = new Error('promise nobody caught');
    window.dispatchEvent(rejection);
    // an image that failed to load arrives as an error event with no error: not a crash
    window.dispatchEvent(new Event('error'));
    expect(seen).toEqual(['thrown in a handler', 'promise nobody caught']);
    api.setOrbitApiBaseForTests(undefined);
  });
});
