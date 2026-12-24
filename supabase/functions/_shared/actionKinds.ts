/**
 * What the `action.run` job does for each kind of action (actions.ts) whose isolate died before it ended, and what the
 * student is told when one did not work and no tab was left to hear it.
 */
import type { SourceSearchRequest } from '@orbit/core/server/api';
import { WARMUP_REFUSAL_WORDS, type WarmUpStartResult } from '@orbit/core/warmup/auto';
import type { ActionKind, ActionNotice, ActionRun } from './actions.ts';
import { connectNotice, retryConnect } from './sourcing/connect.ts';
import { runSourcing } from './sourcing/run.ts';
import { goWarmup } from './warmup/warmup.ts';

export const ACTION_KINDS: Record<ActionKind, { run: ActionRun; notice?: ActionNotice }> = {
  connect: { run: retryConnect, notice: connectNotice },
  warmup: {
    // a run already under way is its answer, so asking twice starts one
    run: (s, userId, input) =>
      goWarmup(s, userId, String(input.personId), input.opts as Parameters<typeof goWarmup>[3]),
    notice: async (db, userId, input, end) => {
      const r = end.result as WarmUpStartResult | undefined;
      if (r?.ok) return undefined;
      const [p] = await db.sql<{ display_name: string }>`
        select display_name from orbit.people
         where id = ${String(input.personId)}::uuid and user_id = ${userId}::uuid`;
      return {
        title: `The warm-up for ${p?.display_name ?? 'them'} did not start`,
        body: r
          ? WARMUP_REFUSAL_WORDS[r.reason]
          : 'Something went wrong. You can start it again from their page.',
        link: `/people/${String(input.personId)}`,
      };
    },
  },
  // a search nobody came back for needs no word: the people it found are kept
  search: {
    run: (s, userId, input, o) => runSourcing(s, userId, input as unknown as SourceSearchRequest, o.id),
  },
};
