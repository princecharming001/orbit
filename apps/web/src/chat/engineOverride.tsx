import { createContext, type ReactNode, useContext } from 'react';
import type { ChatEngine } from './types';

/**
 * A chat engine handed to the app from outside: the end-to-end tests that script the chat's replies pass one in
 * (main.tsx, testing/fakeEngine.ts). It is a context of its own, apart from chat/engineContext.tsx, because that file
 * pulls in the whole chat engine and this one is read at the start of every visit, the landing page's included. The
 * signed-in app (components/AppShellRoot.tsx) reads it and gives it to the real provider.
 */
const Override = createContext<ChatEngine | undefined>(undefined);

export function ChatEngineOverride({ engine, children }: { engine?: ChatEngine; children: ReactNode }) {
  return <Override.Provider value={engine}>{children}</Override.Provider>;
}

export function useChatEngineOverride(): ChatEngine | undefined {
  return useContext(Override);
}
