/**
 * The page boundary: a page that throws is reported (so somebody sees it), and a chunk that cannot load because the
 * wifi is gone never makes the app reload itself into the browser's "no internet" page: the page's place says so, and
 * the page is drawn again when the connection is back.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetErrorReportingForTests } from '../errorReport';
import { setOrbitApiBaseForTests } from '../integrations/orbitApi';
import { resetOnlineForTests, watchOnline } from '../state/useOnline';
import { ErrorBoundary, handlePreloadError, isStaleChunk, reloadOnce } from './ErrorBoundary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let reports: Record<string, unknown>[];

function Broken({ error }: { error: Error }): never {
  throw error;
}

beforeEach(() => {
  reports = [];
  sessionStorage.clear();
  setOrbitApiBaseForTests('https://orbit.test/functions/v1/orbit-api');
  resetErrorReportingForTests(async (_input, init) => {
    reports.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setOrbitApiBaseForTests(undefined);
  resetErrorReportingForTests();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  resetOnlineForTests();
  vi.restoreAllMocks();
});

function browser(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

describe('the page boundary', () => {
  it('a page that throws shows the calm fallback and is reported, once', async () => {
    const error = new TypeError("Cannot read properties of undefined (reading 'displayName')");
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Broken error={error} />
        </ErrorBoundary>,
      ),
    );
    const fallback = host.querySelector('[data-testid="error-boundary"]')!;
    // the calm crash screen: what happened, Reload and Go home, and the error's own words behind Details
    expect(fallback.textContent).toContain('Something broke on this screen');
    expect(fallback.querySelector('[data-testid="error-boundary-reload"]')!.textContent).toBe('Reload');
    expect(fallback.querySelector('[data-testid="error-boundary-home"]')).toBeTruthy();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      name: 'TypeError',
      message: "Cannot read properties of undefined (reading 'displayName')",
    });
    expect(Object.keys(reports[0]!).sort()).toEqual([
      'build',
      'message',
      'name',
      'route',
      'stack',
      'userAgent',
    ]);
  });

  it('a file that did not load in the first seconds back online is the network settling: no reload', () => {
    watchOnline();
    browser(false);
    browser(true);
    // a style is let go; a page's code throws, or the page would be drawn from nothing. Nothing is reloaded or remembered as one
    expect(handlePreloadError(new Error('Unable to preload CSS for /assets/People-abc.css'))).toBe(true);
    const missing = new TypeError('Failed to fetch dynamically imported module: /assets/People-abc.js');
    expect(handlePreloadError(missing)).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it('offline, a part of the app that cannot be fetched never reloads the page', async () => {
    browser(false);
    // nothing is reloaded, and nothing is remembered as a reload (so the real one still happens when it should)
    expect(reloadOnce()).toBe(false);
    expect(sessionStorage.length).toBe(0);
    const missing = new TypeError('Failed to fetch dynamically imported module: /assets/People-abc.js');
    expect(isStaleChunk(missing)).toBe(true);
    let fetched = false;
    function Page() {
      if (!fetched) throw missing;
      return <p data-testid="the-page">People</p>;
    }
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Page />
        </ErrorBoundary>,
      ),
    );
    // the page's place says so calmly, with the rest of the app around it: no crash, no Reload
    const offline = host.querySelector('[data-testid="page-offline"]')!;
    expect(offline.textContent).toBe("You're offline.This page opens when you're back online.");
    expect(offline.getAttribute('role')).toBe('status');
    expect(host.querySelector('[data-testid="error-boundary"]')).toBeNull();
    expect(host.querySelector('button')).toBeNull();
    // and a missing file while offline is not a crash to report
    expect(reports).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
    // the connection comes back: the page is drawn again by itself
    fetched = true;
    await act(async () => browser(true));
    expect(host.querySelector('[data-testid="the-page"]')?.textContent).toBe('People');
    expect(host.querySelector('[data-testid="page-offline"]')).toBeNull();
  });

  it('a page that crashes while offline is still a crash', async () => {
    browser(false);
    const error = new TypeError("Cannot read properties of undefined (reading 'displayName')");
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Broken error={error} />
        </ErrorBoundary>,
      ),
    );
    expect(host.querySelector('[data-testid="page-offline"]')).toBeNull();
    expect(host.querySelector('[data-testid="error-boundary"]')).not.toBeNull();
  });
});
