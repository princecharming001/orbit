/**
 * Whether Claude works in this copy of Orbit, said once and the same everywhere it is mentioned: the chat home, Settings,
 * Integrations and the landing page's questions. It reads the same facts the chat reads (a saved key, the included
 * access this build is set up with, a pause when the included amount is used up, the chat switch), in the same order as
 * the chat's own mode note, so the three places never disagree.
 */
import { hasSavedKey, keyRejected, llmFeatures, readPrefs } from '../../integrations/prefs';
import { sharedClaudePause, sharedClaudeUrl } from '../../integrations/shared-claude';

export type ClaudeState =
  /** the student saved their own key */
  | 'key'
  /** the saved key was turned down, so it does nothing until it is replaced */
  | 'rejected'
  /** the access Orbit includes works now */
  | 'included'
  /** the included access is used up or unavailable for now */
  | 'paused'
  /** the chat's Claude switch is off */
  | 'off'
  /** no key and nothing included in this copy of Orbit */
  | 'none';

export function claudeState(now = new Date()): ClaudeState {
  const p = readPrefs();
  if (!hasSavedKey(p) && !sharedClaudeUrl()) return 'none';
  if (!llmFeatures(p).chat) return 'off';
  if (hasSavedKey(p)) return keyRejected(p) ? 'rejected' : 'key';
  return sharedClaudePause(now) ? 'paused' : 'included';
}

/** What still works without Claude, in a sentence. */
const WITHOUT = 'Drafts come from templates and the chat understands a fixed set of commands.';

/** The one true sentence for a state. */
export function claudeSentence(state: ClaudeState): string {
  switch (state) {
    case 'key':
      return 'Claude is on with your own key. It writes your drafts and answers in the chat.';
    case 'rejected':
      return sharedClaudeUrl()
        ? 'Your key was not accepted, so Orbit is using its own Claude for now. Replace the key to use it again.'
        : `Your key was not accepted. ${WITHOUT} Replace the key to turn Claude back on.`;
    case 'included':
      return 'Claude is included. It writes your drafts and answers in the chat, up to a daily and a monthly limit.';
    case 'paused':
      return `Claude is paused because the included amount is used up. ${WITHOUT} It starts again when the limit resets.`;
    case 'off':
      return `Claude is turned off for the chat. ${WITHOUT}`;
    case 'none':
      return `Orbit is not using AI in this copy, so replies come from simple rules. ${WITHOUT}`;
  }
}

/** The landing page's answer to "Do I need an AI key?": what a visitor to this copy of Orbit gets. */
export function claudeFaqAnswer(): string {
  return sharedClaudeUrl()
    ? 'No. Orbit includes Claude for your drafts and the chat, up to a daily and a monthly limit. Past the limit, drafts come from templates and the chat understands a fixed set of commands until it resets.'
    : `No. ${claudeSentence('none')}`;
}

/** The row in Settings, Integrations: the word on the right and its tone, by state. */
export function claudeRowState(state: ClaudeState): { tone: 'good' | 'warn' | 'off'; label: string } {
  switch (state) {
    case 'key':
      return { tone: 'good', label: 'Your key' };
    case 'rejected':
      return { tone: 'warn', label: 'Key not accepted. Replace it.' };
    case 'included':
      return { tone: 'good', label: 'Built in' };
    case 'paused':
      return { tone: 'warn', label: 'Paused' };
    case 'off':
      return { tone: 'off', label: 'Off' };
    case 'none':
      return { tone: 'off', label: 'Not set up' };
  }
}
