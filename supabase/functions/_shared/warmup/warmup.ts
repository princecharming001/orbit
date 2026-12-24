/**
 * The warm-up Orbit runs, on the server (docs/plan/13-linkedin-warm-up.md §8, docs/pacing.md).
 *
 *   goWarmup       the one press of Warm up: the plan is made (the person's recent posts are read once, one is picked)
 *                  and started at once. Day 1: the visible profile view, then a like on that post. Day 2: the
 *                  connection request, sent from the student's own LinkedIn with the note they see on the plan; the
 *                  follow-up is kept for after the person accepts. Someone they can already message gets no request:
 *                  the run ends with a `message` step that sends nothing, and their message waits in Drafts.
 *                  Only someone active on LinkedIn gets those two days (core warmup/activity.ts, decided from that
 *                  same read of their posts): anyone else gets one profile view and the request the same day.
 *   setWarmupWords the student's change to the note or the follow-up, any time before the request goes.
 *   sendWarmupNow  "Send request now": the steps before the request are left out and the request is due at once.
 *   previewWarmup, startWarmup   the two halves of goWarmup (the plan with nothing scheduled, and its start).
 *   approveWarmupComment  a run from before this posted a comment the student approved: its OK still works. New
 *                  runs have no comment step; Orbit posts no comment.
 *   runWarmupStep  one step whose time has come. Before it acts it checks that the run should still go on, that it is
 *                  daytime for the student, and that the daily caps and the spacing allow it (orbit.warmup_take,
 *                  under a lock). A step that fails is tried once more later that day, then skipped with a note; the
 *                  run still finishes. A cap that is full moves the step to the next day.
 *   stopWarmup     the student's Stop, at any time.
 *
 * Safety: the only LinkedIn account ever used is the student's own row in orbit.integration_accounts (provider
 * linkedin, status active), and only while its Unipile id is the one the run was started with. No other Unipile
 * account or webhook is listed, read or changed. The one thing a run sends is its connection request (request.ts),
 * which the student's press of Warm up approved; it never sends a message. Every limit is WARMUP_AUTO_CAPS in core.
 */

import { AUTO_WARMUP_ENABLED } from '@orbit/core/safety/pacing';
import type { LinkedinActivityMark } from '@orbit/core/types';
import { activityMarkFresh, linkedinActivityMark } from '@orbit/core/warmup/activity';
import {
  afterGap,
  approvedCommentError,
  autoWarmUpSchedule,
  inWorkingHours,
  nextWorkingDaySlot,
  retrySlot,
  WARMUP_AUTO_CAPS,
  type WarmUpAutoKind,
  type WarmUpCommentResult,
  type WarmUpPreview,
  type WarmUpPreviewResult,
  type WarmUpRefusal,
  type WarmUpStartResult,
  type WarmUpStepNote,
  type WarmUpStopReason,
  type WarmUpWordsResult,
  warmUpPostCandidates,
  whenWorking,
} from '@orbit/core/warmup/auto';
import { checkBudget, recordUsage } from '../budget.ts';
import {
  buildUserContext,
  loadPerson,
  loadUserRow,
  styleCardOf,
  userFirstName,
  voiceText,
} from '../compose/context.ts';
import type { Db } from '../db.ts';
import { badRequest, HttpError } from '../http.ts';
import {
  createUnipileWarmup,
  type UnipileWarmup,
  type WarmupFailure,
  type WarmupResult,
} from '../providers/unipileWarmup';
import { firstNameOf } from '../rows.ts';
import type { Services } from '../services.ts';
import { actionOn, SWITCH_RECHECK_SEC, switchGate } from '../switches.ts';
import { localParts, validZone, zonedTime } from '../zones.ts';
import { writeWarmupWords } from './comment.ts';
import { type RequestOutcome, sendWarmupRequest } from './request.ts';
import { loadWarmupRun } from './shape.ts';

/** A preview is shown again, without reading LinkedIn again, for this long. */
export const PREVIEW_REUSE_MS = 6 * 3_600_000;
/** How many of the person's latest posts are read to choose from. */
export const POSTS_READ = 10;
const DEFAULT_ZONE = 'America/New_York';
/** The longest note a run's request carries (core's LINKEDIN_NOTE_TARGET: LinkedIn's free accounts take 200). */
export const WARMUP_NOTE_MAX = 200;
/** The longest follow-up kept for after the accept. */
export const WARMUP_FOLLOW_UP_MAX = 2000;
/** budget.ts: the day's profile views for one student across all of Orbit; a warm-up view counts toward it */
const PROFILE_VIEWS_CAP = 'unipile_profile_views_daily';

/** The Unipile client for warm-up calls, bound to this request's fetch, the owner's switch and the swarm limit. */
export function warmupClient(s: Pick<Services, 'db' | 'fetch' | 'env' | 'targetTake'>): UnipileWarmup {
  return createUnipileWarmup({
    fetch: s.fetch,
    apiKey: s.env.unipileKey,
    baseUrl: s.env.unipileBase,
    gate: switchGate(s.db, 'unipile_reads'),
    targetTake: s.targetTake,
  });
}

interface OwnAccount {
  accountId: string | null;
  status: string;
}

/** The student's own LinkedIn row: the one place an account id is ever taken from. */
async function ownLinkedin(db: Db, userId: string): Promise<OwnAccount | undefined> {
  const [a] = await db.sql<{ external_account_id: string | null; status: string }>`
    select external_account_id, status from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'linkedin'`;
  return a ? { accountId: a.external_account_id, status: a.status } : undefined;
}

/** Why this account cannot be acted through, or undefined when it is active with an id. */
function accountRefusal(a: OwnAccount | undefined): WarmUpRefusal | undefined {
  if (!a) return 'not_connected';
  if (a.status === 'needs_reauth') return 'sign_in';
  if (a.status !== 'active' || !a.accountId) return 'not_connected';
  return undefined;
}

/** One LinkedIn call made for a warm-up, in the honest daily count (plan 41 F). Never fails the caller. */
export async function countCall(db: Db, accountId: string, kind: string): Promise<void> {
  await db.sql`select public.orbit_linkedin_calls_add(${accountId}, ${kind}, 'warmup', 1, 0, 0)`.catch(
    () => undefined,
  );
}

/** What a failed read means for the sheet. */
function refusalOf(f: WarmupFailure): WarmUpRefusal {
  if (f.kind === 'unconfigured') return 'unconfigured';
  if (f.kind === 'account') return 'sign_in';
  if (f.kind === 'not_found') return 'no_profile';
  return 'busy';
}

type WarmupRow = {
  id: string;
  user_id: string;
  person_id: string;
  status: string;
  linkedin_account: string | null;
  target_member_id: string | null;
  target_slug: string | null;
  post_id: string | null;
  post_url: string | null;
  post_excerpt: string | null;
  post_at: Date | string | null;
  comment_draft: string | null;
  comment: string | null;
  timezone: string | null;
  warm_up_days: number | null;
  started_at: Date | string | null;
  note?: string | null;
  follow_up?: string | null;
  needs_request?: boolean | null;
  activity?: string | null;
};

/** Whether a run takes the two-day warm-up: yes unless their posts said they are not active (or could not be read). */
const activeRun = (row: Pick<WarmupRow, 'activity'>) => !row.activity || row.activity === 'active';

const isoOf = (v: Date | string | null | undefined): string | undefined =>
  v == null ? undefined : (v instanceof Date ? v : new Date(v)).toISOString();

function previewOf(row: WarmupRow, now: Date, tz: string, random: () => number): WarmUpPreview {
  const hasPost = !!row.post_id;
  const sched = autoWarmUpSchedule({
    now,
    tz,
    hasPost,
    needsRequest: row.needs_request !== false,
    active: activeRun(row),
    random,
  });
  return {
    id: row.id,
    personId: row.person_id,
    post: hasPost
      ? {
          ...(row.post_url ? { url: row.post_url } : {}),
          excerpt: row.post_excerpt ?? '',
          ...(isoOf(row.post_at) ? { postedAt: isoOf(row.post_at) } : {}),
        }
      : null,
    comment: hasPost ? (row.comment_draft ?? null) : null,
    steps: sched.steps,
    timezone: tz,
  };
}

async function runningFor(db: Db, userId: string, personId: string): Promise<string | undefined> {
  const [r] = await db.sql<{ id: string }>`
    select id from orbit.warmups
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and status = 'running'`;
  return r?.id;
}

/**
 * Everything Orbit can refuse a warm-up for by itself, before LinkedIn is asked anything. The reads are made at once;
 * the refusals keep their order.
 */
async function checkWarmup(
  db: Db,
  userId: string,
  personId: string,
  opts: { needsRequest?: boolean },
): Promise<
  | {
      ok: true;
      u: Awaited<ReturnType<typeof loadUserRow>>;
      person: Awaited<ReturnType<typeof loadPerson>>;
      accountId: string;
      activityMark: LinkedinActivityMark | null;
      needsRequest: boolean;
      identifier: string;
    }
  | { ok: false; reason: WarmUpRefusal; run?: Awaited<ReturnType<typeof loadWarmupRun>> }
> {
  const [u, acct, person, [state], running] = await Promise.all([
    loadUserRow(db, userId),
    ownLinkedin(db, userId),
    // someone the browser added a moment ago may not have reached the server yet (and someone else's person is
    // simply not there): the sheet says to try again, and nothing is read
    loadPerson(db, userId, personId).catch((e) => {
      if (e instanceof HttpError && e.status === 404) return undefined;
      throw e;
    }),
    db.sql<{ pitch: boolean; connected: boolean; activity: LinkedinActivityMark | null }>`
      select coalesce(cold_pitch ->> 'verdict' = 'pitch', false) as pitch,
             (linkedin_connected_on is not null) as connected, linkedin_activity as activity
        from orbit.people where id = ${personId}::uuid and user_id = ${userId}::uuid`,
    runningFor(db, userId, personId),
  ]);
  if (!AUTO_WARMUP_ENABLED || u.settings.warmup_auto === false) return { ok: false, reason: 'off' };
  const noAccount = accountRefusal(acct);
  if (noAccount) return { ok: false, reason: noAccount };
  if (!person) return { ok: false, reason: 'unknown_person' };
  if (person.is_self || person.do_not_contact || person.hidden_at) return { ok: false, reason: 'blocked' };
  // someone who reads as pitching the student gets no request from Orbit, so no warm-up either
  if (state?.pitch) return { ok: false, reason: 'blocked' };
  const identifier = person.linkedin_member_id ?? person.linkedin_slug ?? undefined;
  if (!identifier) return { ok: false, reason: 'no_profile' };
  if (running) return { ok: false, reason: 'running', run: await loadWarmupRun(db, userId, running) };
  return {
    ok: true,
    u,
    person,
    accountId: acct!.accountId!,
    activityMark: state?.activity ?? null,
    // a connection needs no request, whatever the browser thought
    needsRequest: state?.connected ? false : opts.needsRequest !== false,
    identifier,
  };
}

/**
 * The answer to a press of Warm up when Orbit can give it without LinkedIn: the run already under way, or why there is
 * none. Undefined when the plan has to be made (goWarmup), which reads LinkedIn.
 */
export async function warmupAtOnce(
  s: Services,
  userId: string,
  personId: string,
  opts: { note?: string | null; followUp?: string | null; needsRequest?: boolean },
): Promise<WarmUpStartResult | undefined> {
  // words that are too long are refused before anything is read or started
  wordsOf(opts);
  const c = await checkWarmup(s.db, userId, personId, opts);
  if (c.ok) return warmupClient(s).configured ? undefined : { ok: false, reason: 'unconfigured' };
  if (c.reason === 'running') return c.run ? { ok: true, run: c.run, already: true } : undefined;
  return c;
}

/**
 * The plan for one person, before anything runs: their recent posts are read once, one is picked, the comment is
 * drafted. A preview made in the last six hours is shown again as it was, so opening the sheet twice costs LinkedIn
 * one read, not two.
 */
export async function previewWarmup(
  s: Services,
  userId: string,
  personId: string,
  opts: {
    /** false: the browser knows they can be messaged already, so the run ends with the message, not a request */
    needsRequest?: boolean;
  } = {},
): Promise<WarmUpPreviewResult> {
  const db = s.db;
  const now = s.now();
  const c = await checkWarmup(db, userId, personId, opts);
  if (!c.ok) return c;
  const { u, person, accountId, activityMark, needsRequest, identifier } = c;
  const slug = person.linkedin_slug ?? undefined;
  const tz = validZone(u.timezone) ?? DEFAULT_ZONE;

  const [[kept], [reads]] = await Promise.all([
    db.sql<WarmupRow>`
      select * from orbit.warmups
       where user_id = ${userId}::uuid and person_id = ${personId}::uuid and status = 'preview'
         and linkedin_account = ${accountId}
         and created_at > ${new Date(now.getTime() - PREVIEW_REUSE_MS)}::timestamptz
       order by created_at desc limit 1`,
    // a plan reads LinkedIn: a student gets so many new ones a day (the day LinkedIn calls are counted by: the
    // database's own, in UTC, as public.orbit_linkedin_calls_add writes it)
    db.sql<{ n: number }>`
      select coalesce(sum(made), 0)::int as n from orbit.linkedin_calls_daily
       where day = (now() at time zone 'utc')::date and linkedin_account = ${accountId}
         and caller = 'warmup' and kind = 'posts'`,
  ]);
  if (kept) {
    if (needsRequest !== (kept.needs_request !== false)) {
      await db.sql`update orbit.warmups set needs_request = ${needsRequest} where id = ${kept.id}::uuid`;
      kept.needs_request = needsRequest;
    }
    return { ok: true, preview: previewOf(kept, now, tz, s.random) };
  }

  const engage = warmupClient(s);
  if (!engage.configured) return { ok: false, reason: 'unconfigured' };
  if (Number(reads?.n ?? 0) >= WARMUP_AUTO_CAPS.previewsPerDay) return { ok: false, reason: 'busy' };
  let memberId = person.linkedin_member_id ?? undefined;
  if (!memberId) {
    // the posts route needs LinkedIn's own id: one quiet profile read (no visit is shown) finds it
    const verdict = await checkBudget(
      db,
      userId,
      { provider: 'unipile', operation: 'profile_view', units: 1 },
      now,
    );
    if (!verdict.ok && verdict.cap === PROFILE_VIEWS_CAP) return { ok: false, reason: 'busy' };
    const p = await engage.profile(accountId, identifier, { visible: false });
    if (!p.ok) return { ok: false, reason: refusalOf(p) };
    await Promise.all([
      countCall(db, accountId, 'profile'),
      recordUsage(db, { userId, provider: 'unipile', operation: 'profile_view', units: 1, costUsd: 0 }),
    ]);
    memberId = p.value.memberId;
    if (!memberId) return { ok: false, reason: 'no_profile' };
    await db.sql`
      update orbit.people set linkedin_member_id = ${memberId}
       where id = ${personId}::uuid and user_id = ${userId}::uuid and linkedin_member_id is null`.catch(
      () => undefined,
    );
  }
  // Is a warm-up worth it (core warmup/activity.ts)? Only for someone active on LinkedIn. A verdict from the last two
  // weeks that says they are not is believed, and their posts are not read again; otherwise this one read of their
  // posts, which also finds the post to like, decides, and the verdict is kept on the person.
  const known = activityMarkFresh(activityMark, now) ? activityMark!.verdict : undefined;
  let activity: 'active' | 'quiet' | 'unknown';
  let candidates: ReturnType<typeof warmUpPostCandidates> = [];
  if (known === 'quiet') activity = 'quiet';
  else {
    const posts = await engage.posts(accountId, memberId, { limit: POSTS_READ });
    // the account needs the student, or LinkedIn says slow down: nothing starts. Any other failed read (a private
    // profile, LinkedIn down): they are treated as not active, the run carries on, and it says so.
    if (!posts.ok && ['account', 'rate_limited', 'busy', 'off', 'unconfigured'].includes(posts.kind))
      return { ok: false, reason: refusalOf(posts) };
    if (posts.ok) {
      await countCall(db, accountId, 'posts');
      const mark = linkedinActivityMark(posts.value, now);
      activity = mark.verdict;
      await db.sql`
        update orbit.people set linkedin_activity = ${mark}::jsonb
         where id = ${personId}::uuid and user_id = ${userId}::uuid`;
      if (activity === 'active') candidates = warmUpPostCandidates(posts.value, now);
    } else activity = 'unknown';
  }
  const words = candidates.length
    ? await writeWarmupWords(s.claude, {
        userId,
        studentFirstName: userFirstName(u),
        student: await buildUserContext(db, u),
        voice: voiceText(styleCardOf(u)),
        personName: person.display_name,
        personHeadline: person.headline ?? person.title,
        candidates,
      })
    : undefined;

  // only previews no browser can still be holding are cleared: a fresh one (another tab, a second click, a preview
  // made while this one read LinkedIn) stays, and is the answer here too, so every caller holds the same plan
  const fresh = new Date(now.getTime() - PREVIEW_REUSE_MS);
  await db.sql`
    delete from orbit.warmups
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and status = 'preview'
       and (created_at <= ${fresh}::timestamptz or linkedin_account is distinct from ${accountId})`;
  const [meanwhile] = await db.sql<WarmupRow>`
    select * from orbit.warmups
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and status = 'preview'
       and linkedin_account = ${accountId} and created_at > ${fresh}::timestamptz
     order by created_at desc limit 1`;
  if (meanwhile) return { ok: true, preview: previewOf(meanwhile, now, tz, s.random) };
  const [row] = await db.sql<WarmupRow>`
    insert into orbit.warmups (user_id, person_id, status, linkedin_account, target_member_id, target_slug,
                               post_id, post_url, post_excerpt, post_topic, post_at, comment_draft, timezone,
                               needs_request, activity)
    values (${userId}::uuid, ${personId}::uuid, 'preview', ${accountId}, ${memberId}, ${slug ?? null},
            ${words?.post.id ?? null}, ${words?.post.url ?? null}, ${words?.excerpt ?? null},
            ${words?.topic ?? null}, ${words?.post.at ?? null}::timestamptz, ${words?.comment ?? null},
            ${tz}, ${needsRequest}, ${activity})
    returning *`;
  return { ok: true, preview: previewOf(row!, now, tz, s.random) };
}

/** The note and the follow-up as they are stored: trimmed, null when empty; an error when one is too long. */
function wordsOf(input: { note?: unknown; followUp?: unknown }): {
  note?: string | null;
  followUp?: string | null;
} {
  const one = (v: unknown, max: number, what: string): string | null | undefined => {
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== 'string') throw badRequest(`${what} is text, or null for none`);
    const t = v.trim();
    if (t.length > max) throw badRequest(`Keep ${what} under ${max} characters.`);
    return t || null;
  };
  return {
    note: one(input.note, WARMUP_NOTE_MAX, 'the note'),
    followUp: one(input.followUp, WARMUP_FOLLOW_UP_MAX, 'the follow-up'),
  };
}

/**
 * Start on a preview: the steps are scheduled over two calendar days (core `autoWarmUpSchedule`) and the run is under
 * way. `note` and `followUp` are the words of the request and of the message after the accept, as the student saw
 * them when they pressed Warm up; they can also be set a moment later, or changed, with setWarmupWords. A preview
 * that is gone (made again in another tab, or too old) is made again for `personId`, so a Start never fails for want
 * of it. No comment is scheduled: `comment` is accepted from an older browser and ignored.
 */
export async function startWarmup(
  s: Services,
  userId: string,
  input: {
    warmupId?: string;
    personId?: string;
    comment?: string | null;
    source?: string;
    note?: string | null;
    followUp?: string | null;
    needsRequest?: boolean;
  },
): Promise<WarmUpStartResult> {
  const db = s.db;
  const now = s.now();
  const words = wordsOf(input);
  const again = () =>
    goWarmup(s, userId, input.personId ?? '', {
      source: input.source,
      note: input.note,
      followUp: input.followUp,
      needsRequest: input.needsRequest,
    });
  const [row] = input.warmupId
    ? await db.sql<WarmupRow>`
        select * from orbit.warmups where id = ${input.warmupId}::uuid and user_id = ${userId}::uuid`
    : [];
  if (!row) {
    // the plan the browser held is gone: make it again for the person
    if (input.personId) return again();
    throw new HttpError(404, 'not_found', 'That warm-up plan is gone. Start it again.');
  }
  if (row.status !== 'preview') {
    const run = await loadWarmupRun(db, userId, row.id);
    // pressed twice: the run that is already under way is the answer
    if (row.status === 'running' && run) return { ok: true, run };
    // a run of this person's that is over: a new one is made for them
    return goWarmup(s, userId, row.person_id, {
      source: input.source,
      note: input.note,
      followUp: input.followUp,
      needsRequest: input.needsRequest,
    });
  }
  const [u, acct, [p], running] = await Promise.all([
    loadUserRow(db, userId),
    ownLinkedin(db, userId),
    db.sql<{ gone: boolean; connected: boolean }>`
      select (deleted_at is not null or merged_into is not null or hidden_at is not null or do_not_contact or is_self
              or coalesce(cold_pitch ->> 'verdict' = 'pitch', false)) as gone,
             (linkedin_connected_on is not null) as connected
        from orbit.people where id = ${row.person_id}::uuid and user_id = ${userId}::uuid`,
    runningFor(db, userId, row.person_id),
  ]);
  if (!AUTO_WARMUP_ENABLED || u.settings.warmup_auto === false) return { ok: false, reason: 'off' };
  const noAccount = accountRefusal(acct);
  if (noAccount) return { ok: false, reason: noAccount };
  // the account that read the post is the account that acts: another one means the student connected a different
  // LinkedIn since, and the plan is made again from it (the browser's one click, /warmups/go, does that itself)
  if (acct!.accountId !== row.linkedin_account) return { ok: false, reason: 'not_connected' };
  if (!p || p.gone) return { ok: false, reason: 'blocked' };
  if (running) return { ok: false, reason: 'running', run: await loadWarmupRun(db, userId, running) };

  const needsRequest = !p.connected && row.needs_request !== false;
  const tz = validZone(u.timezone) ?? DEFAULT_ZONE;
  const sched = autoWarmUpSchedule({
    now,
    tz,
    hasPost: !!row.post_id,
    needsRequest,
    active: activeRun(row),
    random: s.random,
  });
  // someone who gets no request has no note and no follow-up after an accept
  const note = needsRequest ? (words.note ?? null) : null;
  const followUp = needsRequest ? (words.followUp ?? null) : null;
  try {
    await db.begin(async (tx) => {
      const started = await tx.sql`
        update orbit.warmups
           set status = 'running', started_at = ${now}::timestamptz, ready_at = ${sched.readyAt}::timestamptz,
               timezone = ${tz}, connected_at_start = ${p.connected}, needs_request = ${needsRequest},
               note = ${note}, follow_up = ${followUp},
               words_at = ${note !== null || followUp !== null ? now : null}::timestamptz
         where id = ${row.id}::uuid and status = 'preview'
        returning id`;
      if (!started.length) throw new HttpError(409, 'conflict', 'that warm-up was already started');
      await tx.sql`
        insert into orbit.warmup_steps (user_id, warmup_id, seq, kind, due_at)
        select ${userId}::uuid, ${row.id}::uuid, x.seq, x.kind, x."dueAt"
          from jsonb_to_recordset(${JSON.stringify(sched.steps)}::jsonb) as x(seq smallint, kind text, "dueAt" timestamptz)`;
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        values (${userId}::uuid, 'user', 'warmup.start', 'warmups', ${row.id},
                ${{
                  personId: row.person_id,
                  steps: sched.steps.map((x) => x.kind),
                  ...(input.source ? { source: input.source } : {}),
                  // the press of Warm up approves the request and these words (their lengths are kept here, the
                  // words on the row)
                  request: needsRequest,
                  ...(row.activity ? { activity: row.activity } : {}),
                  noteChars: note?.length ?? 0,
                  followUpChars: followUp?.length ?? 0,
                }}::jsonb)`;
    });
  } catch (e) {
    // two Starts for one person at once: the unique index, or the preview's own status, let one through
    const other = await runningFor(db, userId, row.person_id);
    if (other) {
      const run = await loadWarmupRun(db, userId, other);
      if (run) return other === row.id ? { ok: true, run } : { ok: false, reason: 'running', run };
    }
    throw e;
  }
  const run = await loadWarmupRun(db, userId, row.id);
  return { ok: true, run: run! };
}

/**
 * The one click: the plan for the person, started at once. A fresh preview is reused (no second read of LinkedIn);
 * otherwise one is made and started in the same call, so the browser never holds an id that another preview could
 * replace. Pressed twice, or with a run already under way: that run, marked `already`.
 */
export async function goWarmup(
  s: Services,
  userId: string,
  personId: string,
  opts: { source?: string; note?: string | null; followUp?: string | null; needsRequest?: boolean } = {},
): Promise<WarmUpStartResult> {
  // words that are too long are refused before anything is read or started
  wordsOf(opts);
  const running = await runningFor(s.db, userId, personId);
  if (running) {
    const run = await loadWarmupRun(s.db, userId, running);
    if (run) return { ok: true, run, already: true };
  }
  const p = await previewWarmup(s, userId, personId, { needsRequest: opts.needsRequest });
  if (!p.ok) return p.reason === 'running' && p.run ? { ok: true, run: p.run, already: true } : p;
  const r = await startWarmup(s, userId, {
    warmupId: p.preview.id,
    source: opts.source,
    note: opts.note,
    followUp: opts.followUp,
    needsRequest: opts.needsRequest,
  });
  return !r.ok && r.reason === 'running' && r.run ? { ok: true, run: r.run, already: true } : r;
}

/**
 * The student's OK of the comment Orbit drafted, on a running warm-up: `comment` is the exact text they approved
 * (the draft, or their edit of it), stored once and posted exactly as stored; null is Skip (no comment is posted). It
 * must come before the comment step is due; after that the step has run or been skipped.
 */
export async function approveWarmupComment(
  s: Pick<Services, 'db' | 'now'>,
  userId: string,
  input: { warmupId: string; comment: string | null },
): Promise<WarmUpCommentResult> {
  const db = s.db;
  const now = s.now();
  const [row] = await db.sql<WarmupRow & { comment_approved_at: Date | string | null }>`
    select * from orbit.warmups where id = ${input.warmupId}::uuid and user_id = ${userId}::uuid`;
  if (!row || row.status === 'preview') return { ok: false, reason: 'gone' };
  const run = () => loadWarmupRun(db, userId, row.id);
  const [step] = await db.sql<{ id: string; status: string; due_at: Date | string }>`
    select id, status, due_at from orbit.warmup_steps
     where warmup_id = ${row.id}::uuid and kind = 'comment_post'`;
  const open =
    row.status === 'running' &&
    !!step &&
    step.status === 'pending' &&
    new Date(step.due_at).getTime() > now.getTime();
  if (!open) return { ok: false, reason: 'too_late', run: await run() };
  const comment = input.comment;
  if (comment === null) {
    // Skip: the step closes now and nothing is posted; words approved earlier stay as they were, never posted
    await db.begin(async (tx) => {
      await tx.sql`
        update orbit.warmups set comment_approved_at = ${now}::timestamptz
         where id = ${row.id}::uuid and status = 'running' and comment is null and comment_approved_at is null`;
      await tx.sql`
        update orbit.warmup_steps set status = 'skipped', note = 'left_out', ran_at = ${now}::timestamptz
         where id = ${step!.id}::uuid and status = 'pending'`;
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        values (${userId}::uuid, 'user', 'warmup.comment', 'warmups', ${row.id}, ${{ skipped: true }}::jsonb)`;
    });
    await finishIfOver(s, userId, row.id, now);
    return { ok: true, run: (await run())! };
  }
  if (typeof comment !== 'string') throw badRequest('comment is text, or null to skip it');
  if (!row.post_id) throw badRequest('There is no post to comment on.');
  const wrong = approvedCommentError(comment);
  if (wrong) throw badRequest(wrong);
  if (row.comment_approved_at) {
    // already decided: the same words again are the same OK; other words never replace approved ones
    return row.comment === comment
      ? { ok: true, run: (await run())! }
      : { ok: false, reason: 'decided', run: await run() };
  }
  const set = await db.begin(async (tx) => {
    const r = await tx.sql`
      update orbit.warmups set comment = ${comment}, comment_approved_at = ${now}::timestamptz, rev = rev + 1
       where id = ${row.id}::uuid and status = 'running' and comment is null and comment_approved_at is null
      returning id`;
    if (r.length)
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        values (${userId}::uuid, 'user', 'warmup.comment', 'warmups', ${row.id},
                ${{
                  commentApproved: true,
                  commentChars: comment.length,
                  commentEdited: comment !== row.comment_draft,
                }}::jsonb)`;
    return r.length > 0;
  });
  if (!set) return { ok: false, reason: 'decided', run: await run() };
  return { ok: true, run: (await run())! };
}

/**
 * The student's change to the request's note or to the follow-up, on a running warm-up, any time before the request
 * goes. What they save is what goes: saving is their approval of the new words (the audit row holds it, by `user`).
 * A field left out stays as it is; null or empty clears it (no note, or no follow-up).
 */
export async function setWarmupWords(
  s: Pick<Services, 'db' | 'now'>,
  userId: string,
  input: { warmupId?: string; personId?: string; note?: string | null; followUp?: string | null },
): Promise<WarmUpWordsResult> {
  const db = s.db;
  const now = s.now();
  const [row] = input.warmupId
    ? await db.sql<{ id: string; status: string; note: string | null; follow_up: string | null }>`
        select id, status, note, follow_up from orbit.warmups
         where id = ${input.warmupId}::uuid and user_id = ${userId}::uuid`
    : await db.sql<{ id: string; status: string; note: string | null; follow_up: string | null }>`
        select id, status, note, follow_up from orbit.warmups
         where user_id = ${userId}::uuid and person_id = ${input.personId ?? null}::uuid and status = 'running'`;
  if (!row || row.status === 'preview') return { ok: false, reason: 'gone' };
  const run = () => loadWarmupRun(db, userId, row.id);
  if (typeof input.note === 'string' && input.note.trim().length > WARMUP_NOTE_MAX)
    return { ok: false, reason: 'too_long', run: await run() };
  const words = wordsOf(input);
  const note = words.note === undefined ? row.note : words.note;
  const followUp = words.followUp === undefined ? row.follow_up : words.followUp;
  // only while the request still waits: once its step is claimed, the words it carries are the ones it read
  const set = await db.sql`
    with changed as (
      update orbit.warmups w
         set note = ${note}, follow_up = ${followUp}, words_at = ${now}::timestamptz, rev = rev + 1
       where w.id = ${row.id}::uuid and w.status = 'running'
         and exists (select 1 from orbit.warmup_steps x
                      where x.warmup_id = w.id and x.kind = 'connect' and x.status = 'pending')
      returning id)
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    select ${userId}::uuid, 'user', 'warmup.words', 'warmups', changed.id::text,
           ${{ noteChars: note?.length ?? 0, followUpChars: followUp?.length ?? 0 }}::jsonb
      from changed
    returning id`;
  if (!set.length) return { ok: false, reason: 'too_late', run: await run() };
  return { ok: true, run: (await run())! };
}

/**
 * "Send request now": the warm-up steps that have not run are left out, and the last step (the request, or the
 * message for someone who needs none) is due at once. It still goes through everything a request goes through, at
 * the next look of the schedule: daytime hours, the caps, the spacing, the stop buttons.
 */
export async function sendWarmupNow(
  s: Pick<Services, 'db' | 'now'>,
  userId: string,
  target: { warmupId?: string; personId?: string },
): Promise<WarmUpWordsResult> {
  const db = s.db;
  const now = s.now();
  const [row] = target.warmupId
    ? await db.sql<{ id: string; status: string }>`
        select id, status from orbit.warmups where id = ${target.warmupId}::uuid and user_id = ${userId}::uuid`
    : await db.sql<{ id: string; status: string }>`
        select id, status from orbit.warmups
         where user_id = ${userId}::uuid and person_id = ${target.personId ?? null}::uuid and status = 'running'`;
  if (!row || row.status === 'preview') return { ok: false, reason: 'gone' };
  const run = () => loadWarmupRun(db, userId, row.id);
  const moved = await db.begin(async (tx) => {
    const last = await tx.sql`
      update orbit.warmup_steps x set due_at = least(x.due_at, ${now}::timestamptz), note = null
       where x.warmup_id = ${row.id}::uuid and x.kind in ('connect', 'message') and x.status = 'pending'
         and exists (select 1 from orbit.warmups w where w.id = x.warmup_id and w.status = 'running')
      returning x.id`;
    if (!last.length) return false;
    await tx.sql`
      update orbit.warmup_steps set status = 'skipped', note = 'sent_sooner', ran_at = ${now}::timestamptz
       where warmup_id = ${row.id}::uuid and kind not in ('connect', 'message') and status = 'pending'`;
    await tx.sql`
      update orbit.warmups set ready_at = least(ready_at, ${now}::timestamptz), rev = rev + 1
       where id = ${row.id}::uuid`;
    await tx.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'user', 'warmup.send_now', 'warmups', ${row.id}, '{}'::jsonb)`;
    return true;
  });
  if (!moved) return { ok: false, reason: 'too_late', run: await run() };
  return { ok: true, run: (await run())! };
}

/** The student's Stop. True when a run was under way and is now stopped. */
export async function stopWarmup(
  s: Pick<Services, 'db' | 'now'>,
  userId: string,
  target: { warmupId?: string; personId?: string },
): Promise<{ stopped: boolean; run?: Awaited<ReturnType<typeof loadWarmupRun>> }> {
  const db = s.db;
  const [row] = target.warmupId
    ? await db.sql<{ id: string }>`
        select id from orbit.warmups where id = ${target.warmupId}::uuid and user_id = ${userId}::uuid`
    : await db.sql<{ id: string }>`
        select id from orbit.warmups
         where user_id = ${userId}::uuid and person_id = ${target.personId ?? null}::uuid and status = 'running'`;
  if (!row) return { stopped: false };
  const [r] = await db.sql<{ ok: boolean }>`
    select orbit.warmup_stop(${row.id}::uuid, 'cancelled', ${s.now()}::timestamptz) as ok`;
  if (r?.ok)
    await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'user', 'warmup.stop', 'warmups', ${row.id}, ${{ reason: 'cancelled' }}::jsonb)`;
  return { stopped: !!r?.ok, run: await loadWarmupRun(db, userId, row.id) };
}

/** The student saw "the warm-up is done": never shown again, on any device. */
export async function markWarmupTold(db: Db, userId: string, warmupId: string, now: Date): Promise<boolean> {
  const r = await db.sql`
    update orbit.warmups set told_at = ${now}::timestamptz
     where id = ${warmupId}::uuid and user_id = ${userId}::uuid and told_at is null and status <> 'preview'
    returning id`;
  return r.length > 0;
}

// ---- running one step ----------------------------------------------------------------------------------------------

/** How one run of a step ended, for the job log and the tests. */
export type StepOutcome =
  /** nothing to do: not this user's, not pending, not due, or another job has it */
  | { kind: 'nothing'; why: string }
  /** the run stopped (a stop condition, or the account needs the student) */
  | { kind: 'stopped'; reason: WarmUpStopReason | string }
  /** not now: moved to a later time, no try counted */
  | { kind: 'waiting'; why: string; until: string }
  | { kind: 'done' }
  /** the try failed and the step waits for its second one */
  | { kind: 'retry'; error: string; until: string }
  | { kind: 'skipped'; note: WarmUpStepNote };

type StepRow = {
  id: string;
  seq: number;
  kind: WarmUpAutoKind;
  due_at: Date | string;
  status: string;
  attempts: number;
  result: { tries?: Record<string, unknown>[]; interrupted?: boolean } | null;
  warmup_id: string;
  person_id: string;
  run_status: string;
  linkedin_account: string | null;
  target_member_id: string | null;
  target_slug: string | null;
  post_id: string | null;
  comment: string | null;
  comment_approved_at: Date | string | null;
  timezone: string | null;
};

const CALL_KIND: Record<WarmUpAutoKind, string> = {
  view_profile: 'profile',
  react_post: 'reaction',
  comment_post: 'comment',
  connect: 'invite',
  message: 'none',
};

/**
 * Run one step. Safe to call twice for the same step, at once or one after the other: the claim is one conditional
 * update, so the action is taken once.
 */
export async function runWarmupStep(s: Services, userId: string, stepId: string): Promise<StepOutcome> {
  const db = s.db;
  const now = s.now();
  const [st] = await db.sql<StepRow>`
    select s.id, s.seq, s.kind, s.due_at, s.status, s.attempts, s.result, s.warmup_id,
           w.person_id, w.status as run_status, w.linkedin_account, w.target_member_id, w.target_slug, w.post_id,
           w.comment, w.comment_approved_at, w.timezone
      from orbit.warmup_steps s join orbit.warmups w on w.id = s.warmup_id
     where s.id = ${stepId}::uuid and s.user_id = ${userId}::uuid and w.user_id = ${userId}::uuid`;
  if (!st) return { kind: 'nothing', why: 'no such step' };
  if (st.run_status !== 'running') return { kind: 'nothing', why: 'run is not under way' };
  if (st.status !== 'pending') return { kind: 'nothing', why: `step is ${st.status}` };
  if (new Date(st.due_at).getTime() > now.getTime()) return { kind: 'nothing', why: 'not due yet' };
  const tz = validZone(st.timezone) ?? DEFAULT_ZONE;

  const defer = async (why: string, until: Date): Promise<StepOutcome> => {
    await db.sql`
      update orbit.warmup_steps set due_at = ${until}::timestamptz where id = ${stepId}::uuid and status = 'pending'`;
    await touch(db, st.warmup_id);
    return { kind: 'waiting', why, until: until.toISOString() };
  };
  const tomorrow = () => nextWorkingDaySlot(now, tz, s.random);
  /** a limit is full: the step moves to tomorrow and says so, which is the only way a warm-up runs past day 2 */
  const moved = async (why: string): Promise<StepOutcome> => {
    const until = tomorrow();
    await db.sql`
      update orbit.warmup_steps set due_at = ${until}::timestamptz, note = 'moved_limit'
       where id = ${stepId}::uuid and status = 'pending'`;
    await touch(db, st.warmup_id);
    return { kind: 'waiting', why, until: until.toISOString() };
  };

  // 0. the owner's stop button (switches.ts `warmups`): while it is off no step acts. The step stays pending with
  //    no try counted, is looked at again in a few minutes, and carries on when the switch is on again.
  if (!(await actionOn(db, 'warmups')))
    return defer('paused', new Date(now.getTime() + SWITCH_RECHECK_SEC * 1000));
  // 0b. Orbit no longer runs warm-up steps itself (AUTO_WARMUP_ENABLED in core): a run still under way stops here,
  //     and the steps it never reached go back to the student, who does each one by hand
  if (!AUTO_WARMUP_ENABLED) {
    await stopRun(db, userId, st.warmup_id, 'by_hand', now);
    return { kind: 'stopped', reason: 'by_hand' };
  }
  // 1. should this run still go on at all?
  const [stop] = await db.sql<{ reason: string | null }>`
    select orbit.warmup_stop_reason(${st.warmup_id}::uuid) as reason`;
  if (stop?.reason) {
    await stopRun(db, userId, st.warmup_id, stop.reason, now);
    return { kind: 'stopped', reason: stop.reason };
  }
  // someone the student can already message: nothing is sent. The run ends here, and their message is theirs to
  // send from Drafts.
  if (st.kind === 'message') {
    await db.sql`
      update orbit.warmup_steps set status = 'done', note = 'message_ready', ran_at = ${now}::timestamptz
       where id = ${stepId}::uuid and status = 'pending'`;
    await finishIfOver(s, userId, st.warmup_id, now);
    return { kind: 'done' };
  }
  if (st.kind === 'connect') {
    // never a request to someone who reads as pitching the student (do not contact and hidden stopped the run above)
    const [cp] = await db.sql<{ pitch: boolean }>`
      select coalesce(cold_pitch ->> 'verdict' = 'pitch', false) as pitch
        from orbit.people where id = ${st.person_id}::uuid and user_id = ${userId}::uuid`;
    if (cp?.pitch) {
      await stopRun(db, userId, st.warmup_id, 'cold_pitch', now);
      return { kind: 'stopped', reason: 'cold_pitch' };
    }
    // the owner's stop buttons for sends: no request goes while either is off; it is looked at again in a few minutes
    if (!(await actionOn(db, 'sends')) || !(await actionOn(db, 'auto_sends')))
      return defer('sends_paused', new Date(now.getTime() + SWITCH_RECHECK_SEC * 1000));
  }
  // the comment goes only with the student's OK of its exact words: none by now, and it is skipped quietly (the view
  // and the like still happen)
  if (st.kind === 'comment_post' && st.comment === null)
    return skip(st.comment_approved_at ? 'left_out' : 'not_approved');
  // 2. the student's own account, active, and the one the run was started with (anything else stopped the run above,
  //    except an account that is mid-connect or in a passing error: those wait)
  const acct = await ownLinkedin(db, userId);
  if (acct?.status !== 'active' || !acct.accountId || acct.accountId !== st.linkedin_account)
    return defer('account', tomorrow());
  const accountId = acct.accountId;
  // 3. daytime hours only, in the student's time zone
  if (!inWorkingHours(now, tz)) return defer('hours', whenWorking(now, tz, s.random));
  const engage = warmupClient(s);
  if (!engage.configured) return defer('unconfigured', tomorrow());
  // 4. a step that already had its tries (a worker died under the last one) is closed, not tried a third time
  if (st.attempts >= WARMUP_AUTO_CAPS.maxAttempts) {
    const ambiguousComment = st.kind === 'comment_post' && lastTryUnsure(st);
    return skip(st.kind === 'connect' ? 'request_refused' : ambiguousComment ? 'unconfirmed' : 'failed');
  }
  if ((st.kind === 'react_post' || st.kind === 'comment_post') && !st.post_id) return skip('post_gone');
  const target = st.target_member_id ?? st.target_slug;
  if (st.kind === 'view_profile' && !target) return skip('no_profile');
  if (st.kind === 'connect') {
    if (!target) return skip('request_refused');
    // the week's requests from warm-ups (the day's are counted under the lock below)
    const [wk] = await db.sql<{ n: number }>`
      select count(*)::int as n from orbit.warmup_actions
       where user_id = ${userId}::uuid and kind = 'connect' and step_id is distinct from ${stepId}::uuid
         and at > ${new Date(now.getTime() - 7 * 86_400_000)}::timestamptz`;
    if (Number(wk?.n ?? 0) >= WARMUP_AUTO_CAPS.connectsPerWeek) return moved('week_cap');
  }
  // 5. the day's profile views across all of Orbit (budget.ts): over it, the view waits for tomorrow
  if (st.kind === 'view_profile') {
    const verdict = await checkBudget(
      db,
      userId,
      { provider: 'unipile', operation: 'profile_view', units: 1 },
      now,
    );
    if (!verdict.ok && verdict.cap === PROFILE_VIEWS_CAP) return defer('budget', tomorrow());
  }
  // 6. claim it: one job runs a step
  const claimed = await db.sql<{ attempts: number }>`
    update orbit.warmup_steps set status = 'running', attempts = attempts + 1, claimed_at = ${now}::timestamptz
     where id = ${stepId}::uuid and status = 'pending'
       and exists (select 1 from orbit.warmups w where w.id = warmup_id and w.status = 'running')
    returning attempts`;
  if (!claimed.length) return { kind: 'nothing', why: 'another job has it' };
  const attempt = Number(claimed[0]!.attempts);
  const unclaim = async (until: Date, note: WarmUpStepNote | null = null) => {
    await db.sql`
      update orbit.warmup_steps
         set status = 'pending', attempts = greatest(attempts - 1, 0), claimed_at = null, due_at = ${until}::timestamptz,
             note = coalesce(${note}, note)
       where id = ${stepId}::uuid and status = 'running'`;
    await touch(db, st.warmup_id);
  };
  // 7. the daily caps and the spacing, counted under a lock so two jobs at once cannot both pass
  const dayStart = zonedTime(localParts(now, tz).key, 0, 0, tz);
  const [take] = await db.sql<{ allowed: boolean; reason: string | null; retry_at: Date | string | null }>`
    select allowed, reason, retry_at from orbit.warmup_take(
      ${userId}::uuid, ${st.person_id}::uuid, ${stepId}::uuid, ${st.kind}, ${accountId},
      ${dayStart}::timestamptz, ${WARMUP_AUTO_CAPS.perDay[st.kind as Exclude<WarmUpAutoKind, 'message'>]}::int,
      ${WARMUP_AUTO_CAPS.minGapSeconds}::int,
      ${WARMUP_AUTO_CAPS.perPersonPerDay}::int, ${now}::timestamptz)`;
  if (!take?.allowed) {
    // too soon after the last action: once the gap has passed, plus a random extra; a full day or a person who
    // already had an action today: the next working day
    const lastAt =
      take?.reason === 'gap' && take.retry_at
        ? new Date(new Date(take.retry_at).getTime() - WARMUP_AUTO_CAPS.minGapSeconds * 1000)
        : undefined;
    const until = lastAt ? whenWorking(afterGap(lastAt, now, s.random), tz, s.random) : tomorrow();
    // a request a full day moved says so on the plan
    await unclaim(until, !lastAt && st.kind === 'connect' ? 'moved_limit' : null);
    return { kind: 'waiting', why: take?.reason ?? 'cap', until: until.toISOString() };
  }
  /** the action was not made after all (no call left this machine): it is not counted */
  const untake = () =>
    db.sql`delete from orbit.warmup_actions where step_id = ${stepId}::uuid and at = ${now}::timestamptz`;

  // 8a. the connection request: the run's last step, and the one thing a run sends (request.ts)
  if (st.kind === 'connect') {
    // the words as they stand now that the step is claimed (a change saved a moment ago is the one that goes)
    const [w] = await db.sql<{ note: string | null; follow_up: string | null }>`
      select note, follow_up from orbit.warmups where id = ${st.warmup_id}::uuid`;
    let out: RequestOutcome;
    try {
      out = await sendWarmupRequest(
        s,
        userId,
        {
          warmupId: st.warmup_id,
          personId: st.person_id,
          accountId,
          memberId: st.target_member_id,
          slug: st.target_slug,
          note: w?.note ?? null,
          followUp: w?.follow_up ?? null,
        },
        now,
      );
    } catch (e) {
      // it broke off somewhere: the once-per-person marker says whether a request may have left, on the next try
      out = { kind: 'later', error: e instanceof Error ? e.message.slice(0, 120) : 'error' };
    }
    const close = async (status: 'done' | 'skipped', note: WarmUpStepNote | null): Promise<void> => {
      await db.sql`
        update orbit.warmup_steps set status = ${status}, ran_at = ${now}::timestamptz, note = ${note}
         where id = ${stepId}::uuid and status = 'running'`;
      await finishIfOver(s, userId, st.warmup_id, now);
    };
    switch (out.kind) {
      case 'sent':
        await countCall(db, accountId, CALL_KIND.connect);
        await record({ ok: true, ...(out.blank ? { blank: true } : {}) });
        await close('done', out.blank ? 'sent_no_note' : null);
        return { kind: 'done' };
      case 'already':
        await untake();
        await record({ ok: true, already: true });
        await close('done', 'already_requested');
        return { kind: 'done' };
      case 'unconfirmed':
        await countCall(db, accountId, CALL_KIND.connect);
        await record({ ok: false, error: 'unconfirmed', ambiguous: true });
        await close('done', 'request_unconfirmed');
        return { kind: 'done' };
      case 'connected':
        await untake();
        await record({ ok: false, error: 'already_connected' });
        await stopRun(db, userId, st.warmup_id, 'connected', now);
        return { kind: 'stopped', reason: 'connected' };
      case 'restricted':
        // LinkedIn is limiting the account: the run stops, nothing else goes, and the student is told in one line
        await countCall(db, accountId, CALL_KIND.connect);
        await record({ ok: false, error: out.error });
        await stopRun(db, userId, st.warmup_id, 'linkedin_restricted', now);
        return { kind: 'stopped', reason: 'linkedin_restricted' };
      case 'sign_in':
        await countCall(db, accountId, CALL_KIND.connect);
        await record({ ok: false, error: out.error });
        return needsStudent();
      case 'cap': {
        // Orbit's own count of requests (SEND_CAPS, requests sent by hand too) is full: tomorrow, and it says so
        await untake();
        const until = tomorrow();
        await unclaim(until, 'moved_limit');
        return { kind: 'waiting', why: out.error, until: until.toISOString() };
      }
      case 'later': {
        await untake();
        await record({ ok: false, error: out.error });
        if (out.error === 'request_in_flight') {
          // another call holds the marker: looked at again shortly, no try counted
          const until = new Date(now.getTime() + SWITCH_RECHECK_SEC * 1000);
          await unclaim(until);
          return { kind: 'waiting', why: out.error, until: until.toISOString() };
        }
        if (attempt < WARMUP_AUTO_CAPS.maxAttempts) {
          const until = retrySlot(now, tz, s.random);
          await db.sql`
            update orbit.warmup_steps set status = 'pending', claimed_at = null, due_at = ${until}::timestamptz
             where id = ${stepId}::uuid and status = 'running'`;
          await touch(db, st.warmup_id);
          return { kind: 'retry', error: out.error, until: until.toISOString() };
        }
        return finishSkip('request_refused');
      }
      default:
        await countCall(db, accountId, CALL_KIND.connect);
        await record({ ok: false, error: out.error });
        return finishSkip('request_refused');
    }
  }

  // 8. the action itself
  let r: WarmupResult<unknown>;
  let found = false;
  try {
    if (st.kind === 'view_profile') r = await engage.profile(accountId, target!, { visible: true });
    else if (st.kind === 'react_post') r = await engage.react(accountId, st.post_id!);
    else {
      // a comment whose earlier try gave no answer may be on the post already: look before posting again
      if (lastTryUnsure(st)) {
        const there = await engage.hasComment(accountId, st.post_id!, st.comment!);
        await countCall(db, accountId, 'comments_read');
        if (!there.ok) {
          await record({ ok: false, error: `check:${there.kind}` });
          if (there.kind === 'account') return needsStudent();
          if (there.kind === 'not_found') return postGone();
          return finishSkip('unconfirmed');
        }
        found = there.value;
      }
      r = found ? { ok: true, value: {} } : await engage.comment(accountId, st.post_id!, st.comment!);
    }
  } catch (e) {
    r = {
      ok: false,
      kind: 'unavailable',
      message: e instanceof Error ? e.message : 'error',
      ambiguous: st.kind !== 'view_profile',
    };
  }

  if (r.ok) {
    if (!found) await countCall(db, accountId, CALL_KIND[st.kind]);
    if (st.kind === 'view_profile') {
      await recordUsage(db, { userId, provider: 'unipile', operation: 'profile_view', units: 1, costUsd: 0 });
      const memberId = (r.value as { memberId?: string }).memberId;
      if (memberId && !st.target_member_id) {
        await db.sql`update orbit.warmups set target_member_id = ${memberId} where id = ${st.warmup_id}::uuid`;
        await db.sql`
          update orbit.people set linkedin_member_id = ${memberId}
           where id = ${st.person_id}::uuid and user_id = ${userId}::uuid and linkedin_member_id is null`.catch(
          () => undefined,
        );
      }
    }
    const already = st.kind === 'react_post' && (r.value as { already?: boolean }).already === true;
    await record({ ok: true, ...(found ? { found: true } : {}), ...(already ? { already: true } : {}) });
    await db.sql`
      update orbit.warmup_steps
         set status = 'done', ran_at = ${now}::timestamptz, note = ${already ? 'already_reacted' : null}
       where id = ${stepId}::uuid and status = 'running'`;
    await finishIfOver(s, userId, st.warmup_id, now);
    return { kind: 'done' };
  }

  const f = r;
  const noCall = f.kind === 'busy' || f.kind === 'off' || f.kind === 'unconfigured';
  if (noCall) {
    // the swarm limit, the owner's switch: not a try, not counted, later
    await untake();
    const until =
      f.kind === 'busy' && f.retryAt ? whenWorking(new Date(f.retryAt), tz, s.random) : tomorrow();
    await unclaim(until);
    return { kind: 'waiting', why: f.kind, until: until.toISOString() };
  }
  await countCall(db, accountId, CALL_KIND[st.kind]);
  await record({
    ok: false,
    error: f.kind,
    ...(f.status ? { status: f.status } : {}),
    ...(f.type ? { type: f.type } : {}),
    ...(f.ambiguous ? { ambiguous: true } : {}),
  });
  if (f.kind === 'account') return needsStudent();
  if (f.kind === 'not_found') return st.kind === 'view_profile' ? finishSkip('no_profile') : postGone();
  if (attempt < WARMUP_AUTO_CAPS.maxAttempts) {
    const until = retrySlot(now, tz, s.random);
    await db.sql`
      update orbit.warmup_steps set status = 'pending', claimed_at = null, due_at = ${until}::timestamptz
       where id = ${stepId}::uuid and status = 'running'`;
    await touch(db, st.warmup_id);
    return { kind: 'retry', error: f.kind, until: until.toISOString() };
  }
  return finishSkip(st.kind === 'comment_post' && f.ambiguous ? 'unconfirmed' : 'failed');

  // ---- the endings ----

  /** one more entry in the step's record of what happened */
  async function record(entry: Record<string, unknown>) {
    await db.sql`
      update orbit.warmup_steps
         set result = jsonb_set(result - 'interrupted', '{tries}',
                                coalesce(result -> 'tries', '[]'::jsonb)
                                || jsonb_build_array(${{ at: now.toISOString(), ...entry }}::jsonb))
       where id = ${stepId}::uuid`;
  }
  /** close a step that never ran (nothing was claimed) */
  async function skip(note: WarmUpStepNote): Promise<StepOutcome> {
    await db.sql`
      update orbit.warmup_steps set status = 'skipped', note = ${note}, ran_at = ${now}::timestamptz
       where id = ${stepId}::uuid and status = 'pending'`;
    await finishIfOver(s, userId, st!.warmup_id, now);
    return { kind: 'skipped', note };
  }
  /** close the claimed step as skipped */
  async function finishSkip(note: WarmUpStepNote): Promise<StepOutcome> {
    await db.sql`
      update orbit.warmup_steps set status = 'skipped', note = ${note}, ran_at = ${now}::timestamptz
       where id = ${stepId}::uuid and status = 'running'`;
    await finishIfOver(s, userId, st!.warmup_id, now);
    return { kind: 'skipped', note };
  }
  /** the post is gone: this step and every other step on that post are skipped; the run goes on */
  async function postGone(): Promise<StepOutcome> {
    await db.sql`
      update orbit.warmup_steps set status = 'skipped', note = 'post_gone', ran_at = ${now}::timestamptz
       where warmup_id = ${st!.warmup_id}::uuid and kind in ('react_post', 'comment_post')
         and status in ('pending', 'running')`;
    await finishIfOver(s, userId, st!.warmup_id, now);
    return { kind: 'skipped', note: 'post_gone' };
  }
  /** LinkedIn turned the account away: the run stops and the steps left go back to the student */
  async function needsStudent(): Promise<StepOutcome> {
    await stopRun(db, userId, st!.warmup_id, 'linkedin_sign_in', now);
    return { kind: 'stopped', reason: 'linkedin_sign_in' };
  }
}

/** Whether the step's last try may have reached LinkedIn without an answer (a timeout, a 5xx, a worker that died). */
function lastTryUnsure(st: Pick<StepRow, 'result'>): boolean {
  if (st.result?.interrupted) return true;
  const tries = st.result?.tries ?? [];
  return tries.length > 0 && tries[tries.length - 1]!.ambiguous === true;
}

/** Raise the run's revision so its updated_at moves and the next pull carries the steps as they are now. */
async function touch(db: Db, warmupId: string): Promise<void> {
  await db.sql`update orbit.warmups set rev = rev + 1 where id = ${warmupId}::uuid`;
}

async function stopRun(db: Db, userId: string, warmupId: string, reason: string, now: Date): Promise<void> {
  const [r] = await db.sql<{ ok: boolean }>`
    select orbit.warmup_stop(${warmupId}::uuid, ${reason}, ${now}::timestamptz) as ok`;
  if (r?.ok)
    await db.sql`
      insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
      values (${userId}::uuid, 'system', 'warmup.stop', 'warmups', ${warmupId}, ${{ reason }}::jsonb)`;
}

/**
 * When no step is left to run, the run is done, and the student is told once: one notification row, written by the
 * one update that sets notified_at.
 */
export async function finishIfOver(
  s: Pick<Services, 'db'>,
  userId: string,
  warmupId: string,
  now: Date,
): Promise<boolean> {
  const db = s.db;
  await touch(db, warmupId);
  const done = await db.sql<{ person_id: string }>`
    update orbit.warmups w
       set status = 'done', finished_at = ${now}::timestamptz
     where w.id = ${warmupId}::uuid and w.status = 'running'
       and not exists (select 1 from orbit.warmup_steps x
                        where x.warmup_id = w.id and x.status in ('pending', 'running'))
    returning person_id`;
  if (!done.length) return false;
  const first = await db.sql`
    update orbit.warmups set notified_at = ${now}::timestamptz
     where id = ${warmupId}::uuid and notified_at is null
    returning id`;
  if (!first.length) return true;
  const personId = done[0]!.person_id;
  const [p] = await db.sql<{ first_name: string | null; display_name: string }>`
    select first_name, display_name from orbit.people where id = ${personId}::uuid`;
  const [n] = await db.sql<{ ran: number }>`
    select count(*)::int as ran from orbit.warmup_steps
     where warmup_id = ${warmupId}::uuid and status = 'done' and kind <> 'message'`;
  // how it ended: the request went (or was already out), their message is ready, or the request is theirs to send
  const [last] = await db.sql<{ kind: string; status: string; note: string | null }>`
    select kind, status, note from orbit.warmup_steps
     where warmup_id = ${warmupId}::uuid and kind in ('connect', 'message') order by seq desc limit 1`;
  // the follow-up kept for after the accept, when there is one
  const [kept] = await db.sql<{ id: string }>`
    select id from orbit.drafts
     where user_id = ${userId}::uuid and person_id = ${personId}::uuid and via ->> 'warmupId' = ${warmupId} limit 1`;
  const name = p ? firstNameOf(p) : 'them';
  const ran = Number(n?.ran ?? 0);
  const said =
    last?.kind === 'connect' && last.status === 'done'
      ? last.note === 'already_requested'
        ? {
            title: `Orbit finished the warm-up for ${name}`,
            body: 'A connection request to them was already waiting.',
          }
        : last.note === 'request_unconfirmed'
          ? {
              title: `Check your request to ${name} on LinkedIn`,
              body: 'LinkedIn did not confirm it. Orbit did not send it twice.',
            }
          : {
              title: `Orbit sent ${name} your connection request`,
              body: kept
                ? 'Your follow-up goes a few minutes after they accept.'
                : 'It went from your LinkedIn.',
            }
      : last?.kind === 'connect'
        ? {
            title: `Orbit finished the warm-up for ${name}`,
            body: 'LinkedIn did not take the request. You can send it yourself.',
          }
        : last?.kind === 'message'
          ? { title: `Your message to ${name} is ready`, body: 'It is in Drafts for you to send.' }
          : ran > 0
            ? {
                title: `Orbit finished the warm-up for ${name}`,
                body: 'Your connection request is ready to send.',
              }
            : {
                title: `Orbit could not run the warm-up for ${name}`,
                body: 'You can still send them a request without it.',
              };
  await db.sql`
    insert into orbit.notifications (user_id, kind, title, body, link)
    values (${userId}::uuid, 'system', ${said.title}, ${said.body}, ${`/people/${personId}`})`;
  await db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${userId}::uuid, 'system', 'warmup.done', 'warmups', ${warmupId}, ${{ stepsRan: ran }}::jsonb)`;
  return true;
}
