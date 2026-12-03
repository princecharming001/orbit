import { ChatEngineProvider } from '../chat/engineContext';
import { useChatEngineOverride } from '../chat/engineOverride';
import { ChatWithPanel } from '../chat/ui/ChatWithPanel';
import { installOutboxHooks } from '../engine/serverSync';
import { isAccountMode } from '../integrations/orbitApi';
import { AppShell } from './AppShell';
import { AccountSync } from './account/AccountSync';

// With Orbit accounts the student's tables are watched for changes to send up from the moment the app opens (main.tsx
// does it earlier for a student already signed in; a sign-in in another tab is caught here). Installed once.
if (isAccountMode()) installOutboxHooks();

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
