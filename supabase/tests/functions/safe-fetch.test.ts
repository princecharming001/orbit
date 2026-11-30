/**
 * Fetching addresses the outside world named (launch audit, SSRF hardening): `fetchPublic` and the research and
 * sourcing fetchers that now go through it. With a fake fetch: private, loopback, link-local and metadata hosts are
 * refused on the first address and on every redirect; redirects are followed by hand, five at most; the body is
 * read no further than its cap; one time limit covers it all. Nothing here reaches the network.
 */
import { describe, expect, it } from 'vitest';
import { postingUrlProblem } from '../../functions/_shared/postings.ts';
import { findAccounts } from '../../functions/_shared/research/handles.ts';
import { fetchPage } from '../../functions/_shared/research/pageText.ts';
import {
  addressIsPrivate,
  fetchPublic,
  guardedResolver,
  hostIsPrivate,
  LOOKUP_GIVE_UP_AFTER,
  LOOKUP_TIMEOUT_MS,
  MAX_BODY_BYTES,
  MAX_HOPS,
  publicUrlProblem,
} from '../../functions/_shared/safeFetch.ts';

interface Seen {
  url: string;
  redirect?: string;
  signal?: AbortSignal;
  headers: Record<string, string>;
}

/** A fetch answered from a map of address to response (or to a function of the call), recording every call. */
function fake(pages: Record<string, Response | ((s: Seen) => Response | Promise<Response>)>) {
  const calls: Seen[] = [];
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const seen = { url, redirect: init.redirect, signal: init.signal ?? undefined, headers };
    calls.push(seen);
    const page = pages[url];
    if (!page) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
    return typeof page === 'function' ? page(seen) : page.clone();
  }) as typeof fetch;
  return { fetch: f, calls };
}
const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const to = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const PAGE =
  '<html><head><title>Dana Liu</title></head><body><p>Dana Liu writes about data teams.</p></body></html>';

const PRIVATE = [
  'http://localhost/',
  'http://localhost:8080/admin',
  'http://app.localhost/',
  'http://localhost./',
  'http://127.0.0.1/',
  'http://127.1/',
  'http://2130706433/',
  'http://0x7f000001/',
  'http://0177.0.0.1/',
  'http://10.0.0.5/',
  'http://192.168.1.1/router',
  'http://172.16.0.9/',
  'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
  'http://[::1]/',
  'http://[fd00:ec2::254]/latest/meta-data/',
  'http://[::ffff:169.254.169.254]/',
  'http://metadata.google.internal/computeMetadata/v1/',
  'http://kubernetes.default.svc.cluster.local/',
  'http://db.internal/',
  'http://printer.lan/',
  'http://intranet/',
  'http://127.0.0.1.nip.io/',
  'http://10-0-0-1.sslip.io/',
  'http://localtest.me/',
  'https://user:pass@example.com/',
  'file:///etc/passwd',
  'ftp://example.com/file',
  'gopher://example.com/',
  'not a link',
];

describe('which addresses are public', () => {
  it('refuses private, loopback, link-local and metadata hosts in every spelling', () => {
    for (const url of PRIVATE) expect(publicUrlProblem(url), url).toBeTruthy();
    expect(publicUrlProblem('http://169.254.169.254/')).toBe('private_host');
    expect(publicUrlProblem('file:///etc/passwd')).toBe('not_web');
    expect(publicUrlProblem('https://user:pass@example.com/')).toBe('credentials');
    expect(publicUrlProblem('nope')).toBe('not_a_link');
  });

  it('takes ordinary public addresses', () => {
    for (const url of [
      'https://example.com/',
      'http://example.com:8080/a?b=c#d',
      'https://www.stanford.edu/people/dana',
      'https://sub.domain.co.uk/x',
      'https://xn--bcher-kva.example/',
      'https://localhost.example.com/',
      'https://internal.example.com/',
    ])
      expect(publicUrlProblem(url), url).toBeUndefined();
    expect(hostIsPrivate('example.com')).toBe(false);
    expect(hostIsPrivate('EXAMPLE.COM.')).toBe(false);
    expect(hostIsPrivate('')).toBe(true);
  });

  it('the posting reader uses the same rule, in its own words', () => {
    for (const url of PRIVATE) expect(postingUrlProblem(url), url).toBeTruthy();
    expect(postingUrlProblem('http://169.254.169.254/')).toBe('That link cannot be read.');
    expect(postingUrlProblem('nope')).toBe('That is not a link.');
    expect(postingUrlProblem('ftp://example.com/x')).toBe('Only web links can be read.');
    expect(postingUrlProblem('https://boards.greenhouse.io/acme/jobs/1')).toBeUndefined();
  });

  it('knows a private address when a name resolves to one', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fd00:ec2::254',
      'fc00::1',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
      'ff02::1',
      'garbage',
    ])
      expect(addressIsPrivate(ip), ip).toBe(true);
    for (const ip of [
      '93.184.216.34',
      '8.8.8.8',
      '172.32.0.1',
      '100.63.0.1',
      '2606:2800:220:1:248:1893:25c8:1946',
    ])
      expect(addressIsPrivate(ip), ip).toBe(false);
  });
});

describe('fetchPublic', () => {
  it('never calls a private address, whatever spelling it comes in', async () => {
    for (const url of PRIVATE) {
      const net = fake({});
      expect(await fetchPublic(url, { fetch: net.fetch }), url).toBeUndefined();
      expect(net.calls, url).toHaveLength(0);
    }
  });

  it('follows redirects by hand, and returns the page with the address it ended on', async () => {
    const net = fake({
      'https://short.example.com/d': to('https://example.com/people/dana'),
      'https://example.com/people/dana': to('/people/dana-liu', 301),
      'https://example.com/people/dana-liu': html(PAGE),
    });
    const r = await fetchPublic('https://short.example.com/d', {
      fetch: net.fetch,
      headers: { 'user-agent': 'OrbitTest/1.0' },
    });
    expect(r).toMatchObject({
      url: 'https://example.com/people/dana-liu',
      status: 200,
      ok: true,
      text: PAGE,
      skipped: false,
      truncated: false,
    });
    expect(net.calls.map((c) => c.url)).toEqual([
      'https://short.example.com/d',
      'https://example.com/people/dana',
      'https://example.com/people/dana-liu',
    ]);
    // every request is made with redirects off and the caller's headers
    for (const c of net.calls) {
      expect(c.redirect).toBe('manual');
      expect(c.headers['user-agent']).toBe('OrbitTest/1.0');
    }
  });

  it('stops when any redirect points somewhere private, without calling it', async () => {
    for (const bad of [
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:5432/',
      'http://10.0.0.1/admin',
      'http://[::1]/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'file:///etc/passwd',
      'http://127.0.0.1.nip.io/',
    ]) {
      const net = fake({
        'https://example.com/a': to('https://example.com/b'),
        'https://example.com/b': to(bad),
      });
      expect(await fetchPublic('https://example.com/a', { fetch: net.fetch }), bad).toBeUndefined();
      expect(
        net.calls.map((c) => c.url),
        bad,
      ).toEqual(['https://example.com/a', 'https://example.com/b']);
    }
  });

  it('follows five redirects and no more', async () => {
    const chain = (n: number) => {
      const pages: Record<string, Response> = {};
      for (let i = 0; i < n; i++) pages[`https://example.com/${i}`] = to(`https://example.com/${i + 1}`);
      pages[`https://example.com/${n}`] = html(PAGE);
      return pages;
    };
    expect(MAX_HOPS).toBe(5);
    const five = fake(chain(5));
    expect((await fetchPublic('https://example.com/0', { fetch: five.fetch }))?.url).toBe(
      'https://example.com/5',
    );
    expect(five.calls).toHaveLength(6);
    const six = fake(chain(6));
    expect(await fetchPublic('https://example.com/0', { fetch: six.fetch })).toBeUndefined();
    expect(six.calls).toHaveLength(6);
    // a loop ends the same way
    const loop = fake({
      'https://example.com/x': to('https://example.com/y'),
      'https://example.com/y': to('https://example.com/x'),
    });
    expect(await fetchPublic('https://example.com/x', { fetch: loop.fetch })).toBeUndefined();
    expect(loop.calls).toHaveLength(6);
  });

  it('reads no further than the cap, and stops the download there', async () => {
    let sent = 0;
    let cancelled = false;
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            sent += 64_000;
            c.enqueue(new TextEncoder().encode('a'.repeat(64_000)));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    const net = fake({ 'https://example.com/big': endless });
    const r = await fetchPublic('https://example.com/big', { fetch: net.fetch });
    expect(MAX_BODY_BYTES).toBe(2_000_000);
    expect(r!.text.length).toBe(MAX_BODY_BYTES);
    expect(r!.truncated).toBe(true);
    expect(cancelled).toBe(true);
    // the server was not drained: a little past the cap at most (the stream's own buffer)
    expect(sent).toBeLessThan(MAX_BODY_BYTES + 400_000);

    const small = await fetchPublic('https://example.com/big', { fetch: net.fetch, maxBytes: 1000 });
    expect(small!.text.length).toBe(1000);
    expect(small!.truncated).toBe(true);
  });

  it('leaves a body of the wrong kind unread', async () => {
    let chunks = 0;
    let cancelled = false;
    const net = fake({
      'https://example.com/file.zip': () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(c) {
              chunks++;
              c.enqueue(new Uint8Array(100_000));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers: { 'content-type': 'application/zip' } },
        ),
      // (a Response made from text names text/plain itself, so the type is taken off here)
      'https://example.com/untyped': () => {
        const res = new Response(PAGE);
        res.headers.delete('content-type');
        return res;
      },
    });
    const r = await fetchPublic('https://example.com/file.zip', { fetch: net.fetch, types: /html|xml/i });
    expect(r).toMatchObject({ ok: true, skipped: true, text: '' });
    // the download was dropped at once: nothing past what the stream had already queued for itself
    expect(cancelled).toBe(true);
    expect(chunks).toBeLessThanOrEqual(2);
    // an answer that names no type is read
    const untyped = await fetchPublic('https://example.com/untyped', { fetch: net.fetch, types: /html/i });
    expect(untyped).toMatchObject({ skipped: false, text: PAGE });
  });

  it('gives the redirects and the body one time limit together', async () => {
    const slow = (ms: number, res: () => Response) => (s: Seen) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(res()), ms);
        s.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    // each hop is quick enough alone; together they are over the limit
    const net = fake({
      'https://example.com/1': slow(60, () => to('https://example.com/2')),
      'https://example.com/2': slow(60, () => to('https://example.com/3')),
      'https://example.com/3': slow(60, () => html(PAGE)),
    });
    const started = Date.now();
    expect(await fetchPublic('https://example.com/1', { fetch: net.fetch, timeoutMs: 100 })).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(net.calls.length).toBeLessThan(3);
    // a body that never ends in time is cut off by the same limit
    const drip = fake({
      'https://example.com/drip': (s) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new TextEncoder().encode('<html>'));
              s.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
            },
          }),
          { status: 200, headers: { 'content-type': 'text/html' } },
        ),
    });
    const t0 = Date.now();
    expect(
      await fetchPublic('https://example.com/drip', { fetch: drip.fetch, timeoutMs: 80 }),
    ).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(1000);
    // and with time to spare it is simply read
    expect((await fetchPublic('https://example.com/1', { fetch: net.fetch, timeoutMs: 5000 }))?.text).toBe(
      PAGE,
    );
  });

  it('refuses a public-looking name that resolves to a private address, on the first address and on a redirect', async () => {
    const answers: Record<string, string[]> = {
      'example.com': ['93.184.216.34'],
      'rebind.attacker.dev': ['169.254.169.254'],
      'mixed.attacker.dev': ['93.184.216.34', '10.0.0.7'],
      'v6.attacker.dev': ['fd00:ec2::254'],
    };
    const asked: string[] = [];
    const resolve = async (host: string) => {
      asked.push(host);
      return answers[host] ?? [];
    };
    const net = fake({
      'https://example.com/ok': html(PAGE),
      'https://example.com/bounce': to('https://rebind.attacker.dev/latest/meta-data/'),
      'https://rebind.attacker.dev/latest/meta-data/': html('secret'),
      'https://mixed.attacker.dev/': html('secret'),
      'https://v6.attacker.dev/': html('secret'),
      'https://unknown.example.org/': html(PAGE),
    });
    expect((await fetchPublic('https://example.com/ok', { fetch: net.fetch, resolve }))?.text).toBe(PAGE);
    for (const url of [
      'https://rebind.attacker.dev/latest/meta-data/',
      'https://mixed.attacker.dev/',
      'https://v6.attacker.dev/',
    ]) {
      const before = net.calls.length;
      expect(await fetchPublic(url, { fetch: net.fetch, resolve }), url).toBeUndefined();
      expect(net.calls.length, url).toBe(before);
    }
    const before = net.calls.length;
    expect(await fetchPublic('https://example.com/bounce', { fetch: net.fetch, resolve })).toBeUndefined();
    expect(net.calls.slice(before).map((c) => c.url)).toEqual(['https://example.com/bounce']);
    expect(asked).toContain('rebind.attacker.dev');
    // a lookup that has no answer, or fails, changes nothing
    expect((await fetchPublic('https://unknown.example.org/', { fetch: net.fetch, resolve }))?.text).toBe(
      PAGE,
    );
    const broken = async () => {
      throw new Error('no resolver here');
    };
    expect((await fetchPublic('https://example.com/ok', { fetch: net.fetch, resolve: broken }))?.text).toBe(
      PAGE,
    );
  });

  it('a slow or broken name lookup never holds a read up for long, and is left alone after three failures', async () => {
    // a lookup that never answers: given up on after its own short limit, and the name counts as not looked up
    let asked = 0;
    const hung = guardedResolver(() => {
      asked++;
      return new Promise<string[]>(() => {});
    });
    const t0 = Date.now();
    expect(await hung('a.example.com')).toEqual([]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(LOOKUP_TIMEOUT_MS - 50);
    expect(Date.now() - t0).toBeLessThan(LOOKUP_TIMEOUT_MS + 1000);
    expect(await hung('b.example.com')).toEqual([]);
    expect(await hung('c.example.com')).toEqual([]);
    expect(asked).toBe(LOOKUP_GIVE_UP_AFTER);
    // after three in a row it is not asked again, and costs nothing
    const t1 = Date.now();
    expect(await hung('d.example.com')).toEqual([]);
    expect(Date.now() - t1).toBeLessThan(50);
    expect(asked).toBe(LOOKUP_GIVE_UP_AFTER);

    // a working lookup is asked once per name and its answer kept; a failure in between does not add up
    let calls = 0;
    let now = 1_000_000;
    const ok = guardedResolver(
      async (host) => {
        calls++;
        if (host === 'bad.example.com') throw new Error('servfail');
        return ['93.184.216.34'];
      },
      () => now,
    );
    expect(await ok('example.com')).toEqual(['93.184.216.34']);
    expect(await ok('example.com')).toEqual(['93.184.216.34']);
    expect(calls).toBe(1);
    expect(await ok('bad.example.com')).toEqual([]);
    expect(await ok('bad.example.com')).toEqual([]);
    expect(await ok('other.example.com')).toEqual(['93.184.216.34']);
    expect(await ok('bad.example.com')).toEqual([]);
    expect(await ok('bad.example.com')).toEqual([]);
    // still asked: the failures were never three in a row
    expect(await ok('third.example.com')).toEqual(['93.184.216.34']);
    now += 6 * 60_000;
    const before = calls;
    expect(await ok('example.com')).toEqual(['93.184.216.34']);
    expect(calls).toBe(before + 1);

    // through fetchPublic: the page is read all the same
    const net = fake({ 'https://example.com/ok': html(PAGE) });
    const stuck = guardedResolver(() => new Promise<string[]>(() => {}));
    const t2 = Date.now();
    expect(
      (await fetchPublic('https://example.com/ok', { fetch: net.fetch, resolve: stuck, timeoutMs: 8000 }))
        ?.text,
    ).toBe(PAGE);
    expect(Date.now() - t2).toBeLessThan(LOOKUP_TIMEOUT_MS + 1000);
  }, 20_000);

  it('asks the caller about every hop, and answers undefined when the network fails', async () => {
    const net = fake({
      'https://example.com/a': to('https://www.linkedin.com/in/dana'),
      'https://www.linkedin.com/in/dana': html('profile'),
      'https://example.com/boom': () => {
        throw new TypeError('fetch failed');
      },
      'https://example.com/bad-location': new Response(null, {
        status: 302,
        headers: { location: 'http://[' },
      }),
    });
    const refuse = (u: string) => u.includes('linkedin.com');
    expect(await fetchPublic('https://example.com/a', { fetch: net.fetch, refuse })).toBeUndefined();
    expect(net.calls.map((c) => c.url)).toEqual(['https://example.com/a']);
    expect(await fetchPublic('https://example.com/boom', { fetch: net.fetch })).toBeUndefined();
    expect(await fetchPublic('https://example.com/bad-location', { fetch: net.fetch })).toBeUndefined();
    // an error status is an answer, not a failure: the caller decides
    expect(await fetchPublic('https://example.com/missing', { fetch: net.fetch })).toMatchObject({
      status: 404,
      ok: false,
    });
  });
});

describe('the research page reader', () => {
  it('reads a public page, following a redirect to its final address', async () => {
    const net = fake({
      'https://example.com/dana': to('https://example.com/people/dana-liu'),
      'https://example.com/people/dana-liu': html(
        `<html><head><title>Dana Liu</title></head><body><p>Dana Liu writes about data teams.</p>
         <a href="https://github.com/danaliu">code</a></body></html>`,
      ),
    });
    const page = await fetchPage('https://example.com/dana', { fetch: net.fetch });
    expect(page).toMatchObject({
      url: 'https://example.com/people/dana-liu',
      title: 'Dana Liu',
      profiles: ['https://github.com/danaliu'],
    });
    expect(page!.text).toContain('Dana Liu writes about data teams.');
  });

  it('never fetches a private address, and stops at a redirect to one', async () => {
    for (const url of PRIVATE.filter((u) => /^https?:/.test(u))) {
      const net = fake({});
      expect(await fetchPage(url, { fetch: net.fetch }), url).toBeUndefined();
      expect(net.calls, url).toHaveLength(0);
    }
    const net = fake({
      'https://example.com/innocent': to('http://169.254.169.254/latest/meta-data/iam/security-credentials/'),
      'http://169.254.169.254/latest/meta-data/iam/security-credentials/': html('<p>AccessKeyId</p>'),
    });
    expect(await fetchPage('https://example.com/innocent', { fetch: net.fetch })).toBeUndefined();
    expect(net.calls.map((c) => c.url)).toEqual(['https://example.com/innocent']);
  });

  it('does not follow a redirect onto a blocked site, and reads no more than its cap of a huge page', async () => {
    const net = fake({
      'https://example.com/li': to('https://www.spokeo.com/Dana-Liu'),
      'https://www.spokeo.com/Dana-Liu': html('<p>profile</p>'),
      'https://example.com/huge': () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(c) {
              c.enqueue(new TextEncoder().encode(`<p>${'word '.repeat(20_000)}</p>`));
            },
          }),
          { status: 200, headers: { 'content-type': 'text/html' } },
        ),
      'https://example.com/pdf': new Response('%PDF-1.7', {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
    });
    expect(await fetchPage('https://example.com/li', { fetch: net.fetch })).toBeUndefined();
    expect(net.calls.map((c) => c.url)).toEqual(['https://example.com/li']);
    const huge = await fetchPage('https://example.com/huge', { fetch: net.fetch });
    // it comes back, cut to what a reader keeps, instead of reading forever
    expect(huge!.text.length).toBeLessThanOrEqual(9000);
    expect(await fetchPage('https://example.com/pdf', { fetch: net.fetch })).toBeUndefined();
  });
});

describe('the account check on other sites', () => {
  it('follows a site’s redirect only to another public address', async () => {
    const sites = [
      { name: 'Good', url: 'https://good.example.com/{u}', check: 'status' as const },
      { name: 'Bounce', url: 'https://bounce.example.com/{u}', check: 'status' as const },
    ];
    const net = fake({
      'https://good.example.com/danaliuwrites': to('https://good.example.com/u/danaliuwrites'),
      'https://good.example.com/u/danaliuwrites': html('<p>Dana</p>'),
      'https://bounce.example.com/danaliuwrites': to('http://127.0.0.1:8080/'),
      'http://127.0.0.1:8080/': html('<p>internal</p>'),
    });
    const found = await findAccounts(['danaliuwrites'], { fetch: net.fetch, sites: sites as never });
    expect(found.map((f) => f.site)).toEqual(['Good']);
    expect(net.calls.some((c) => c.url.startsWith('http://127.0.0.1'))).toBe(false);
  });
});
