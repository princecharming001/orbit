/**
 * Fetching a page the outside world named (launch audit, SSRF hardening): a search result, a link on someone's page,
 * a profile address. Such an address must never make Orbit's server call something private, so every fetch goes
 * through `fetchPublic`, which:
 *
 *   - takes only http and https addresses on a public host name: no IP address in any spelling, no localhost, no
 *     single-label or internal name (.internal, .local, .localhost and the like, which covers the cloud metadata
 *     names), no address with a user name or password in it (`publicUrlProblem`, the posting reader's rule);
 *   - follows redirects by hand, at most MAX_HOPS of them, and checks every hop the same way, so a public page cannot
 *     bounce the server to a private one;
 *   - where the runtime can look a name up (Deno), refuses a public-looking name that resolves to a private,
 *     loopback or link-local address. A lookup that fails, is slow or is not available changes nothing, and a
 *     lookup that keeps failing is no longer asked (`guardedResolver`);
 *   - reads at most `maxBytes` of the body (2 MB unless told otherwise) and stops, and gives the whole exchange,
 *     redirects and body together, one time limit.
 *
 * It answers undefined for anything it will not or cannot fetch; the callers already treat that as "could not be
 * read". Kept free of Deno APIs (the lookup is found on globalThis when it is there) so it runs under Node tests.
 */

export const MAX_HOPS = 5;
export const MAX_BODY_BYTES = 2_000_000;
export const DEFAULT_TIMEOUT_MS = 8000;

/** Name endings that are never public: reserved, local-network and cloud-internal names. */
const PRIVATE_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.intranet',
  '.lan',
  '.home',
  '.corp',
  '.home.arpa',
  '.in-addr.arpa',
  '.ip6.arpa',
];

/**
 * Public names whose whole purpose is to answer with whatever address the name spells (127.0.0.1.nip.io), which
 * would walk past a check on the name alone.
 */
const ADDRESS_ECHO_DOMAINS = [
  'nip.io',
  'sslip.io',
  'xip.io',
  'localtest.me',
  'lvh.me',
  'vcap.me',
  'lacolhost.com',
];

/** Whether a host name is one Orbit never fetches: not a public DNS name. */
export function hostIsPrivate(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) return true;
  // an IPv6 literal (the URL parser keeps its brackets), or anything else with a colon
  if (host.includes(':') || host.startsWith('[')) return true;
  // an IPv4 literal: the URL parser has already turned every spelling (hex, octal, one number) into four numbers
  if (/^\d+(\.\d+){3}$/.test(host)) return true;
  // a name made only of digits and dots is an address spelled some other way
  if (/^[\d.]+$/.test(host)) return true;
  if (host === 'localhost' || !host.includes('.')) return true;
  if (PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return true;
  if (ADDRESS_ECHO_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return true;
  return false;
}

/** Why an address is not fetched, or undefined when it is a public http(s) address. */
export function publicUrlProblem(
  raw: string,
): 'not_a_link' | 'not_web' | 'private_host' | 'credentials' | undefined {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'not_a_link';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'not_web';
  if (hostIsPrivate(u.hostname)) return 'private_host';
  if (u.username || u.password) return 'credentials';
  return undefined;
}

/** Whether an IP address (as a DNS answer gives it) is private, loopback, link-local or otherwise not public. */
export function addressIsPrivate(ip: string): boolean {
  const a = ip.trim().toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const [p, q] = [Number(v4[1]), Number(v4[2])];
    return (
      p === 0 ||
      p === 10 ||
      p === 127 ||
      (p === 100 && q >= 64 && q <= 127) ||
      (p === 169 && q === 254) ||
      (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) ||
      (p === 192 && q === 0) ||
      (p === 198 && (q === 18 || q === 19)) ||
      p >= 224
    );
  }
  if (!a.includes(':')) return true; // not an address at all
  if (a === '::' || a === '::1') return true;
  // an IPv4 address carried inside an IPv6 one (::ffff:10.0.0.1, 64:ff9b::10.0.0.1)
  const mapped = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(a);
  if (mapped) return addressIsPrivate(mapped[1]!);
  if (/^::ffff:/.test(a)) return true;
  const first = Number.parseInt(a.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10, link-local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** Looks a name up: the addresses it answers with, or an empty list when it cannot be looked up here. */
export type Resolver = (hostname: string) => Promise<string[]>;

/** A lookup that takes longer than this is given up on: the fetch goes ahead as if the name could not be looked up. */
export const LOOKUP_TIMEOUT_MS = 1500;
/** After this many lookups in a row that failed or ran out of time, a resolver is not asked again. */
export const LOOKUP_GIVE_UP_AFTER = 3;
const LOOKUP_KEEP_MS = 5 * 60_000;
const LOOKUP_KEEP_MAX = 500;

/**
 * A resolver that can never slow a page read down for long, whatever the runtime's lookup does: each lookup has
 * LOOKUP_TIMEOUT_MS, an answer is kept five minutes, and a resolver that keeps failing is left alone for good, so
 * the worst case is a few slow reads and then exactly the behaviour without a lookup.
 */
export function guardedResolver(
  lookup: (hostname: string) => Promise<string[]>,
  clock: () => number = Date.now,
): Resolver {
  const kept = new Map<string, { at: number; answers: string[] }>();
  let failures = 0;
  return async (hostname) => {
    if (failures >= LOOKUP_GIVE_UP_AFTER) return [];
    const hit = kept.get(hostname);
    if (hit && clock() - hit.at < LOOKUP_KEEP_MS) return hit.answers;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answers = await Promise.race([
        lookup(hostname),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('lookup timed out')), LOOKUP_TIMEOUT_MS);
        }),
      ]);
      failures = 0;
      if (kept.size >= LOOKUP_KEEP_MAX) kept.clear();
      kept.set(hostname, { at: clock(), answers });
      return answers;
    } catch {
      failures++;
      return [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

/** The runtime's own lookup when it has one (Deno.resolveDns), guarded as above; else nothing. */
const runtimeResolver: Resolver | undefined = (() => {
  const deno = (globalThis as { Deno?: { resolveDns?: (name: string, type: string) => Promise<string[]> } })
    .Deno;
  const resolve = deno?.resolveDns;
  if (typeof resolve !== 'function') return undefined;
  return guardedResolver(async (hostname: string) => {
    // a name with no record of one kind answers with an error: that is "none of that kind", not a failed lookup
    const [a, aaaa] = await Promise.allSettled([
      resolve.call(deno, hostname, 'A'),
      resolve.call(deno, hostname, 'AAAA'),
    ]);
    if (a.status === 'rejected' && aaaa.status === 'rejected') throw new Error('no answer');
    return [...(a.status === 'fulfilled' ? a.value : []), ...(aaaa.status === 'fulfilled' ? aaaa.value : [])];
  });
})();

export interface PublicFetchOptions {
  fetch?: typeof fetch;
  /** one limit for everything: every redirect and the body (DEFAULT_TIMEOUT_MS) */
  timeoutMs?: number;
  /** bytes of the body read at most (MAX_BODY_BYTES); the rest is not read */
  maxBytes?: number;
  /** redirects followed at most (MAX_HOPS) */
  maxHops?: number;
  headers?: Record<string, string>;
  /**
   * When given, a final answer whose content type does not match is not read at all: `skipped` is true and `text`
   * is empty. An answer with no content type is read.
   */
  types?: RegExp;
  /** Addresses the caller never fetches for its own reasons (a blocked site), asked of every hop */
  refuse?: (url: string) => boolean;
  /** the name lookup; the runtime's own by default, none under Node. Tests pass a fake. */
  resolve?: Resolver;
}

export interface PublicResponse {
  /** the address the answer came from, after any redirects */
  url: string;
  status: number;
  ok: boolean;
  /** the content type, '' when the answer named none */
  type: string;
  text: string;
  /** the content type was not one the caller reads, so the body was left unread */
  skipped: boolean;
  /** the body was longer than `maxBytes` and was cut there */
  truncated: boolean;
}

async function nameIsPrivate(hostname: string, resolve: Resolver | undefined): Promise<boolean> {
  if (!resolve) return false;
  let answers: string[];
  try {
    answers = await resolve(hostname);
  } catch {
    return false;
  }
  return answers.some(addressIsPrivate);
}

/**
 * Lets go of a body that will not be read. Not awaited: a cancel only settles once the source has let go too, which
 * a slow or shared stream may never do, and nothing here depends on it.
 */
function drop(body: ReadableStream<Uint8Array> | null | undefined): void {
  void body?.cancel().catch(() => undefined);
}

/** The body as text, read no further than `max` bytes. */
async function readText(res: Response, max: number): Promise<{ text: string; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length >= max) {
      chunks.push(value.subarray(0, max - size));
      size = max;
      truncated = true;
      // not awaited: see `drop`
      void reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    size += value.length;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return { text: new TextDecoder().decode(all), truncated };
}

/**
 * GET one public address and read its body as text, under the rules at the top of this file. Undefined when the
 * address (or any redirect) is not public, the redirects do not end, or the fetch fails or runs out of time.
 */
export async function fetchPublic(
  url: string,
  opts: PublicFetchOptions = {},
): Promise<PublicResponse | undefined> {
  const doFetch = opts.fetch ?? fetch;
  const resolve = opts.resolve ?? runtimeResolver;
  const maxHops = opts.maxHops ?? MAX_HOPS;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  // an aborted lookup or read must end the whole call, not hang it
  const timedOut = new Promise<never>((_, reject) => {
    ctrl.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
  });
  timedOut.catch(() => undefined);
  try {
    let at = url;
    for (let hop = 0; hop <= maxHops; hop++) {
      if (publicUrlProblem(at) || opts.refuse?.(at)) return undefined;
      if (await Promise.race([nameIsPrivate(new URL(at).hostname, resolve), timedOut])) return undefined;
      const res = await doFetch(at, { redirect: 'manual', signal: ctrl.signal, headers: opts.headers });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (next) {
        drop(res.body);
        try {
          at = new URL(next, at).toString();
        } catch {
          return undefined;
        }
        continue;
      }
      const type = res.headers.get('content-type') ?? '';
      const base = { url: at, status: res.status, ok: res.ok, type };
      if (opts.types && type && !opts.types.test(type)) {
        drop(res.body);
        return { ...base, text: '', skipped: true, truncated: false };
      }
      const body = await Promise.race([readText(res, opts.maxBytes ?? MAX_BODY_BYTES), timedOut]);
      return { ...base, ...body, skipped: false };
    }
    // more redirects than allowed
    return undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
