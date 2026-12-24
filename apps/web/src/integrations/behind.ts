import { newsSoon } from '../engine/newsSoon';
import { type ApiFailure, type ApiResult, type ApiRoutes, type ClientRoute, callApi } from './orbitApi';

/**
 * A long action asked for in the background (docs: POST /actions/result). The server answers once it has taken the
 * action on, does the slow part (LinkedIn) after its answer, and keeps how it ended for a day, so nothing is lost
 * when the tab closes in the middle. This waits for the ending and gives back exactly what the plain route would
 * have answered. A server that does not know `background` answers the plain way, and that is passed on as it is.
 */
export type BehindRoute = Extract<ClientRoute, '/warmups/go' | '/source/connect'>;

/**
 * Between looks: often for the first minute, then now and then. No screen waits on this, so it goes on past the time
 * the server itself needs to start again something that was cut off (10 minutes, _shared/actions.ts): what is said at
 * the end is how it really went.
 */
export const BEHIND = { firstMs: 700, everyMs: 1500, oftenMs: 60_000, thenMs: 10_000, giveUpMs: 900_000 };
/** The code of an action that has still not ended after all that: it may yet, so it is never asked for again. */
export const STILL_WORKING = 'still_working';

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function callBehind<R extends BehindRoute>(
  route: R,
  body: ApiRoutes[R][0],
): Promise<ApiResult<ApiRoutes[R][1]>> {
  const first = await callApi(route, { ...(body as object), background: true } as ApiRoutes[R][0]);
  if (!first.ok) return first;
  const { pending, jobId } = first.value as { pending?: boolean; jobId?: string };
  if (pending !== true || !jobId) return first;
  // what it changes on the server comes with the pull, so the app looks for it soon
  newsSoon();
  const began = Date.now();
  for (let wait = BEHIND.firstMs; Date.now() - began < BEHIND.giveUpMs; ) {
    await pause(wait);
    wait = Date.now() - began < BEHIND.oftenMs ? BEHIND.everyMs : BEHIND.thenMs;
    const r = await callApi('/actions/result', { jobId });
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
    code: STILL_WORKING,
    message: 'Orbit is still working on it. It shows up here as soon as it is done.',
  };
}
