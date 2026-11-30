import { Component, type ErrorInfo, type ReactNode } from 'react';
import { StateCard } from '../ui';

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
 * the app stays up.
 */
export class ErrorBoundary extends Component<Props, { error: unknown; reloading: boolean }> {
  state = { error: null as unknown, reloading: false };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isStaleChunk(error) && reloadOnce()) {
      this.setState({ reloading: true });
      return;
    }
    console.error('[orbit] page error', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.state.reloading) return null;
    return <CrashScreen error={this.state.error} home={import.meta.env.BASE_URL} />;
  }
}
