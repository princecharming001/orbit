import type Anthropic from '@anthropic-ai/sdk';
import type { User } from '@orbit/core';
import {
  LIGHT_MODEL,
  makeWrap,
  recordTokens,
  reserveRequest,
  untrustedRule,
} from '../../integrations/anthropic';
import type { ChatConversation, ChatMessage, TurnEvent } from '../types';
import type { ChatClient } from './client';
import { usingSharedClaude } from './mode';
import { isOrbitText } from './orbitNote';
import { buildSnapshot, snapshotText } from './snapshot';
import { type ChatStore, conversationNonce } from './store';
import { smallTalkSystemText } from './system';

/**
 * The fast path for small talk (Gravity, plan 37 §5): "hi", "thanks", "lol", "bye". What fast chat products do for a
 * greeting: the fastest model, no thinking, no tools and only the context the reply can use, streamed word by word.
 * The full path sends Opus the whole frozen prompt and the tool list (tens of thousands of tokens, a cold read after a
 * quiet spell) for a reply of a dozen words. Here the light model reads the persona, the student's snapshot and the
 * last few lines of the chat, and starts answering in a fraction of the time.
 *
 * Both of the student's message and the reply are stored as ordinary rows, the reply as plain text, so the next turn
 * on the full path replays the conversation exactly (append only) and Opus sees what was said. When the fast path
 * cannot answer (an error before any word, a refusal, an older server that does not know the call), it stores nothing
 * and says so, and the turn goes the full way as before: the student never sees the difference, only the speed.
 */

/** Enough for two short sentences; the voice asks for under twenty words. */
export const FAST_REPLY_MAX_TOKENS = 300;
/** The chat lines the fast reply reads before the student's message: enough to know what "thanks" is for. */
export const FAST_REPLY_HISTORY = 8;
/** The call type Orbit's shared access knows the fast path by (supabase/functions/orbit-claude). */
export const SMALL_TALK_CALL = 'smalltalk';

/** Set once Orbit's shared access refused the call type (a server older than this page): the full path from then on. */
let refused = false;
export function resetFastReplyForTests(): void {
  refused = false;
}

export interface FastReplyDeps {
  client: ChatClient;
  store: ChatStore;
  user: User;
  conversation: ChatConversation;
  now: () => Date;
  /** why Auto picked it, kept with the reply's usage */
  effortReason?: string;
}

/**
 * Answer one small-talk message on the fast path. Resolves true when the turn is answered (or stopped), with every
 * event sent and the rows stored; false when it is not, with nothing stored and no event sent, so the caller runs the
 * full turn instead.
 */
export async function fastReply(
  deps: FastReplyDeps,
  text: string,
  onEvent: (e: TurnEvent) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  if (refused || signal?.aborted) return false;
  const { store, conversation, user } = deps;
  const askedAt = deps.now();
  const [rows, snapshot] = await Promise.all([
    store.replayableRows(conversation.id),
    // no Remembered line: small talk is not what memory is for, and recalling by "hi" would only add a round trip
    buildSnapshot(user.id, askedAt, { conversationId: conversation.id }).catch(() => undefined),
  ]);
  try {
    reserveRequest();
  } catch {
    // the day's cap: the full path says so in its own words
    return false;
  }
  const { tag } = makeWrap(conversationNonce(conversation.id));
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: 'text', text: smallTalkSystemText() },
    { type: 'text', text: untrustedRule(tag, { structured: false }) },
    ...(snapshot ? [{ type: 'text' as const, text: `Context:\n${snapshotText(snapshot)}` }] : []),
  ];
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...recentLines(rows),
    { role: 'user', content: [{ type: 'text', text }] },
  ];
  let said = '';
  let message: Anthropic.Beta.BetaMessage | undefined;
  try {
    const stream = deps.client.beta.messages.stream(
      {
        model: LIGHT_MODEL,
        max_tokens: FAST_REPLY_MAX_TOKENS,
        thinking: { type: 'disabled' },
        system,
        messages,
      },
      {
        signal,
        // the call type goes only to Orbit's shared access: Anthropic itself would refuse an unknown header
        ...(usingSharedClaude() ? { headers: { 'x-orbit-call': SMALL_TALK_CALL } } : {}),
        maxRetries: 0,
      },
    );
    stream.on('text', (delta) => {
      said += delta;
      onEvent({ type: 'text', delta });
    });
    message = await stream.finalMessage();
    recordTokens(message.usage);
  } catch (e) {
    if (signal?.aborted) {
      if (!said.trim()) return false;
    } else if (!said.trim()) {
      // a server that does not know the call type refuses it: stop asking for the rest of this page
      if ((e as { status?: number } | null)?.status === 400) refused = true;
      console.warn('[orbit chat] the fast reply failed, answering the full way', e);
      return false;
    }
    // words already shown stay the reply: a greeting cut short is still a greeting
  }
  // nothing to show (an empty answer, or a refusal before any word): the full path answers instead
  if (!said.trim()) return false;
  await store.append(conversation.id, { role: 'user', content: [{ type: 'text', text }] }, askedAt);
  const row = await store.append(
    conversation.id,
    {
      role: 'assistant',
      content: [{ type: 'text', text: said }],
      model: message?.model ?? LIGHT_MODEL,
      usage: {
        input: message?.usage.input_tokens ?? 0,
        output: message?.usage.output_tokens ?? 0,
        effort: 'low',
        effortReason: deps.effortReason ? `${deps.effortReason}, fast path` : 'fast path',
      },
      stopReason: message?.stop_reason ?? undefined,
    },
    deps.now(),
  );
  onEvent({ type: 'done', stopReason: message?.stop_reason ?? 'end_turn', messageId: row.id });
  return true;
}

/**
 * The last few things said in the chat, as plain text: the student's own words and Orbi's replies, never tools,
 * cards, thinking or context rows. Consecutive lines of one side are joined, and it always opens on the student.
 */
export function recentLines(rows: ChatMessage[]): Anthropic.Beta.BetaMessageParam[] {
  const lines: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const r of rows) {
    if (r.meta || (r.role !== 'user' && r.role !== 'assistant') || !Array.isArray(r.content)) continue;
    const text = (r.content as { type?: string; text?: unknown }[])
      .map((b) => (b.type === 'text' && typeof b.text === 'string' && !isOrbitText(b.text) ? b.text : ''))
      .filter((t) => t.trim())
      .join(' ')
      .trim();
    if (!text) continue;
    const last = lines.at(-1);
    if (last?.role === r.role) last.text = `${last.text}\n${text}`;
    else lines.push({ role: r.role, text });
  }
  const recent = lines.slice(-FAST_REPLY_HISTORY);
  while (recent[0] && recent[0].role !== 'user') recent.shift();
  // the student's new message follows: the history ends on Orbi's side
  if (recent.at(-1)?.role === 'user') recent.pop();
  return recent.map((l) => ({ role: l.role, content: [{ type: 'text', text: l.text.slice(0, 1500) }] }));
}
