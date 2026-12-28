/**
 * The sidebar's end of OrbitBridge: every call goes to the background as a message, and every change comes back over
 * a port. The port is also how the background knows the sidebar is open, and in which window. Chrome puts the
 * background to sleep when it is idle, which closes the port; it is opened again at once.
 */
import type { OrbitBridge, PanelState, Result } from './bridge';
import {
  PANEL_PORT,
  type PanelCall,
  type PanelOp,
  type PanelPortDown,
  type PanelPortUp,
  type PanelReply,
} from './messages';

const EMPTY: PanelState = { ready: false, signedIn: false, import: { phase: 'idle' }, onLinkedIn: false };

export function createRuntimeBridge(): OrbitBridge {
  const listeners = new Set<(s: PanelState) => void>();
  let last: PanelState | undefined;
  const windowId = chrome.windows.getCurrent().then((w) => w.id ?? -1);

  const open = async () => {
    const id = await windowId;
    // the extension was updated or removed under an open sidebar: there is nothing left to talk to
    if (!chrome.runtime?.id) return;
    const port = chrome.runtime.connect({ name: PANEL_PORT });
    port.onMessage.addListener((m: PanelPortDown) => {
      last = m.state;
      for (const on of listeners) on(m.state);
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      setTimeout(() => void open(), 100);
    });
    port.postMessage({ windowId: id, again: !!last } satisfies PanelPortUp);
  };
  void open();

  async function call<T>(op: PanelOp, ...args: unknown[]): Promise<T> {
    const message: PanelCall = { type: 'panel:call', op, args, windowId: await windowId };
    const reply = (await chrome.runtime.sendMessage(message)) as PanelReply | undefined;
    if (!reply?.ok) throw new Error(`${op} failed`);
    return reply.value as T;
  }
  const result = <T>(p: Promise<Result<T>>): Promise<Result<T>> =>
    p.catch(() => ({ ok: false, error: 'failed' }) as const);

  return {
    state: () => call<PanelState>('state').catch(() => last ?? EMPTY),
    subscribe(on) {
      listeners.add(on);
      if (last) on(last);
      return () => void listeners.delete(on);
    },
    signIn: () => call('signIn'),
    signOut: () => call('signOut'),
    lookup: (profile, opts) => result(call('lookup', profile, { fresh: !!opts?.fresh, deep: !!opts?.deep })),
    ask: (req) => result(call('ask', req)),
    async openMessage(to, text) {
      // LinkedIn may or may not put the words in its box, so they are on the clipboard too. The sidebar has the
      // focus the clipboard asks for only now, before the tab beside it changes.
      if (text) await navigator.clipboard.writeText(text).catch(() => undefined);
      await call('openMessage', to, text);
    },
    startImport: () => call('startImport'),
    stopImport: () => call('stopImport'),
    openOrbit: (path) => call('openOrbit', path),
  };
}
