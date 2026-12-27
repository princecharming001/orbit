import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanEvent,
  markTold,
  PAGES,
  PASSING,
  pageOf,
  resetUsageForTests,
  setUsageOn,
  setWho,
  startUsage,
  track,
  usageAvailable,
  usageOn,
} from './analytics';
import {
  allowPostHogIn,
  DEFAULT_POSTHOG_HOST,
  postHogHost,
  postHogKey,
  postHogSettings,
} from './postHogConfig';

const KEY = 'phc_test0123456789abcdefghij';
const ME = '0b7c2c52-6f0e-4f3e-9d43-0a1b2c3d4e5f';
const OTHER = '11111111-2222-4333-8444-555555555555';

const { sdk, open } = vi.hoisted(() => {
  const sdk = { capture: vi.fn(), identify: vi.fn(), reset: vi.fn() };
  return { sdk, open: vi.fn((..._: unknown[]) => sdk) };
});
vi.mock('./postHogSdk', () => ({ openPostHog: open }));

const settle = () => new Promise((r) => setTimeout(r, 20));
const sent = () => sdk.capture.mock.calls.map((c) => c[0] as string);
const nav = (props: Record<string, unknown>) => {
  for (const [k, value] of Object.entries(props))
    Object.defineProperty(navigator, k, { value, configurable: true });
};
const event = (name: string, properties: Record<string, unknown>, more = {}) =>
  cleanEvent({ uuid: 'u', event: name, properties, ...more } as never);

beforeEach(() => {
  vi.stubEnv('VITE_POSTHOG_KEY', KEY);
  localStorage.clear();
  sessionStorage.clear();
  resetUsageForTests();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
  nav({ doNotTrack: null, globalPrivacyControl: undefined, webdriver: false });
});

describe('off', () => {
  it.each(['', 'phx_personal0123456789abcdef', 'phc_', 'something'])(
    'nothing is loaded, kept or sent with %j as the key',
    async (key) => {
      vi.stubEnv('VITE_POSTHOG_KEY', key);
      setWho({ kind: 'visitor' });
      startUsage();
      track('landing_viewed');
      window.dispatchEvent(new Event('pagehide'));
      await settle();
      expect(usageAvailable()).toBe(false);
      expect(open).not.toHaveBeenCalled();
      expect(sessionStorage.length + localStorage.length).toBe(0);
    },
  );

  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }, { webdriver: true }])(
    'and in a browser that says %j',
    async (says) => {
      nav(says);
      setWho({ kind: 'visitor' });
      startUsage();
      track('landing_viewed');
      await settle();
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('for a profile kept in this browser and the demo: not even what came before that was known', async () => {
    startUsage();
    track('chat_asked');
    setWho({ kind: 'none' });
    track('chat_asked');
    await settle();
    expect(open).not.toHaveBeenCalled();
  });

  it('for an account from before that has not been told, until an opening after it was', async () => {
    startUsage();
    track('chat_asked');
    setWho({ kind: 'account', id: ME });
    markTold(ME);
    track('chat_asked');
    await settle();
    expect(open).not.toHaveBeenCalled();
    resetUsageForTests();
    startUsage();
    setWho({ kind: 'account', id: ME });
    track('chat_asked');
    await settle();
    expect(sent()).toEqual(['chat_asked']);
  });
});

describe('on', () => {
  it('loads only after the first page, then sends what waited, in order and with its time', async () => {
    setWho({ kind: 'visitor' });
    const at = Date.now();
    track('landing_viewed');
    track('$pageview', { page: '/welcome' });
    await settle();
    expect(open).not.toHaveBeenCalled();
    startUsage();
    await settle();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]!.slice(0, 2)).toEqual([KEY, DEFAULT_POSTHOG_HOST]);
    expect(sent()).toEqual(['landing_viewed', '$pageview']);
    const when = (sdk.capture.mock.calls[0]![2] as { timestamp: Date }).timestamp.getTime();
    expect(when - at).toBeLessThan(15);
    expect(sdk.identify).not.toHaveBeenCalled();
  });

  it('a student is known by the id of their account alone', async () => {
    markTold(ME);
    startUsage();
    setWho({ kind: 'account', id: ME });
    track('draft_made', { kind: 'outreach', channel: 'gmail' });
    track('chat_asked');
    await settle();
    expect(sdk.identify.mock.calls).toEqual([[ME]]);
    expect(sent()).toEqual(['draft_made', 'chat_asked']);
  });

  it('starts clean when they sign out, and for whoever comes next', async () => {
    markTold(ME);
    markTold(OTHER);
    startUsage();
    setWho({ kind: 'account', id: ME });
    track('chat_asked');
    await settle();
    setWho({ kind: 'visitor' });
    expect(sdk.reset).toHaveBeenCalledTimes(1);
    setWho({ kind: 'account', id: OTHER });
    track('chat_asked');
    expect(sdk.identify.mock.calls).toEqual([[ME], [OTHER]]);
  });

  it('turned off: stops at once, stays off on the next opening, and back on again', async () => {
    markTold(ME);
    startUsage();
    setWho({ kind: 'account', id: ME });
    track('chat_asked');
    await settle();
    const guard = open.mock.calls[0]![2] as typeof cleanEvent;
    setUsageOn(false);
    expect(sdk.reset).toHaveBeenCalled();
    track('chat_asked');
    expect(sent()).toHaveLength(1);
    // one PostHog's own code still held does not leave either
    expect(guard({ uuid: 'u', event: 'chat_asked', properties: {} } as never)).toBeNull();
    resetUsageForTests();
    expect(usageOn()).toBe(false);
    setUsageOn(true);
    expect(usageOn()).toBe(true);
  });

  it('a press that leaves the page first is sent when they are back in this tab', async () => {
    startUsage();
    track('sign_in_started');
    window.dispatchEvent(new Event('pagehide'));
    resetUsageForTests();
    startUsage();
    setWho({ kind: 'visitor' });
    await settle();
    expect(sent()).toEqual(['sign_in_started']);
    expect(sessionStorage.length).toBe(0);
  });

  it('never fails the caller', async () => {
    sdk.capture.mockImplementationOnce(() => {
      throw new Error('blocked');
    });
    startUsage();
    setWho({ kind: 'visitor' });
    track('landing_viewed');
    await settle();
    expect(() => track('landing_viewed')).not.toThrow();
  });
});

describe('what may leave', () => {
  it('drops everything not on the list, whoever put it there', () => {
    const e = event(
      '$pageview',
      {
        page: '/people/:id',
        token: KEY,
        distinct_id: ME,
        $browser: 'Chrome',
        $current_url: 'https://tryorbit.today/people/p_123?q=sam',
        $pathname: '/people/p_123',
        $referrer: 'https://mail.example.com/',
        $title: 'Sam Lee',
        $host: 'tryorbit.today',
        $raw_user_agent: 'x',
        email: 'sam@example.com',
        name: 'Sam Lee',
        text: 'hello',
      },
      { $set: { email: 'sam@example.com' }, $set_once: { $initial_current_url: 'https://x' } },
    );
    expect(e).toEqual({
      uuid: 'u',
      event: '$pageview',
      properties: {
        page: '/people/:id',
        $pathname: '/people/:id',
        token: KEY,
        distinct_id: ME,
        $browser: 'Chrome',
        $geoip_disable: true,
      },
    });
  });

  it('drops a value not on the list, and an event not on the list', () => {
    expect(event('$pageview', { page: '/people/p_123' })!.properties).toEqual({ $geoip_disable: true });
    expect(event('draft_made', { kind: 'Hi Sam', channel: 'gmail' })!.properties).toEqual({
      channel: 'gmail',
      $geoip_disable: true,
    });
    for (const name of ['$autocapture', '$set', '$exception', '$snapshot', 'toString', 'anything'])
      expect(event(name, {})).toBeNull();
  });

  it('signing in joins the tab to the account and says nothing else', () => {
    expect(
      event('$identify', {
        distinct_id: ME,
        $anon_distinct_id: 'a',
        $set: { email: 'x' },
        $current_url: 'u',
      })!.properties,
    ).toEqual({ distinct_id: ME, $anon_distinct_id: 'a', $geoip_disable: true });
  });
});

describe('pages', () => {
  it.each([
    ['/', '/'],
    ['/people/p_8f2c', '/people/:id'],
    ['/People/p_8f2c/', '/people/:id'],
    ['/friends/join/sunshine', '/friends/join/:code'],
    ['/onboarding/3', '/onboarding/:step'],
    ['/settings/integrations?google=added#x', '/settings/:section'],
    ['/sam-lee', '/other'],
    ['/people/a/b', '/other'],
    ['/auth/done', undefined],
    ['/drafts', undefined],
  ])('%s is %s', (path, page) => {
    expect(pageOf(path)).toBe(page);
  });

  it('knows every address the app has', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    const paths = [...app.matchAll(/<Route path="(\/[^"]*)"/g), ...app.matchAll(/^\s+path="(\/[^"]*)"/gm)];
    expect(paths.length).toBeGreaterThan(20);
    for (const [, p] of paths) expect([...PAGES, ...PASSING]).toContain(p);
  });
});

describe('the build', () => {
  const html = readFileSync('index.html', 'utf8');
  it('the page may call that one host, only with a project key', () => {
    expect(allowPostHogIn(html, undefined, undefined)).toBe(html);
    expect(allowPostHogIn(html, 'phx_personal0123456789abcdef', undefined)).toBe(html);
    const on = allowPostHogIn(html, KEY, undefined);
    expect(on.replace(` ${DEFAULT_POSTHOG_HOST}`, '')).toBe(html);
    expect(on.match(/connect-src [^;"]*/)![0]).toContain(DEFAULT_POSTHOG_HOST);
    expect(allowPostHogIn(on, KEY, undefined)).toBe(on);
  });

  it('takes only a project key and an https address', () => {
    expect(postHogKey(` ${KEY} `)).toBe(KEY);
    expect(postHogKey('phx_personal0123456789abcdef')).toBeUndefined();
    expect(postHogHost('https://eu.i.posthog.com/x')).toBe('https://eu.i.posthog.com');
    for (const bad of [undefined, '', 'http://a.example', 'https://a b; script-src *', 'nonsense'])
      expect(postHogHost(bad)).toBe(DEFAULT_POSTHOG_HOST);
  });

  it('reads the key from posthog.json, and a value given to the build wins', () => {
    const file = JSON.stringify({ projectKey: KEY, host: 'https://eu.i.posthog.com' });
    const off = { key: undefined, host: '' };
    expect(postHogSettings({}, file)).toEqual({ key: KEY, host: 'https://eu.i.posthog.com' });
    expect(postHogSettings({}, JSON.stringify({ projectKey: KEY, host: '' })).host).toBe(
      DEFAULT_POSTHOG_HOST,
    );
    expect(postHogSettings({ VITE_POSTHOG_KEY: `${KEY}2` }, file).key).toBe(`${KEY}2`);
    expect(postHogSettings({ VITE_POSTHOG_KEY: '' }, file)).toEqual(off);
    expect(postHogSettings({}, undefined)).toEqual(off);
    expect(postHogSettings({}, '{"projectKey":"","host":""}')).toEqual(off);
  });

  it('leaves out a wrong key or a broken file, and says so without stopping the build', () => {
    for (const file of [JSON.stringify({ projectKey: 'phx_personal0123456789abcdef' }), '{"projectKey":'])
      expect(postHogSettings({}, file)).toEqual({ key: undefined, host: '', problem: expect.any(String) });
  });

  it('the file in the repository is empty or holds a project key', () => {
    const kept = JSON.parse(readFileSync('posthog.json', 'utf8')) as { projectKey: string; host: string };
    if (kept.projectKey) expect(postHogKey(kept.projectKey)).toBe(kept.projectKey);
    if (kept.host) expect(postHogHost(kept.host)).toBe(kept.host);
  });
});
