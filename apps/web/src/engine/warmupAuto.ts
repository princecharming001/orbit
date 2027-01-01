/**
 * The automated LinkedIn warm-up in the browser (docs/plan/13-linkedin-warm-up.md §8).
 *
 * With an Orbit account and the student's own LinkedIn connected, Orbit's server runs the whole warm-up: one press
 * of Warm up starts it (`goAutoWarmUp`: the plan is made and started in one call, nothing for the browser to hold),
 * and it ends with the connection request, sent by the server on its last day. Someone active on LinkedIn gets two
 * days (a profile view and a like, then the request); anyone else gets one profile view and the request the same day
 * (core warmup/activity.ts). The words of the request and of the follow-up after the accept are written at the press
 * (engine/warmupSend.ts) and go with it: the press approves them, and the student can change them until the request
 * goes. `stopWarmUp` stops a run, `warmUpsToTell` says once that it is done. The run comes down with the sync and is
 * copied onto the chat by engine/warmupMirror.ts. Every refusal comes back as a reason; engine/warmupOneClick.ts puts
 * it in plain words. No comment is posted by a run; `approveAutoComment` is kept for runs from before that.
 *
 * The local copy has no server and keeps the by-hand plan: `autoWarmUpMode` is undefined there, and every caller
 * falls back to it. The demo, once its sample LinkedIn is connected, simulates the run in this browser, so the
 * feature can be tried: nothing leaves the browser.
 */
import {
  AUTO_WARMUP_ENABLED,
  type AutoActionLog,
  afterAcceptHash,
  approvedCommentError,
  autoWarmUpSchedule,
  type CoffeeChat,
  DRAFT_AFTER_ACCEPT,
  linkedinActivityOf,
  newId,
  type Person,
  planFromRun,
  postExcerpt,
  type User,
  WARMUP_REFUSAL_WORDS,
  type WarmUpPreview,
  type WarmUpRefusal,
  type WarmUpRun,
  wallKey,
  warmUpCapVerdict,
} from '@orbit/core';
import { notify } from '../db/repo';
import { db } from '../db/schema';
import { callBehind, STILL_WORKING } from '../integrations/behind';
import { usesMockConnectors } from '../integrations/mockFlag';
import { callApi, isAccountMode, isServerUser, isSignedIn } from '../integrations/orbitApi';
import {
  draftMessage,
  evaluateImmediateSuggestions,
  startsWithWarmUp,
  startWarmUpOrOutreach,
  unsentDraftOf,
} from './brief';
import { moveChat } from './move';
import { finishPressed, keepPressed, type Pressed } from './pressed';
import { freshLinkedinStatus, pushOutbox, serverIdOf } from './serverSync';
import { retireSuggestions } from './stages';
import { applyWarmUpRuns } from './warmupMirror';
import { personNeedsRequest, warmUpWords } from './warmupSend';

export type AutoWarmUpMode = 'server' | 'demo';

async function demoLinkedInConnected(userId: string): Promise<boolean> {
  const row = await db.integrations
    .where('userId')
    .equals(userId)
    .filter((i) => i.provider === 'linkedin_live')
    .first();
  return !!row && row.status !== 'revoked' && !!row.externalAccountId;
}

/**
 * Whether Orbit can run a warm-up for this student, and how: `server` for an Orbit account whose LinkedIn is
 * connected and active there, `demo` for the sample student with the sample LinkedIn connected. Undefined (the local
 * copy, LinkedIn not connected, or "Run warm-ups for me" turned off): the steps are the student's to do by hand.
 */
export async function autoWarmUpMode(user: Pick<User, 'id'>): Promise<AutoWarmUpMode | undefined> {
  // Orbit's own switch (AUTO_WARMUP_ENABLED in core): off, every warm-up is the by-hand one
  if (!AUTO_WARMUP_ENABLED) return undefined;
  const settings = await db.settings.get(user.id);
  if (settings?.warmUpAuto === false) return undefined;
  return linkedinReach(user);
}

/** Whether the student's LinkedIn can be acted through at all, whatever "Run warm-ups for me" says. */
async function linkedinReach(user: Pick<User, 'id'>): Promise<AutoWarmUpMode | undefined> {
  if (usesMockConnectors(user.id)) return (await demoLinkedInConnected(user.id)) ? 'demo' : undefined;
  if (!isAccountMode() || !isSignedIn() || !isServerUser(user.id)) return undefined;
  const { status } = await freshLinkedinStatus();
  return status === 'active' ? 'server' : undefined;
}

/**
 * Whether starting on this person is Orbit's one-click warm-up (engine/warmupOneClick.ts): the student's LinkedIn is
 * connected, and a first message to this person starts with one. With "Run warm-ups for me" off it is still the one
 * click: the hand-run warm-up starts and the toast says so, with a way to turn the setting on. False: the caller
 * starts as it always did (a manual warm-up, or a draft).
 */
export async function orbitRunsWarmUp(user: Pick<User, 'id'>, personId: string): Promise<boolean> {
  if (!(await startsWithWarmUp(user, personId, 'linkedin'))) return false;
  return !!(await linkedinReach(user));
}

/**
 * Why a warm-up did not start, beyond the server's own reasons: `gone`, the person is not in this browser any more;
 * `signed_out`, the Orbit session ended; `error`, the server could not be reached or failed, after one retry.
 */
export type StartRefusal = WarmUpRefusal | 'gone' | 'signed_out' | 'error';

export type PreviewOutcome =
  | { ok: true; preview: WarmUpPreview; mode: AutoWarmUpMode }
  | { ok: false; reason: StartRefusal; message: string; inTouch?: boolean };

/** Plain words for every reason (never the server's own message). */
const REFUSAL_WORDS: Record<StartRefusal, string> = {
  ...WARMUP_REFUSAL_WORDS,
  gone: 'This person is no longer in your list.',
  signed_out: 'Sign in to Orbit again to start the warm-up.',
  error: 'Could not start it. Try again.',
};

const refused = (reason: StartRefusal): { ok: false; reason: StartRefusal; message: string } => ({
  ok: false,
  reason,
  message: REFUSAL_WORDS[reason],
});

/** Plain words for an answer the server did not give (no network, a failure, a session that ended). */
function failed(r: { reason: string; status?: number }): {
  ok: false;
  reason: StartRefusal;
  message: string;
} {
  if (r.reason === 'signed_out') return refused('signed_out');
  // a server from before warm-ups could be run for the student has no such route
  if (r.reason === 'off' || r.status === 404) return refused('unconfigured');
  return refused('error');
}

// ---- the demo's stand-in for LinkedIn -------------------------------------------------------------------------------

const DEMO_POSTS = [
  {
    topic: 'new hires shipping one small real change in their first week',
    text: 'New hires should ship one small real change in their first week. We dropped the week of onboarding decks last year and the difference showed within a month.',
  },
  {
    topic: 'writing a one-page memo before every meeting',
    text: 'A one-page memo before the meeting saves the meeting. If nobody can write down what we are deciding, we are not ready to decide it.',
  },
  {
    topic: 'asking about the project that failed in interviews',
    text: 'The best interview question I know is about a project that failed. How someone tells that story says more than any case study.',
  },
];
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const demoPreviews = new Map<
  string,
  { preview: WarmUpPreview; topic?: string; url?: string; active: boolean; needsRequest: boolean }
>();

/**
 * The demo's stand-in for the read of their posts: a few sample people post nothing lately, so both paths can be
 * seen. A verdict already on the person (the seed's, or an earlier press) is believed, as the server believes its own.
 */
async function demoActivity(person: Person, now: Date): Promise<'active' | 'quiet'> {
  const known = linkedinActivityOf(person, now);
  if (known !== 'unknown') return known;
  const verdict = hash(person.id) % 4 === 3 ? 'quiet' : 'active';
  await db.people.update(person.id, {
    linkedinActivity: { verdict, at: now.toISOString(), posts: verdict === 'active' ? 3 : 0 },
  });
  return verdict;
}

async function demoPreview(user: User, person: Person, now: Date): Promise<PreviewOutcome> {
  const active = (await demoActivity(person, now)) === 'active';
  const picked = active ? DEMO_POSTS[hash(person.id) % DEMO_POSTS.length] : undefined;
  const needsRequest = await personNeedsRequest(person.id);
  const sched = autoWarmUpSchedule({ now, tz: user.timezone, hasPost: !!picked, needsRequest, active });
  const url = person.linkedinSlug
    ? `https://www.linkedin.com/in/${person.linkedinSlug}/recent-activity/all/`
    : undefined;
  const preview: WarmUpPreview = {
    id: newId('wup'),
    personId: person.id,
    post: picked ? { excerpt: postExcerpt(picked.text), ...(url ? { url } : {}) } : null,
    comment: null,
    steps: sched.steps,
    timezone: user.timezone,
  };
  demoPreviews.set(preview.id, { preview, topic: picked?.topic, url, active, needsRequest });
  return { ok: true, preview, mode: 'demo' };
}

// ---- preview, start, stop ---------------------------------------------------------------------------------------------

/**
 * The plan for one person before anything runs: the post Orbit picked, the comment it drafted, the days. In account
 * mode the server reads the person's posts once for this; nothing is scheduled until Start.
 */
export async function previewAutoWarmUp(
  user: User,
  personId: string,
  now = new Date(),
): Promise<PreviewOutcome> {
  const mode = await autoWarmUpMode(user);
  const person = await db.people.get(personId);
  if (!person) return refused('gone');
  if (!mode)
    return refused(
      !AUTO_WARMUP_ENABLED || (await db.settings.get(user.id))?.warmUpAuto === false
        ? 'off'
        : 'not_connected',
    );
  if (person.doNotContact || person.hiddenAt) return refused('blocked');
  if (!person.linkedinSlug && !person.linkedinMemberId) return refused('no_profile');
  if (await alreadyInTouch(person.id))
    return {
      ok: false,
      reason: 'blocked',
      inTouch: true,
      message: `You are already in touch with ${person.firstName}, so there is nothing to warm up.`,
    };
  if (mode === 'demo') return demoPreview(user, person, now);
  // someone added a moment ago goes up first, so the server knows who the plan is for
  await pushOutbox().catch(() => undefined);
  const r = await callApi('/warmups/preview', {
    personId: serverIdOf(person.id) ?? person.id,
    needsRequest: await personNeedsRequest(person.id),
  });
  if (!r.ok) return failed(r);
  if (!r.value.ok) {
    if (r.value.reason === 'running' && r.value.run) await keepRun(user.id, person.id, r.value.run);
    return refused(r.value.reason);
  }
  return { ok: true, preview: { ...r.value.preview, personId: person.id }, mode };
}

/** A chat with this person that is past the warm-up: written to, answered, booked. */
async function alreadyInTouch(personId: string): Promise<boolean> {
  const chats = await db.chats.where('personId').equals(personId).toArray();
  return chats.some(
    (c) =>
      !c.archivedAt && !['identified', 'warming', 'declined', 'no_response', 'archived'].includes(c.stage),
  );
}

/** A run from the server, kept here under the local person's id and copied onto the chat. */
async function keepRun(userId: string, personId: string, run: WarmUpRun): Promise<WarmUpRun> {
  const mine = { ...run, userId, personId };
  await db.warmups.put(mine);
  return mine;
}

export type StartOutcome =
  /** `already`: a run for the person was under way before this click, and it is the answer */
  | { ok: true; run: WarmUpRun; chat: CoffeeChat; already?: boolean }
  | { ok: false; reason: StartRefusal; message: string; inTouch?: boolean };

/**
 * Start on a preview (the plan and its Start as two calls; the one press is `goAutoWarmUp`). `comment` is from when a
 * run could post one: Orbit's server takes it and schedules no comment.
 */
export async function startAutoWarmUp(
  user: User,
  preview: WarmUpPreview,
  comment?: string | null,
  source: CoffeeChat['source'] = 'manual',
  now = new Date(),
): Promise<StartOutcome> {
  const person = await db.people.get(preview.personId);
  if (!person) return refused('gone');
  const mode = await autoWarmUpMode(user);
  if (!mode)
    return refused(
      !AUTO_WARMUP_ENABLED || (await db.settings.get(user.id))?.warmUpAuto === false
        ? 'off'
        : 'not_connected',
    );
  let run: WarmUpRun;
  if (mode === 'demo') {
    const kept = demoPreviews.get(preview.id);
    const hasPost = !!preview.post;
    const active = kept?.active ?? hasPost;
    const needsRequest = kept?.needsRequest ?? (await personNeedsRequest(person.id));
    const sched = autoWarmUpSchedule({ now, tz: user.timezone, hasPost, needsRequest, active });
    // the words of the request and of the follow-up, written now: the press approves them
    const words = needsRequest ? await warmUpWords(user, person, { hook: kept?.topic, now }) : undefined;
    run = {
      id: newId('wu'),
      userId: user.id,
      personId: person.id,
      status: 'running',
      ...(preview.post
        ? {
            post: {
              excerpt: preview.post.excerpt,
              ...(kept?.url ? { url: kept.url } : {}),
              ...(kept?.topic ? { topic: kept.topic } : {}),
            },
          }
        : {}),
      comment: null,
      note: words?.note || null,
      followUp: words?.followUp || null,
      activity: active ? 'active' : 'quiet',
      steps: sched.steps.map((s) => ({
        id: newId('wus'),
        seq: s.seq,
        kind: s.kind,
        dueAt: s.dueAt,
        status: 'pending',
        attempts: 0,
      })),
      startedAt: now.toISOString(),
      readyAt: sched.readyAt,
      updatedAt: now.toISOString(),
    };
    await db.warmups.put(run);
    demoPreviews.delete(preview.id);
  } else {
    // the person goes with it, so a preview that is gone is made again on the server rather than refused
    const r = await callApi('/warmups/start', {
      warmupId: preview.id,
      personId: serverIdOf(person.id) ?? person.id,
      ...(comment !== undefined ? { comment } : {}),
    });
    if (!r.ok) return failed(r);
    if (!r.value.ok) {
      if (r.value.reason === 'running' && r.value.run) await keepRun(user.id, person.id, r.value.run);
      return refused(r.value.reason);
    }
    run = await keepRun(user.id, person.id, r.value.run);
  }
  return onChat(user, person, run, source, now);
}

/** The chat goes to Warming up with Orbit's plan on it (a manual warm-up already under way is handed over). */
async function onChat(
  user: User,
  person: Person,
  run: WarmUpRun,
  source: CoffeeChat['source'],
  now: Date,
  already = false,
): Promise<StartOutcome> {
  const shown = await db.chats
    .where('personId')
    .equals(person.id)
    .filter((c) => c.warmUp?.auto?.runId === run.id)
    .first();
  if (!shown)
    await startWarmUpOrOutreach(user, person.id, 'linkedin', source, {
      plan: planFromRun(run, person.linkedinSlug ?? ''),
    });
  await applyWarmUpRuns(user.id, [run], now);
  const chat =
    (await db.chats
      .where('personId')
      .equals(person.id)
      .filter((c) => c.warmUp?.auto?.runId === run.id)
      .first()) ?? (await db.chats.where('personId').equals(person.id).first());
  if (!chat) return refused('error');
  return { ok: true, run, chat, ...(already ? { already: true } : {}) };
}

/** A run that ended before the page that pressed for it was open again: shown on the person's chat, nothing asked. */
export async function showWarmUp(
  user: User,
  run: WarmUpRun,
  source: CoffeeChat['source'],
  now: Date,
): Promise<void> {
  const person = await db.people.get(run.personId);
  if (person) await onChat(user, person, run, source, now, true);
}

/**
 * Whether pressing Warm up now asks Orbit's server for a new run: everything this browser can check has passed, and
 * what is left is the server reading their posts and planning the days (several seconds). The page says it started at
 * once then. Anything else (a run already going, the demo, a refusal known here) is answered in a moment anyway.
 */
export async function asksServerForRun(user: User, personId: string): Promise<boolean> {
  const person = await db.people.get(personId);
  if (!person || person.doNotContact || person.hiddenAt) return false;
  if (!person.linkedinSlug && !person.linkedinMemberId) return false;
  if ((await autoWarmUpMode(user)) !== 'server') return false;
  const live = await db.warmups
    .where('personId')
    .equals(person.id)
    .filter((r) => r.status === 'running')
    .count();
  return !live && !(await alreadyInTouch(person.id));
}

/** How long the one quiet retry waits (tests set it to 0). */
export const GO_RETRY = { ms: 800 };

/**
 * The one click: the plan for the person, made and started by Orbit in one call (POST /warmups/go). No preview is
 * held here, so nothing a second tab or a second click does can leave this click with a plan that is gone. Pressed
 * twice, or for someone Orbit is already warming up: that run, marked `already`. A busy LinkedIn, a person the server
 * has not received yet, or a failed call is tried once more, quietly, before it is given up.
 */
export async function goAutoWarmUp(
  user: User,
  personId: string,
  source: CoffeeChat['source'] = 'manual',
  now = new Date(),
): Promise<StartOutcome> {
  const person = await db.people.get(personId);
  if (!person) return refused('gone');
  const mode = await autoWarmUpMode(user);
  if (!mode)
    return refused(
      !AUTO_WARMUP_ENABLED || (await db.settings.get(user.id))?.warmUpAuto === false
        ? 'off'
        : 'not_connected',
    );
  if (person.doNotContact || person.hiddenAt) return refused('blocked');
  if (!person.linkedinSlug && !person.linkedinMemberId) return refused('no_profile');
  const runs = await db.warmups.where('personId').equals(person.id).toArray();
  const live = runs.find((r) => r.status === 'running');
  if (live) return onChat(user, person, live, source, now, true);
  if (await alreadyInTouch(person.id))
    return {
      ok: false,
      reason: 'blocked',
      inTouch: true,
      message: `You are already in touch with ${person.firstName}, so there is nothing to warm up.`,
    };
  if (mode === 'demo') {
    const pre = await demoPreview(user, person, now);
    if (!pre.ok) return pre;
    return startAutoWarmUp(user, pre.preview, undefined, source, now);
  }
  // kept until the server has answered, so a page reloaded in the middle still starts it (engine/pressed.ts)
  const press: Pressed = {
    kind: 'warmup',
    id: `warmup:${person.id}`,
    userId: user.id,
    at: now.toISOString(),
    who: person.firstName,
    personId: person.id,
    source,
    knew: runs.map((r) => r.id),
  };
  await keepPressed(press);
  return finishPressed(press, () => askServer(user, person, source, now));
}

async function askServer(
  user: User,
  person: Person,
  source: CoffeeChat['source'],
  now: Date,
): Promise<StartOutcome> {
  // how it ends (a request, or a message to someone they can already write to) and the words that go with the
  // request: written here from templates, sent with the press, which approves them
  const needsRequest = await personNeedsRequest(person.id);
  const words = needsRequest ? await warmUpWords(user, person, { now }) : undefined;
  const body = {
    personId: serverIdOf(person.id) ?? person.id,
    source,
    needsRequest,
    ...(words ? { note: words.note || null, followUp: words.followUp || null } : {}),
  };
  const ask = async () => {
    // someone added a moment ago goes up first, so the server knows who the plan is for
    await pushOutbox().catch(() => undefined);
    return callBehind('/warmups/go', body);
  };
  let r = await ask();
  const again = r.ok
    ? !r.value.ok && (r.value.reason === 'busy' || r.value.reason === 'unknown_person')
    : r.reason === 'network' ||
      r.reason === 'rate_limited' ||
      (r.reason === 'error' && r.code !== STILL_WORKING && (r.status ?? 500) >= 500);
  if (again) {
    if (GO_RETRY.ms) await new Promise((ok) => setTimeout(ok, GO_RETRY.ms));
    r = await ask();
  }
  if (!r.ok) return failed(r);
  if (!r.value.ok) {
    if (r.value.reason === 'running' && r.value.run)
      return onChat(user, person, await keepRun(user.id, person.id, r.value.run), source, now, true);
    return refused(r.value.reason);
  }
  let run = await keepRun(user.id, person.id, r.value.run);
  // the post Orbit picked is known now: the follow-up names it, when the student has not changed the words since
  const hook = run.post?.topic;
  if (words && hook && !r.value.already && (run.followUp ?? '') === words.followUp) {
    const named = await warmUpWords(user, person, { hook, now });
    if (named.followUp && named.followUp !== words.followUp) {
      const w = await callApi('/warmups/words', {
        warmupId: r.value.run.id,
        followUp: named.followUp,
      }).catch(() => undefined);
      if (w?.ok && w.value.ok) run = await keepRun(user.id, person.id, w.value.run);
    }
  }
  return onChat(user, person, run, source, now, !!r.value.already);
}

export type CommentOutcome = { ok: true } | { ok: false; message: string };

/**
 * The student's OK of the comment Orbit drafted for a warm-up under way: `comment` is the exact text they approved
 * (the draft, or their edit of it), or null to skip the comment. It is stored once and is the only text Orbit posts;
 * it must come before the comment's day.
 */
export async function approveAutoComment(
  user: Pick<User, 'id'>,
  chatId: string,
  comment: string | null,
  now = new Date(),
): Promise<CommentOutcome> {
  const chat = await db.chats.get(chatId);
  const auto = chat?.warmUp?.auto;
  if (!chat || !auto || auto.status !== 'running')
    return { ok: false, message: 'This warm-up is no longer running.' };
  if (comment !== null) {
    const wrong = approvedCommentError(comment);
    if (wrong) return { ok: false, message: wrong };
  }
  const TOO_LATE = 'The comment step has already come, so this comment will not be posted.';
  let run: WarmUpRun | undefined;
  if (usesMockConnectors(user.id)) {
    const kept = await db.warmups.get(auto.runId);
    const step = kept?.steps.find((s) => s.kind === 'comment_post');
    if (
      kept?.status !== 'running' ||
      !step ||
      step.status !== 'pending' ||
      Date.parse(step.dueAt) <= now.getTime()
    )
      return { ok: false, message: TOO_LATE };
    if (kept.commentApprovedAt) return { ok: false, message: 'You already decided on this comment.' };
    const at = now.toISOString();
    run = {
      ...kept,
      comment,
      commentApprovedAt: at,
      commentDraft: undefined,
      steps: kept.steps.map((s) =>
        s.id === step.id && comment === null ? { ...s, status: 'skipped', note: 'left_out', ranAt: at } : s,
      ),
      updatedAt: at,
    };
    await db.warmups.put(run);
  } else {
    const r = await callApi('/warmups/comment', { warmupId: serverIdOf(auto.runId) ?? auto.runId, comment });
    if (!r.ok)
      return {
        ok: false,
        message:
          r.reason === 'signed_out'
            ? 'Sign in to Orbit again to save your comment.'
            : 'Could not save it. Try again.',
      };
    if (r.value.run) run = await keepRun(user.id, chat.personId, { ...r.value.run, id: auto.runId });
    if (!r.value.ok) {
      if (run) await applyWarmUpRuns(user.id, [run], now);
      return {
        ok: false,
        message:
          r.value.reason === 'decided'
            ? 'You already decided on this comment.'
            : r.value.reason === 'too_late'
              ? TOO_LATE
              : 'This warm-up is no longer running.',
      };
    }
  }
  if (run) await applyWarmUpRuns(user.id, [run], now);
  return { ok: true };
}

/** The run Orbit has under way (or last had) for a chat's warm-up. */
export async function runOfChat(chat: Pick<CoffeeChat, 'warmUp'>): Promise<WarmUpRun | undefined> {
  const id = chat.warmUp?.auto?.runId;
  return id ? db.warmups.get(id) : undefined;
}

/**
 * Stop a warm-up, at any time. One Orbit runs is stopped on the server first (nothing more is done on LinkedIn from
 * that moment); then the chat leaves the warm-up and goes back to "to contact", with what already ran kept on it. A
 * manual warm-up is simply dropped.
 */
export async function stopWarmUp(
  user: Pick<User, 'id'>,
  chatId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; message: string }> {
  const chat = await db.chats.get(chatId);
  if (!chat?.warmUp) return { ok: true };
  const auto = chat.warmUp.auto;
  if (auto?.status === 'running') {
    const run = await db.warmups.get(auto.runId);
    let stopped: WarmUpRun | undefined;
    // every run but the sample student's lives on the server: it is stopped there or it is not stopped (a browser
    // that is signed out of Orbit says so, and never pretends)
    if (!usesMockConnectors(user.id)) {
      const r = await callApi('/warmups/stop', { warmupId: serverIdOf(auto.runId) ?? auto.runId });
      if (!r.ok)
        return {
          ok: false,
          message:
            r.reason === 'signed_out' || r.reason === 'off'
              ? 'Sign in to Orbit to stop this warm-up. It is still running.'
              : 'Orbit could not stop the warm-up. Check your connection and try again.',
        };
      stopped = r.value.run;
    }
    const base = stopped ?? run;
    if (base) {
      const at = now.toISOString();
      const mine: WarmUpRun = {
        ...base,
        id: auto.runId,
        userId: user.id,
        personId: chat.personId,
        status: base.status === 'running' ? 'stopped' : base.status,
        stopReason: base.status === 'running' ? 'cancelled' : base.stopReason,
        finishedAt: base.finishedAt ?? at,
        steps: base.steps.map((s) =>
          s.status === 'pending' || s.status === 'running' ? { ...s, status: 'skipped', note: 'stopped' } : s,
        ),
      };
      await db.warmups.put(mine);
      // a run that finished or stopped for another reason while the tap was on its way is shown as it is
      const changed = await applyWarmUpRuns(user.id, [mine], now);
      if (mine.stopReason === 'cancelled' && changed.length) {
        await evaluateImmediateSuggestions(user.id, { chatId, personId: chat.personId }, now).catch(
          () => undefined,
        );
        return { ok: true };
      }
    }
  }
  const fresh = await db.chats.get(chatId);
  if (fresh?.stage === 'warming') {
    const cards = await db.suggestions
      .where('chatId')
      .equals(chatId)
      .filter((s) => s.kind === 'warm_up_engage')
      .toArray();
    await retireSuggestions(cards, 'warmup:stopped', now);
    await moveChat(user, fresh, 'identified', 'warmup:stopped');
  }
  return { ok: true };
}

/**
 * A card the student moved out of Warming up by hand (back to To contact, archived, or on to a later stage) while
 * Orbit was still running its warm-up: the run is stopped on the server too, so nothing more is done on LinkedIn for
 * someone the student has moved on from. Returns how many runs were stopped. The server reaches the same verdict on
 * its own once the card's new stage has synced; this does it at once.
 */
export async function stopMovedWarmUps(user: Pick<User, 'id'>, now = new Date()): Promise<number> {
  if (usesMockConnectors(user.id)) return 0;
  const moved = await db.chats
    .where('userId')
    .equals(user.id)
    .filter((c) => c.warmUp?.auto?.status === 'running' && (c.stage !== 'warming' || !!c.archivedAt))
    .toArray();
  let stopped = 0;
  for (const chat of moved) {
    const auto = chat.warmUp!.auto!;
    const r = await callApi('/warmups/stop', { warmupId: serverIdOf(auto.runId) ?? auto.runId });
    if (!r.ok) continue;
    const at = now.toISOString();
    const base = r.value.run ?? (await db.warmups.get(auto.runId));
    if (base) await db.warmups.put({ ...base, id: auto.runId, userId: user.id, personId: chat.personId });
    // the card stays where the student put it; its plan says the warm-up is over
    await db.chats.update(chat.id, {
      warmUp: {
        ...chat.warmUp!,
        auto: { ...auto, status: 'stopped', stopReason: base?.stopReason ?? 'cancelled', finishedAt: at },
      },
      updatedAt: at,
    });
    stopped++;
  }
  return stopped;
}

// ---- done: told once --------------------------------------------------------------------------------------------------

/** The warm-ups that finished and the student has not been told about yet. */
export async function warmUpsToTell(userId: string): Promise<WarmUpRun[]> {
  const runs = await db.warmups.where('userId').equals(userId).toArray();
  return runs.filter((r) => r.status === 'done' && !r.toldAt);
}

/**
 * Mark a finished warm-up as told (here at once, and on the server so no other device says it again), make its
 * "ready to message" card now, and leave a line in the notifications. Returns the words for the toast, and whether
 * something is left for the student to send (`toSend`: their message, or a request Orbit could not send); when the
 * request went there is nothing to write, and the toast leads to the plan instead.
 */
export async function tellWarmUpDone(
  user: Pick<User, 'id'>,
  run: WarmUpRun,
  now = new Date(),
): Promise<
  | { text: string; first: string; personId: string; chatId?: string; toSend: boolean; message: boolean }
  | undefined
> {
  const kept = await db.warmups.get(run.id);
  if (!kept || kept.toldAt) return undefined;
  await db.warmups.update(run.id, { toldAt: now.toISOString() });
  if (isServerUser(user.id) && !usesMockConnectors(user.id))
    void callApi('/warmups/told', { warmupId: serverIdOf(run.id) ?? run.id }).catch(() => undefined);
  const person = await db.people.get(run.personId);
  const first = person?.firstName || 'them';
  const ran = run.steps.filter((s) => s.status === 'done').length;
  await applyWarmUpRuns(user.id, [{ ...kept, toldAt: now.toISOString() }], now);
  const chat = await db.chats
    .where('personId')
    .equals(run.personId)
    .filter((c) => c.warmUp?.auto?.runId === run.id)
    .first();
  if (chat)
    await evaluateImmediateSuggestions(user.id, { chatId: chat.id, personId: run.personId }, now).catch(
      () => undefined,
    );
  // how it ended, in the server's own words (supabase/functions/_shared/warmup/warmup.ts): the request went, their
  // message is ready, or the request is theirs to send
  const last = run.steps
    .slice()
    .sort((a, b) => b.seq - a.seq)
    .find((s) => s.kind === 'connect' || s.kind === 'message');
  let title: string;
  let body: string;
  let toSend = true;
  if (last?.kind === 'connect' && last.status === 'done') {
    toSend = false;
    if (last.note === 'already_requested') {
      title = `Orbit finished the warm-up for ${first}.`;
      body = 'A connection request to them was already waiting.';
    } else if (last.note === 'request_unconfirmed') {
      title = `Check your request to ${first} on LinkedIn.`;
      body = 'LinkedIn did not confirm it. Orbit did not send it twice.';
    } else {
      title = `Orbit sent ${first} your connection request.`;
      body = run.followUp
        ? 'Your follow-up goes a few minutes after they accept.'
        : 'It went from your LinkedIn.';
    }
  } else if (last?.kind === 'connect') {
    title = `Orbit finished the warm-up for ${first}.`;
    body = 'LinkedIn did not take the request. You can send it yourself.';
  } else if (last?.kind === 'message') {
    // the message is theirs to send: it is put in Drafts now, so the line is true
    const full = person && chat ? await db.users.get(user.id) : undefined;
    if (full && person && !(await unsentDraftOf(person.id, 'outreach')))
      await draftMessage(full, person.id, 'outreach', 'linkedin', chat?.id, {}, { unattended: true }).catch(
        () => undefined,
      );
    title = `Your message to ${first} is ready.`;
    body = 'It is in Drafts for you to send.';
  } else {
    title =
      ran > 0 ? `Orbit finished the warm-up for ${first}.` : `Orbit could not run the warm-up for ${first}.`;
    body =
      ran > 0 ? 'Your connection request is ready to send.' : 'You can still send them a request without it.';
  }
  await notify(user.id, 'system', title, body, `/people/${run.personId}`);
  // a pop-up is one short line, and its button already says where to go; the notification has the rest
  const text = last?.kind === 'message' ? `Message to ${first} is ready.` : `${title} ${body}`;
  return {
    text,
    first,
    personId: run.personId,
    ...(chat ? { chatId: chat.id } : {}),
    toSend,
    message: last?.kind === 'message',
  };
}

// ---- the demo's simulated run -----------------------------------------------------------------------------------------

/**
 * The demo only: let the simulated runs catch up to `now`. Each step whose time has come is marked done at that time,
 * inside the same daily caps the server holds (a step over a cap waits); a run stops when its chat left the warm-up or
 * the person was hidden; a run with no step left is done. Returns how many runs changed.
 */
export async function tickDemoWarmUps(
  user: Pick<User, 'id' | 'timezone'>,
  now = new Date(),
  opts: { /** a step the demo was asked to run now, whatever the caps say */ force?: string } = {},
): Promise<number> {
  if (!usesMockConnectors(user.id)) return 0;
  const all = await db.warmups.where('userId').equals(user.id).toArray();
  const running = all.filter((r) => r.status === 'running');
  if (!running.length) return 0;
  const settings = await db.settings.get(user.id);
  const connected = await demoLinkedInConnected(user.id);
  const today = wallKey(now, user.timezone);
  const log: AutoActionLog[] = [];
  for (const r of all)
    for (const s of r.steps)
      if (s.status === 'done' && s.ranAt && wallKey(new Date(s.ranAt), user.timezone) === today)
        log.push({ kind: s.kind, at: s.ranAt, personId: r.personId, stepId: s.id });
  let changed = 0;
  for (const run of running) {
    const person = await db.people.get(run.personId);
    const chat = await db.chats
      .where('personId')
      .equals(run.personId)
      .filter((c) => c.warmUp?.auto?.runId === run.id)
      .first();
    const stop = (reason: string): WarmUpRun => ({
      ...run,
      status: 'stopped',
      stopReason: reason,
      finishedAt: now.toISOString(),
      steps: run.steps.map((s) =>
        s.status === 'pending' ? { ...s, status: 'skipped', note: 'stopped' } : s,
      ),
    });
    let next: WarmUpRun | undefined;
    if (!AUTO_WARMUP_ENABLED) next = stop('by_hand');
    else if (settings?.warmUpAuto === false) next = stop('setting_off');
    else if (!connected) next = stop('linkedin_disconnected');
    else if (!person || person.hiddenAt) next = stop('hidden');
    else if (person.doNotContact) next = stop('do_not_contact');
    else if (chat && chat.stage !== 'warming')
      next = stop(
        ['identified', 'archived'].includes(chat.stage) || chat.archivedAt
          ? 'cancelled'
          : ['outreach_sent', 'no_response', 'declined'].includes(chat.stage)
            ? 'messaged'
            : 'replied',
      );
    else {
      const steps = run.steps.map((s) => ({ ...s }));
      let moved = false;
      for (const s of steps.sort((a, b) => a.seq - b.seq)) {
        if (s.status !== 'pending' || Date.parse(s.dueAt) > now.getTime()) continue;
        // the comment goes only with the student's OK of its words: none by its time, and it is skipped
        if (s.kind === 'comment_post' && !run.comment) {
          s.status = 'skipped';
          s.note = run.commentApprovedAt ? 'left_out' : 'not_approved';
          s.ranAt = s.dueAt;
          moved = true;
          continue;
        }
        // a step whose day is today runs inside today's caps; one from an earlier day ran on its day
        const due = new Date(s.dueAt);
        if (wallKey(due, user.timezone) === today && s.id !== opts.force) {
          const v = warmUpCapVerdict({
            kind: s.kind,
            personId: run.personId,
            stepId: s.id,
            now: due,
            today: log,
          });
          if (!v.allowed) continue;
          log.push({ kind: s.kind, at: s.dueAt, personId: run.personId, stepId: s.id });
        }
        s.status = 'done';
        s.attempts = s.kind === 'message' ? 0 : 1;
        s.ranAt = s.dueAt;
        // the last step: the request went (simulated), or the message is the student's to send from Drafts
        if (s.kind === 'message') s.note = 'message_ready';
        moved = true;
      }
      if (moved) {
        const over = steps.every((s) => s.status !== 'pending');
        const last = steps.reduce((t, s) => (s.ranAt && s.ranAt > t ? s.ranAt : t), run.startedAt);
        next = { ...run, steps, ...(over ? { status: 'done' as const, finishedAt: last } : {}) };
      }
    }
    if (!next) continue;
    next.updatedAt = now.toISOString();
    await db.warmups.put(next);
    await applyWarmUpRuns(user.id, [next], now);
    await demoKeepFollowUp(user.id, run, next, chat?.id);
    changed++;
  }
  return changed;
}

/**
 * The demo only, as the server does when a run's request goes: the follow-up is kept as a draft that waits for the
 * accept, approved by the press of Warm up (or by the student's last edit of its words).
 */
async function demoKeepFollowUp(userId: string, was: WarmUpRun, now: WarmUpRun, chatId?: string) {
  const sentAt = (r: WarmUpRun) => r.steps.find((s) => s.kind === 'connect' && s.status === 'done')?.ranAt;
  const at = sentAt(now);
  const text = now.followUp?.trim();
  if (!at || sentAt(was) || !text) return;
  const rows = await db.outbound.where('personId').equals(now.personId).toArray();
  if (rows.some((o) => o.channel === 'linkedin' && o.error === DRAFT_AFTER_ACCEPT)) return;
  const person = await db.people.get(now.personId);
  await db.outbound.add({
    id: newId('out'),
    userId,
    personId: now.personId,
    ...(chatId ? { chatId } : {}),
    channel: 'linkedin',
    kind: 'bump',
    toLinkedinUrl: person?.linkedinUrl,
    bodyDraft: text,
    status: 'draft',
    error: DRAFT_AFTER_ACCEPT,
    afterAccept: { hash: afterAcceptHash(text), approvedAt: at },
    generatedBy: 'template',
    draftedAt: at,
    createdAt: at,
  });
}

/** The demo only: bring the next step of a simulated run to now, so the whole sequence can be watched in a minute. */
export async function demoRunNextStep(user: Pick<User, 'id' | 'timezone'>, runId: string, now = new Date()) {
  if (!usesMockConnectors(user.id)) return;
  const run = await db.warmups.get(runId);
  if (run?.status !== 'running') return;
  const next = run.steps
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .find((s) => s.status === 'pending');
  if (!next) return;
  await db.warmups.put({
    ...run,
    steps: run.steps.map((s) => (s.id === next.id ? { ...s, dueAt: now.toISOString() } : s)),
  });
  await tickDemoWarmUps(user, now, { force: next.id });
}
