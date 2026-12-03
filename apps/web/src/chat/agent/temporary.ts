/**
 * A Temporary chat saves nothing: no memory, no note, no fact. The tools that write those say so in plain words and
 * write none, whichever way they were asked for (typed, a button, a file, or the model).
 */
import type { ResultEnvelope } from '../types';

/** Tools that would keep something from the chat on the student's account. */
export const SAVES_FROM_CHAT: ReadonlySet<string> = new Set([
  'remember',
  'add_note',
  'rematch_note',
  'manage_fact',
]);

export const NOTHING_SAVED = 'Nothing is saved in a temporary chat. Start a normal chat to save that.';

export function nothingSaved(): ResultEnvelope {
  return { kind: 'text', data: { text: NOTHING_SAVED }, summary: NOTHING_SAVED };
}
