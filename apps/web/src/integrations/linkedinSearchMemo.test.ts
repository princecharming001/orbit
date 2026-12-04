/**
 * The LinkedIn search memo (fix-chat-ux): each search spends one of the account's few daily LinkedIn searches, so the
 * same page asked again within 15 minutes is answered from the first, one in flight is shared, and a failure is never
 * kept. A fake proxy counts the searches; nothing reaches LinkedIn.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_MEMO_MS, searchLinkedIn, setUnipileUrlForTests } from './unipile';

afterEach(() => {
  setUnipileUrlForTests(undefined);
  vi.useRealTimers();
});

function proxy(answer: () => Response | Promise<Response>) {
  const calls: unknown[] = [];
  const f = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body ?? '{}')));
    return answer();
  }) as typeof fetch;
  return { f, calls };
}
const page = () =>
  new Response(JSON.stringify({ ok: true, people: [{ name: 'Lena Park' }], cursor: 'c2', total: 40 }), {
    headers: { 'content-type': 'application/json' },
  });

describe('a LinkedIn search asked again', () => {
  it('within 15 minutes costs no second search; after, or for another page or ask, it searches', async () => {
    setUnipileUrlForTests('https://proxy.test/functions/v1/orbit-connectors');
    vi.useFakeTimers({ now: new Date('2026-12-01T10:00:00Z'), toFake: ['Date'] });
    const { f, calls } = proxy(page);
    const ask = { keywords: 'pm', company: 'Stripe' };
    const a = await searchLinkedIn('acc', ask, { fetch: f });
    const b = await searchLinkedIn('acc', { company: 'Stripe', keywords: 'pm' }, { fetch: f });
    expect(a).toEqual(b);
    expect(a).toMatchObject({ ok: true, value: { people: [{ name: 'Lena Park' }], cursor: 'c2' } });
    expect(calls).toHaveLength(1);
    // the next page, another account, another ask: each its own search
    await searchLinkedIn('acc', { ...ask, cursor: 'c2' }, { fetch: f });
    await searchLinkedIn('acc2', ask, { fetch: f });
    await searchLinkedIn('acc', { keywords: 'pm', company: 'Ramp' }, { fetch: f });
    expect(calls).toHaveLength(4);
    // 15 minutes on, the page is asked again
    vi.setSystemTime(new Date(Date.now() + SEARCH_MEMO_MS + 1));
    await searchLinkedIn('acc', ask, { fetch: f });
    expect(calls).toHaveLength(5);
  });

  it('two asks at once share the one search', async () => {
    setUnipileUrlForTests('https://proxy.test/functions/v1/orbit-connectors');
    const { f, calls } = proxy(page);
    const [a, b] = await Promise.all([
      searchLinkedIn('acc', { keywords: 'designer' }, { fetch: f }),
      searchLinkedIn('acc', { keywords: 'designer' }, { fetch: f }),
    ]);
    expect(a).toEqual(b);
    expect(calls).toHaveLength(1);
  });

  it('a failure (the day limit, a refusal) is asked again, never kept', async () => {
    setUnipileUrlForTests('https://proxy.test/functions/v1/orbit-connectors');
    let n = 0;
    const { f, calls } = proxy(() =>
      n++ === 0
        ? new Response(JSON.stringify({ ok: false, reason: 'limit', message: 'Done for today.' }))
        : page(),
    );
    expect(await searchLinkedIn('acc', { keywords: 'vc' }, { fetch: f })).toMatchObject({ ok: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(await searchLinkedIn('acc', { keywords: 'vc' }, { fetch: f })).toMatchObject({ ok: true });
    expect(calls).toHaveLength(2);
  });
});
