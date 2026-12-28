import { afterEach, describe, expect, it, vi } from 'vitest';
import { appComesFirst, appEarly, openedApp, rememberApp } from './openFirst';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("asking for the app's files before the rest of the start-up runs", () => {
  it('does nothing for a browser that never opened the app', () => {
    // this file was loaded with nothing remembered: no download was started
    expect(appEarly).toBeUndefined();
    expect(openedApp()).toBe(false);
    expect(appComesFirst('/')).toBe(false);
  });

  it('starts for a browser that opened the app last time, at the chat and at any page of the app', () => {
    rememberApp(true);
    expect(appComesFirst('/')).toBe(true);
    expect(appComesFirst('/people')).toBe(true);
    expect(appComesFirst('/people/p1')).toBe(true);
    rememberApp(false);
    expect(appComesFirst('/')).toBe(false);
  });

  it('leaves the pages that draw neither the app nor the landing page alone, and the landing page itself', () => {
    rememberApp(true);
    for (const path of [
      '/api',
      '/login',
      '/remove-me',
      '/email/stop',
      '/auth/done',
      '/auth/app',
      '/onboarding/2',
      '/welcome',
    ])
      expect([path, appComesFirst(path)]).toEqual([path, false]);
  });

  it('never starts a download with no connection: the browser would remember that it failed', () => {
    rememberApp(true);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(appComesFirst('/')).toBe(false);
  });

  it("never starts inside another site's frame", () => {
    rememberApp(true);
    const top = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', {
      configurable: true,
      get: () => ({
        get location(): Location {
          throw new Error('another origin');
        },
      }),
    });
    try {
      expect(appComesFirst('/')).toBe(false);
    } finally {
      if (top) Object.defineProperty(window, 'top', top);
    }
  });
});
