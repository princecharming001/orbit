/**
 * The thumbs under a chat answer. A rating is kept in this browser at once (Dexie chatFeedback, one row per
 * conversation and turn), so the button shows it and a reload keeps it, and a signed-in student's also goes to the
 * server (POST /chat/feedback, orbit.chat_feedback) with what the answer was about: the student's message, the
 * answer's words, the tools it called and the kind of card each showed, the model and the system prompt's version.
 * Only what the student saw in that answer goes with it. A temporary chat's rating is kept without the words.
 */
import { CHAT_FEEDBACK_LIMITS, type ChatFeedbackContext } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type ChatFeedbackRow, db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { STABLE_SYSTEM_VERSION } from './agent/system';
import type { AssistantTurn } from './ui/threadStore';

export type FeedbackContext = ChatFeedbackContext;

/** The id a rating is kept under: the turn's first tool call when it has one (stable across a reload), else its place. */
export function turnKeyOf(turn: Pick<AssistantTurn, 'blocks'>, ordinal: number): string {
  const tool = turn.blocks.find((b) => b.type === 'tool');
  return tool && tool.type === 'tool' ? tool.toolUseId : `a${ordinal}`;
}

const cut = (s: string | undefined, max: number) => (s && s.length > max ? s.slice(0, max) : s);

/** What the answer was about, from the turn as the student saw it. */
export function feedbackContext(
  turn: Pick<AssistantTurn, 'blocks' | 'at'>,
  opts: { question?: string; model?: string; temporary?: boolean },
): FeedbackContext {
  const answer = turn.blocks
    .filter((b): b is Extract<AssistantTurn['blocks'][number], { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n')
    .trim();
  const tools = turn.blocks
    .flatMap((b) =>
      b.type === 'tool'
        ? [{ name: b.toolName.slice(0, CHAT_FEEDBACK_LIMITS.toolName), kind: b.envelope?.kind }]
        : b.type === 'web'
          ? [{ name: 'web_search' }]
          : [],
    )
    .slice(0, CHAT_FEEDBACK_LIMITS.tools);
  return {
    ...(opts.temporary
      ? { temporary: true }
      : {
          question: cut(opts.question?.trim() || undefined, CHAT_FEEDBACK_LIMITS.question),
          answer: cut(answer || undefined, CHAT_FEEDBACK_LIMITS.answer),
        }),
    tools,
    model: cut(opts.model, CHAT_FEEDBACK_LIMITS.model),
    promptVersion: STABLE_SYSTEM_VERSION,
    turnAt: turn.at,
  };
}

export interface RateInput {
  userId: string;
  conversationId: string;
  turnId: string;
  /** 1 up, -1 down, 0 takes the rating back */
  rating: -1 | 0 | 1;
  comment?: string;
  context: FeedbackContext;
}

const rowId = (conversationId: string, turnId: string) => `${conversationId}:${turnId}`;

/** Sends one rating to the server for a signed-in student; marks the row once it is there. Never throws. */
async function push(input: RateInput, id: string, now: string): Promise<boolean> {
  if (!isServerUser(input.userId)) return false;
  const r = await callApi('/chat/feedback', {
    conversationId: input.conversationId.slice(0, CHAT_FEEDBACK_LIMITS.id),
    turnId: input.turnId.slice(0, CHAT_FEEDBACK_LIMITS.id),
    rating: input.rating,
    comment: input.comment ? input.comment.slice(0, CHAT_FEEDBACK_LIMITS.comment) : null,
    ...(input.rating ? { context: input.context } : {}),
  }).catch(() => undefined);
  if (!r?.ok) return false;
  if (input.rating) await db.chatFeedback.update(id, { syncedAt: now }).catch(() => undefined);
  return true;
}

/**
 * Keeps a rating (or takes it back with 0): in this browser at once, then on the server for an account. A comment
 * replaces the one kept; a new rating without one keeps it only when the direction is the same.
 */
export async function rateTurn(input: RateInput, now = new Date()): Promise<ChatFeedbackRow | undefined> {
  const id = rowId(input.conversationId, input.turnId);
  const at = now.toISOString();
  if (input.rating === 0) {
    await db.chatFeedback.delete(id);
    await push(input, id, at);
    return undefined;
  }
  const had = await db.chatFeedback.get(id);
  const comment =
    input.comment !== undefined
      ? input.comment.trim().slice(0, CHAT_FEEDBACK_LIMITS.comment) || undefined
      : had?.rating === input.rating
        ? had.comment
        : undefined;
  const row: ChatFeedbackRow = {
    id,
    userId: input.userId,
    conversationId: input.conversationId,
    turnId: input.turnId,
    rating: input.rating,
    ...(comment ? { comment } : {}),
    context: input.context,
    createdAt: had?.createdAt ?? at,
    updatedAt: at,
  };
  await db.chatFeedback.put(row);
  await push({ ...input, comment }, id, at);
  return row;
}

/** The rating kept for one turn, read live. */
export function useTurnRating(
  conversationId: string | undefined,
  turnId: string,
): ChatFeedbackRow | undefined {
  return useLiveQuery(
    async () => (conversationId ? db.chatFeedback.get(rowId(conversationId, turnId)) : undefined),
    [conversationId, turnId],
  );
}
