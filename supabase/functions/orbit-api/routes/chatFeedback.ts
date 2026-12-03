/**
 * The thumbs under a chat answer (20261225_orbit_chat_feedback.sql):
 *   POST /chat/feedback {conversationId, turnId, rating, comment?, context?} → {saved, rating}
 *
 * One row per student and answer: a new rating replaces the last (an upsert on user, conversation and turn), and
 * rating 0 takes it back (the row is deleted). The context is what the answer was about, as the browser saw it: the
 * student's message, the answer's words, the tools it called with the kind of card each showed, the model and the
 * system prompt's version. Every text field has a limit; anything else in the body is refused.
 */
import { type ChatFeedbackResponse, CHAT_FEEDBACK_LIMITS as L } from '@orbit/core/server/api';
import { z } from 'zod/v4';
import { badRequest, json, readJson } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';

/** The body is small: the answer's words are its largest part. */
export const CHAT_FEEDBACK_MAX_BYTES = 32_000;

const idS = z
  .string()
  .min(1)
  .max(L.id)
  .regex(/^[\w:.-]+$/, 'must be an id');

const ContextS = z
  .object({
    question: z.string().max(L.question).optional(),
    answer: z.string().max(L.answer).optional(),
    tools: z
      .array(
        z
          .object({
            name: z.string().min(1).max(L.toolName),
            kind: z.string().max(40).optional(),
          })
          .strict(),
      )
      .max(L.tools)
      .optional(),
    model: z.string().max(L.model).optional(),
    promptVersion: z.number().int().min(0).max(100_000).optional(),
    turnAt: z.string().max(40).optional(),
    temporary: z.boolean().optional(),
  })
  .strict();

export const ChatFeedbackS = z
  .object({
    conversationId: idS,
    turnId: idS,
    rating: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
    comment: z.string().max(L.comment).nullable().optional(),
    context: ContextS.optional(),
  })
  .strict();

async function feedback(ctx: Ctx): Promise<Response> {
  const parsed = ChatFeedbackS.safeParse(await readJson(ctx.req, { maxBytes: CHAT_FEEDBACK_MAX_BYTES }));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(`${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'not valid'}`);
  }
  const b = parsed.data;
  const userId = ctx.userId!;
  if (b.rating === 0) {
    await ctx.db.sql`
      delete from orbit.chat_feedback
       where user_id = ${userId}::uuid and conversation_id = ${b.conversationId} and turn_id = ${b.turnId}`;
    const out: ChatFeedbackResponse = { saved: true, rating: 0 };
    return json(200, out);
  }
  const comment = b.comment?.trim() || null;
  const context = b.context ?? {};
  await ctx.db.sql`
    insert into orbit.chat_feedback (user_id, conversation_id, turn_id, rating, comment, context)
    values (${userId}::uuid, ${b.conversationId}, ${b.turnId}, ${b.rating}, ${comment}, ${context}::jsonb)
    on conflict (user_id, conversation_id, turn_id) do update
       set rating = excluded.rating, comment = excluded.comment, context = excluded.context`;
  const out: ChatFeedbackResponse = { saved: true, rating: b.rating };
  return json(200, out);
}

export const chatFeedbackRoutes: Record<string, Route> = {
  '/chat/feedback': { method: 'POST', auth: true, run: feedback },
};
