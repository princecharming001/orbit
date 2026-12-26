import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isOffline,
  isOnline,
  justReconnected,
  noteNetworkFailure,
  noteNetworkSuccess,
  onceOnline,
  resetOnlineForTests,
  subscribeOnline,
  watchOnline,
  whenOnline,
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
  it('knows the connection came back a moment ago, and forgets after a while', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-06T10:00:00Z'));
    watchOnline();
    // never offline: nothing came back
    expect(justReconnected()).toBe(false);
    browser(false);
    expect(justReconnected()).toBe(false);
    browser(true);
    expect(justReconnected()).toBe(true);
    vi.setSystemTime(new Date('2026-10-06T10:00:09Z'));
    expect(justReconnected()).toBe(true);
    vi.setSystemTime(new Date('2026-10-06T10:00:11Z'));
    expect(justReconnected()).toBe(false);
  });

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

describe('a download that needs the connection', () => {
  it('starts at once with a connection', async () => {
    const load = vi.fn(async () => 'the page');
    await expect(whenOnline(load)()).resolves.toBe('the page');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('is not asked for while offline, and starts by itself when the connection is back', async () => {
    browser(false);
    expect(isOffline()).toBe(true);
    const load = vi.fn(async () => 'the page');
    const page = whenOnline(load)();
    await new Promise((r) => setTimeout(r, 10));
    // a download tried offline is remembered as failed by the browser: it must not be tried at all
    expect(load).not.toHaveBeenCalled();
    browser(true);
    await expect(page).resolves.toBe('the page');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('back online, waits until the network carries something, so a download is never tried too early', async () => {
    let carries = false;
    const probe = vi.fn(async () => carries);
    resetOnlineForTests({ probe });
    watchOnline();
    browser(false);
    const load = vi.fn(async () => 'the page');
    const early = whenOnline(load)();
    // the browser says online before its event is heard, and before anything gets through
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    const beforeTheEvent = whenOnline(load)();
    browser(true);
    const after = whenOnline(load)();
    await new Promise((r) => setTimeout(r, 400));
    expect(probe.mock.calls.length).toBeGreaterThan(1);
    expect(load).not.toHaveBeenCalled();
    carries = true;
    await expect(Promise.all([early, beforeTheEvent, after])).resolves.toHaveLength(3);
    // settled: the next one is not checked again
    const asked = probe.mock.calls.length;
    await whenOnline(load)();
    expect(probe).toHaveBeenCalledTimes(asked);
  });

  it('counts a site that stopped answering as offline, and waits for it to answer again', async () => {
    const probe = vi.fn(async () => false);
    resetOnlineForTests({ probe });
    watchOnline();
    noteNetworkFailure();
    noteNetworkFailure();
    await vi.waitFor(() => expect(isOffline()).toBe(true));
    const load = vi.fn(async () => 'the page');
    const page = whenOnline(load)();
    await new Promise((r) => setTimeout(r, 10));
    expect(load).not.toHaveBeenCalled();
    noteNetworkSuccess();
    await expect(page).resolves.toBe('the page');
  });

  it('once online is called once, and a cancelled wait never is', () => {
    browser(false);
    const kept = vi.fn();
    const dropped = vi.fn();
    onceOnline(kept);
    const cancel = onceOnline(dropped);
    cancel();
    browser(true);
    browser(false);
    browser(true);
    expect(kept).toHaveBeenCalledTimes(1);
    expect(dropped).not.toHaveBeenCalled();
    // with a connection it is called at once
    const now = vi.fn();
    onceOnline(now);
    expect(now).toHaveBeenCalledTimes(1);
  });
});
