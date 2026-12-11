/**
 * people.photo and people.photo_backfill (_shared/sourcing/photos.ts): the photo of someone the student saved from a
 * search or the chat, from one read of their plain LinkedIn profile through the student's own account.
 *
 * people.photo, for one person, in this order, stopping at the first that answers:
 *   1. nothing to do: the person is gone or merged, has a photo by now, or has no LinkedIn profile;
 *   2. no active LinkedIn link of the student's own: skipped, with no call (`not_connected`, or the link's status);
 *   3. a photo Orbit already kept for them (plan 41's shared store, orbit_private.linkedin_shared: any student's read,
 *      copied into storage), or the note that LinkedIn has no picture for them: used, with no read;
 *   4. every existing limit before a read: Unipile configured, the owner's `unipile_reads` switch, the swarm limit
 *      (linkedinTargets.ts, caller 'photo'), and the photo share of the account's daily profile ledger (30%, as the
 *      browser's /photo: orbit-connectors LEDGER_CEILINGS.profile.photo). A refusal, and LinkedIn's 429, is "later":
 *      the job queues its own retry (at most PHOTO_RETRIES, each under its own dedupe key) and ends skipped;
 *   5. one read, GET /api/v1/users/{member id or public name} with no sections and notify=false (as /photo), counted in
 *      orbit.linkedin_calls_daily (kind profile, caller photo). The picture is copied into storage and kept for
 *      everyone when storage is configured (keepReadPhoto, as the browser's path does), else LinkedIn's own link is
 *      written (the browser copies a link before it expires). photo_url is written only where there is none, and
 *      linkedin_member_id only where Orbit had none.
 */
import { isUuid } from '../../_shared/crypto.ts';
import type { Db } from '../../_shared/db.ts';
import { loadAccount } from '../../_shared/ingest/util.ts';
import { sqlTargetTake } from '../../_shared/linkedinTargets.ts';
import { isLinkedInImage } from '../../_shared/providers/linkedinCompanies.ts';
import { LINKEDIN_TIMEOUT_MS, timedOut } from '../../_shared/search/census.ts';
import { spendShare } from '../../_shared/search/reading.ts';
import {
  BACKFILL_PER_USER,
  PHOTO_BACKFILL_JOB,
  PHOTO_JOB,
  photoDedupeKey,
  queueBackfillForEveryone,
  queueSavedPhotoBackfill,
} from '../../_shared/sourcing/photos.ts';
import { switchGate } from '../../_shared/switches.ts';
import {
  aliases,
  getPhoto,
  keepReadPhoto,
  type PeopleStore,
  storagePhotoWriter,
} from '../../orbit-connectors/people.ts';
import type { Job, JobContext, JobHandler } from '../worker.ts';
import { type HandlerDeps, JobSkipped } from './deps.ts';

/** orbit-connectors LEDGER_CEILINGS.profile.photo: photos may use this share of an account's daily profile reads. */
export const PHOTO_SHARE = 0.3;
/** A refused read is tried again this many times at most, each later. */
export const PHOTO_RETRIES = 3;
/** After LinkedIn's 429, the next try waits this long. */
export const THROTTLED_RETRY_SEC = 6 * 3600;
/** The most a backfill run for one student may be asked to queue (payload.limit). */
export const BACKFILL_MAX = 50;

/** plan 41's shared store over the worker's own connection (the same two functions orbit-connectors calls). */
export function sqlPeopleStore(db: Db): PeopleStore {
  return {
    get: async (key) => {
      const [r] = await db.sql<{ v: Record<string, unknown> | null }>`
        select public.orbit_linkedin_shared_get(${key}) as v`;
      return r?.v ?? undefined;
    },
    put: async (key, value, days = 1) => {
      await db.sql`select public.orbit_linkedin_shared_put(${key}, ${value}::jsonb, ${days}::int)`;
    },
  };
}

type PersonRow = {
  id: string;
  photo_url: string | null;
  linkedin_slug: string | null;
  linkedin_member_id: string | null;
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const licdn = (v: unknown) => {
  const u = str(v);
  return u && u.length <= 1000 && isLinkedInImage(u) ? u : undefined;
};

/** The photo and the member id onto the person, each only where Orbit had none. */
async function writePhoto(
  db: Db,
  userId: string,
  personId: string,
  url: string | undefined,
  memberId: string | undefined,
): Promise<void> {
  await db.sql`
    update orbit.people
       set photo_url = case when photo_url is null or photo_url = '' then coalesce(${url ?? null}::text, photo_url)
                            else photo_url end,
           linkedin_member_id = coalesce(linkedin_member_id, ${memberId ?? null}::text),
           updated_at = now()
     where id = ${personId}::uuid and user_id = ${userId}::uuid`;
  if (memberId)
    await db.sql`
      insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
      values (${userId}::uuid, ${personId}::uuid, 'linkedin_member', ${memberId}, ${memberId}, 'linkedin')
      on conflict (user_id, kind, value_norm) do nothing`;
}

async function count(db: Db, accountId: string, made: number, saved: number) {
  await db.sql`select public.orbit_linkedin_calls_add(${accountId}, 'profile', 'photo', ${made}::int, ${saved}::int, 0)`.catch(
    () => undefined,
  );
}

export function photoHandlers(deps: HandlerDeps): Record<string, JobHandler> {
  const doFetch = deps.fetch ?? fetch;
  const random = deps.random ?? Math.random;

  /** Not now: the job's own retry, later, while tries are left. Ends the job as skipped. */
  async function later(
    job: Job,
    ctx: JobContext,
    personId: string,
    why: string,
    delaySec: number,
  ): Promise<never> {
    const attempt = Number(job.payload.attempt ?? 0) || 0;
    if (attempt < PHOTO_RETRIES)
      await ctx.queue.enqueue(
        {
          kind: PHOTO_JOB,
          userId: job.userId,
          payload: { personId, attempt: attempt + 1 },
          dedupeKey: `${photoDedupeKey(personId)}:retry${attempt + 1}`,
        },
        // a little spread, so several refused at once do not all come back in the same minute
        { delaySec: Math.max(60, Math.floor(delaySec)) + Math.floor(random() * 300) },
      );
    throw new JobSkipped(why);
  }

  return {
    [PHOTO_JOB]: async (job, ctx) => {
      const userId = job.userId;
      if (!userId) throw new JobSkipped('no_user');
      const personId = job.payload.personId;
      if (!isUuid(personId)) throw new JobSkipped('bad_payload');
      const db = ctx.db;
      const now = ctx.now();

      // 1. still wanted
      const [p] = await db.sql<PersonRow>`
        select id, photo_url, linkedin_slug, linkedin_member_id from orbit.people
         where id = ${personId}::uuid and user_id = ${userId}::uuid and deleted_at is null and merged_into is null
           and not is_self`;
      if (!p || p.photo_url) return;
      const ids = aliases([p.linkedin_member_id, p.linkedin_slug]);
      const identifier = ids[0];
      if (!identifier) return;

      // 2. the student's own LinkedIn, and only that
      const acct = await loadAccount(db, userId, 'linkedin');
      if (!acct?.externalAccountId) throw new JobSkipped('not_connected');
      if (acct.status !== 'active') throw new JobSkipped(acct.status);
      const accountId = acct.externalAccountId;

      // 3. what Orbit already kept of them: no read
      const store = sqlPeopleStore(db);
      let none = false;
      for (const id of ids) {
        const had = await getPhoto(store, accountId, id);
        if (had?.url) {
          await writePhoto(db, userId, p.id, had.url, p.linkedin_member_id ? undefined : had.providerId);
          await count(db, accountId, 0, 1);
          return;
        }
        if (had?.none) none = true;
      }
      // LinkedIn said lately that it has no picture for them (kept NO_PHOTO_DAYS)
      if (none) return;

      // 4. every limit before a read
      const { apiKey, baseUrl } = deps.unipile ?? {};
      if (!apiKey || !baseUrl) throw new JobSkipped('unconfigured');
      const on = switchGate(db, 'unipile_reads', deps.clock);
      if (on && !(await on())) throw new JobSkipped('unipile_reads_off');
      if (deps.linkedinTarget) {
        const v = await sqlTargetTake(db, deps.linkedinTarget, { now: ctx.now })(
          accountId,
          identifier,
          'photo',
        );
        if (!v.allowed) {
          const at = v.retryAt ? Date.parse(v.retryAt) : Number.NaN;
          await later(job, ctx, p.id, 'swarm', Number.isFinite(at) ? (at - now.getTime()) / 1000 : 1200);
        }
      }
      if (!(await spendShare(db, 'profile', accountId, now, PHOTO_SHARE))) {
        // today's share is spent: early tomorrow (UTC, when the ledger starts again)
        const tomorrow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 1);
        await later(job, ctx, p.id, 'ledger', (tomorrow - now.getTime()) / 1000);
      }

      // 5. one plain read
      const q = new URLSearchParams({ account_id: accountId, notify: 'false' });
      let res: Response;
      try {
        res = await doFetch(
          `${baseUrl.replace(/\/+$/, '')}/api/v1/users/${encodeURIComponent(identifier)}?${q}`,
          {
            headers: { 'X-API-KEY': apiKey, accept: 'application/json' },
            signal: AbortSignal.timeout(LINKEDIN_TIMEOUT_MS),
          },
        );
      } catch (e) {
        if (timedOut(e)) await later(job, ctx, p.id, 'timeout', 600);
        throw e;
      }
      await count(db, accountId, 1, 0);
      if (res.status === 429) await later(job, ctx, p.id, 'throttled', THROTTLED_RETRY_SEC);
      // not found, or refused for this profile: nothing to keep
      if (res.status >= 400 && res.status < 500) return;
      if (!res.ok) throw new Error(`unipile ${res.status}`);
      const raw = (await res.json()) as Record<string, unknown>;
      const providerId = str(raw.provider_id);
      const publicIdentifier = str(raw.public_identifier);
      const pictures = [licdn(raw.profile_picture_url_large), licdn(raw.profile_picture_url)];
      const { url, serviceKey } = deps.storage ?? {};
      // copied into storage and kept for everyone (or "no picture" kept), as the browser's /photo does
      const kept = await keepReadPhoto(
        store,
        url && serviceKey ? storagePhotoWriter(url, serviceKey, doFetch) : undefined,
        {
          ids: [...ids, providerId, publicIdentifier].filter((x): x is string => !!x),
          providerId,
          publicIdentifier,
        },
        pictures,
        doFetch,
        now,
      ).catch(() => undefined);
      const photo = kept ?? pictures.find((u): u is string => !!u);
      await writePhoto(db, userId, p.id, photo, p.linkedin_member_id ? undefined : providerId);
    },

    [PHOTO_BACKFILL_JOB]: async (job, ctx) => {
      const day = ctx.now().toISOString().slice(0, 10);
      if (!job.userId) {
        const users = await queueBackfillForEveryone(ctx.db, ctx.queue, day);
        console.log(JSON.stringify({ fn: 'orbit-worker', step: 'photo_backfill', users }));
        return;
      }
      const asked = Number(job.payload.limit);
      const cap =
        Number.isFinite(asked) && asked > 0 ? Math.min(BACKFILL_MAX, Math.floor(asked)) : BACKFILL_PER_USER;
      const queued = await queueSavedPhotoBackfill(ctx.db, ctx.queue, job.userId, cap);
      console.log(JSON.stringify({ fn: 'orbit-worker', step: 'photo_backfill', queued }));
    },
  };
}
