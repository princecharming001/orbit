import { sharedClaudeUrl } from '../../integrations/shared-claude';
import { chatMode, usingSharedClaude } from './mode';

/**
 * Warm up while the student is still typing (what fast chat products do the moment the input gets focus), so the
 * first message does not pay for it after Enter:
 *
 * - the chunks that carry the Anthropic SDK and the chat loop, which load on the first turn that talks to Claude;
 * - on Orbit's shared access, the server function (`GET .../warm`): it wakes up from a cold start, reads its cached
 *   settings (the key, the switch, the session secret) and the browser opens its connection to it. A plain GET with
 *   no custom header, so no CORS preflight; it spends nothing and calls nothing upstream.
 *
 * Cheap to call on every focus and keystroke: the chunks load once, and the server is pinged at most every few
 * minutes. It never warms Claude's prompt cache itself: a request that writes the cache is billed, on every focus.
 */

/** How often the server function is pinged at most: under the time an idle function stays warm. */
export const WARM_EVERY_MS = 4 * 60_000;

let chunksAsked = false;
let lastPing = 0;

export function resetPrewarmForTests(): void {
  chunksAsked = false;
  lastPing = 0;
}

export function prewarmChat(now = Date.now()): void {
  try {
    if (chatMode() !== 'llm') return;
  } catch {
    return;
  }
  if (!chunksAsked) {
    chunksAsked = true;
    Promise.all([import('./client'), import('./loop')]).catch(() => {
      // offline or a new deploy: the first turn loads them itself
      chunksAsked = false;
    });
  }
  const url = usingSharedClaude() ? sharedClaudeUrl() : undefined;
  if (!url || now - lastPing < WARM_EVERY_MS || typeof fetch !== 'function') return;
  lastPing = now;
  fetch(`${url}/warm`, { method: 'GET', credentials: 'omit', cache: 'no-store' }).catch(() => {
    // a ping that did not land changes nothing: the first message simply wakes the function itself
  });
}
