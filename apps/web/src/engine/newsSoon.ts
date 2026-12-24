/**
 * Something was just handed to the server and its outcome comes with the pull (a send, a request, a warm-up): the app
 * looks for news every few seconds for a while instead of at its usual pace. Nothing here waits for it.
 */
export function newsSoon(): void {
  void import('./serverSync')
    .then((sync) => (sync as { expectNews?: () => unknown }).expectNews?.())
    .catch(() => undefined);
}
