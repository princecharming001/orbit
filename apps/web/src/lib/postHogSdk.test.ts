// PostHog's real code, with the network taken away: what it asks for, and what is in it when it leaves.
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanEvent } from './analytics';
import { openPostHog } from './postHogSdk';

// PostHog takes the browser's `fetch` as its file is read, so this one is in place before that
const { asked } = vi.hoisted(() => {
  const asked: { url: string; body: unknown }[] = [];
  const fake = async (url: unknown, init?: RequestInit) => {
    asked.push({ url: String(url), body: init?.body });
    return new Response('{"status":1}', { status: 200 });
  };
  globalThis.fetch = fake as typeof fetch;
  window.fetch = fake as typeof fetch;
  return { asked };
});

const HOST = 'https://us.i.posthog.com';
const ME = '0b7c2c52-6f0e-4f3e-9d43-0a1b2c3d4e5f';
const other: string[] = [];

/** The events in a request, however PostHog packed them. */
async function eventsIn(body: unknown): Promise<Record<string, unknown>[]> {
  if (body === undefined || body === null) return [];
  const raw =
    typeof body === 'string'
      ? Buffer.from(body)
      : Buffer.from(await new Response(body as never).arrayBuffer());
  const text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString();
  const json = text.startsWith('data=')
    ? Buffer.from(decodeURIComponent(text.slice(5)), 'base64').toString()
    : text;
  return (JSON.parse(json) as { batch: Record<string, unknown>[] }).batch;
}

afterEach(() => vi.restoreAllMocks());

it('asks only the one address, keeps no cookie, and sends only what is on the list', async () => {
  const add = Node.prototype.appendChild;
  vi.spyOn(Node.prototype, 'appendChild').mockImplementation(function (this: Node, n: Node) {
    if (n instanceof HTMLScriptElement) other.push(n.src);
    return add.call(this, n) as never;
  });
  window.history.replaceState(null, '', '/people/p_secret?q=samlee');
  document.title = 'Sam Lee';
  const ph = openPostHog('phc_test0123456789abcdefghij', HOST, cleanEvent);
  ph.identify(ME);
  ph.capture('$pageview', { page: '/people/:id' });
  ph.capture('draft_made', { kind: 'outreach', channel: 'gmail', to: 'Sam Lee' });
  ph.capture('something_else', { text: 'Sam Lee' });
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0), { timeout: 8000 });
  await new Promise((r) => setTimeout(r, 3500));

  expect(other).toEqual([]);
  expect(document.cookie).toBe('');
  expect(Object.keys(localStorage)).toEqual([]);
  for (const a of asked) expect(new URL(a.url).origin).toBe(HOST);
  // no settings, flags or surveys are read: every request is counts
  expect(asked.filter((a) => !new URL(a.url).pathname.startsWith('/e/')).map((a) => a.url)).toEqual([]);
  const all = (await Promise.all(asked.map((a) => eventsIn(a.body)))).flat();
  expect(all.map((e) => e.event).sort()).toEqual(['$identify', '$pageview', 'draft_made']);
  const words = JSON.stringify([asked.map((a) => a.url), all]);
  for (const no of ['p_secret', 'samlee', 'Sam Lee', 'localhost', 'something_else'])
    expect(words).not.toContain(no);
  const properties = all.find((e) => e.event === '$pageview')!.properties as Record<string, unknown>;
  expect(properties).toMatchObject({ distinct_id: ME, $pathname: '/people/:id', $geoip_disable: true });
}, 20_000);

it('a tab opened by a signed-in student is theirs from the start, with nothing to join', async () => {
  sessionStorage.clear();
  vi.resetModules();
  asked.length = 0;
  const again = await import('./postHogSdk');
  const ph = again.openPostHog('phc_other0123456789abcdefghij', HOST, cleanEvent, ME);
  ph.identify(ME);
  ph.capture('app_opened');
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0), { timeout: 8000 });
  const all = (await Promise.all(asked.map((a) => eventsIn(a.body)))).flat();
  expect(all.map((e) => e.event)).toEqual(['app_opened']);
  expect(all[0]!.properties).toMatchObject({ distinct_id: ME, $process_person_profile: true });
}, 20_000);
