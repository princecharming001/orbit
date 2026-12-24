import type { User } from '@orbit/core';
import { createContext, type ReactNode, useContext, useMemo, useRef } from 'react';
import { useSession } from '../state/session';
import { lazyChatEngine } from './lazyEngine';
import type { ChatEngine } from './types';
import { getChatMode, setLastAutoChoice } from './ui/prefs';

/**
 * The engine the chat UI talks to. By default it is the real one, following the signed-in student: its chats and its
 * mode at once, and the part that answers (`createChatEngine` over the tool registry) downloaded in the first idle
 * moment (lazyEngine.ts). The e2e tests that script the UI pass the FakeChatEngine instead (see testing/fakeEngine.ts
 * and testing/flag.ts). The UI never imports an engine directly: it only reads this context.
 */
const EngineCtx = createContext<ChatEngine | undefined>(undefined);

export function ChatEngineProvider({ engine, children }: { engine?: ChatEngine; children: ReactNode }) {
  const { user } = useSession();
  const userRef = useRef<User | undefined>(user);
  userRef.current = user;
  const value = useMemo(
    () =>
      engine ??
      lazyChatEngine({
        user: () => {
          const u = userRef.current;
          if (!u) throw new Error('Sign in or load the demo first.');
          return u;
        },
        chatMode: getChatMode,
        onEffort: (c) => setLastAutoChoice(c.effort),
      }),
    [engine],
  );
  return <EngineCtx.Provider value={value}>{children}</EngineCtx.Provider>;
}

export function useChatEngine(): ChatEngine {
  const engine = useContext(EngineCtx);
  if (!engine) throw new Error('useChatEngine needs a ChatEngineProvider.');
  return engine;
}
