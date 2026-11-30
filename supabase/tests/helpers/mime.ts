/**
 * Reads back a message as _shared/sending/mime.ts writes it, the way a mail client would: the top headers, then every
 * leaf part (multipart containers opened by their own boundary) with its base64 body decoded.
 */
export interface MimePart {
  /** the media type alone, lower case: text/plain, text/html, application/pdf */
  type: string;
  headers: Record<string, string>;
  /** the decoded body as UTF-8 text */
  text: string;
  bytes: Buffer;
}

export interface ParsedMime {
  headers: Record<string, string>;
  /** the top-level media type */
  type: string;
  /** every boundary declared, outermost first */
  boundaries: string[];
  parts: MimePart[];
}

function split(entity: string): { headers: Record<string, string>; body: string } {
  const at = entity.indexOf('\r\n\r\n');
  const head = at < 0 ? entity : entity.slice(0, at);
  const headers: Record<string, string> = {};
  for (const line of head.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { headers, body: at < 0 ? '' : entity.slice(at + 4) };
}

const typeOf = (headers: Record<string, string>) =>
  (headers['content-type'] ?? 'text/plain').split(';')[0]!.trim().toLowerCase();

function walk(entity: string, out: ParsedMime): void {
  const { headers, body } = split(entity);
  const type = typeOf(headers);
  if (!type.startsWith('multipart/')) {
    if (headers['content-transfer-encoding'] !== 'base64') throw new Error(`part ${type} is not base64`);
    const bytes = Buffer.from(body.replace(/\s+/g, ''), 'base64');
    out.parts.push({ type, headers, text: bytes.toString('utf8'), bytes });
    return;
  }
  const boundary = /boundary="([^"]+)"/.exec(headers['content-type']!)?.[1];
  if (!boundary) throw new Error(`${type} with no boundary`);
  out.boundaries.push(boundary);
  const close = `\r\n--${boundary}--`;
  const end = body.lastIndexOf(close);
  if (end < 0) throw new Error(`boundary ${boundary} is never closed`);
  const pieces = `\r\n${body.slice(0, end)}`.split(`\r\n--${boundary}\r\n`);
  if (pieces[0]!.trim()) throw new Error(`text before the first ${boundary}`);
  for (const piece of pieces.slice(1)) walk(piece, out);
}

/** The message from `raw` as Gmail's users.messages.send takes it (base64url), or from the message text itself. */
export function parseMime(message: string, encoded = false): ParsedMime {
  const text = encoded
    ? Buffer.from(message.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    : message;
  const { headers } = split(text);
  const out: ParsedMime = { headers, type: typeOf(headers), boundaries: [], parts: [] };
  walk(text, out);
  return out;
}

/** A header value with RFC 2047 B-encoded words decoded ("=?UTF-8?B?…?="). */
export function decodeHeader(value: string): string {
  return value.replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (_, b64: string) =>
    Buffer.from(b64, 'base64').toString('utf8'),
  );
}
