import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { Landing } from './Landing';

/**
 * The landing page does not carry the engine: the demo's and setup's code is downloaded the first time a button asks
 * for it (SH-02). When that download fails (no connection, or a deploy replaced the file since the page opened) the
 * student must not be left looking at "Preparing demo" for good.
 */

// the file that holds the demo's engine cannot be downloaded
vi.mock('../engine/demo', () => {
  throw new Error('the file could not be downloaded');
});
vi.mock('../components/landing/NetworkDemo', () => ({ default: () => null }));
// what the error looks like (a missing file after a deploy, or anything else) is the error boundary's own test
// (ErrorBoundary.test.tsx): here it is whatever the test says
const reload = vi.hoisted(() => ({ reloadOnce: vi.fn(() => false), stale: true }));
vi.mock('../components/ErrorBoundary', async (original) => ({
  ...(await original<typeof import('../components/ErrorBoundary')>()),
  reloadOnce: reload.reloadOnce,
  isStaleChunk: () => reload.stale,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function open() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <Landing />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
  });
  for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  return {
    host,
    close: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

const press = async (host: HTMLElement, name: RegExp) => {
  const button = Array.from(host.querySelectorAll('button')).find((b) => name.test(b.textContent ?? ''));
  expect(button, `a button named ${name}`).toBeTruthy();
  await act(async () => {
    button!.click();
  });
  for (let i = 0; i < 10; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};

describe('the demo button when the engine cannot be downloaded', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    reload.reloadOnce.mockClear();
    reload.reloadOnce.mockReturnValue(false);
    reload.stale = true;
  });

  it('clears the progress pill, says so, and builds and wipes nothing', async () => {
    const { host, close } = await open();
    await press(host, /^Try the demo$/);
    expect(document.querySelector('[data-testid="landing-progress"]')).toBeNull();
    expect(document.querySelector('[data-testid="toasts"]')?.textContent).toMatch(/didn't load|offline/i);
    // the button is back: it can be pressed again
    expect(
      Array.from(host.querySelectorAll('button')).some((b) => /^Try the demo$/.test(b.textContent ?? '')),
    ).toBe(true);
    expect(await db.users.count()).toBe(0);
    close();
  });

  it('loads the new version once when a deploy replaced the file (and says nothing else)', async () => {
    reload.reloadOnce.mockReturnValue(true);
    const { host, close } = await open();
    await press(host, /^Try the demo$/);
    expect(reload.reloadOnce).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="landing-progress"]')).toBeNull();
    expect(document.querySelector('[data-testid="toasts"]')?.textContent ?? '').not.toMatch(/didn't load/i);
    close();
  });

  it('does not reload for an error that is not a missing file', async () => {
    reload.stale = false;
    const { host, close } = await open();
    await press(host, /^Try the demo$/);
    expect(reload.reloadOnce).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="toasts"]')?.textContent).toMatch(/didn't load|offline/i);
    close();
  });
});
