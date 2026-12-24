/**
 * A fetch that gives up. An outside service that never answers used to hold the student's press (and the isolate)
 * until the platform cut it off; with this it fails with a plain reason in a known time. Kept free of Deno APIs.
 */

/** An outside service did not answer in time. The message is shown to the student as it is. */
export class TimedOut extends Error {
  constructor(who = 'The other side') {
    super(`${who} took too long to answer. Try again in a minute.`);
    this.name = 'TimedOut';
  }
}

/** Whether an error is what fetch, or reading its answer, throws when time is up. */
export function isTimeout(e: unknown): boolean {
  return e instanceof TimedOut || (e instanceof Error && e.name === 'TimeoutError');
}

/**
 * `doFetch` with a limit of `ms` for the whole call, its answer's body included. A call that brings a signal of its own
 * keeps that one instead. Nothing is tried again here: a write that ran out of time may still have gone through.
 */
export function timedFetch(doFetch: typeof fetch, ms: number, who?: string): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (init?.signal) return doFetch(input, init);
    try {
      return await doFetch(input, { ...init, signal: AbortSignal.timeout(ms) });
    } catch (e) {
      throw isTimeout(e) ? new TimedOut(who) : e;
    }
  }) as typeof fetch;
}
