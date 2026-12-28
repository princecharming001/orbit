/**
 * sync.linkedin {mode: 'backfill' | 'sync' | 'relation', ...} through Unipile (§12.3).
 *
 * Without UNIPILE_API_KEY / UNIPILE_BASE_URL, or without a connected account, the job ends `skipped`.
 * `relation` (a new_relation the webhook could not store) adds that one person. Otherwise the job walks, resuming
 * from sync_state.linkedin:
 *   1. the account's own member id (users/me), attached to the self person so the user's own messages are known;
 *   2. relations, 200 a page until the cursor is null (people, identities, current employer);
 *   3. chats of the last 2 years, 250 a page; for chats with at most 3 attendees, the latest 100 messages, stored
 *      as a linkedin thread with the user's own messages outbound.
 * Paging stays at one request a second per account, and one job makes at most 60 requests, or works for a minute,
 * before it saves {stage, cursor, chatsCursor, chatIndex} and queues the next one 5 s later (the time budget matters
 * more than the count: filing a page of relations is a minute or more, and a worker run that overstays is killed
 * without a trace, so a job that only counted requests was killed on every attempt and dead-lettered). A full pass
 * that ended in the last 7 days is not walked again (plan 34 A7): a sync asked for then reads one page of the newest
 * relations and only the chats with activity since the last pass, full or short. "Since" is when that pass began
 * listing chats (`chatsSince`), less CHATS_OVERLAP_MS, not when it ended: a pass of several jobs lists the chats
 * again in each, newest first, so a chat that became active meanwhile sat above the place the job resumed at, and
 * ending the next window at the pass's end skipped it for good (and so did a message Unipile listed a few minutes
 * after its own timestamp). Reading the overlap again stores nothing twice. One chat LinkedIn will not show (a 4xx
 * other than 401, 403 or 429 on its attendees or messages) is passed over instead of failing every job at it.
 * New inbound messages of the last 180 days are classified (on the first pass as history: listed, never answered by a
 * draft); the people touched are re-scored, and score.user runs when a full pass ends.
 */

import { authorWrote } from '../../_shared/comments/dm.ts';
import { markColdPitches } from '../../_shared/ingest/coldPitch.ts';
import { CLASSIFY_WINDOW_DAYS } from '../../_shared/ingest/gmail.ts';
import {
  CHAT_MAX_ATTENDEES,
  type ChatAttendeeInput,
  fillRolesFromHeadlines,
  ingestRelations,
  relationFromUnipile,
  storeChat,
} from '../../_shared/ingest/linkedin.ts';
import { loadAccount, loadSelf, patchSyncState } from '../../_shared/ingest/util.ts';
import { deleteUnipileAccount } from '../../_shared/providers/unipileAccounts.ts';
import { createUnipileSync, type UnipileSync, unipileTime } from '../../_shared/providers/unipileSync.ts';
import type { JobContext, JobHandler } from '../worker.ts';
import { type HandlerDeps, JobSkipped, LONG_VT_SEC } from './deps.ts';

export const REQUESTS_PER_JOB = 60;
/** a job saves its place and queues the next one after this long */
export const JOB_BUDGET_MS = 60_000;
/**
 * Pages of relations (50 each) one job files before it hands on. Filing is CPU, not waiting: about ten pages used up
 * an isolate's CPU and it was killed mid-job on every attempt, so a 7,500-person network stalled near 5,300 and the
 * job was dead-lettered. Two pages a job, one job a worker run, stays well inside it (four still died at times).
 */
export const RELATION_PAGES_PER_JOB = 2;
/** Chats filed by one job, for the same reason (each is a page of messages to store). */
export const CHATS_PER_JOB = 4;
/**
 * A full pass that ended this recently is not walked again. It was 20 hours, so any sync asked for the next day
 * re-walked 7,500 relations and two years of chats: 192 jobs and 3 hours of worker time on 2026-11-08.
 */
export const FRESH_FOR_MS = 7 * 86_400_000;
/** A short pass lists chats back this far before the last pass began listing them (see the file comment). */
export const CHATS_OVERLAP_MS = 30 * 60_000;
const DAY = 86_400_000;

interface LinkedinState {
  stage?: 'relations' | 'chats' | 'done';
  cursor?: string | null;
  chatsCursor?: string | null;
  chatIndex?: number;
  selfMemberId?: string;
  /** when the last full pass ended */
  syncedAt?: string;
  /** when the last short pass (newest relations, recent chats) ended */
  recentAt?: string;
  /** this pass is a short one: chats with activity after `chatsAfter` only, and syncedAt is left as it is */
  short?: boolean;
  chatsAfter?: string;
  /**
   * plan 35 E5, a parked link reconnected (orbit-webhooks unparkState): this short pass reads relations only back to
   * `chatsAfter` (newest first), and ends as a full pass would
   */
  resume?: boolean;
  /** messages at or before this were stored under an earlier Unipile account's ids and are never stored again */
  floor?: string;
  /** when this pass began listing chats */
  chatsFrom?: string | null;
  /** when the last finished pass began listing chats: the next short pass lists back to here (less the overlap) */
  chatsSince?: string;
}

/** How far back a short pass lists chats: to when the last pass began listing them, less CHATS_OVERLAP_MS. */
export function chatsWatermark(state: Pick<LinkedinState, 'chatsSince' | 'syncedAt' | 'recentAt'>): string {
  // a pass that ended before passes kept chatsSince: its end, as before
  const since =
    state.chatsSince ??
    [state.syncedAt, state.recentAt]
      .filter((d): d is string => !!d)
      .sort()
      .at(-1)!;
  return new Date(Date.parse(since) - CHATS_OVERLAP_MS).toISOString();
}

/** A chat LinkedIn will not show (gone, or not this account's to read): passed over, not a reason to stop the pass. */
const chatUnreadable = (e: { kind: string; status?: number }) =>
  e.kind === 'invalid' ||
  (e.kind === 'http' &&
    !!e.status &&
    e.status >= 400 &&
    e.status < 500 &&
    ![401, 403, 429].includes(e.status));

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

export function linkedinHandlers(deps: HandlerDeps): Record<string, JobHandler> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const unipile: UnipileSync = createUnipileSync({
    fetch: deps.fetch ?? fetch,
    apiKey: deps.unipile?.apiKey,
    baseUrl: deps.unipile?.baseUrl,
    clock: deps.clock,
    sleep: deps.sleep,
    random: deps.random,
  });

  return {
    'sync.linkedin': async (job, ctx) => {
      if (!unipile.configured) throw new JobSkipped('unconfigured');
      const userId = job.userId;
      if (!userId) throw new JobSkipped('no_user');
      const acct = await loadAccount(ctx.db, userId, 'linkedin');
      if (!acct?.externalAccountId) throw new JobSkipped('not_connected');
      if (acct.status !== 'active') throw new JobSkipped(acct.status);
      let accountId = acct.externalAccountId;
      // the first pass after a connect: the same LinkedIn already linked at Unipile for another Orbit account shares that
      // account, and the new one is unlinked, so one LinkedIn never takes two Unipile slots (Unipile bills per account)
      if (job.payload.mode === 'backfill') {
        const shared = await shareSameLinkedin(ctx, unipile, deps, userId, accountId, acct).catch((e) => {
          console.error('[linkedin] share check', e instanceof Error ? e.message : 'failed');
          return undefined;
        });
        if (shared) accountId = shared;
      }
      const now = ctx.now();
      const touched = new Set<string>();

      if (job.payload.mode === 'relation') {
        const memberId = str(job.payload.providerId);
        if (!memberId) return;
        const r = await ingestRelations(
          ctx.db,
          userId,
          [
            {
              memberId,
              publicIdentifier: str(job.payload.publicIdentifier),
              profileUrl: str(job.payload.profileUrl),
              fullName: str(job.payload.name),
              headline: str(job.payload.headline),
              connectedAt: now.toISOString(),
            },
          ],
          now,
          { queue: ctx.queue },
        );
        await scorePeople(ctx, userId, [...r.byMember.values()], `${job.msgId}`);
        return;
      }

      await ctx.queue.setVt(job.queue, job.msgId, LONG_VT_SEC);
      const clock = deps.clock ?? Date.now;
      const started = clock();
      const budgetMs = deps.jobBudgetMs ?? JOB_BUDGET_MS;
      const overBudget = () => clock() - started >= budgetMs;
      let state = (acct.syncState.linkedin ?? {}) as LinkedinState;
      // a pass that ended recently: the newest relations only (a new connection since), nothing walked again
      const fresh =
        state.stage === 'done' &&
        !!state.syncedAt &&
        now.getTime() - Date.parse(state.syncedAt) < FRESH_FOR_MS;
      // no full pass has ended yet: what this one reads is the user's history, from before Orbit
      const firstPass = !state.syncedAt;
      if (state.stage === 'done' || !state.stage)
        state = {
          ...state,
          stage: 'relations',
          cursor: null,
          short: false,
          chatsAfter: undefined,
          chatsFrom: null,
        };
      let requests = 0;
      let pages = 0;
      let chatsDone = 0;
      const call = async <T>(fn: () => Promise<T>): Promise<T> => {
        // at most one request a second per account (§12.3 rate limits)
        if (requests > 0) await sleep(1000);
        requests++;
        return fn();
      };
      const save = (patch: LinkedinState & Record<string, unknown>) =>
        patchSyncState(ctx.db, userId, 'linkedin', 'linkedin', patch, { lastSyncedAt: now, lastError: null });

      // people synced before the headline reader matched the app's get their title and company from it: no LinkedIn
      // read, and never a reason for the sync itself to fail
      // (their scores read the title: they are scored again)
      const filled = await fillRolesFromHeadlines(ctx.db, userId, now).catch(() => [] as string[]);
      await scorePeople(ctx, userId, filled, `${job.msgId}:roles`).catch(() => undefined);
      const self = await loadSelf(ctx.db, userId);
      if (!state.selfMemberId) {
        const me = await call(() => unipile.me(accountId));
        if (me.ok && me.value.provider_id) {
          state.selfMemberId = me.value.provider_id;
          const slug = me.value.public_identifier?.toLowerCase();
          for (const [kind, value] of [
            ['linkedin_member', me.value.provider_id],
            ...(slug ? [['linkedin_slug', slug]] : []),
          ] as [string, string][])
            await ctx.db.sql`
              insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
              values (${userId}::uuid, ${self.selfId}::uuid, ${kind}, ${value}, ${value}, 'linkedin_me')
              on conflict (user_id, kind, value_norm) do nothing`;
          await ctx.db.sql`
            update orbit.people set linkedin_member_id = coalesce(linkedin_member_id, ${me.value.provider_id}),
                   linkedin_slug = coalesce(linkedin_slug, ${slug ?? null})
             where id = ${self.selfId}::uuid`;
          await save({ selfMemberId: state.selfMemberId });
        } else if (!me.ok && me.kind !== 'http') throw new Error(`unipile ${me.kind}`);
      }
      const ownIds = new Set([...self.memberIds, ...(state.selfMemberId ? [state.selfMemberId] : [])]);

      let finished = false;
      let shortPass = false;
      let outOfBudget = false;
      while (!outOfBudget && !finished) {
        if (requests >= REQUESTS_PER_JOB || overBudget()) {
          outOfBudget = true;
          break;
        }
        if (state.stage === 'relations') {
          if (pages >= RELATION_PAGES_PER_JOB) {
            outOfBudget = true;
            break;
          }
          pages++;
          const page = await call(() => unipile.relations(accountId, state.cursor));
          if (!page.ok) throw new Error(`unipile relations ${page.status ?? page.kind}`);
          const rels = page.value.items.map(relationFromUnipile).filter((r) => !!r);
          const r = await ingestRelations(ctx.db, userId, rels, now, { queue: ctx.queue });
          for (const pid of r.byMember.values()) touched.add(pid);
          // a resumed link: the walk stops at the first page that reaches back to the last finished pass
          const resumeAt = state.resume ? state.chatsAfter : undefined;
          if (
            resumeAt &&
            page.value.cursor &&
            rels.some((x) => !!x.connectedAt && x.connectedAt <= resumeAt)
          ) {
            state = { ...state, stage: 'chats', cursor: null, chatsCursor: null, chatIndex: 0 };
            await save({ stage: 'chats', cursor: null, chatsCursor: null, chatIndex: 0 });
            continue;
          }
          if (fresh) {
            // the last full pass stands (its end time keeps the next sync short too); chats are read only back to
            // when the last pass of either kind began listing them
            const since = chatsWatermark(state);
            state = {
              ...state,
              stage: 'chats',
              cursor: null,
              chatsCursor: null,
              chatIndex: 0,
              short: true,
              chatsAfter: since,
            };
            await save({
              stage: 'chats',
              cursor: null,
              chatsCursor: null,
              chatIndex: 0,
              short: true,
              chatsAfter: since,
            });
            continue;
          }
          state = page.value.cursor
            ? { ...state, cursor: page.value.cursor }
            : { ...state, stage: 'chats', cursor: null, chatsCursor: null, chatIndex: 0 };
          await save({
            stage: state.stage,
            cursor: state.cursor ?? null,
            chatsCursor: state.chatsCursor ?? null,
            chatIndex: state.chatIndex ?? 0,
          });
          continue;
        }
        // chats
        const after =
          state.short && state.chatsAfter
            ? state.chatsAfter
            : new Date(now.getTime() - 730 * DAY).toISOString();
        // the next pass lists chats back to here: anything newer than this job may sit above where a later job of
        // this pass resumes
        if (!state.chatsFrom) {
          state = { ...state, chatsFrom: now.toISOString() };
          await save({ chatsFrom: state.chatsFrom });
        }
        const page = await call(() => unipile.chats(accountId, { after, cursor: state.chatsCursor }));
        if (!page.ok) throw new Error(`unipile chats ${page.status ?? page.kind}`);
        const chats = page.value.items;
        let i = state.chatIndex ?? 0;
        for (; i < chats.length; i++) {
          if (requests + 2 > REQUESTS_PER_JOB || overBudget() || chatsDone >= CHATS_PER_JOB) {
            outOfBudget = true;
            break;
          }
          const chat = chats[i]!;
          // nothing new since the floor: every message in it is stored already, under the earlier account's ids
          const chatAt = unipileTime(chat.timestamp);
          if (state.floor && chatAt && chatAt <= state.floor) continue;
          chatsDone++;
          const att = await call(() => unipile.attendees(chat.id));
          if (!att.ok) {
            if (chatUnreadable(att)) {
              console.warn('[orbit sync.linkedin] a chat passed over', `attendees ${att.status ?? att.kind}`);
              continue;
            }
            throw new Error(`unipile attendees ${att.status ?? att.kind}`);
          }
          const attendees: ChatAttendeeInput[] = att.value.map((a) => ({
            providerId: a.provider_id,
            attendeeId: a.id,
            name: a.name,
            profileUrl: a.profile_url,
            headline: a.specifics?.occupation,
            isSelf: a.is_self === 1 || a.is_self === true || (!!a.provider_id && ownIds.has(a.provider_id)),
          }));
          // group conversations are not relationships; 1:1 and three-way chats are (§12.3)
          const count = Math.max(
            attendees.length,
            attendees.some((a) => a.isSelf) ? 0 : attendees.length + 1,
          );
          if (count > CHAT_MAX_ATTENDEES) continue;
          const msgs = await call(() => unipile.messages(chat.id));
          if (!msgs.ok) {
            if (chatUnreadable(msgs)) {
              console.warn(
                '[orbit sync.linkedin] a chat passed over',
                `messages ${msgs.status ?? msgs.kind}`,
              );
              continue;
            }
            throw new Error(`unipile messages ${msgs.status ?? msgs.kind}`);
          }
          const floor = state.floor;
          const kept = floor
            ? msgs.value.filter((m) => {
                const at = unipileTime(m.timestamp);
                return !at || at > floor;
              })
            : msgs.value;
          if (!kept.length) continue;
          const stored = await storeChat(
            ctx.db,
            userId,
            self,
            { id: chat.id, attendees, contentType: chat.content_type },
            kept.map((m) => ({
              id: m.id,
              text: m.text,
              senderId: m.sender_id,
              timestamp: m.timestamp,
              isSender: m.is_sender,
              skip: !!m.is_event || !!m.hidden || !!m.deleted,
            })),
            now,
            ownIds,
          );
          if (stored.inserted) for (const p of stored.personIds) touched.add(p);
          // a reply from the author of a post the student commented on lately: they join the pipeline (comments/dm.ts)
          if (stored.inbound.length)
            await authorWrote(ctx.db, userId, {
              providerIds: attendees.filter((a) => !a.isSelf).map((a) => a.providerId ?? ''),
              profileUrls: attendees.filter((a) => !a.isSelf).map((a) => a.profileUrl),
              at: new Date(Math.max(...stored.inbound.map((m) => Date.parse(m.sentAt) || 0))),
              now,
            }).catch((e) =>
              console.warn('[orbit sync.linkedin] comments author', e instanceof Error ? e.message : e),
            );
          for (const m of stored.inbound)
            if (now.getTime() - new Date(m.sentAt).getTime() < CLASSIFY_WINDOW_DAYS * DAY)
              await ctx.queue.enqueue({
                kind: 'classify.message',
                userId,
                // the first pass reads the user's history: its replies are listed, none answered by a draft
                payload: { messageId: m.id, ...(firstPass ? { history: true } : {}) },
                dedupeKey: `classify:linkedin:${userId}:${m.externalId}`,
              });
        }
        if (outOfBudget) {
          state = { ...state, chatIndex: i };
          await save({ chatIndex: i, chatsCursor: state.chatsCursor ?? null });
          break;
        }
        if (page.value.cursor) {
          state = { ...state, chatsCursor: page.value.cursor, chatIndex: 0 };
          await save({ chatsCursor: page.value.cursor, chatIndex: 0 });
        } else if (state.short) {
          // a short pass ends without a full rebuild: syncedAt stays, so a full walk still comes once a week. A resumed
          // link's pass brought everything since the last finished one, so it counts as that full pass.
          const resumed = !!state.resume;
          const chatsSince = state.chatsFrom ?? now.toISOString();
          state = { ...state, stage: 'done', chatsCursor: null, chatIndex: 0, short: false, resume: false };
          await save({
            stage: 'done',
            chatsCursor: null,
            chatIndex: 0,
            short: false,
            recentAt: now.toISOString(),
            chatsSince,
            chatsFrom: null,
            ...(resumed ? { resume: false, syncedAt: now.toISOString() } : {}),
          });
          finished = true;
          shortPass = true;
        } else {
          const chatsSince = state.chatsFrom ?? now.toISOString();
          state = { ...state, stage: 'done', chatsCursor: null, chatIndex: 0 };
          await save({
            stage: 'done',
            chatsCursor: null,
            chatIndex: 0,
            syncedAt: now.toISOString(),
            chatsSince,
            chatsFrom: null,
          });
          finished = true;
        }
      }

      await scorePeople(ctx, userId, [...touched], `${job.msgId}`);
      // people who just pitched the student are marked before anything suggests them (ingest/coldPitch.ts)
      await markColdPitches(ctx.db, userId, now, { personIds: [...touched] }).catch((e) =>
        console.warn('[orbit sync.linkedin] cold pitches', e instanceof Error ? e.message : e),
      );
      if (finished) {
        // a short pass's people were re-scored above; only a full pass rebuilds everyone
        if (!shortPass)
          await ctx.queue.enqueue({
            kind: 'score.user',
            userId,
            payload: { reason: 'linkedin' },
            dedupeKey: `score.user:${userId}:linkedin:${now.toISOString().slice(0, 13)}`,
          });
      } else
        await ctx.queue.enqueue(
          {
            kind: 'sync.linkedin',
            userId,
            payload: { mode: 'sync' },
            dedupeKey: `linkedin-more:${userId}:${job.msgId}`,
          },
          { delaySec: 5 },
        );
    },
  };
}

async function scorePeople(ctx: JobContext, userId: string, personIds: string[], key: string) {
  if (!personIds.length) return;
  await ctx.queue.enqueue({
    kind: 'score.person',
    userId,
    payload: { personIds },
    dedupeKey: `score.person:${userId}:linkedin:${key}`,
  });
}

/**
 * When the LinkedIn behind a newly connected Unipile account is already linked for another Orbit account (the same
 * person with two Orbit sign-ins), this student's row moves to that account and the new one is unlinked at Unipile.
 * Returns the account id now used, or undefined when nothing changed.
 */
export async function shareSameLinkedin(
  ctx: JobContext,
  unipile: UnipileSync,
  deps: HandlerDeps,
  userId: string,
  accountId: string,
  acct: { syncState: Record<string, Record<string, unknown>> },
): Promise<string | undefined> {
  // only a first link: a row that already read its LinkedIn may have been reconnected as someone else, and an old id
  // must never move it onto another student's account
  if (acct.syncState.linkedin?.selfMemberId) return undefined;
  const me = await unipile.me(accountId);
  const memberId = me.ok ? me.value.provider_id : undefined;
  if (!memberId) return undefined;
  const [other] = await ctx.db.sql<{ external_account_id: string }>`
    select a.external_account_id from orbit.integration_accounts a join orbit.users u on u.id = a.user_id
     where a.provider = 'linkedin' and a.status = 'active' and a.user_id <> ${userId}::uuid
       and a.external_account_id is not null and a.external_account_id <> ${accountId}
       and a.sync_state -> 'linkedin' ->> 'selfMemberId' = ${memberId} and u.deleted_at is null
     order by a.created_at limit 1`;
  if (!other) return undefined;
  const target = other.external_account_id;
  const moved = await ctx.db.sql`
    update orbit.integration_accounts set external_account_id = ${target}, last_error = null
     where user_id = ${userId}::uuid and provider = 'linkedin' and external_account_id = ${accountId}
     returning id`;
  if (!moved.length) return undefined;
  const [still] = await ctx.db.sql`
    select 1 from orbit.integration_accounts where provider = 'linkedin' and external_account_id = ${accountId}`;
  if (!still) {
    const del = await deleteUnipileAccount(
      { fetch: deps.fetch ?? fetch, apiKey: deps.unipile?.apiKey, baseUrl: deps.unipile?.baseUrl },
      accountId,
    );
    if (!del.ok) console.error('[linkedin] unlink duplicate', del.status ?? del.kind);
  }
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, details)
    values (${userId}::uuid, 'system', 'linkedin.shared', 'integration_accounts',
            ${{ from: accountId, to: target }}::jsonb)`;
  return target;
}
