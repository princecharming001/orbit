/**
 * The page boundary: a page that throws is reported (so somebody sees it), and a chunk that cannot load because the
 * wifi is gone never makes the app reload itself into the browser's "no internet" page.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetErrorReportingForTests } from '../errorReport';
import { setOrbitApiBaseForTests } from '../integrations/orbitApi';
import { ErrorBoundary, isStaleChunk, reloadOnce } from './ErrorBoundary';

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
  vi.restoreAllMocks();
});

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
    expect(fallback.textContent).toContain('Something went wrong on this page.');
    expect(fallback.querySelector('button')!.textContent).toBe('Reload');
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

  it('offline, a part of the app that cannot be fetched never reloads the page', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    // nothing is reloaded, and nothing is remembered as a reload (so the real one still happens when it should)
    expect(reloadOnce()).toBe(false);
    expect(sessionStorage.length).toBe(0);
    const missing = new TypeError('Failed to fetch dynamically imported module: /assets/People-abc.js');
    expect(isStaleChunk(missing)).toBe(true);
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Broken error={missing} />
        </ErrorBoundary>,
      ),
    );
    // the page says so and stays up, with the rest of the app around it
    expect(host.querySelector('[data-testid="error-boundary"]')).not.toBeNull();
    // and a missing file while offline is not a crash to report
    expect(reports).toHaveLength(0);
  });
});
