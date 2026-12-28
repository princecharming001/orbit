/**
 * sync.linkedin.extension {runId, mode, at, self?, connections, done?}: up to 100 connections the Chrome extension read
 * in the student's own browser (orbit-api/routes/extension.ts), filed exactly as a connected LinkedIn's are
 * (ingestRelations). It calls nobody: no Unipile, no model, so it runs for a student without a membership too, with
 * the scoring that makes the import worth having.
 *
 * The people it made are written down (orbit.extension_people), so the import can be taken out again. An import removed
 * while its posts still waited, or while one was being filed, leaves nobody behind. The last post of a run ends it and
 * scores the whole network.
 */

import type { ExtensionConnection } from '@orbit/core/extension/api';
import type { Db } from '../../_shared/db.ts';
import { EXTENSION_JOB, EXTENSION_PROVIDER, type ExtensionState } from '../../_shared/extension.ts';
import { markColdPitches } from '../../_shared/ingest/coldPitch.ts';
import { ingestRelations } from '../../_shared/ingest/linkedin.ts';
import { loadAccount, loadSelf, patchSyncState } from '../../_shared/ingest/util.ts';
import { sqlQueue } from '../../_shared/queue.ts';
import type { JobHandler } from '../worker.ts';
import { JobSkipped, LONG_VT_SEC } from './deps.ts';

/** What one job carries. The route checked every value of it. */
export interface ExtensionJob {
  runId: string;
  mode: 'full' | 'update';
  /** the database's time when it was posted: a person made since is one this import made */
  at: string;
  self?: { memberId: string; slug?: string };
  connections: ExtensionConnection[];
  done?: boolean;
}

export function linkedinExtensionHandlers(): Record<string, JobHandler> {
  return {
    [EXTENSION_JOB]: async (job, ctx) => {
      const userId = job.userId!;
      const p = job.payload as unknown as ExtensionJob;
      const now = ctx.now();
      const account = await loadAccount(ctx.db, userId, EXTENSION_PROVIDER);
      if (account?.status !== 'active') throw new JobSkipped('removed');
      await ctx.queue.setVt(job.queue, job.msgId, LONG_VT_SEC);

      const connections = p.connections ?? [];
      // One transaction, holding the import's row: a remove waits for it and then sees everyone it made, and one that
      // came first leaves no row to hold. `key share` stops only the row's deletion, so the next post is not held up.
      const ids = await ctx.db.begin(async (tx) => {
        const [held] = await tx.sql`
          select 1 from orbit.integration_accounts
           where user_id = ${userId}::uuid and provider = ${EXTENSION_PROVIDER} and status = 'active' for key share`;
        if (!held) throw new JobSkipped('removed');
        if (p.self) await attachSelf(tx, userId, p.self);
        if (!connections.length) return [];
        const r = await ingestRelations(
          tx,
          userId,
          connections.map((c) => ({
            memberId: c.memberId,
            publicIdentifier: c.slug,
            profileUrl: c.slug ? `https://www.linkedin.com/in/${c.slug}` : undefined,
            firstName: c.firstName,
            lastName: c.lastName,
            headline: c.headline,
            photoUrl: c.photoUrl,
            connectedAt: c.connectedAt,
          })),
          now,
          { queue: sqlQueue(tx) },
        );
        const made = [...new Set(r.byMember.values())];
        await tx.sql`
          insert into orbit.extension_people (user_id, person_id)
          select p.user_id, p.id from orbit.people p
           where p.user_id = ${userId}::uuid and p.id = any(${made}::uuid[]) and p.created_at >= ${p.at}::timestamptz
          on conflict do nothing`;
        return made;
      });
      if (ids.length) {
        await ctx.queue.enqueue({
          kind: 'score.person',
          userId,
          payload: { personIds: ids },
          dedupeKey: `score.person:${userId}:linkedin:${job.msgId}`,
        });
        // people who just pitched the student are marked before anything suggests them (ingest/coldPitch.ts)
        await markColdPitches(ctx.db, userId, now, { personIds: ids }).catch((e) =>
          console.warn(`[orbit ${EXTENSION_JOB}] cold pitches`, e instanceof Error ? e.message : e),
        );
      }
      if (!p.done) return;
      const state = (account.syncState?.linkedin ?? {}) as ExtensionState;
      await patchSyncState(
        ctx.db,
        userId,
        EXTENSION_PROVIDER,
        'linkedin',
        // a newer run may be posting already: that one says when it is done
        { syncedAt: now.toISOString(), ...(state.runId === p.runId ? { stage: 'done' } : {}) },
        { lastSyncedAt: now },
      );
      await ctx.queue.enqueue({
        kind: 'score.user',
        userId,
        payload: { reason: 'linkedin' },
        dedupeKey: `score.user:${userId}:linkedin:extension:${p.runId}`,
      });
    },
  };
}

/** The student's own LinkedIn on their own row, so nobody takes them for a stranger. A source of its own. */
export const SELF_SOURCE = 'linkedin_extension_me';

async function attachSelf(db: Db, userId: string, self: { memberId: string; slug?: string }) {
  const { selfId } = await loadSelf(db, userId);
  for (const [kind, value] of [
    ['linkedin_member', self.memberId],
    ...(self.slug ? [['linkedin_slug', self.slug]] : []),
  ] as [string, string][])
    await db.sql`
      insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
      values (${userId}::uuid, ${selfId}::uuid, ${kind}, ${value}, ${value}, ${SELF_SOURCE})
      on conflict (user_id, kind, value_norm) do nothing`;
  await db.sql`
    update orbit.people set linkedin_member_id = coalesce(linkedin_member_id, ${self.memberId}),
           linkedin_slug = coalesce(linkedin_slug, ${self.slug ?? null})
     where id = ${selfId}::uuid`;
}
