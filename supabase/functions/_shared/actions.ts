/**
 * Something a press asked for that takes seconds (LinkedIn, a web search, Claude), answered at once with an id and
 * finished behind the answer. How it went is kept for a day under that id (orbit.research_cache, key `action:<id>`),
 * where POST /actions/result reads it.
 *
 * One statement stores the action and queues a job for it (`action.run`), then the work starts in the same isolate.
 * Whoever claims the row does the work, so it runs once; the job, a few minutes later, only does what was left:
 *
 *   never started   the isolate died first: the job does it
 *   started, no end the isolate died in the middle: after STALE_MS the job does it again. Every kind here can be asked
 *                   twice without acting twice (connect has its marker, a warm-up its running row, a search only reads)
 *   done            nothing, or when it did not work and no tab came back for the answer, a notice says so, so a
 *                   failure is never silent
 */
import type { ActionResultResponse } from '@orbit/core/server/api';
import type { Behind } from './behind.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';
import type { Services } from './services.ts';

export type ActionKind = 'connect' | 'warmup' | 'search';

interface Stored {
  kind: ActionKind;
  input: Record<string, unknown>;
  status: 'pending' | 'running' | 'done' | 'failed';
  startedAt?: string;
  result?: unknown;
  error?: { code: string; message: string };
  /** a tab has the answer: no notice is needed */
  seen?: boolean;
}

/** When the job looks: past any run that is going well. */
export const ACTION_JOB_SEC = 180;
/** A run this old with no end was left by an isolate that died. The same as a send's (STUCK_SENDING_MS). */
export const STALE_MS = 10 * 60_000;
const KEEP_MS = 86_400_000;
const keyOf = (id: string) => `action:${id}`;

/** What a kind does with its stored input. `fresh`: it was never started, so nothing of it has happened yet. */
export type ActionRun = (
  s: Services,
  userId: string,
  input: Record<string, unknown>,
  o: { id: string; fresh: boolean },
) => Promise<unknown>;

/** Stores the action with its job, then runs `work` behind the answer. Returns its id. */
export async function startAction(
  s: Services,
  userId: string,
  kind: ActionKind,
  input: Record<string, unknown>,
  behind: Behind,
  work: (id: string) => Promise<unknown>,
): Promise<string> {
  const id = crypto.randomUUID();
  const now = s.now();
  const stored: Stored = { kind, input, status: 'pending' };
  await s.db.sql`
    with kept as (
      insert into orbit.research_cache (user_id, key, provider, response, created_at, expires_at)
      values (${userId}::uuid, ${keyOf(id)}, 'action', ${stored}::jsonb, ${now}::timestamptz,
              ${new Date(now.getTime() + KEEP_MS)}::timestamptz)
      returning key)
    select orbit.enqueue('orbit_cadence', ${{
      kind: 'action.run',
      userId,
      payload: { id },
      dedupeKey: `action:${id}`,
    }}::jsonb, ${ACTION_JOB_SEC}::int) from kept`;
  behind(claimAndRun(s, userId, id, () => work(id)));
  return id;
}

/** Claims the action, does it, and keeps how it went. */
async function claimAndRun(
  s: Services,
  userId: string,
  id: string,
  work: () => Promise<unknown>,
): Promise<void> {
  const now = s.now();
  const mine = await s.db.sql`
    update orbit.research_cache
       set response = response || ${{ status: 'running', startedAt: now.toISOString() }}::jsonb
     where user_id = ${userId}::uuid and key = ${keyOf(id)}
       and (response->>'status' = 'pending'
            or (response->>'status' = 'running'
                and (response->>'startedAt')::timestamptz <= ${new Date(now.getTime() - STALE_MS)}::timestamptz))
    returning key`;
  if (!mine.length) return;
  let end: Partial<Stored>;
  try {
    end = { status: 'done', result: await work() };
  } catch (e) {
    const known = e instanceof HttpError;
    if (!known) console.error('[orbit action]', e instanceof Error ? (e.stack ?? e.message) : e);
    end = {
      status: 'failed',
      error: known
        ? { code: e.code, message: e.message }
        : { code: 'internal', message: 'That did not work. Try again.' },
    };
  }
  await s.db.sql`
    update orbit.research_cache set response = response || ${end}::jsonb
     where user_id = ${userId}::uuid and key = ${keyOf(id)}`;
}

/** POST /actions/result: how it went, or that it is still going. An answer handed over counts as seen. */
export async function actionResult(db: Db, userId: string, id: string): Promise<ActionResultResponse> {
  const [r] = await db.sql<{ response: Stored }>`
    select response from orbit.research_cache
     where user_id = ${userId}::uuid and key = ${keyOf(id)} and expires_at > now()`;
  if (!r) throw new HttpError(404, 'not_found', 'Orbit no longer has the answer to that. Try again.');
  const a = r.response;
  if (a.status !== 'done' && a.status !== 'failed') return { status: 'pending' };
  if (!a.seen)
    await db.sql`
      update orbit.research_cache set response = response || '{"seen":true}'::jsonb
       where user_id = ${userId}::uuid and key = ${keyOf(id)}`;
  return a.status === 'done'
    ? { status: 'done', result: a.result }
    : { status: 'failed', error: a.error ?? { code: 'internal', message: 'That did not work. Try again.' } };
}

/** What the student is told when it did not work and no tab was there to hear it. Undefined: nothing to tell. */
export type ActionNotice = (
  db: Db,
  userId: string,
  input: Record<string, unknown>,
  end: { result?: unknown; error?: { code: string; message: string } },
) => Promise<{ title: string; body: string; link: string } | undefined>;

/**
 * The `action.run` job. Returns how many seconds to look again in, when another isolate may still be at it.
 */
export async function settleAction(
  s: Services,
  userId: string,
  id: string,
  kinds: Record<ActionKind, { run: ActionRun; notice?: ActionNotice }>,
): Promise<number | undefined> {
  const db = s.db;
  const read = async () =>
    (
      await db.sql<{ response: Stored }>`
        select response from orbit.research_cache where user_id = ${userId}::uuid and key = ${keyOf(id)}`
    )[0]?.response;
  let a = await read();
  const kind = a && kinds[a.kind];
  if (!a || !kind) return undefined;
  if (a.status === 'running') {
    const left = new Date(a.startedAt ?? 0).getTime() + STALE_MS - s.now().getTime();
    if (left > 0) return Math.ceil(left / 1000) + 1;
  }
  if (a.status === 'pending' || a.status === 'running') {
    const { input } = a;
    const fresh = a.status === 'pending';
    await claimAndRun(s, userId, id, () => kind.run(s, userId, input, { id, fresh }));
    a = await read();
  }
  if (!a || a.seen || (a.status !== 'done' && a.status !== 'failed')) return undefined;
  const said = await kind.notice?.(db, userId, a.input, a);
  // the notice and "seen" together, so a second run of this job never says it twice
  if (said)
    await db.sql`
      with told as (
        update orbit.research_cache set response = response || '{"seen":true}'::jsonb
         where user_id = ${userId}::uuid and key = ${keyOf(id)} and coalesce(response->>'seen', '') <> 'true'
        returning user_id)
      insert into orbit.notifications (user_id, kind, title, body, link)
      select user_id, 'system', ${said.title}, ${said.body}, ${said.link} from told`;
  return undefined;
}
