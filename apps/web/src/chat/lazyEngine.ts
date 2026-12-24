import { whenOnline } from '../state/useOnline';
import type { ChatEngineDeps } from './agent';
import { CHIPS } from './agent/chipList';
import { ChatStore } from './agent/store';
import { chatThreads } from './agent/threads';
import type { ChatEngine } from './types';

// with no connection it waits for one: a download tried without is remembered as failed
const parts = whenOnline(() => Promise.all([import('./agent'), import('./registry')]), 'registry');

/**
 * The chat's engine without its weight. The home page and the sidebar need the list of chats, the mode line and the
 * chips; the tools, the router and the engine behind them are most of the app's code and are needed only once
 * something is asked. So the light part answers from the store at once, and the real engine (agent/index.ts over the
 * tool registry) is downloaded in idle time, or the moment it is needed. Both read and write one shared ChatStore, so
 * a temporary chat (kept in memory alone) is the same chat on both sides.
 */
export function lazyChatEngine(deps: Omit<ChatEngineDeps, 'registry' | 'execute' | 'store'>): ChatEngine {
  const store = new ChatStore();
  const user = () => (typeof deps.user === 'function' ? deps.user() : deps.user);
  let real: ChatEngine | undefined;
  let loading: Promise<ChatEngine> | undefined;
  const load = (): Promise<ChatEngine> => {
    loading ??= parts()
      .then(([{ createChatEngine }, { registry, execute }]) => {
        real = createChatEngine({ ...deps, registry, execute, store });
        return real;
      })
      .catch((e) => {
        // a new version was put up, or the connection dropped half way: the next ask tries again
        loading = undefined;
        throw e;
      });
    return loading;
  };
  return {
    load,
    ...chatThreads(store, user, deps.now),
    chips: () => real?.chips() ?? CHIPS,
    send: async (...a) => (await load()).send(...a),
    resume: async (...a) => (await (await load()).resume?.(...a)) ?? false,
    runChip: async (...a) => (await load()).runChip(...a),
    runStep: async (...a) => (await load()).runStep(...a),
    approve: async (...a) => (await load()).approve(...a),
    cancel: async (...a) => (await load()).cancel(...a),
    attach: async (...a) => (await load()).attach(...a),
  };
}
