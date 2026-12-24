/** The P4–P5 job kinds, bound to the provider keys and fakes in `config`. */
import { ACTION_KINDS } from '../../_shared/actionKinds.ts';
import { settleAction } from '../../_shared/actions.ts';
import { pollClaudeBatches } from '../../_shared/batchJobs.ts';
import { type AgentConfig, makeServices } from '../../_shared/services.ts';
import type { JobHandler } from '../worker.ts';
import { cadenceUser } from './cadence.ts';
import { commentsHandlers } from './comments.ts';
import { enrichDossier } from './enrich.ts';
import { funnelReplyHandler, outcomesRollHandler } from './funnel.ts';
import { hopEvidenceHandler } from './hops.ts';
import { sendDraftHandler } from './send.ts';
import { sourceSearch } from './source.ts';
import { voiceHandlers } from './voice.ts';
import { warmupStepHandler } from './warmup.ts';

export function agentHandlers(config: AgentConfig = { env: {} }): Record<string, JobHandler> {
  return {
    'enrich.dossier': enrichDossier(config),
    'source.search': sourceSearch(config),
    'send.draft': sendDraftHandler(config),
    // something a press started behind its answer: done here when the isolate that had it died
    'action.run': async (job, ctx) => {
      const id = job.payload.id;
      if (!job.userId || typeof id !== 'string') throw new Error('action.run needs a user and an id');
      await ctx.queue.setVt(job.queue, job.msgId, 300);
      const s = makeServices(config, { db: ctx.db, now: ctx.now, queue: ctx.queue });
      const again = await settleAction(s, job.userId, id, ACTION_KINDS);
      if (again)
        await ctx.queue.enqueue(
          { kind: 'action.run', userId: job.userId, payload: { id }, dedupeKey: `action:${id}:again` },
          { delaySec: again },
        );
    },
    'cadence.user': cadenceUser(config),
    'funnel.reply': funnelReplyHandler(config),
    'outcomes.roll': outcomesRollHandler(),
    hop_evidence: hopEvidenceHandler(config),
    // the automated LinkedIn warm-up: one step whose time has come
    'warmup.step': warmupStepHandler(config),
    // plan 46: Comments (the tick, a look for one student, one auto post)
    ...commentsHandlers(config),
    // plan 29 §B2.4: the student's voice
    ...voiceHandlers(config),
    // plan 35 C2: submits the queued Claude requests as one batch and carries on from the answers that came back
    'claude.batch.poll': async (job, ctx) => {
      await ctx.queue.setVt(job.queue, job.msgId, 300);
      const r = await pollClaudeBatches(makeServices(config, { db: ctx.db, now: ctx.now, queue: ctx.queue }));
      console.log(JSON.stringify({ fn: 'orbit-worker', step: 'claude.batch.poll', ...r }));
    },
  };
}
