import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { afterOpen, holdOpen, setAfterOpenBusy } from './afterOpen';
import { askable } from './askable';

describe('the work after the first page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(async () => {
    setAfterOpenBusy(() => false);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
  });

  it('runs one job at a time, in order, each after the one before has finished', async () => {
    const seen: string[] = [];
    let finish = () => {};
    afterOpen(() => {
      seen.push('a');
      return new Promise<void>((r) => {
        finish = r;
      });
    });
    afterOpen(() => seen.push('b'));
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual(['a']);
    finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).toEqual(['a', 'b']);
  });

  it('goes on past a job that fails, one that throws and one that never ends', async () => {
    const seen: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    afterOpen(() => Promise.reject(new Error('no connection')));
    afterOpen(() => {
      throw new Error('broken');
    });
    afterOpen(() => new Promise(() => undefined));
    afterOpen(() => seen.push('last'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen).toEqual(['last']);
  });

  it('waits while a page is loading, but not for ever, and while an answer is being worked out', async () => {
    const seen: string[] = [];
    const release = holdOpen();
    afterOpen(() => seen.push('a'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(seen).toEqual([]);
    release();
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual(['a']);

    const stuck = holdOpen();
    afterOpen(() => seen.push('b'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toEqual(['a', 'b']);
    stuck();

    let answering = true;
    setAfterOpenBusy(() => answering);
    afterOpen(() => seen.push('c'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(seen).toEqual(['a', 'b']);
    answering = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual(['a', 'b', 'c']);
  });

  it('leaves out a job that was dropped before its turn', async () => {
    const seen: string[] = [];
    const drop = afterOpen(() => seen.push('a'));
    afterOpen(() => seen.push('b'));
    drop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual(['b']);
  });
});

describe('asking for a part of the shell that is not there yet', () => {
  it('keeps the request and gives it to the part once, as it arrives', () => {
    const tour = askable();
    const opened = vi.fn();
    tour.ask();
    const stop = tour.onAsk(opened);
    expect(opened).toHaveBeenCalledTimes(1);
    tour.ask();
    expect(opened).toHaveBeenCalledTimes(2);
    stop();
    tour.onAsk(opened)();
    expect(opened).toHaveBeenCalledTimes(2);
  });
});
