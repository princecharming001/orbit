import type { User } from '@orbit/core';
import { CHAT_MODEL } from '../../integrations/llmState';
import type { ChatAction, ChatEngine, ChatMessage } from '../types';
import { chatMode, chatModeNote } from './mode';
import type { ChatStore } from './store';

/**
 * The part of the engine that only keeps chats: the list, one chat's messages, a new one, rename, pin, archive, and
 * whether Claude is there. It needs the store and nothing else, so the sidebar and the chat home draw from it before
 * the engine that answers is downloaded (chat/lazyEngine.ts), and the full engine (agent/index.ts) uses the same.
 */
export function chatThreads(
  store: ChatStore,
  user: () => User,
  clock: () => Date = () => new Date(),
): Pick<
  ChatEngine,
  | 'mode'
  | 'modeNote'
  | 'startConversation'
  | 'listConversations'
  | 'loadConversation'
  | 'renameConversation'
  | 'archiveConversation'
  | 'pinConversation'
> {
  return {
    mode: () => chatMode(),
    modeNote: () => chatModeNote(),
    startConversation: ({ temporary }) =>
      store.createConversation({ userId: user().id, model: CHAT_MODEL, temporary, now: clock() }),
    listConversations: () => store.listConversations(user().id),
    async loadConversation(id) {
      const conversation = await store.getConversation(id);
      if (!conversation) throw new Error('This chat no longer exists.');
      const [messages, actions]: [ChatMessage[], ChatAction[]] = await Promise.all([
        store.messages(id),
        store.actions(id),
      ]);
      return { conversation, messages, actions };
    },
    renameConversation: (id, title) => store.renameConversation(id, title),
    archiveConversation: (id) => store.archiveConversation(id, clock()),
    pinConversation: (id, pinned) => store.pinConversation(id, pinned, clock()),
  };
}
