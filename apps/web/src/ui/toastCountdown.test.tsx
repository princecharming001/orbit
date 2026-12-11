/**
 * "Sent to Daniel. 10s to undo." counts down like the line on the page, and its Undo stays for the whole window
 * (audit PP-21).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sentLine } from '../components/approve';
import { ToastProvider, useToast } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
beforeEach(() => vi.useFakeTimers({ now: new Date('2026-10-06T10:00:00Z') }));
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.useRealTimers();
});

function Raise({ windowMs }: { windowMs: number }) {
  const toast = useToast();
  return (
    <button
      type="button"
      data-testid="raise"
      onClick={() => {
        const until = Date.now() + windowMs;
        toast.push({
          text: sentLine('Daniel', Math.round(windowMs / 1000)),
          live: { until, text: (secs) => sentLine('Daniel', secs) },
          ttl: windowMs + 1500,
          action: { label: 'Undo', onClick: () => undefined },
        });
      }}
    >
      raise
    </button>
  );
}

const toasts = () => document.body.querySelector('[data-testid="toasts"]')!;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('a toast with a countdown (PP-21)', () => {
  it('says the seconds left, keeps Undo until the message goes, then leaves', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <MemoryRouter>
          <ToastProvider>
            <Raise windowMs={10_000} />
          </ToastProvider>
        </MemoryRouter>,
      ),
    );
    await act(async () => document.querySelector<HTMLElement>('[data-testid="raise"]')!.click());
    expect(toasts().textContent).toContain('Sent to Daniel. 10s to undo.');

    await advance(3_100);
    expect(toasts().textContent).toContain('Sent to Daniel. 7s to undo.');

    // where the old toast had already gone (8 seconds), the Undo is still there
    await advance(5_000);
    expect(toasts().textContent).toContain('Sent to Daniel. 2s to undo.');
    expect([...toasts().querySelectorAll('button')].some((b) => b.textContent === 'Undo')).toBe(true);

    await advance(1_000);
    expect(toasts().textContent).toContain('Sent to Daniel. 1s to undo.');

    await advance(3_000);
    expect(toasts().textContent).not.toContain('to undo');
  });

  it('PL-25: the seconds are drawn for the eye only; a screen reader hears the sentence once', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <MemoryRouter>
          <ToastProvider>
            <Raise windowMs={10_000} />
          </ToastProvider>
        </MemoryRouter>,
      ),
    );
    await act(async () => document.querySelector<HTMLElement>('[data-testid="raise"]')!.click());
    const heard = () => toasts().querySelector('.sr-only')!.textContent;
    const drawn = () => toasts().querySelector('p [aria-hidden="true"]')!.textContent;
    expect(heard()).toBe('Sent to Daniel. 10s to undo.');
    expect(drawn()).toBe('Sent to Daniel. 10s to undo.');
    await advance(4_100);
    expect(drawn()).toBe('Sent to Daniel. 6s to undo.');
    // what is announced did not change with the count
    expect(heard()).toBe('Sent to Daniel. 10s to undo.');
  });

  it('the one wording for the toast and the page', () => {
    expect(sentLine('Daniel', 10)).toBe('Sent to Daniel. 10s to undo.');
    expect(sentLine('Daniel', 1)).toBe('Sent to Daniel. 1s to undo.');
    expect(sentLine('Daniel', 0)).toBe('Sent to Daniel.');
  });
});
