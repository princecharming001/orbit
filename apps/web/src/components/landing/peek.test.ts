import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setOrbitApiBaseForTests as setOrbitApiBase } from '../../integrations/orbitApi';
import { PEEK_ROWS, type PeekView, resetPeek, usePeek } from './peek';
import { peekSample, sampleBest } from './peekSample';
import { SAMPLE_PEOPLE } from './sampleNetwork';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE = 'https://orbit.test/api';
const real = {
  on: true,
  exact: true,
  total: 1,
  more: false,
  people: [{ title: 'Partner', company: 'Ribbit Capital', domain: null, ways: 2 }],
};
const answers = (body: unknown, status = 200) =>
  vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify(body), { status }));

/** Lets the hook's timers and answers through until it says what is wanted. */
async function waitFor(check: () => void): Promise<void> {
  for (let i = 0; ; i++) {
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    try {
      return check();
    } catch (e) {
      if (i > 100) throw e;
    }
  }
}
let root: Root | undefined;
/** The hook in a page of its own, as the box in the hero uses it. */
function typing(first: string) {
  const result: { current?: PeekView } = {};
  function Box({ q }: { q: string }) {
    result.current = usePeek(q);
    return null;
  }
  root = createRoot(document.createElement('div'));
  const type = (q: string) => act(() => root!.render(createElement(Box, { q })));
  type(first);
  return { result, type };
}

beforeEach(() => resetPeek());
afterEach(() => {
  act(() => root?.unmount());
  setOrbitApiBase(undefined);
  vi.unstubAllGlobals();
});

describe('the landing page search, as someone types', () => {
  it('with no server, the made-up network answers and says it is a sample', async () => {
    setOrbitApiBase(null);
    const { result } = typing('designers at figma');
    await waitFor(() => expect(result.current).toBeDefined());
    expect(result.current).toMatchObject({ sample: true, exact: true });
    for (const p of result.current!.people) expect(p.company).toBe('Figma');
  });

  it('with a server, shows what it says, asks once for one question, and sends only the words', async () => {
    setOrbitApiBase(BASE);
    const fetch = answers(real);
    vi.stubGlobal('fetch', fetch);
    const { result, type } = typing('inv');
    // typed on before the pause ran out: the first letters are never sent
    type('investors');
    await waitFor(() => expect(result.current?.people[0]?.company).toBe('Ribbit Capital'));
    expect(result.current!.sample).toBe(false);
    expect(fetch.mock.calls.map((c) => [c[0], c[1].body])).toEqual([[`${BASE}/peek`, '{"q":"investors"}']]);
    // the last answer stays until the next one; an empty box shows nothing
    type('');
    expect(result.current).toBeUndefined();
    type('Investors');
    await waitFor(() => expect(result.current?.total).toBe(1));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('nobody has turned it on: the sample answers, and the server is not asked again', async () => {
    setOrbitApiBase(BASE);
    const fetch = answers({ on: false, exact: true, total: 0, more: false, people: [] });
    vi.stubGlobal('fetch', fetch);
    const { result, type } = typing('stripe');
    await waitFor(() => expect(result.current?.sample).toBe(true));
    type('figma');
    await waitFor(() => expect(result.current?.people[0]?.company).toBe('Figma'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a busy server falls back to the sample, and is asked again for the next question', async () => {
    setOrbitApiBase(BASE);
    vi.stubGlobal('fetch', answers({ error: { code: 'rate_limited' } }, 429));
    const { result, type } = typing('stripe');
    await waitFor(() => expect(result.current?.sample).toBe(true));
    vi.stubGlobal('fetch', answers(real));
    type('partner');
    await waitFor(() => expect(result.current?.sample).toBe(false));
  });
});

describe('the sample answers', () => {
  it('reads a question the way the server does, at most five rows, and names nobody', () => {
    const r = peekSample('engineers');
    expect(r.exact).toBe(true);
    expect(r.total).toBeGreaterThan(PEEK_ROWS);
    expect(r.people).toHaveLength(PEEK_ROWS);
    const names = new Set(SAMPLE_PEOPLE.map((p) => p.displayName));
    expect(
      JSON.stringify(r)
        .match(/"[A-Z][a-z]+ [A-Z][a-z]+"/g)
        ?.some((s) => names.has(s.slice(1, -1))),
    ).toBeFalsy();
    for (const p of r.people) expect(p.ways).toBeGreaterThan(0);
  });

  it('every word the headline turns through finds someone', () => {
    for (const w of [
      'investors',
      'cofounders',
      'mentors',
      'recruiters',
      'hiring managers',
      'investors in fintech',
    ])
      expect(peekSample(w).total, w).toBeGreaterThan(0);
  });

  it('knows who the map should go to for a whole question', () => {
    expect(sampleBest('recruiter at stripe')).toBe('Priya Costa');
    expect(sampleBest('zzzz')).toBeUndefined();
  });
});
