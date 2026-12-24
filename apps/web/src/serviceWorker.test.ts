import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * public/sw.js run against a small stand-in for the browser's cache and network: what it keeps, what it leaves alone,
 * and that switching it off cleans up.
 */
const source = readFileSync(path.resolve(__dirname, '../public/sw.js'), 'utf8');
const SCOPE = 'https://orbit.test/orbit/';

type Handler = (e: Record<string, unknown>) => void;

function start(text = source) {
  const stores = new Map<string, Map<string, Response>>();
  const open = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    const at = (k: unknown) => (typeof k === 'string' ? k : (k as Request).url);
    return {
      put: async (k: unknown, r: Response) => void m.set(at(k), r),
      match: async (k: unknown) => m.get(at(k))?.clone(),
      keys: async () => [...m.keys()].map((url) => ({ url })),
      delete: async (k: unknown) => m.delete(at(k)),
    };
  };
  const caches = {
    open: async (n: string) => open(n),
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
    match: async (k: unknown, o: { cacheName: string }) => stores.get(o.cacheName)?.get(String(k))?.clone(),
  };
  const on: Record<string, Handler> = {};
  const unregister = vi.fn(async () => true);
  const self = {
    registration: { scope: SCOPE, unregister },
    clients: { claim: async () => undefined },
    skipWaiting: () => undefined,
    addEventListener: (t: string, h: Handler) => {
      on[t] = h;
    },
  };
  const net = vi.fn(async (_req: unknown, _o?: unknown): Promise<Response> => new Response('live'));
  new Function('self', 'caches', 'fetch', text)(self, caches, net);
  const waits: Promise<unknown>[] = [];
  const fire = async (type: string, e: Record<string, unknown> = {}) => {
    let answer: Promise<Response> | undefined;
    on[type]?.({
      ...e,
      waitUntil: (p: Promise<unknown>) => waits.push(p),
      respondWith: (p: Promise<Response>) => {
        answer = p;
      },
    });
    const res = await answer;
    while (waits.length) await waits.shift();
    return res;
  };
  const get = (url: string, req: Record<string, unknown> = {}) =>
    fire('fetch', {
      request: { url: new URL(url, SCOPE).href, method: 'GET', mode: 'cors', cache: 'default', ...req },
    });
  return { stores, on, net, unregister, fire, get };
}

/** the network's answers carry type "basic" only in a browser */
const file = (body: string, type = 'text/javascript', status = 200) => {
  const r = new Response(body, { status, headers: { 'content-type': type } });
  Object.defineProperty(r, 'type', { value: 'basic' });
  r.clone = () => file(body, type, status);
  return r;
};

describe('the service worker', () => {
  let sw: ReturnType<typeof start>;
  beforeEach(() => {
    sw = start();
  });

  it('downloads a fingerprinted file once, and answers from this device after', async () => {
    sw.net.mockResolvedValue(file('one'));
    expect(await (await sw.get('assets/index-Ab12.js'))!.text()).toBe('one');
    expect(await (await sw.get('assets/index-Ab12.js'))!.text()).toBe('one');
    expect(sw.net).toHaveBeenCalledTimes(1);
  });

  it('never keeps a missing file, or the page the host answers one with', async () => {
    sw.net
      .mockResolvedValueOnce(file('<html>', 'text/html', 404))
      .mockResolvedValueOnce(file('<html>', 'text/html'));
    await sw.get('assets/gone-1.js');
    await sw.get('assets/gone-1.js');
    expect(sw.stores.get('orbit-files-1')?.size ?? 0).toBe(0);
  });

  it('leaves everything else to the network: servers, changes, the version check, the plain pages', async () => {
    for (const [url, req] of [
      ['https://x.supabase.co/functions/v1/orbit-api/friends', {}],
      ['https://x.supabase.co/orbit/assets/a.js', {}],
      ['assets/a.js', { method: 'POST' }],
      ['?v=123', { cache: 'no-store' }],
      ['favicon.svg?online=1', { method: 'HEAD' }],
      ['privacy/', { mode: 'navigate' }],
      ['auth/google/callback/?code=1', { mode: 'navigate' }],
      ['https://orbit.test/elsewhere', { mode: 'navigate' }],
    ] as const)
      expect(await sw.get(url, req)).toBeUndefined();
    expect(sw.net).not.toHaveBeenCalled();
  });

  it('opens any page of the app from the network, and from the kept page when there is none', async () => {
    sw.net.mockResolvedValue(file('v1', 'text/html'));
    expect(await (await sw.get('people/p1', { mode: 'navigate' }))!.text()).toBe('v1');
    expect(sw.net.mock.calls[0]![0]).toBe(SCOPE);
    sw.net.mockResolvedValue(file('v2', 'text/html'));
    expect(await (await sw.get('', { mode: 'navigate' }))!.text()).toBe('v2');
    sw.net.mockRejectedValue(new TypeError('offline'));
    expect(await (await sw.get('map', { mode: 'navigate' }))!.text()).toBe('v2');
    sw.net.mockResolvedValue(file('broken', 'text/html', 503));
    expect(await (await sw.get('map', { mode: 'navigate' }))!.text()).toBe('v2');
  });

  it('shows the kept page when the network is slow, and has the new one for next time', async () => {
    vi.useFakeTimers();
    sw.net.mockResolvedValueOnce(file('v1', 'text/html'));
    await sw.get('', { mode: 'navigate' });
    let arrive!: (r: Response) => void;
    sw.net.mockReturnValueOnce(new Promise((r) => (arrive = r)));
    const opening = sw.get('', { mode: 'navigate' });
    await vi.advanceTimersByTimeAsync(800);
    arrive(file('v2', 'text/html'));
    expect(await (await opening)!.text()).toBe('v1');
    expect(await sw.stores.get('orbit-page-1')!.get(SCOPE)!.text()).toBe('v2');
    vi.useRealTimers();
  });

  it('a reload goes past the browser cache', async () => {
    sw.net.mockResolvedValue(file('v2', 'text/html'));
    await sw.get('', { mode: 'navigate', cache: 'no-cache' });
    expect(sw.net.mock.calls[0]![1]).toMatchObject({ cache: 'no-cache' });
  });

  it('keeps what the page had already downloaded, and only files of the app', async () => {
    sw.net.mockImplementation(async (u) =>
      String(u).endsWith('.js') ? file('js') : file('page', 'text/html'),
    );
    await sw.fire('message', {
      data: { type: 'keep', files: [`${SCOPE}assets/a-1.js`, 'https://elsewhere.test/orbit/assets/b-1.js'] },
    });
    expect([...sw.stores.get('orbit-files-1')!.keys()]).toEqual([`${SCOPE}assets/a-1.js`]);
    expect(sw.stores.get('orbit-page-1')!.has(SCOPE)).toBe(true);
  });

  it('switched off, it answers nothing, deletes what was kept and removes itself', async () => {
    const off = source.replace('const OFF = false;', 'const OFF = true;');
    expect(off).not.toBe(source);
    const old = start(off);
    old.stores.set('orbit-files-1', new Map());
    old.stores.set('someone-else', new Map());
    await old.fire('activate');
    expect([...old.stores.keys()]).toEqual(['someone-else']);
    expect(old.unregister).toHaveBeenCalled();
    expect(old.on.fetch).toBeUndefined();
  });
});
