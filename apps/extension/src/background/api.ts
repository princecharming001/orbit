/**
 * Orbit's server, as the extension uses it. Only the background calls it, only at the address built in, and only
 * with the extension's own token, which opens the /extension routes and nothing else.
 */
import type {
  ExtensionAskRequest,
  ExtensionAskResponse,
  ExtensionConnectionsRequest,
  ExtensionConnectionsResponse,
  ExtensionLookupRequest,
  ExtensionLookupResponse,
  ExtensionProfile,
  ExtensionStateResponse,
  ExtensionTokenResponse,
} from '@orbit/core/extension';
import type { Failure } from '../shared/bridge';
import { API_BASE } from '../shared/config';

export type ApiFailure = {
  ok: false;
  error: Failure;
  status?: number;
  code?: string;
  message?: string;
  /** milliseconds the server asked to wait */
  retryAfter?: number;
  /** a 429: whether the limit is over in a minute or only tomorrow (`x-orbit-limit`) */
  limit?: 'minute' | 'day';
};
export type ApiResult<T> = { ok: true; value: T } | ApiFailure;

const TIMEOUT_MS = 25_000;

export function failureOf(status: number, code: string | undefined, limit?: string | null): Failure {
  if (status === 401) return 'signed_out';
  if (code === 'already_asked') return 'already_asked';
  if (status === 429 || code === 'rate_limited') return limit === 'day' ? 'day_limit' : 'rate_limited';
  // an error of Orbit's own: it may have done what was asked before it stumbled
  if (status >= 500) return 'no_answer';
  return 'failed';
}

export class Api {
  constructor(
    private token: () => string | undefined,
    /** the server no longer takes this token */
    private onSignedOut: (token: string) => void,
    private base = API_BASE,
  ) {}

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    opts: { open?: boolean; token?: string; timeout?: number } = {},
  ): Promise<ApiResult<T>> {
    const token = opts.open ? undefined : (opts.token ?? this.token());
    if (!opts.open && !token) return { ok: false, error: 'signed_out' };
    let res: Response | undefined;
    let text: string;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(opts.timeout ?? TIMEOUT_MS),
      });
      text = await res.text();
    } catch (e) {
      // offline is only what never left this machine; after that Orbit may have had it, and it is Orbit that is silent
      const late = !!res || (e as Error)?.name === 'TimeoutError';
      return { ok: false, error: late && navigator.onLine !== false ? 'no_answer' : 'offline' };
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (res.ok) {
      if (json === undefined && res.status !== 204)
        return { ok: false, error: 'no_answer', status: res.status };
      return { ok: true, value: json as T };
    }
    const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
    const limit = res.headers.get('x-orbit-limit');
    const error = failureOf(res.status, err?.code, limit);
    if (error === 'signed_out' && token && !opts.token) this.onSignedOut(token);
    const wait = Number(res.headers.get('retry-after'));
    return {
      ok: false,
      error,
      status: res.status,
      ...(err?.code ? { code: err.code } : {}),
      ...(err?.message ? { message: err.message } : {}),
      ...(wait > 0 ? { retryAfter: wait * 1000 } : {}),
      ...(limit === 'minute' || limit === 'day' ? { limit } : {}),
    };
  }

  exchange(code: string, version: string) {
    return this.call<ExtensionTokenResponse>('POST', '/extension/token', { code, version }, { open: true });
  }
  /** Ends a token on the server. Given on its own, because the extension has already let go of it. */
  signOut(token: string) {
    return this.call<void>('POST', '/extension/signout', {}, { token, timeout: 8000 });
  }
  state() {
    return this.call<ExtensionStateResponse>('GET', '/extension/state');
  }
  /** `deep` asks LinkedIn too, through the server: seconds, not moments */
  lookup(profile: ExtensionProfile, deep = false) {
    const body: ExtensionLookupRequest = { profile, ...(deep ? { deep } : {}) };
    return this.call<ExtensionLookupResponse>('POST', '/extension/lookup', body);
  }
  ask(req: ExtensionAskRequest) {
    return this.call<ExtensionAskResponse>('POST', '/extension/ask', req);
  }
  connections(req: ExtensionConnectionsRequest) {
    return this.call<ExtensionConnectionsResponse>('POST', '/extension/connections', req);
  }
}
