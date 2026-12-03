import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadOneByOne } from './lazyPages';

/**
 * The pages download in the background once the app is open (CH-30). Their code runs on the thread that works out a
 * chat answer, so the first answer after opening Orbit took about twice as long while they came in: they wait.
 */
describe('loading the pages in the background', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function pages(names: string[]) {
    const loaded: string[] = [];
    return {
      loaded,
      list: names.map((n) => () => {
        loaded.push(n);
        return Promise.resolve();
      }),
    };
  }

  it('loads them in order, one at each idle moment', async () => {
    const { loaded, list } = pages(['people', 'inbox', 'map']);
    loadOneByOne(list, () => false);
    await vi.advanceTimersByTimeAsync(250);
    expect(loaded).toEqual(['people']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loaded).toEqual(['people', 'inbox', 'map']);
  });

  it('loads none while an answer is being worked out, and carries on when it is done', async () => {
    const { loaded, list } = pages(['people', 'inbox', 'map']);
    let answering = true;
    loadOneByOne(list, () => answering);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loaded).toEqual([]);
    answering = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loaded).toEqual(['people', 'inbox', 'map']);
  });

  it('stops between two pages when an answer starts in the middle', async () => {
    const { loaded, list } = pages(['people', 'inbox', 'map']);
    let answering = false;
    loadOneByOne(list, () => answering);
    await vi.advanceTimersByTimeAsync(250);
    expect(loaded).toEqual(['people']);
    answering = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loaded).toEqual(['people']);
  });

  it('does not stop for a page that fails to load', async () => {
    const loaded: string[] = [];
    const list = [
      () => {
        loaded.push('people');
        return Promise.reject(new Error('offline'));
      },
      () => {
        loaded.push('inbox');
        return Promise.resolve();
      },
    ];
    loadOneByOne(list, () => false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loaded).toEqual(['people', 'inbox']);
  });
});
