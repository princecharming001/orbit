/**
 * POST /client-error (launch audit item 3, the server half): a crash in a student's browser, reported so the owner
 * can see it in the function logs. No session is needed (the app may crash before or without one), so the route is
 * built to be safe to leave open:
 *
 *   - the body is JSON of at most CLIENT_ERROR_MAX_BYTES: {name, message, stack: string[], route, build, userAgent},
 *     every field cut to a short length and at most five stack lines;
 *   - every field is scrubbed again here (the browser scrubs too): email addresses, tokens and keys, ids, long
 *     numbers and the query part of any address are replaced, so the line holds where the code broke and nothing a
 *     student typed or anyone's name or address;
 *   - at most CLIENT_ERROR_PER_MINUTE a minute and CLIENT_ERROR_PER_DAY a day from one network;
 *   - the answer is always 204, also when the report is too big, not JSON or over the limit, so a broken page never
 *     loops on reporting and nothing is learned by probing.
 *
 * Nothing is stored. An accepted report becomes the request's one log line, with `kind: 'client_error'` and the
 * cleaned fields under `client` (api.ts writes it through the shared logger).
 */

export const CLIENT_ERROR_MAX_BYTES = 4096;
export const CLIENT_ERROR_PER_MINUTE = 10;
export const CLIENT_ERROR_PER_DAY = 60;
export const CLIENT_ERROR_STACK_LINES = 5;

/** The cleaned report, as it is logged. */
export interface ClientErrorReport {
  name: string;
  message: string;
  stack: string[];
  route: string;
  build: string;
  ua: string;
}

const CAPS = { name: 80, message: 300, frame: 200, route: 120, build: 64, ua: 200 } as const;

const EMAIL = /[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
/** A signed token (three base64url parts, the first a JSON header). */
const JWT = /\beyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+){1,2}/g;
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
/** Provider keys by their prefixes (sk-…, sk_live_…, ghp_…, xoxb-…, AIza…, ya29.…). */
const KEYED =
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|\b(?:gh[pousr]|xox[abprs])[-_][A-Za-z0-9_-]{8,}|\bAIza[A-Za-z0-9_-]{10,}|\bya29\.[A-Za-z0-9._-]{10,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** `key=value` or `"key": "value"` for a name that holds a secret. */
const NAMED =
  /((?:access|refresh|id)?_?(?:token|secret|password|passwd|api_?key|apikey|authorization)["']?\s*[:=]\s*["']?)[^\s"'&,;)}]{4,}/gi;
/** Any long run of letters and digits that mixes both: a key, a hash, an opaque id. Bundle hashes are shorter. */
const OPAQUE = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g;
/** A phone number or any other number of nine digits or more (a date or a version has fewer and is kept). */
const LONG_NUMBER = /\+?\d[\d\s().-]{7,}\d/g;
const digits = (s: string) => s.replace(/\D/g, '').length;
/** The query and fragment of an address or path: where search words, codes and ids travel. */
const QUERY = /((?:https?:\/\/|\/)[^\s"')?#]*)[?#][^\s"')]*/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
const CONTROL = /[\u0000-\u001f\u007f]+/g;

/** One string with everything that could name a person or open an account replaced, cut to `max`. */
export function scrubText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return (
    value
      // cut first, generously, so a huge field costs nothing; the final cut is after the replacements
      .slice(0, max * 4)
      .replace(CONTROL, ' ')
      .replace(EMAIL, '[email]')
      .replace(QUERY, '$1')
      .replace(JWT, '[token]')
      .replace(BEARER, '$1 [token]')
      .replace(NAMED, '$1[redacted]')
      .replace(KEYED, '[token]')
      .replace(UUID, '[id]')
      .replace(OPAQUE, '[token]')
      .replace(LONG_NUMBER, (m) => (digits(m) >= 9 ? '[number]' : m))
      .trim()
      .slice(0, max)
  );
}

/**
 * The report in a request body, cleaned, or undefined when it is not one (too big, not JSON, not an object, or with
 * neither a name nor a message). `uaHeader` is the request's own User-Agent, used when the body names none.
 */
export function parseClientError(raw: string, uaHeader?: string | null): ClientErrorReport | undefined {
  if (!raw || raw.length > CLIENT_ERROR_MAX_BYTES) return undefined;
  if (new TextEncoder().encode(raw).length > CLIENT_ERROR_MAX_BYTES) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  const name = scrubText(b.name, CAPS.name);
  const message = scrubText(b.message, CAPS.message);
  if (!name && !message) return undefined;
  const stack = (Array.isArray(b.stack) ? b.stack : [])
    .filter((l): l is string => typeof l === 'string')
    .slice(0, CLIENT_ERROR_STACK_LINES)
    .map((l) => scrubText(l, CAPS.frame))
    .filter(Boolean);
  return {
    name: name || 'Error',
    message,
    stack,
    route: scrubText(b.route, CAPS.route),
    build: scrubText(b.build, CAPS.build),
    ua: scrubText(typeof b.userAgent === 'string' ? b.userAgent : (uaHeader ?? ''), CAPS.ua),
  };
}

/**
 * The request body as text, read no further than `max` bytes: undefined when it is longer (the rest is not read), so
 * a body sent without a length cannot make the function read megabytes.
 */
export async function readCapped(req: Request, max = CLIENT_ERROR_MAX_BYTES): Promise<string | undefined> {
  const reader = req.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}
