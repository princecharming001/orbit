import { type ApiFailure, type ApiResult, type ApiRoutes, type ClientRoute, callApi } from './orbitApi';

/**
 * A long action asked for in the background (docs: POST /actions/result). The server answers once it has taken the
 * action on, does the slow part (LinkedIn) after its answer, and keeps how it ended for a day, so nothing is lost
 * when the tab closes in the middle. This waits for the ending and gives back exactly what the plain route would
 * have answered. A server that does not know `background` answers the plain way, and that is passed on as it is.
 */
export type BehindRoute = Extract<ClientRoute, '/warmups/go' | '/source/connect'>;

/** Between looks, and how long one is waited for before it is left to the pull. */
export const BEHIND = { firstMs: 700, everyMs: 1500, giveUpMs: 150_000 };

type Ending =
  | { status: 'pending' }
  | { status: 'done'; result: unknown }
  | { status: 'failed'; error: { code: string; message: string } };

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function callBehind<R extends BehindRoute>(
  route: R,
  body: ApiRoutes[R][0],
): Promise<ApiResult<ApiRoutes[R][1]>> {
  const first = await callApi(route, { ...(body as object), background: true } as ApiRoutes[R][0]);
  if (!first.ok) return first;
  const { pending, jobId } = first.value as { pending?: boolean; jobId?: string };
  if (pending !== true || !jobId) return first;
  const ask = callApi as unknown as (
    route: '/actions/result',
    body: { jobId: string },
  ) => Promise<ApiResult<Ending>>;
  const until = Date.now() + BEHIND.giveUpMs;
  for (let wait = BEHIND.firstMs; Date.now() < until; wait = BEHIND.everyMs) {
    await pause(wait);
    const r = await ask('/actions/result', { jobId });
    if (!r.ok) {
      // a connection that comes and goes: the action goes on without this tab, so it is only looked for again
      if (r.reason === 'network' || r.reason === 'rate_limited' || (r.status ?? 0) >= 500) continue;
      return r;
    }
    if (r.value.status === 'done') return { ok: true, value: r.value.result as ApiRoutes[R][1] };
    if (r.value.status === 'failed') {
      const f: ApiFailure = {
        ok: false,
        reason: 'error',
        message: r.value.error.message,
        code: r.value.error.code,
      };
      return f;
    }
  }
  return {
    ok: false,
    reason: 'error',
    code: 'still_working',
    message: 'Orbit is still working on it. It shows up here as soon as it is done.',
  };
}
