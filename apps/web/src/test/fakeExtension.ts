import { EXTENSION_IDS, type ExtensionPageMessage, type ExtensionPageReply } from '@orbit/core/extension';

/** Orbit's Chrome extension as a page sees it: `chrome.runtime`, answering from `state`. */
export function installFakeExtension(
  state: {
    signedIn?: boolean;
    userId?: string;
    importing?: boolean;
    /** who the code signs it in as, or why it does not */
    connects?: { userId: string } | { error: 'bad_code' | 'offline' | 'failed' };
    /** never answers */
    silent?: boolean;
  } = {},
) {
  const heard: ExtensionPageMessage[] = [];
  const hello = (): ExtensionPageReply => ({
    ok: true,
    version: '0.1.0',
    signedIn: !!state.signedIn,
    ...(state.userId ? { userId: state.userId } : {}),
    importing: !!state.importing,
  });
  const runtime = {
    lastError: undefined as unknown,
    sendMessage(id: string, m: ExtensionPageMessage, answer: (r?: ExtensionPageReply) => void) {
      if (!EXTENSION_IDS.includes(id)) return answer(undefined);
      heard.push(m);
      if (state.silent) return;
      if (m.type === 'orbit:connect') {
        const c = state.connects ?? { error: 'failed' };
        if ('error' in c) return answer({ ok: false, error: c.error });
        Object.assign(state, { signedIn: true, userId: c.userId });
      }
      if (m.type === 'orbit:import') state.importing = !!state.signedIn;
      if (m.type === 'orbit:signout')
        Object.assign(state, { signedIn: false, userId: undefined, importing: false });
      answer(hello());
    },
  };
  (globalThis as { chrome?: unknown }).chrome = { runtime };
  return { state, heard, remove: () => Reflect.deleteProperty(globalThis, 'chrome') };
}
