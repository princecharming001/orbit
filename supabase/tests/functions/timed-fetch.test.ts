/** An outside service that never answers: the call ends in a known time with a plain reason (timedFetch.ts, claude.ts). */
import { describe, expect, it } from 'vitest';
import { isTimeout, TimedOut, timedFetch } from '../../functions/_shared/timedFetch.ts';

/** A service that takes the request and says nothing, until the caller gives up. */
const silent: typeof fetch = (_url, init) =>
  new Promise((_ok, fail) => {
    init?.signal?.addEventListener('abort', () => fail(init.signal!.reason), { once: true });
  });

describe('timedFetch', () => {
  it('gives up after its limit and says who did not answer', async () => {
    const e = await timedFetch(silent, 20, 'LinkedIn')('https://x.test/').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TimedOut);
    expect((e as Error).message).toBe('LinkedIn took too long to answer. Try again in a minute.');
    expect(isTimeout(e)).toBe(true);
  });

  it('leaves an answer, any other failure, and a caller with a signal of its own as they are', async () => {
    const ok = await timedFetch(async () => new Response('hi'), 1000)('https://x.test/');
    expect(await ok.text()).toBe('hi');
    const refused = timedFetch(async () => {
      throw new TypeError('no route');
    }, 1000);
    await expect(refused('https://x.test/')).rejects.toThrow('no route');
    const own = new AbortController();
    const seen: (AbortSignal | null | undefined)[] = [];
    await timedFetch(async (_u, init) => {
      seen.push(init?.signal);
      return new Response();
    }, 5)('https://x.test/', { signal: own.signal });
    expect(seen).toEqual([own.signal]);
  });
});
