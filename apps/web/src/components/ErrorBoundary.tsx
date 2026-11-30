import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../errorReport';
import { isOffline, onceOnline } from '../state/useOnline';
import { Button, EmptyState } from '../ui';

const RELOAD_KEY = 'orbit.chunkReloadAt';

/** A lazy page's file that no longer exists: the app was deployed while this tab was open. */
export function isStaleChunk(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null;
  const text = `${e?.name ?? ''} ${e?.message ?? String(error)}`;
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError/i.test(
    text,
  );
}

/** Reloads once for a stale chunk; a second stale chunk within a minute shows the message instead of looping. */
export function reloadOnce(): boolean {
  // No connection: the file is missing because nothing can be fetched, not because of a deploy. A reload now would
  // replace a working app with the browser's "no internet" page and lose whatever is typed, so it never happens.
  if (isOffline()) return false;
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/**
 * In a page's place while its code cannot be downloaded because there is no connection. The page opens by itself
 * once there is one: the code waits for it (state/useOnline `whenOnline`), or the boundary draws the page again.
 */
export function PageOffline() {
  return (
    <div role="status" aria-live="polite" data-testid="page-offline">
      <EmptyState title="You're offline." body="This page opens when you're back online." />
    </div>
  );
}

type Props = {
  children: ReactNode;
  /** the pathname: a new value clears the error (a prop, not a key, so a healthy page never remounts) */
  resetKey?: string;
};

/**
 * Catches a page that throws while rendering (a failed live query, a missing chunk after a deploy) so the rest of
 * the app stays up. A page whose code could not be downloaded because there is no connection is not a crash: it
 * says so calmly in the page's place and is drawn again when the connection is back, never reloaded into the
 * browser's own offline page. Online, a missing chunk still reloads once (a deploy replaced it).
 */
export class ErrorBoundary extends Component<
  Props,
  { error: unknown; reloading: boolean; offline: boolean }
> {
  state = { error: null as unknown, reloading: false, offline: false };
  private stopWaiting: (() => void) | undefined;

  static getDerivedStateFromError(error: unknown) {
    return { error, offline: isStaleChunk(error) && isOffline() };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.clear();
  }

  componentWillUnmount() {
    this.stopWaiting?.();
  }

  /** Draw the page again: the student moved to another page, or the connection is back. */
  private clear() {
    this.stopWaiting?.();
    this.stopWaiting = undefined;
    this.setState({ error: null, offline: false });
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (this.state.offline) {
      this.stopWaiting?.();
      this.stopWaiting = onceOnline(() => {
        this.stopWaiting = undefined;
        this.clear();
      });
      return;
    }
    if (isStaleChunk(error) && reloadOnce()) {
      this.setState({ reloading: true });
      return;
    }
    console.error('[orbit] page error', error, info.componentStack);
    // somebody should see it: name, message, top frames, the page's path and the build, nothing a student typed
    reportError(error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.state.reloading) return null;
    if (this.state.offline) return <PageOffline />;
    return (
      <div
        className="h-full min-h-[240px] flex flex-col items-center justify-center gap-3 p-6 text-center"
        data-testid="error-boundary"
      >
        <p className="text-[14px] text-ink-2">Something went wrong on this page.</p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </div>
    );
  }
}
