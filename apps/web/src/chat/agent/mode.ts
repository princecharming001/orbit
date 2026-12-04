import { describeLlmFailure, llmEnabled, overDailyCap } from '../../integrations/anthropic';
import { keyRejected, llmFeatures, ownKey, readPrefs } from '../../integrations/prefs';
import {
  pauseEndsOn,
  sharedClaudeAvailable,
  sharedClaudePause,
  sharedClaudeUrl,
} from '../../integrations/shared-claude';

export const SETTINGS_ROUTE = '/settings/integrations';

/**
 * The grey line under the composer when there is no Claude in this copy and Settings has nothing to turn on: what to
 * do, in the words a first-year uses. It never says "AI", "rules" or "commands", and never sends the student to Settings.
 */
export const PLAIN_NOTE = 'Type a company or a name, or tap a button.';

/** How a refusal ends: what to do next. "Turn it on in Settings" only where Settings can (it cannot with no Claude here). */
export function unlockLine(modeNote: string): string {
  return modeNote === PLAIN_NOTE ? PLAIN_NOTE : 'Turn the AI on in Settings, under Integrations.';
}

/** What the no-key router can and cannot do, in the student's words. Shown as the first bubble and in the footer. */
export const ROUTER_ABILITIES =
  'It can show your day, pipeline, people, drafts and routes, move chats, add notes and start template drafts, and it still asks before anything is sent. It cannot answer free-form questions, rewrite messages in your voice or reason about what to do next.';

/**
 * 'llm' when the chat feature is on, a Claude key is saved (or Orbit's shared access is available) and today's
 * budget is not used up; 'router' otherwise. Read from the in-memory prefs: callers refresh them first when another
 * tab may have changed them.
 */
export function chatMode(): 'llm' | 'router' {
  return (llmEnabled('chat') || sharedClaudeAvailable()) && !overDailyCap() ? 'llm' : 'router';
}

/** The chat runs on Orbit's shared access rather than the student's own key (a key Anthropic turned down is no key). */
export function usingSharedClaude(): boolean {
  return !ownKey(readPrefs()) && sharedClaudeAvailable();
}

export interface ModeNote {
  text: string;
  href?: string;
  /** the saved key was turned down: the chat offers to remove it or take a new one in place */
  fixKey?: true;
}

/** Why the mode is 'router', in one plain sentence with the settings route to fix it; undefined in 'llm' mode. */
export function chatModeNote(): ModeNote | undefined {
  const p = readPrefs();
  const shared = !!sharedClaudeUrl();
  // one key that does not work never stops the chat: it goes on without the key, and says so with the way to fix it
  if (keyRejected(p) && llmFeatures(p).chat)
    return {
      text: sharedClaudeAvailable()
        ? 'The key you saved did not work, so Orbit is using its own Claude for now.'
        : `The key you saved did not work, so Orbit understands a fixed set of commands and the buttons below. ${ROUTER_ABILITIES} Remove it or paste a new one to chat freely.`,
      href: SETTINGS_ROUTE,
      fixKey: true,
    };
  // no Claude in this copy: Settings says so (components/settings/claudeAvailability) but has nothing to turn on, so the
  // chat says what to type, and offers no way to Settings
  if (!p.anthropicApiKey && !shared) return { text: PLAIN_NOTE };
  if (!llmFeatures(p).chat)
    return {
      text: `Chat with Claude is turned off, so Orbit understands a fixed set of commands and the buttons below. ${ROUTER_ABILITIES} Turn it on in Settings, Integrations to chat freely.`,
      href: SETTINGS_ROUTE,
    };
  const pause = !ownKey(p) ? sharedClaudePause() : undefined;
  if (pause)
    return {
      text:
        pause.reason === 'unconfigured'
          ? `Orbit's shared Claude access is unavailable right now, so Orbit understands a fixed set of commands and the buttons below. ${ROUTER_ABILITIES} Add your own key in Settings, Integrations to chat freely; it stays on this device.`
          : pause.reason === 'budget' && pause.scope === 'month'
            ? `You've used this month's Claude that Orbit includes for you, so until ${pauseEndsOn(pause.until)} Orbit understands a fixed set of commands and the buttons below. ${ROUTER_ABILITIES} Add your own key in Settings, Integrations to keep chatting with Claude; it stays on this device.`
            : pause.reason === 'budget'
              ? `You've used today's Claude that Orbit includes for you, so until midnight UTC Orbit understands a fixed set of commands and the buttons below. ${ROUTER_ABILITIES} Add your own key in Settings, Integrations to keep chatting with Claude; it stays on this device.`
              : `Orbit's shared Claude access has reached today's limit, so until tomorrow Orbit understands a fixed set of commands and the buttons below. ${ROUTER_ABILITIES} Add your own key in Settings, Integrations to keep chatting with Claude; it stays on this device.`,
      href: SETTINGS_ROUTE,
    };
  const cap = overDailyCap();
  if (cap) {
    const { title, body } = describeLlmFailure(cap);
    return {
      text: `${title}. ${body} Until then Orbit understands a fixed set of commands and the buttons below.`,
      href: SETTINGS_ROUTE,
    };
  }
  return undefined;
}
