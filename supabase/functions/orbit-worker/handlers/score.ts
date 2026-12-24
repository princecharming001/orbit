/**
 * Tie scores (§2.3, §3):
 *   score.person {personIds | personId}   after new mail, meetings or LinkedIn activity: the interaction ties of
 *                                         those people are recounted, then they are re-scored
 *   score.user {full?}                    nightly and after a backfill: the user's calibration is refit when they
 *                                         have ≥ 8 labels, then the ties are inferred once for the whole network,
 *                                         one tie group a job (score.ties, plan 35 B1: the whole inference in one
 *                                         isolate does not fit its CPU allowance on a big network), and the last of
 *                                         those queues score.page jobs for the people whose score can have moved
 *                                         (delta scoring: never scored, or an input newer than their scored_at), or
 *                                         for everyone when `full` is asked, the calibration moved, or someone's
 *                                         score is a week old
 *   score.page {personIds}                scores one page from the stored ties, no inference; the last page of a
 *                                         user with a friend rebuilds their friend projection, so a fresh backfill
 *                                         reaches friends the same day
 *   orgs.settle {}                        one organization row per company (ingest/orgs.ts, which score.user also
 *                                         runs first), then the full pool build and score.user; for a change to the
 *                                         company identity, queued once per student
 *   connectors.build {personIds?, full?}  the warm-connector pool without a score (paths/connectorJob.ts): every
 *                                         score run above writes it too; score.user queues the full build when the
 *                                         pool was never built under the current rule or the student's jobs changed
 */

import { isUuid } from '../../_shared/crypto.ts';
import { hasActiveFriend, shareRefreshKey } from '../../_shared/friends/shares.ts';
import { markColdPitches } from '../../_shared/ingest/coldPitch.ts';
import { setAsideEmptyProfiles } from '../../_shared/ingest/emptyProfiles.ts';
import { setAsideMarketers } from '../../_shared/ingest/marketers.ts';
import { setAsideNonPeople } from '../../_shared/ingest/notPeople.ts';
import { settleSameCompanies } from '../../_shared/ingest/orgs.ts';
import { settleSamePeople } from '../../_shared/ingest/people.ts';
import { changedPeople, fullRescoreDue, readCalibration, scorePeople } from '../../_shared/ingest/score.ts';
import { refreshTies, TIE_GROUPS } from '../../_shared/ingest/ties.ts';
import { chunks } from '../../_shared/ingest/util.ts';
import {
  poolBuilt,
  queueFullBuild,
  runConnectorBuild,
  studentJobsChanged,
} from '../../_shared/paths/connectorJob.ts';
import { sourcesFor } from '../../_shared/sources/states.ts';
import type { JobHandler } from '../worker.ts';
import { type HandlerDeps, JobSkipped, LONG_VT_SEC } from './deps.ts';

/**
 * People scored per nightly page: a page's scores are one short job, under the isolate's CPU allowance. 300 a page
 * often did not finish inside 2 s of CPU while each page also inferred ties (plan 34 A7), so a page is 100.
 */
export const SCORE_PAGE = 100;

export function scoreHandlers(deps: HandlerDeps): Record<string, JobHandler> {
  // plan 43 §3.2: which optional sources count for the student, asked once a job
  const offered = deps.offered ?? [];
  return {
    'score.person': async (job, ctx) => {
      if (!job.userId) throw new JobSkipped('no_user');
      const raw = Array.isArray(job.payload.personIds) ? job.payload.personIds : [job.payload.personId];
      const ids = [...new Set(raw.filter(isUuid))];
      if (!ids.length) return;
      // a long list (a backfill's touched people) goes a page at a time, the rest as its own job
      const [now_, rest] = [ids.slice(0, SCORE_PAGE), ids.slice(SCORE_PAGE)];
      if (rest.length)
        await ctx.queue.enqueue({ kind: 'score.person', userId: job.userId, payload: { personIds: rest } });
      const now = ctx.now();
      await refreshTies(ctx.db, job.userId, now, { personIds: now_ });
      const sources = await sourcesFor(ctx.db, job.userId, offered);
      await scorePeople(ctx.db, job.userId, { now, personIds: now_, sources });
    },
    /**
     * The nightly rebuild: the calibration is refit first from the labelled people, then the tie inference starts
     * (score.ties, one group a job), whose last job queues the pages.
     */
    'score.user': async (job, ctx) => {
      if (!job.userId) throw new JobSkipped('no_user');
      await ctx.queue.setVt(job.queue, job.msgId, LONG_VT_SEC);
      const now = ctx.now();
      // before anyone is scored or matched: what is not a person at all. An organisation, an event or a system that
      // came in as mail is set aside, and any "same person?" question about it is closed (ingest/notPeople.ts)
      await setAsideNonPeople(ctx.db, job.userId, now).catch((e) =>
        console.warn('[orbit score.user] not people', e instanceof Error ? e.message : e),
      );
      // which company is which: one organization row per company (ingest/orgs.ts), before the ties are inferred
      const companies = await settleSameCompanies(ctx.db, job.userId).catch((e) => {
        console.warn('[orbit score.user] settle companies', e instanceof Error ? e.message : e);
        return undefined;
      });
      if (companies?.merged) await queueFullBuild(ctx.queue, job.userId, now, 'companies');
      // then: who is who. Two rows for one LinkedIn profile, and the "same person?" questions
      // Orbit can answer itself, are folded together, so the scores below are of people and not of halves of them.
      // A failure here is not a reason to skip the scores.
      await settleSamePeople(ctx.db, job.userId).catch((e) =>
        console.warn('[orbit score.user] settle people', e instanceof Error ? e.message : e),
      );
      // and who is not part of the network at all: people who only ever pitched the student are set aside
      await setAsideMarketers(ctx.db, job.userId, now).catch((e) =>
        console.warn('[orbit score.user] marketers', e instanceof Error ? e.message : e),
      );
      // and people with nothing on their LinkedIn profile, whom the student has had nothing to do with (plan 49)
      await setAsideEmptyProfiles(ctx.db, job.userId, now).catch((e) =>
        console.warn('[orbit score.user] empty profiles', e instanceof Error ? e.message : e),
      );
      // and people who cold-pitched (answered or not): kept out of every suggestion, their open cards put away
      await markColdPitches(ctx.db, job.userId, now).catch((e) =>
        console.warn('[orbit score.user] cold pitches', e instanceof Error ? e.message : e),
      );
      const labelled = (
        await ctx.db.sql<{ person_id: string }>`
          select person_id from orbit.tie_labels where user_id = ${job.userId}::uuid`
      ).map((r) => r.person_id);
      let refit = false;
      if (labelled.length) {
        const [u] = await ctx.db.sql<{ settings: Record<string, unknown> | null }>`
          select settings from orbit.users where id = ${job.userId}::uuid`;
        const before = readCalibration(u?.settings ?? {});
        const sources = await sourcesFor(ctx.db, job.userId, offered);
        const r = await scorePeople(ctx.db, job.userId, { now, personIds: labelled, fit: true, sources });
        refit = r.calibration?.a !== before?.a || r.calibration?.c !== before?.c;
      }
      const full =
        job.payload.full === true ||
        refit ||
        (await fullRescoreDue(ctx.db, job.userId, (await sourcesFor(ctx.db, job.userId, offered)).hidden));
      const runKey = job.dedupeKey ?? `score.user:${job.userId}:${now.toISOString()}`;
      // the warm-connector pool: built in full when the rule changed since (or it never was), or the student's own
      // jobs changed (every coworker test reads differently); a person's own changes reach it through their score
      if (!(await poolBuilt(ctx.db, job.userId)) || (await studentJobsChanged(ctx.db, job.userId)))
        await queueFullBuild(ctx.queue, job.userId, now, 'nightly');
      await ctx.queue.enqueue({
        kind: 'score.ties',
        userId: job.userId,
        payload: { step: 0, full, runKey },
        dedupeKey: `${runKey}:ties:0`,
      });
    },
    /** One TIE_GROUPS entry of the night's inference; the last one queues the pages. */
    'score.ties': async (job, ctx) => {
      if (!job.userId) throw new JobSkipped('no_user');
      const step = Number(job.payload.step ?? 0);
      if (!Number.isInteger(step) || step < 0) return;
      // a step past the groups (one queued before a group was dropped, such as same_city) goes on to the pages
      const group = TIE_GROUPS[step];
      const full = job.payload.full === true;
      const runKey = typeof job.payload.runKey === 'string' ? job.payload.runKey : `score.ties:${job.msgId}`;
      const now = ctx.now();
      if (group) await refreshTies(ctx.db, job.userId, now, { kinds: group.kinds });
      if (step + 1 < TIE_GROUPS.length) {
        await ctx.queue.enqueue({
          kind: 'score.ties',
          userId: job.userId,
          payload: { step: step + 1, full, runKey },
          dedupeKey: `${runKey}:ties:${step + 1}`,
        });
        return;
      }
      const ids = full
        ? (
            await ctx.db.sql<{ id: string }>`
              select id from orbit.people
               where user_id = ${job.userId}::uuid and deleted_at is null and merged_into is null and not is_self
               order by id`
          ).map((r) => r.id)
        : await changedPeople(ctx.db, job.userId);
      const pages = chunks(ids, SCORE_PAGE);
      for (const [i, personIds] of pages.entries())
        await ctx.queue.enqueue({
          kind: 'score.page',
          userId: job.userId,
          payload: { personIds, page: i, pages: pages.length },
          dedupeKey: `${runKey}:page:${i}`,
        });
    },
    /**
     * One company, one organization row, on demand (after the company identity changed): the student's rows are
     * folded (ingest/orgs.ts), then the warm-connector pool is built again and score.user infers the ties again, so
     * the people of one company meet under its one name. Safe to run twice: the second finds nothing to fold.
     */
    'orgs.settle': async (job, ctx) => {
      if (!job.userId) throw new JobSkipped('no_user');
      const now = ctx.now();
      const r = await settleSameCompanies(ctx.db, job.userId);
      console.info(
        `[orbit orgs.settle] groups=${r.groups} merged=${r.merged} rekeyed=${r.rekeyed} people=${r.people.length}`,
      );
      await queueFullBuild(ctx.queue, job.userId, now, 'companies');
      await ctx.queue.enqueue({
        kind: 'score.user',
        userId: job.userId,
        payload: {},
        dedupeKey: `orgs.settle:${job.userId}:${job.msgId}:score`,
      });
    },
    'connectors.build': async (job, ctx) => {
      if (!job.userId) throw new JobSkipped('no_user');
      const sources = await sourcesFor(ctx.db, job.userId, offered);
      await runConnectorBuild(ctx.db, ctx.queue, job.userId, job.payload, ctx.now(), sources);
    },
    'score.page': async (job, ctx) => {
      if (!job.userId) throw new JobSkipped('no_user');
      const raw = Array.isArray(job.payload.personIds) ? job.payload.personIds : [];
      const ids = [...new Set(raw.filter(isUuid))];
      const now = ctx.now();
      // the ties were inferred once for the night (score.ties): a page only scores
      if (ids.length)
        await scorePeople(ctx.db, job.userId, {
          now,
          personIds: ids,
          sources: await sourcesFor(ctx.db, job.userId, offered),
        });
      // the last page: a user with a friend has their friend projection rebuilt, so a fresh backfill reaches friends
      // the same day
      const page = Number(job.payload.page);
      const pages = Number(job.payload.pages);
      if (
        Number.isFinite(page) &&
        Number.isFinite(pages) &&
        page === pages - 1 &&
        (await hasActiveFriend(ctx.db, job.userId))
      )
        await ctx.queue.enqueue({
          kind: 'friend_shares_refresh',
          userId: job.userId,
          payload: {},
          dedupeKey: shareRefreshKey(job.userId, now, 'score'),
        });
    },
  };
}
