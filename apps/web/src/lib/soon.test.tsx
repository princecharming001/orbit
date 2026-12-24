import { act, type ReactNode, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { soon } from './soon';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
const host = document.createElement('div');
/** Draws something afresh, as going to another page and back does. */
async function show(what: ReactNode): Promise<void> {
  if (root) await act(async () => root?.unmount());
  root = createRoot(host);
  await act(async () => root?.render(what));
}
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

const Page = ({ name }: { name: string }) => <p>Hello {name}</p>;
const Waiting = () => <p>one moment</p>;

describe('a part of the app downloaded when it is first shown', () => {
  it('shows the placeholder, then the part the moment its code is here, and at once the next time', async () => {
    let arrive = (_: { default: typeof Page }) => {};
    const load = vi.fn(
      () =>
        new Promise<{ default: typeof Page }>((resolve) => {
          arrive = resolve;
        }),
    );
    const Soon = soon(load, Waiting);
    // its own placeholder, never the one of a Suspense around it: that is the one React holds the page back for
    await show(
      <Suspense fallback={<p>held back</p>}>
        <Soon name="Ana" />
      </Suspense>,
    );
    expect(host.textContent).toBe('one moment');
    await act(async () => arrive({ default: Page }));
    expect(host.textContent).toBe('Hello Ana');
    await show(<Soon name="Ben" />);
    expect(host.textContent).toBe('Hello Ben');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a download that failed reaches the error boundary, and is asked for again the next time', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const load = vi
      .fn<() => Promise<{ default: typeof Page }>>()
      .mockRejectedValueOnce(new Error('no network'))
      .mockResolvedValue({ default: Page });
    const Soon = soon(load, Waiting);
    const page = (
      <ErrorBoundary>
        <Soon name="Ana" />
      </ErrorBoundary>
    );
    await show(page);
    expect(host.textContent).not.toContain('one moment');
    expect(host.textContent).not.toContain('Hello');
    await show(page);
    expect(host.textContent).toBe('Hello Ana');
    quiet.mockRestore();
  });
});
