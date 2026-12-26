import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everyWhileVisible, useNow } from './visibleClock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let hidden = false;
const show = (is: boolean) => {
  hidden = !is;
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  // back to the page's own `hidden`
  delete (document as { hidden?: boolean }).hidden;
});

describe('a clock that ticks only while the page is visible', () => {
  it('ticks on time while visible, not at all while hidden, and at once when shown again', () => {
    const tick = vi.fn();
    const stop = everyWhileVisible(tick, 30_000);
    vi.advanceTimersByTime(90_000);
    expect(tick).toHaveBeenCalledTimes(3);

    show(false);
    // no timer is left running in the background tab
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10 * 60_000);
    expect(tick).toHaveBeenCalledTimes(3);

    show(true);
    expect(tick).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(30_000);
    expect(tick).toHaveBeenCalledTimes(5);

    stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    show(false);
    show(true);
    expect(tick).toHaveBeenCalledTimes(5);
  });

  it('started in a hidden tab, waits until the tab is shown', () => {
    hidden = true;
    const tick = vi.fn();
    const stop = everyWhileVisible(tick, 1000);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(tick).not.toHaveBeenCalled();
    show(true);
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  describe('useNow', () => {
    let host: HTMLDivElement;
    let root: Root;
    let renders = 0;
    function Clock({ on }: { on?: boolean }) {
      renders++;
      return <span>{useNow(1000, on)}</span>;
    }
    beforeEach(() => {
      vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      renders = 0;
    });
    afterEach(() => {
      act(() => root.unmount());
      host.remove();
    });
    const at = () => Number(host.textContent);

    it('keeps the time while visible, draws nothing while hidden, and is right the moment it is shown', () => {
      const start = Date.now();
      act(() => root.render(<Clock />));
      expect(at()).toBe(start);
      act(() => void vi.advanceTimersByTime(3000));
      expect(at()).toBe(start + 3000);

      act(() => show(false));
      const before = renders;
      act(() => void vi.advanceTimersByTime(60_000));
      expect(renders).toBe(before);
      expect(at()).toBe(start + 3000);

      act(() => show(true));
      expect(at()).toBe(start + 63_000);
    });

    it('runs no timer when there is nothing to count', () => {
      act(() => root.render(<Clock on={false} />));
      expect(vi.getTimerCount()).toBe(0);
      act(() => root.render(<Clock on />));
      expect(vi.getTimerCount()).toBe(1);
      act(() => root.unmount());
      expect(vi.getTimerCount()).toBe(0);
      root = createRoot(host);
    });
  });
});
