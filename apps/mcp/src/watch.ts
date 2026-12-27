/**
 * What the server does on its own. Every five minutes: is more than a small share of calls failing? One line in the log
 * that says `alert` if so. Every minute: a batch of messages whose server stopped halfway is taken up again.
 */
import { noSpendQueue } from '../../../supabase/functions/_shared/connect/noSpend.ts';
import { resumeStalled } from '../../../supabase/functions/_shared/connect/sends.ts';
import { sqlQueue } from '../../../supabase/functions/_shared/queue.ts';
import { makeServices } from '../../../supabase/functions/_shared/services.ts';
import type { Deps } from './deps.ts';

const EVERY_MS = 5 * 60_000;
const SHARE = 0.02;
const FEWEST = 25;

/** Refusals a student or an assistant can cause (a wrong name, a rule Orbit keeps) are answers, not faults. */
export async function check(deps: Pick<Deps, 'db' | 'now' | 'log'>): Promise<boolean> {
  const since = new Date(deps.now().getTime() - 3 * EVERY_MS);
  const [r] = await deps.db.sql<{ calls: number; faults: number; slow: number | null; tool: string | null }>`
    with recent as (
      select tool, ms, not ok and error_code !~ '^[a-z0-9_]+$' as fault from orbit_private.connect_calls
       where at > ${since}::timestamptz)
    select count(*)::int as calls, count(*) filter (where fault)::int as faults,
           (percentile_cont(0.95) within group (order by ms))::int as slow,
           (select tool from recent where fault group by tool order by count(*) desc limit 1) as tool
      from recent`;
  if (!r || r.calls < FEWEST) return false;
  const bad = r.faults / r.calls > SHARE;
  if (bad)
    deps.log({
      step: 'alert',
      alert: 'tool_errors',
      calls: r.calls,
      faults: r.faults,
      tool: r.tool,
      p95: r.slow,
    });
  return bad;
}

export function watch(deps: Deps): () => void {
  const timer = setInterval(() => {
    check(deps).catch((e) => deps.log({ step: 'watch_error', error: e instanceof Error ? e.name : 'error' }));
  }, EVERY_MS);
  const { db, agent, now, behind, log } = deps;
  const batches = setInterval(() => {
    const s = makeServices(agent, { db, now, behind, queue: noSpendQueue(sqlQueue(db)) });
    resumeStalled(s, behind)
      .then((n) => n && log({ step: 'batches_resumed', n }))
      .catch((e) => log({ step: 'watch_error', error: e instanceof Error ? e.name : 'error' }));
  }, 60_000);
  timer.unref();
  batches.unref();
  return () => {
    clearInterval(timer);
    clearInterval(batches);
  };
}
