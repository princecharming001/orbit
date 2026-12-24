/**
 * What a send that looked instant has to say later. Send request and Send answer the student at once (the press
 * reads as done), while the real call to LinkedIn or the server goes on behind; if that call is refused, the reason
 * comes here and the page shows it as a toast (ui ToastProvider listens). The engine knows nothing of the page.
 */
export interface LateNotice {
  text: string;
  tone?: 'good' | 'bad';
  /** the toast it takes the place of (a send's countdown), by the key that toast was shown under */
  about?: string;
  /** where the fix is (Reconnect LinkedIn), as a page of the app */
  link?: { label: string; to: string };
  /** a button that does something instead (Cancel a message that waits) */
  action?: { label: string; run: () => void };
}

const listeners = new Set<(n: LateNotice) => void>();

/** The page listens; returns the way to stop. */
export function onLateNotice(fn: (n: LateNotice) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function lateNotice(n: LateNotice): void {
  for (const fn of listeners) {
    try {
      fn(n);
    } catch {
      // one listener's trouble never stops the others
    }
  }
}
