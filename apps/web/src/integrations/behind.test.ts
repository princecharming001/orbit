import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { BEHIND, callBehind } from './behind';
import { setOrbitApiFetchForTests } from './orbitApi';

const news = vi.hoisted(() => ({ asked: 0 }));
vi.mock('../engine/newsSoon', () => ({ newsSoon: () => void news.asked++ }));

/** A long action asked for in the background: the answer comes at once, the ending is looked for behind. */
let api: FakeOrbitApi;
const was = { ...BEHIND };
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

/** Answers /source/connect and /actions/result from the lists given, in order; the last one repeats. */
function serve(go: unknown, results: (() => Response)[]) {
  const seen: { route: string; body: Record<string, unknown> }[] = [];
  const real = api.fetch;
  let i = 0;
  setOrbitApiFetchForTests((async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    const route = url.slice(url.lastIndexOf('/orbit-api') + '/orbit-api'.length);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (url.endsWith('/source/connect')) {
      seen.push({ route, body });
      return json(go);
    }
    if (url.endsWith('/actions/result')) {
      seen.push({ route, body });
      return results[Math.min(i++, results.length - 1)]!();
    }
    return real(input, init);
  }) as typeof fetch);
  return seen;
}
const body = { personId: 'p1', source: 'manual', needsRequest: true } as never;

beforeEach(async () => {
  api = (await signInToFakeApi()).api;
  news.asked = 0;
  Object.assign(BEHIND, { firstMs: 1, everyMs: 1, giveUpMs: 2000 });
});
afterEach(async () => {
  Object.assign(BEHIND, was);
  await leaveFakeApi();
});

describe('callBehind', () => {
  it('waits for the ending and answers what the plain route would', async () => {
    const seen = serve({ ok: true, pending: true, jobId: 'j1' }, [
      () => json({ status: 'pending' }),
      // a connection that drops for a moment changes nothing: the action goes on without this tab
      () => {
        throw new TypeError('Failed to fetch');
      },
      () => json({ status: 'done', result: { ok: true, run: { id: 'r1' } } }),
    ]);
    expect(await callBehind('/source/connect', body)).toEqual({
      ok: true,
      value: { ok: true, run: { id: 'r1' } },
    });
    expect(seen[0]!.body.background).toBe(true);
    // what it changed on the server is looked for soon
    expect(news.asked).toBe(1);
    expect(seen.filter((s) => s.body.jobId === 'j1')).toHaveLength(3);
    // asked for once, whatever happens to the looks after it
    expect(seen.filter((s) => s.body.background)).toHaveLength(1);
  });

  it('a server that answers the plain way is passed on as it is', async () => {
    const seen = serve({ ok: false, reason: 'busy' }, [() => json({}, 500)]);
    expect(await callBehind('/source/connect', body)).toEqual({
      ok: true,
      value: { ok: false, reason: 'busy' },
    });
    expect(seen).toHaveLength(1);
  });

  it('a failure comes back as the plain failure, and a job never finished is given up', async () => {
    serve({ ok: true, pending: true, jobId: 'j1' }, [
      () => json({ status: 'failed', error: { code: 'nope', message: 'LinkedIn said no.' } }),
    ]);
    expect(await callBehind('/source/connect', body)).toMatchObject({
      ok: false,
      code: 'nope',
      message: 'LinkedIn said no.',
    });
    BEHIND.giveUpMs = 20;
    serve({ ok: true, pending: true, jobId: 'j2' }, [() => json({ status: 'pending' })]);
    expect(await callBehind('/source/connect', body)).toMatchObject({ ok: false, code: 'still_working' });
  });
});
