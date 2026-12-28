import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepAfterSetup, takeAfterSetup } from './afterSetup';

describe('the page kept for after setup', () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('keeps a friend invite, gives it back once, and keeps nothing else', () => {
    keepAfterSetup('/settings');
    expect(takeAfterSetup()).toBeUndefined();
    keepAfterSetup('/friends/join/abc123');
    expect(takeAfterSetup()).toBe('/friends/join/abc123');
    expect(takeAfterSetup()).toBeUndefined();
  });

  it('lets an invite older than a day go', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 1) });
    keepAfterSetup('/friends/join/abc123');
    vi.setSystemTime(Date.UTC(2026, 11, 2, 1));
    expect(takeAfterSetup()).toBeUndefined();
  });

  it('survives another tab: it is kept for the browser, not the tab', () => {
    keepAfterSetup('/friends/join/abc123');
    sessionStorage.clear();
    expect(takeAfterSetup()).toBe('/friends/join/abc123');
  });
});
