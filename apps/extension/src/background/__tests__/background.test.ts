import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Enough of Chrome for the background to start, with its listeners in the test's hands. */
function chromeOf() {
  const event = () => {
    const on: ((...a: never[]) => unknown)[] = [];
    return { addListener: (f: (...a: never[]) => unknown) => void on.push(f), on };
  };
  const area = () => {
    let kept: Record<string, unknown> = {};
    return {
      kept: () => kept,
      get: vi.fn(async (k: string | null) => (k === null ? { ...kept } : k in kept ? { [k]: kept[k] } : {})),
      set: vi.fn(async (o: object) => void (kept = { ...kept, ...o })),
      remove: vi.fn(async (ks: string[]) => {
        for (const k of [ks].flat()) delete kept[k];
      }),
      setAccessLevel: vi.fn(async () => undefined),
    };
  };
  return {
    runtime: {
      id: 'orbit',
      getURL: (p: string) => `chrome-extension://orbit/${p}`,
      getManifest: () => ({ version: '1.2.3' }),
      getPlatformInfo: vi.fn(),
      onMessage: event(),
      onMessageExternal: event(),
      onConnect: event(),
      onStartup: event(),
      onInstalled: event(),
    },
    storage: { local: area(), session: area() },
    tabs: {
      query: vi.fn(async () => [] as unknown[]),
      sendMessage: vi.fn(async () => undefined),
      create: vi.fn(async (o: object) => ({ id: 50, windowId: 1, index: 0, ...o })),
      update: vi.fn(async () => undefined),
      get: vi.fn(async (id: number) => ({ id, windowId: 1, url: 'https://www.linkedin.com/in/x/' })),
      onActivated: event(),
      onUpdated: event(),
    },
    windows: { update: vi.fn(async () => undefined) },
    alarms: { create: vi.fn(), clear: vi.fn(), onAlarm: event() },
    scripting: { executeScript: vi.fn(async () => undefined) },
    sidePanel: { open: vi.fn(async () => undefined), setPanelBehavior: vi.fn(async () => undefined) },
  };
}

type Fn = (...a: unknown[]) => unknown;
let chrome: ReturnType<typeof chromeOf>;
let answers: Record<string, () => Response>;
let fetched: { url: string; init: RequestInit }[];

beforeEach(async () => {
  vi.resetModules();
  chrome = chromeOf();
  fetched = [];
  answers = {
    '/extension/token': () => Response.json({ token: 'oext_1', userId: 'u1' }),
    '/extension/state': () => Response.json({ user: { id: 'u1' }, network: { waiting: 0 }, reader: {} }),
    '/extension/signout': () => new Response(null, { status: 204 }),
  };
  vi.stubGlobal('chrome', chrome);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    fetched.push({ url, init });
    return answers[url.replace('https://api.example.test/orbit-api', '')]!();
  });
  await import('../index');
});

const external = (m: unknown, origin = 'https://app.example.test') =>
  new Promise<unknown>((resolve) => {
    const on = chrome.runtime.onMessageExternal.on[0] as Fn;
    if (on(m, { origin, tab: { id: 9, windowId: 1 } }, resolve) !== true) resolve('ignored');
  });
const internal = (m: unknown, sender: object) =>
  new Promise<unknown>((resolve) => {
    const on = chrome.runtime.onMessage.on[0] as Fn;
    if (on(m, { id: 'orbit', ...sender }, resolve) !== true) resolve('ignored');
  });
const panel = { url: 'chrome-extension://orbit/panel.html' };
const call = (op: string, ...args: unknown[]) =>
  internal({ type: 'panel:call', op, args, windowId: 1 }, panel);
const auth = () => chrome.storage.local.kept().auth;

it('shuts content scripts out of its storage on every start', () => {
  const only = { accessLevel: 'TRUSTED_CONTEXTS' };
  expect(chrome.storage.local.setAccessLevel).toHaveBeenCalledWith(only);
  expect(chrome.storage.session.setAccessLevel).toHaveBeenCalledWith(only);
});

describe('Orbit’s web app', () => {
  it('is answered, and no other page is', async () => {
    expect(await external({ type: 'orbit:hello' })).toEqual({
      ok: true,
      version: '1.2.3',
      signedIn: false,
      importing: false,
    });
    for (const origin of [
      'https://evil.example',
      'https://app.example.test.evil.example',
      'http://app.example.test',
      'http://localhost:5173',
      'https://www.linkedin.com',
    ]) {
      expect(await external({ type: 'orbit:connect', code: 'good-code' }, origin), origin).toBe('ignored');
    }
    expect(fetched).toEqual([]);
  });

  it('hands over a code once; the token is kept and never repeated', async () => {
    const [a, b] = await Promise.all([
      external({ type: 'orbit:connect', code: 'good-code' }),
      external({ type: 'orbit:connect', code: 'good-code' }),
    ]);
    expect(a).toEqual({ ok: true, version: '1.2.3', signedIn: true, userId: 'u1', importing: false });
    expect(b).toEqual(a);
    expect(fetched.filter((f) => f.url.endsWith('/token'))).toHaveLength(1);
    expect(auth()).toEqual({ token: 'oext_1', userId: 'u1' });
    expect(JSON.stringify([a, await external({ type: 'orbit:hello' })])).not.toContain('oext_');
    expect(JSON.stringify(chrome.tabs.sendMessage.mock.calls)).not.toContain('oext_');
  });

  it('is told what went wrong', async () => {
    const connect = (code: unknown = 'good-code-2') => external({ type: 'orbit:connect', code });
    expect(await connect(7)).toEqual({ ok: false, error: 'bad_code' });
    answers['/extension/token'] = () => Response.json({ error: { code: 'bad_code' } }, { status: 400 });
    expect(await connect('stale-code')).toEqual({ ok: false, error: 'bad_code' });
    answers['/extension/token'] = () => new Response('', { status: 500 });
    expect(await connect('other-code')).toEqual({ ok: false, error: 'failed' });
    answers['/extension/token'] = () => {
      throw new TypeError('offline');
    };
    expect(await connect('third-code')).toEqual({ ok: false, error: 'offline' });
    expect(auth()).toBeUndefined();
  });

  it('starts no import for someone who is signed out', async () => {
    expect(await external({ type: 'orbit:import' })).toMatchObject({
      ok: true,
      signedIn: false,
      importing: false,
    });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
});

describe('what Orbit’s page hears about an import', () => {
  const importing = async () =>
    ((await external({ type: 'orbit:hello' })) as { importing: boolean }).importing;
  const state = (over: { on?: boolean; imported?: boolean }) => () =>
    Response.json({
      user: { id: 'u1' },
      network: { waiting: 0, imported: over.imported },
      reader: { on: over.on ?? true },
    });
  const kept = () => chrome.storage.local.kept();

  it('on its way: said at once, and in every answer after it, until it is stopped', async () => {
    await external({ type: 'orbit:connect', code: 'good-code' });
    expect(await importing()).toBe(false);
    expect(await external({ type: 'orbit:import' })).toMatchObject({ signedIn: true, importing: true });
    expect(await importing()).toBe(true);
    expect(await external({ type: 'orbit:import' })).toMatchObject({ importing: true });
    expect(await call('state')).toMatchObject({ value: { userId: 'u1', import: { phase: 'running' } } });
    await call('stopImport');
    expect(await importing()).toBe(false);
  });

  it('refused by Orbit: not importing, LinkedIn is not opened, and the sidebar knows why', async () => {
    await external({ type: 'orbit:connect', code: 'good-code' });
    for (const [answer, why] of [
      [state({ on: false }), 'off'],
      [() => new Response('', { status: 503 }), 'orbit_down'],
    ] as const) {
      answers['/extension/state'] = answer;
      expect(await external({ type: 'orbit:import' })).toMatchObject({ ok: true, importing: false });
      expect(await call('state')).toMatchObject({ value: { import: { phase: 'paused', why } } });
    }
    answers['/extension/state'] = () => Response.json({ error: { code: 'unauthorized' } }, { status: 401 });
    expect(await external({ type: 'orbit:import' })).toMatchObject({ signedIn: false, importing: false });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  const place = {
    id: 'run-x',
    userId: 'u1',
    mode: 'full',
    phase: 'paused',
    why: 'stopped',
    offset: 80,
    read: 80,
  };
  /** the background starts again with this in its storage */
  const again = async (o: object) => {
    await chrome.storage.local.set(o);
    vi.resetModules();
    chrome.runtime.onMessageExternal.on.length = 0;
    chrome.runtime.onMessage.on.length = 0;
    await import('../index');
  };

  it('removed in Settings: signed out, with nothing left of the import', async () => {
    await again({ auth: { token: 'oext_1', userId: 'u1' }, run: place, fullDone: { userId: 'u1', at: 1 } });
    expect(await call('state')).toMatchObject({ value: { import: { phase: 'paused', read: 80 } } });
    expect(await external({ type: 'orbit:signout' })).toMatchObject({ ok: true, signedIn: false });
    expect(kept()).toEqual({});
    expect(fetched.some((f) => f.url.endsWith('/signout'))).toBe(true);
    expect(await external({ type: 'orbit:signout' }, 'https://evil.example')).toBe('ignored');
  });

  it('signed out by a 401, then in again: a place is kept only if Orbit still has the import', async () => {
    await again({ run: { ...place, savedAt: Date.now() }, fullDone: { userId: 'u1', at: 1 } });
    answers['/extension/state'] = state({ imported: true });
    await external({ type: 'orbit:connect', code: 'good-code' });
    await vi.waitFor(() => expect(chrome.storage.session.kept().account).toBeTruthy());
    await new Promise((r) => setTimeout(r, 20));
    expect(kept().run).toBeTruthy();
    answers['/extension/state'] = state({ imported: false });
    await external({ type: 'orbit:connect', code: 'good-code-2' });
    await vi.waitFor(() => expect(kept().run).toBeUndefined());
    expect(kept().fullDone).toBeUndefined();
    expect(await call('state')).toMatchObject({ value: { signedIn: true, import: { phase: 'idle' } } });
  });
});

it('gives the button to LinkedIn tabs that have no script, once each, on every start', async () => {
  chrome.tabs.query.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3, discarded: true }]);
  chrome.tabs.sendMessage.mockImplementation((async (id: number) => {
    if (id === 1) return true;
    throw new Error('Receiving end does not exist');
  }) as never);
  vi.resetModules();
  chrome.runtime.onInstalled.on.length = 0;
  await import('../index');
  (chrome.runtime.onInstalled.on[0] as Fn)();
  await vi.waitFor(() => expect(chrome.scripting.executeScript).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(chrome.scripting.executeScript.mock.calls).toEqual([
    [{ target: { tabId: 2 }, files: ['content.js'] }],
  ]);
});

it('offline is what never left; an answer that never came, or a day’s limit, has a name of its own', async () => {
  await external({ type: 'orbit:connect', code: 'good-code' });
  const ask = { kind: 'friend', friendUserId: 'u2', targetPersonId: 'p', note: 'x', linkedin: false };
  const saying = async (answer: () => Response) => {
    answers['/extension/ask'] = answer;
    return ((await call('ask', ask)) as { value: unknown }).value;
  };
  const failing = (e: Error) => () => {
    throw e;
  };
  expect(await saying(failing(new TypeError('Failed to fetch')))).toEqual({ ok: false, error: 'offline' });
  expect(await saying(failing(new DOMException('late', 'TimeoutError')))).toEqual({
    ok: false,
    error: 'no_answer',
  });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  expect(await saying(failing(new DOMException('late', 'TimeoutError')))).toEqual({
    ok: false,
    error: 'offline',
  });
  vi.restoreAllMocks();
  const limit = Response.json(
    { error: { code: 'rate_limited', message: 'Ten asks a day.' } },
    { status: 429, headers: { 'x-orbit-limit': 'day' } },
  );
  expect(await saying(() => limit)).toEqual({ ok: false, error: 'day_limit', message: 'Ten asks a day.' });
});

describe('who may ask for what', () => {
  it('a LinkedIn page may not use the sidebar’s calls', async () => {
    const from = { url: 'https://www.linkedin.com/in/x/', tab: { id: 3, windowId: 1 }, frameId: 0 };
    expect(await internal({ type: 'panel:call', op: 'state', args: [], windowId: 1 }, from)).toBe('ignored');
    expect(await internal({ type: 'content:hello' }, from)).toEqual({ signedIn: false });
  });

  it('a press opens the sidebar before anything is waited for', () => {
    const on = chrome.runtime.onMessage.on[0] as Fn;
    on({ type: 'content:press' }, { id: 'orbit', tab: { id: 3, windowId: 1 }, frameId: 0 }, () => undefined);
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 3 });
  });

  it('a page that changes is asked nothing while the sidebar is closed', async () => {
    await call('state');
    chrome.tabs.sendMessage.mockClear();
    const on = chrome.runtime.onMessage.on[0] as Fn;
    on(
      { type: 'content:page' },
      { id: 'orbit', tab: { id: 3, windowId: 1, active: true }, frameId: 0 },
      () => undefined,
    );
    (chrome.tabs.onActivated.on[0] as Fn)({ windowId: 1, tabId: 3 });
    await new Promise((r) => setTimeout(r, 20));
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });
});

it('the server’s refusals reach the sidebar in its own words, and a 401 signs out', async () => {
  await external({ type: 'orbit:connect', code: 'good-code' });
  const ask = { kind: 'friend', friendUserId: 'u2', targetPersonId: 'p', note: 'x', linkedin: false };
  const said = (status: number, code: string) => () =>
    Response.json({ error: { code, message: 'm' } }, { status });
  for (const [status, code, error] of [
    [409, 'already_asked', 'already_asked'],
    [429, 'rate_limited', 'rate_limited'],
    [400, 'bad_request', 'failed'],
    [500, 'internal', 'no_answer'],
  ] as const) {
    answers['/extension/ask'] = said(status, code);
    expect(await call('ask', ask)).toEqual({ ok: true, value: { ok: false, error, message: 'm' } });
  }
  expect(auth()).toBeTruthy();
  answers['/extension/ask'] = said(401, 'unauthorized');
  expect(await call('ask', ask)).toMatchObject({ value: { ok: false, error: 'signed_out' } });
  await vi.waitFor(() => expect(auth()).toBeUndefined());
  expect(await external({ type: 'orbit:hello' })).toMatchObject({ signedIn: false });
});

it('opens Orbit’s pages and nothing else', async () => {
  await call('openOrbit', '/people/p1');
  expect(chrome.tabs.create).toHaveBeenLastCalledWith({
    url: 'https://app.example.test/people/p1',
    active: true,
    windowId: 1,
  });
  chrome.tabs.create.mockClear();
  expect(await call('openMessage', { linkedinUrl: 'https://evil.example/in/x' }, 'hi')).toEqual({
    ok: false,
  });
  await call('openOrbit', '@evil.example/');
  expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
  expect(chrome.tabs.create).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: 'https://app.example.test/@evil.example/' }),
  );
});
