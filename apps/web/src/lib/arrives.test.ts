import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetOnlineForTests } from '../state/useOnline';
import { arrives } from './arrives';

describe('a part of the app downloaded later', () => {
  const online = (is: boolean) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => is });
    window.dispatchEvent(new Event(is ? 'online' : 'offline'));
  };
  beforeEach(() => {
    vi.useFakeTimers();
    resetOnlineForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    online(true);
    resetOnlineForTests();
  });

  it('is tried again when the download failed, or came back with nothing', async () => {
    const load = vi
      .fn<() => Promise<string | undefined>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue('here');
    const part = arrives(load)();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(part).resolves.toBe('here');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('never breaks the page: after a few tries its place stays empty', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const settled = vi.fn();
    void arrives(() => Promise.reject(new TypeError('Failed to fetch')))().then(settled, settled);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledTimes(1);
    said.mockRestore();
  });

  it('waits for the connection instead of trying without one', async () => {
    online(false);
    const load = vi.fn(async () => 'here');
    const part = arrives(load)();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).not.toHaveBeenCalled();
    online(true);
    await expect(part).resolves.toBe('here');
  });
});
