/**
 * The two requests the import makes, from the student's own LinkedIn tab and in their own session, the same ones
 * LinkedIn's connections page makes. LinkedIn wants its session cookie repeated in a header; it is read here, used
 * for that one header and never sent anywhere else, not even to the extension's background.
 *
 * Nothing here decides when to ask or whether to ask again: background/importer.ts does. Every answer that is not a
 * plain 200 comes back as the reason to stop.
 */
import type { PageResult, ReadError, SelfResult } from '../shared/messages';
import { parseConnections, parseSelf } from './parse';

const LIST =
  '/voyager/api/relationships/dash/connections' +
  '?decorationId=com.linkedin.voyager.dash.deco.web.mynetwork.ConnectionListWithProfile-16' +
  '&q=search&sortType=RECENTLY_ADDED';
const ME = '/voyager/api/me';
const TIMEOUT_MS = 30_000;

/** The session cookie LinkedIn wants back in `csrf-token`, without its quotes. */
export function csrfFrom(cookies: string): string | undefined {
  const m = cookies.match(/(?:^|;\s*)JSESSIONID=("?)([^";]+)\1/);
  return m?.[2] || undefined;
}

/** What a status that is not 200 means for the import. */
export function errorOf(res: Pick<Response, 'status' | 'type'>): ReadError | undefined {
  // sent elsewhere: to sign in, or to a check that the student is a person
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return 'linkedin_signed_out';
  if (res.status === 200) return undefined;
  if (res.status === 401) return 'linkedin_signed_out';
  if (res.status === 400 || res.status === 404 || res.status === 410) return 'changed';
  return 'linkedin_said_no';
}

async function get(path: string, csrf: string): Promise<{ json: unknown } | { error: ReadError }> {
  let res: Response;
  try {
    res = await fetch(`https://www.linkedin.com${path}`, {
      headers: {
        accept: 'application/vnd.linkedin.normalized+json+2.1',
        'csrf-token': csrf,
        'x-restli-protocol-version': '2.0.0',
      },
      credentials: 'include',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { error: 'network' };
  }
  const error = errorOf(res);
  if (error) return { error };
  let body: string;
  try {
    body = await res.text();
  } catch {
    return { error: 'network' };
  }
  try {
    return { json: JSON.parse(body) };
  } catch {
    // a page where a list was asked for
    return { error: 'changed' };
  }
}

/** The session whose owner the import last asked about. A list is only read in that same session. */
let checked: string | undefined;

export async function readSelf(): Promise<SelfResult> {
  const csrf = csrfFrom(document.cookie);
  if (!csrf) return { ok: false, error: 'linkedin_signed_out' };
  const got = await get(ME, csrf);
  if ('error' in got) return { ok: false, error: got.error };
  const self = parseSelf(got.json);
  if (!self) return { ok: false, error: 'changed' };
  checked = csrf;
  return { ok: true, self };
}

export async function readConnections(start: number, count: number): Promise<PageResult> {
  const csrf = csrfFrom(document.cookie);
  if (!csrf) return { ok: false, error: 'linkedin_signed_out' };
  if (csrf !== checked) return { ok: false, error: 'check_self' };
  const got = await get(`${LIST}&start=${start}&count=${count}`, csrf);
  if ('error' in got) return { ok: false, error: got.error };
  const page = parseConnections(got.json);
  return page ? { ok: true, page } : { ok: false, error: 'changed' };
}
