/**
 * classify.message {messageId, history?} — or {provider, messageId: <provider's id>} from older webhook payloads — runs
 * the reply classifier of ingest/classify.ts on one stored inbound message (§8.3), moves the chat that waits on the
 * sender to replied (ingest/chatTimes.ts moveOnReply: not for an auto-reply, a decline or an unsubscribe), then,
 * unless the message was read from the user's history (`history`: a backfill, from before Orbit, where only an
 * unsubscribe still counts), the reply's next step
 * (replies.ts `maybeAutoReply`, §8.4): unsubscribe closes the person's chats and cancels their drafts, a question
 * raises Needs you, and nothing is ever approved or sent: every draft waits for the student's press. A message that is
 * not stored (yet) or not an inbound human message ends the job quietly. Then how
 * warm the reply reads (plan 27, ingest/rapport.ts), and the sender rescored with it: after the reading, so the score
 * never runs ahead of the reply it should count.
 *
 * rapport.backfill {} — a year of the user's stored replies without a reading get one, then everyone is rescored.
 */
import { isUuid } from '../../_shared/crypto.ts';
import { moveOnReply } from '../../_shared/ingest/chatTimes.ts';
import { classifyMessage } from '../../_shared/ingest/classify.ts';
import { backfillRapport, readRapport } from '../../_shared/ingest/rapport.ts';
import { maybeAutoReply } from '../../_shared/replies/replies.ts';
import { type AgentConfig, makeServices } from '../../_shared/services.ts';
import type { JobHandler } from '../worker.ts';
import { type HandlerDeps, JobSkipped } from './deps.ts';

/** The dedupe key of the rescoring a classified reply asks for: the person and the UTC hour. */
export const scorePersonKey = (userId: string, personId: string, now: Date): string =>
  `score.person:${userId}:rapport:${personId}:${now.toISOString().slice(0, 13)}`;

export function classifyHandlers(
  deps: HandlerDeps,
  agents: AgentConfig = { env: {} },
): Record<string, JobHandler> {
  return {
    'classify.message': async (job, ctx) => {
      const userId = job.userId;
      if (!userId) throw new JobSkipped('no_user');
      const p = job.payload;
      let id = isUuid(p.messageRowId) ? p.messageRowId : isUuid(p.messageId) ? p.messageId : undefined;
      if (!id && typeof p.messageId === 'string' && (p.provider === 'linkedin' || p.provider === 'gmail')) {
        const [row] = await ctx.db.sql<{ id: string }>`
          select id from orbit.messages
           where user_id = ${userId}::uuid and provider = ${p.provider} and external_id = ${p.messageId}`;
        id = row?.id;
      }
      if (!id) return;
      const r = await classifyMessage(ctx.db, userId, id, { now: ctx.now(), claude: deps.claude });
      if (!r.replyClass) return;
      // their answer to the student's outreach: the chat waiting on them moves to replied (a decline closes it below)
      await moveOnReply(ctx.db, userId, id, r.replyClass, ctx.now());
      const { personId } = await readRapport(ctx.db, userId, id, { claude: deps.claude, llm: r.rapport });
      // one rescoring per person per hour, not one per classified message: score.person is a heavy job (one a
      // worker tick), and a key per message queued one for every reply of a busy thread
      if (personId)
        await ctx.queue.enqueue({
          kind: 'score.person',
          userId,
          payload: { personIds: [personId] },
          dedupeKey: scorePersonKey(userId, personId, ctx.now()),
        });
      // idempotent per message, so a retry after a failure here classifies again and picks up where it stopped. A
      // reply read from the user's history came before Orbit: an unsubscribe still counts, but nothing is drafted.
      // The two classes that can end in a call run the funnel (plan 29 §B2.3): slots offered, a named slot booked
      if ((r.replyClass === 'interested' || r.replyClass === 'scheduling') && p.history !== true) {
        await ctx.queue.enqueue({
          kind: 'funnel.reply',
          userId,
          payload: { messageId: id },
          dedupeKey: `funnel:${id}`,
        });
        return;
      }
      await maybeAutoReply(ctx.db, userId, id, {
        services: makeServices(agents, { db: ctx.db, now: ctx.now, queue: ctx.queue }),
        history: p.history === true,
      });
    },
    'rapport.backfill': async (job, ctx) => {
      const userId = job.userId;
      if (!userId) throw new JobSkipped('no_user');
      await ctx.queue.setVt(job.queue, job.msgId, 600);
      const n = await backfillRapport(ctx.db, userId, { claude: deps.claude, now: ctx.now() });
      if (n)
        await ctx.queue.enqueue({
          kind: 'score.user',
          userId,
          payload: { reason: 'rapport_backfill' },
          // one rescore per backfill run: a later run (new readings) must not be taken for this one
          dedupeKey: `score.user:${userId}:rapport_backfill:${job.msgId}`,
        });
    },
  };
}
