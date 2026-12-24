/**
 * Runs `fn` at most once per frame, with the newest arguments: for handlers of events that come far more often than
 * the screen is drawn (a pointer moving, a page scrolling). `cancel` drops a call that has not run yet; `flush` runs
 * it now, so the last position of a drag is never lost.
 */
export function perFrame<A extends unknown[]>(
  fn: (...args: A) => void,
): ((...args: A) => void) & { cancel: () => void; flush: () => void } {
  let frame = 0;
  let next: A | undefined;
  const run = () => {
    frame = 0;
    const args = next;
    next = undefined;
    if (args) fn(...args);
  };
  const later = (...args: A) => {
    next = args;
    if (!frame) frame = requestAnimationFrame(run);
  };
  later.cancel = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    next = undefined;
  };
  later.flush = () => {
    if (frame) cancelAnimationFrame(frame);
    run();
  };
  return later;
}
