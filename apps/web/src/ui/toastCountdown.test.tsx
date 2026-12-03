/**
 * "Sending to Daniel in 10 seconds." counts down like the line on the page, and its Undo stays for the whole window
 * (audit PP-21).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendingLine } from '../components/approve';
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
          text: sendingLine('Daniel', Math.round(windowMs / 1000)),
          live: { until, text: (secs) => sendingLine('Daniel', secs) },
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
    expect(toasts().textContent).toContain('Sending to Daniel in 10 seconds.');

    await advance(3_100);
    expect(toasts().textContent).toContain('Sending to Daniel in 7 seconds.');

    // where the old toast had already gone (8 seconds), the Undo is still there
    await advance(5_000);
    expect(toasts().textContent).toContain('Sending to Daniel in 2 seconds.');
    expect([...toasts().querySelectorAll('button')].some((b) => b.textContent === 'Undo')).toBe(true);

    await advance(1_000);
    expect(toasts().textContent).toContain('Sending to Daniel in 1 second.');

    await advance(3_000);
    expect(toasts().textContent).not.toContain('Sending to Daniel');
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
    expect(heard()).toBe('Sending to Daniel in 10 seconds.');
    expect(drawn()).toBe('Sending to Daniel in 10 seconds.');
    await advance(4_100);
    expect(drawn()).toBe('Sending to Daniel in 6 seconds.');
    // what is announced did not change with the count
    expect(heard()).toBe('Sending to Daniel in 10 seconds.');
  });

  it('the one wording for the toast and the page', () => {
    expect(sendingLine('Daniel', 10)).toBe('Sending to Daniel in 10 seconds.');
    expect(sendingLine('Daniel', 1)).toBe('Sending to Daniel in 1 second.');
    expect(sendingLine('Daniel', 0)).toBe('Sending to Daniel now.');
  });
});
