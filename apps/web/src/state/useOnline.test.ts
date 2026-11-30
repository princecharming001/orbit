import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isOnline,
  noteNetworkFailure,
  noteNetworkSuccess,
  resetOnlineForTests,
  subscribeOnline,
  watchOnline,
} from './useOnline';

function browser(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  resetOnlineForTests();
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  resetOnlineForTests();
});

describe('online state', () => {
  it("follows the browser's offline and online events, and tells whoever listens once per change", () => {
    const seen: boolean[] = [];
    subscribeOnline(() => seen.push(isOnline()));
    expect(isOnline()).toBe(true);
    browser(false);
    expect(isOnline()).toBe(false);
    // the same event twice is one change
    window.dispatchEvent(new Event('offline'));
    browser(true);
    expect(isOnline()).toBe(true);
    expect(seen).toEqual([false, true]);
  });

  it('counts as offline when requests keep failing and its own site does not answer either', async () => {
    const probe = vi.fn(async () => false);
    resetOnlineForTests({ probe });
    watchOnline();
    noteNetworkFailure();
    // one failure is a blip: nothing is checked yet
    expect(probe).not.toHaveBeenCalled();
    noteNetworkFailure();
    await vi.waitFor(() => expect(isOnline()).toBe(false));
    expect(probe).toHaveBeenCalledTimes(1);
    // any request that gets through ends it
    noteNetworkSuccess();
    expect(isOnline()).toBe(true);
  });

  it("stays online when only Orbit's server is down: its own site still answers", async () => {
    const probe = vi.fn(async () => true);
    resetOnlineForTests({ probe });
    watchOnline();
    noteNetworkFailure();
    noteNetworkFailure();
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    expect(isOnline()).toBe(true);
  });

  it('keeps checking while it counts as offline, and comes back when the site answers', async () => {
    vi.useFakeTimers();
    let reachable = false;
    const probe = vi.fn(async () => reachable);
    resetOnlineForTests({ probe });
    watchOnline();
    noteNetworkFailure();
    noteNetworkFailure();
    await vi.advanceTimersByTimeAsync(0);
    expect(isOnline()).toBe(false);
    reachable = true;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(isOnline()).toBe(true);
  });

  it('never checks anything before something on screen is watching', () => {
    const probe = vi.fn(async () => false);
    resetOnlineForTests({ probe });
    for (let i = 0; i < 5; i++) noteNetworkFailure();
    expect(probe).not.toHaveBeenCalled();
    expect(isOnline()).toBe(true);
  });
});
