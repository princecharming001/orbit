import { ChatEngineProvider } from '../chat/engineContext';
import { useChatEngineOverride } from '../chat/engineOverride';
import { ChatWithPanel } from '../chat/ui/ChatWithPanel';
import { AppShell } from './AppShell';
import { AccountSync } from './account/AccountSync';

/**
 * The signed-in app as one piece that is downloaded when someone starts the demo, opens setup or signs in, and not
 * with the landing page: the shell, the chat and the engine behind it, and the account sync. App.tsx loads it with
 * `lazy` (pages/lazyPages.tsx), so a visitor who only reads the landing page never pays for any of it. Its three
 * exports share this one file, so asking for them one after the other is one download.
 */
export function AppShellRoot() {
  return (
    // the engine a test passed in (chat/engineOverride.tsx), or the real one
    <ChatEngineProvider engine={useChatEngineOverride()}>
      <AppShell />
    </ChatEngineProvider>
  );
}

export { AccountSync, ChatWithPanel };
