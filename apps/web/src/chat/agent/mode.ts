import { describeLlmFailure, llmEnabled, overDailyCap } from '../../integrations/llmState';
import { hasSavedKey, keyRejected, llmFeatures, ownKey, readPrefs } from '../../integrations/prefs';
import {
  pauseEndsOn,
  sharedClaudeAvailable,
  sharedClaudePause,
  sharedClaudeUrl,
} from '../../integrations/shared-claude';

/** AI settings: what Orbit's AI has used, and the student's own key. Every "fix the AI" link in the chat goes here. */
export const SETTINGS_ROUTE = '/settings/integrations#ai-usage';

/**
 * The grey line under the composer when there is no Claude in this copy and Settings has nothing to turn on: what to
 * do, in the words a first-year uses. It never says "AI", "rules" or "commands", and never sends the student to Settings.
 */
export const PLAIN_NOTE = 'Type a company or a name, or tap a button.';

/** How a refusal ends: what to do next. "Turn it on in Settings" only where Settings can (it cannot with no Claude here). */
export function unlockLine(modeNote: string): string {
  return modeNote === PLAIN_NOTE ? PLAIN_NOTE : 'Turn the AI on in AI settings.';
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
        ? 'The key you saved did not work, so Orbit is using its own AI for now.'
        : 'The key you saved did not work. Remove it or paste a new one to keep chatting.',
      href: SETTINGS_ROUTE,
      fixKey: true,
    };
  // no Claude in this copy: Settings says so (components/settings/claudeAvailability) but has nothing to turn on, so the
  // chat says what to type, and offers no way to Settings
  if (!hasSavedKey(p) && !shared) return { text: PLAIN_NOTE };
  if (!llmFeatures(p).chat)
    return {
      text: 'Chat with AI is turned off. Turn it on in AI settings to chat freely.',
      href: SETTINGS_ROUTE,
    };
  const pause = !ownKey(p) ? sharedClaudePause() : undefined;
  // one short line each: the footer shows its first sentence, with the way to AI settings beside it
  if (pause)
    return {
      text:
        pause.reason === 'unconfigured'
          ? "Orbit's AI is taking a break. Add your own key to keep chatting."
          : pause.reason === 'budget' && pause.scope === 'month'
            ? `You've used this month's included AI. It's back on ${pauseEndsOn(pause.until)}.`
            : "Orbit's AI is resting until tomorrow. Add your own key to keep chatting.",
      href: SETTINGS_ROUTE,
    };
  const cap = overDailyCap();
  if (cap) {
    const { title, body } = describeLlmFailure(cap);
    return { text: `${title}. ${body}`, href: SETTINGS_ROUTE };
  }
  return undefined;
}
