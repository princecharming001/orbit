/**
 * A card's line to the assistant that shows it: the MCP Apps messages (protocol 2026-01-26) this card uses, over
 * postMessage. Written out here instead of the full client library, which would make each card twenty times larger to
 * load on a phone. test/cards.test.ts runs it against the library's own host side.
 */
export interface ToolAnswer {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  _meta?: Record<string, unknown>;
}
interface Context {
  theme?: 'light' | 'dark';
  styles?: { variables?: Record<string, string | undefined>; css?: { fonts?: string } };
}
interface Message {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string };
}

const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
let last = 0;
const post = (m: Message) => window.parent.postMessage({ jsonrpc: '2.0', ...m }, '*');

function ask<T>(method: string, params: Record<string, unknown>, ms = 120_000): Promise<T> {
  const id = ++last;
  return new Promise<T>((ok, no) => {
    const late = setTimeout(() => {
      waiting.delete(id);
      no(new Error('no answer'));
    }, ms);
    waiting.set(id, {
      ok: (v) => {
        clearTimeout(late);
        ok(v);
      },
      no: (e) => {
        clearTimeout(late);
        no(e);
      },
    });
    post({ id, method, params });
  });
}

function dress(c: Context | undefined) {
  const root = document.documentElement;
  // on the card, not the page: a page whose scheme differs from its frame's is painted opaque by the browser
  if (c?.theme) document.getElementById('card')!.style.colorScheme = c.theme;
  for (const [k, v] of Object.entries(c?.styles?.variables ?? {}))
    if (v && k.startsWith('--')) root.style.setProperty(k, v);
}

/** Tells the assistant how tall the card is, so nothing scrolls inside it. */
function size() {
  let sent = 0;
  const tell = () => {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height === sent) return;
    sent = height;
    post({ method: 'ui/notifications/size-changed', params: { height } });
  };
  new ResizeObserver(tell).observe(document.documentElement);
  tell();
}

export function connect(
  name: string,
  show: (card: Record<string, unknown> | undefined, a: ToolAnswer) => void,
) {
  const answer = (a: ToolAnswer) => show(a._meta?.['orbit/card'] as Record<string, unknown> | undefined, a);
  window.addEventListener('message', (e: MessageEvent<Message>) => {
    const m = e.data;
    if (e.source !== window.parent || m?.jsonrpc !== '2.0') return;
    if (m.method === undefined) {
      const w = waiting.get(m.id as number);
      if (!w) return;
      waiting.delete(m.id as number);
      if (m.error) w.no(new Error(m.error.message ?? 'refused'));
      else w.ok(m.result as never);
    } else if (m.id !== undefined) {
      const known = m.method === 'ping' || m.method === 'ui/resource-teardown';
      if (known) post({ id: m.id, result: {} });
      else post({ id: m.id, error: { code: -32601, message: 'not supported' } as Message['error'] });
    } else if (m.method === 'ui/notifications/tool-result') answer(m.params as ToolAnswer);
    else if (m.method === 'ui/notifications/host-context-changed') dress(m.params as Context);
  });
  ask<{ hostContext?: Context }>('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name, version: '1.0.0' },
    appCapabilities: {},
  }).then(
    (r) => {
      dress(r.hostContext);
      post({ method: 'ui/notifications/initialized' });
      size();
    },
    () => undefined,
  );
}

export const callTool = (name: string, args: Record<string, unknown>) =>
  ask<ToolAnswer>('tools/call', { name, arguments: args });
/** Puts words in the chat as if the student typed them. */
export const say = (text: string) =>
  ask('ui/message', { role: 'user', content: [{ type: 'text', text }] }).catch(() => undefined);
/** What the assistant should know next time it answers. */
export const tellModel = (text: string) =>
  ask('ui/update-model-context', { content: [{ type: 'text', text }] }).catch(() => undefined);
export const openLink = (url: string) => ask('ui/open-link', { url }).catch(() => undefined);
export const textOf = (a: ToolAnswer) => (a.content ?? []).map((c) => c.text ?? '').join('\n');

type Child = Node | string | false | null | undefined;
/** Makes an element. Words always go in as text, so nothing anyone wrote can become part of the page. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & { aria?: Record<string, string> } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { aria, ...rest } = props;
  Object.assign(el, rest);
  for (const [k, v] of Object.entries(aria ?? {})) el.setAttribute(`aria-${k}`, v);
  el.append(...children.filter((c): c is Node | string => !!c));
  return el;
}
