/**
 * Work that carries on behind the answer: a press is answered as soon as it is recorded, and the slow part (LinkedIn,
 * Gmail, Claude) runs on in the same isolate through the runtime's `waitUntil`. An isolate can die at any moment, so
 * whatever must not be lost also has a job in the queue or a row that says where it stood; this only saves the wait.
 */

/** Hands a promise to the runtime to finish after the answer went. Undefined where there is no such thing (tests). */
export type Behind = (work: Promise<unknown>) => void;

/** `waitUntil` as a Behind: a failure is logged here, since nobody is waiting for it any more. */
export function behindOf(waitUntil: ((p: Promise<unknown>) => void) | undefined): Behind | undefined {
  if (!waitUntil) return undefined;
  return (work) =>
    waitUntil(
      work.catch((e) => console.error('[orbit behind]', e instanceof Error ? (e.stack ?? e.message) : e)),
    );
}

/** Runs it behind the answer when that is possible, else waits for it. Never throws: use it for work that may fail. */
export async function behindOrNow(behind: Behind | undefined, work: () => Promise<unknown>): Promise<void> {
  const p = Promise.resolve().then(work);
  if (behind) return behind(p);
  await p.catch((e) => console.error('[orbit behind]', e instanceof Error ? e.message : e));
}

/**
 * A read started now and waited for later, so reads that do not need each other go together while their refusals keep
 * their order. A failure is thrown where it is awaited; one nobody gets to await is not an unhandled rejection.
 */
export function started<T>(work: Promise<T>): Promise<T> {
  work.catch(() => undefined);
  return work;
}
