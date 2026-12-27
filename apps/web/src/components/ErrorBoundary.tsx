import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../errorReport';
import { isOffline, justReconnected, onceOnline } from '../state/useOnline';
import { EmptyState, StateCard } from '../ui';
import { inWalkFrame, tellPage } from '../walkFrame';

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
  // the walkthrough's frame keeps nothing over a reload, this included: it is closed instead (WalkHost)
  if (inWalkFrame) return false;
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
 * A part of the app that did not download (vite's `vite:preloadError`). Online, a deploy replaced it: load the new
 * version once. Just after the connection came back it is the network settling, so nothing reloads. Returns true when
 * the error is handled (the caller stops it from throwing): a style that did not load, whose page can still open. A
 * page's code that did not load has to throw, or the import answers with nothing and the page crashes on it
 * (state/useOnline `whenOnline` keeps one from being asked for too early).
 */
export function handlePreloadError(error?: unknown): boolean {
  if (justReconnected()) return !isStaleChunk(error);
  return reloadOnce();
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

/** What a thrown value says, in one line, for the details the student can open (never a stack). */
export function errorText(error: unknown): string {
  const e = error as { name?: string; message?: string } | null;
  const said = typeof error === 'string' ? error : (e?.message ?? '');
  const line = String(said).split('\n')[0]!.trim().slice(0, 300);
  if (!line) return 'No message came with the error.';
  return e?.name && e.name !== 'Error' && !line.startsWith(e.name) ? `${e.name}: ${line}` : line;
}

/**
 * The screen a crash leaves: calm, full page, with the way on (reload, or home) and the error's own words behind a
 * disclosure for whoever wants to pass them on.
 */
export function CrashScreen({ error, home }: { error: unknown; home: string }) {
  return (
    <div className="h-full min-h-[320px] flex items-center justify-center p-6" data-testid="error-boundary">
      <StateCard
        tone="problem"
        size="page"
        title="Something broke on this screen"
        body="Nothing you saved is lost. Reload to try again, or go home."
        action={{ label: 'Reload', onClick: () => window.location.reload(), testId: 'error-boundary-reload' }}
        secondary={{
          label: 'Go home',
          // a full load of the home page: the part of the app that broke is started fresh
          onClick: () => window.location.assign(home),
          testId: 'error-boundary-home',
        }}
      >
        <details className="mt-5 w-full max-w-[26rem] text-left" data-testid="error-boundary-details">
          <summary className="mx-auto w-fit cursor-pointer select-none text-[13px] font-medium text-ink-2 hover:text-ink">
            Details
          </summary>
          <p className="mt-2 rounded-[8px] bg-canvas-2 px-3 py-2 text-[12.5px] leading-[1.5] text-ink-2 break-words font-mono">
            {errorText(error)}
          </p>
        </details>
      </StateCard>
    </div>
  );
}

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
    // in the walkthrough's frame nothing can be put right: the page under it takes it away
    tellPage('failed');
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
    return <CrashScreen error={this.state.error} home={import.meta.env.BASE_URL} />;
  }
}
