/**
 * Warm up in one press, from anywhere a warm-up starts (the person's page, the pipeline card, a company's people,
 * Find people, the morning brief, the chat). Nothing opens first and nothing asks for a second press: Orbit starts
 * running it at once, and the answer is plain words, never a server message:
 *
 *   started   "Warm-up started. The request goes tomorrow." Someone not active on LinkedIn lately gets no warm-up
 *             stages: "Not active on LinkedIn lately, so the request goes today."
 *   already   a run is under way for them: the plan opens
 *   by hand   Orbit cannot run it (LinkedIn is not connected, this is the local copy, "Run warm-ups for me" is off,
 *             or warm-ups are paused): the by-hand plan starts at once, the same two days, and the toast says
 *             "Connect LinkedIn and Orbit runs this for you" with Connect
 *   refused   the person blocked, hidden or gone, or Orbit could not start it after one quiet retry ("Retry")
 */
import {
  AUTO_WARMUP_ENABLED,
  autoDayLabel,
  buildWarmUpPlan,
  type CoffeeChat,
  type User,
  type WarmUpRun,
} from '@orbit/core';
import { db } from '../db/schema';
import { startWarmUpOrOutreach } from './brief';
import { liveValue } from './instant';
import { goAutoWarmUp, type StartOutcome } from './warmupAuto';
import { personNeedsRequest } from './warmupSend';

/** What the toast's one button does. */
export type NoticeAction = 'see_plan' | 'connect' | 'turn_on' | 'retry';

export interface WarmUpNotice {
  text: string;
  tone: 'good' | 'neutral' | 'bad';
  action?: NoticeAction;
}

export type OneClickResult =
  /** Orbit runs it (`already`: it was running before this click) */
  | { kind: 'started'; chat: CoffeeChat; run: WarmUpRun; already?: boolean; notice: WarmUpNotice }
  /** the hand-run warm-up started instead */
  | { kind: 'manual'; chat?: CoffeeChat; notice: WarmUpNotice }
  | { kind: 'refused'; notice: WarmUpNotice };

/** The people whose warm-up is being started right now, on whatever page it was pressed. */
export const warmUpsStarting = liveValue<ReadonlySet<string>>(new Set());

export const COULD_NOT_START = 'Could not start it. Try again.';
/** What every surface says where Orbit could run a warm-up but LinkedIn is not connected. */
export const CONNECT_LINE = 'Connect LinkedIn and Orbit runs this for you.';

/** "today", "tomorrow", "on Monday", "on Mon, Dec 14": the day the request goes. */
function whenWords(iso: string, now: Date, tz?: string): string {
  const day = autoDayLabel(iso, now, tz);
  return day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : `on ${day}`;
}

/** The toast for a run that started: when the request goes, and why it goes today for someone not active. */
export function startedNotice(
  run: WarmUpRun,
  _firstName: string,
  now = new Date(),
  tz?: string,
): WarmUpNotice {
  const send = run.steps.find((s) => s.kind === 'connect' || s.kind === 'message');
  const when = send ? whenWords(send.dueAt, now, tz) : undefined;
  const goes =
    send?.kind === 'message'
      ? `your message is ready ${when}`
      : when
        ? `the request goes ${when}`
        : undefined;
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  return {
    text: !goes
      ? 'Warm-up started. Orbit runs it from your LinkedIn.'
      : run.activity === 'quiet'
        ? `Not active on LinkedIn lately, so ${goes}.`
        : run.activity === 'unknown'
          ? `Could not read their posts, so ${goes}.`
          : `Warm-up started. ${cap(goes)}.`,
    tone: 'good',
    action: 'see_plan',
  };
}

/**
 * A refusal in plain words with its next step. `first` is the person's first name. Every reason Orbit's server or this
 * browser can give has a sentence here; nothing the server said is shown as it is.
 */
export function refusalNotice(outcome: Extract<StartOutcome, { ok: false }>, first: string): WarmUpNotice {
  const name = first.trim() || 'this person';
  switch (outcome.reason) {
    case 'not_connected':
    case 'sign_in':
      return { text: CONNECT_LINE, tone: 'neutral', action: 'connect' };
    case 'blocked':
      return {
        text: outcome.inTouch
          ? `You are already in touch with ${name}, so there is nothing to warm up.`
          : `${name} is hidden or marked do not contact, so Orbit will not warm up to them.`,
        tone: 'neutral',
      };
    case 'gone':
      return { text: `${name} is no longer in your list.`, tone: 'neutral' };
    case 'no_profile':
      return {
        text: `Orbit has no LinkedIn profile for ${name}, so there is nothing to warm up on.`,
        tone: 'neutral',
      };
    case 'signed_out':
      return { text: 'Sign in to Orbit again to start the warm-up.', tone: 'neutral' };
    case 'paused':
      return { text: 'Warm-ups are paused for now.', tone: 'neutral' };
    case 'off':
      return AUTO_WARMUP_ENABLED
        ? { text: 'Run warm-ups for me is off in Settings.', tone: 'neutral', action: 'turn_on' }
        : { text: 'The warm-up steps are yours to do.', tone: 'neutral' };
    default:
      // busy, unknown_person, unconfigured, running without a run, a network or server failure: after the quiet
      // retry, one sentence and a Retry
      return { text: COULD_NOT_START, tone: 'bad', action: 'retry' };
  }
}

/** The reasons Orbit will not run it now, for which the by-hand plan starts instead. */
const BY_HAND: ReadonlySet<string> = new Set(['off', 'paused', 'unconfigured', 'not_connected', 'sign_in']);

/**
 * The by-hand warm-up for this person: the same two days, ending with the connection request, the steps the
 * student's to do. One already under way is kept as it is.
 */
async function startByHand(user: User, personId: string, source: CoffeeChat['source'], now: Date) {
  const person = await db.people.get(personId);
  const chats = await db.chats.where('personId').equals(personId).toArray();
  const warming = chats.find((c) => c.stage === 'warming' && !!c.warmUp && !c.archivedAt);
  if (warming) return { chat: warming };
  if (!person?.linkedinSlug) return startWarmUpOrOutreach(user, personId, 'linkedin', source);
  return startWarmUpOrOutreach(user, personId, 'linkedin', source, {
    plan: buildWarmUpPlan(person.linkedinSlug, now, user.timezone, {
      needsRequest: await personNeedsRequest(personId),
    }),
  });
}

/**
 * The one press. `goAutoWarmUp` (engine/warmupAuto.ts) asks Orbit to make the plan and start running it; when Orbit
 * cannot run it (LinkedIn not connected, the setting off, warm-ups paused), the by-hand plan starts instead, so the
 * press still starts something, and the toast says how Orbit would run it.
 */
export async function startWarmUpOneClick(
  user: User,
  personId: string,
  source: CoffeeChat['source'] = 'manual',
  now = new Date(),
): Promise<OneClickResult> {
  const person = await db.people.get(personId);
  const first = person?.firstName ?? '';
  let r: StartOutcome;
  try {
    r = await goAutoWarmUp(user, personId, source, now);
  } catch {
    return { kind: 'refused', notice: { text: COULD_NOT_START, tone: 'bad', action: 'retry' } };
  }
  if (r.ok)
    return {
      kind: 'started',
      chat: r.chat,
      run: r.run,
      ...(r.already ? { already: true } : {}),
      notice: r.already
        ? {
            text: `Orbit is already running a warm-up for ${first || 'them'}.`,
            tone: 'neutral',
            action: 'see_plan',
          }
        : startedNotice(r.run, first, now, user.timezone),
    };
  if (BY_HAND.has(r.reason) && person && !person.doNotContact && !person.hiddenAt) {
    // Orbit cannot run it now: the student's own steps start, and the toast says why
    try {
      const m = await startByHand(user, personId, source, now);
      const started = 'Warm-up started. The steps are yours to do.';
      return {
        kind: 'manual',
        ...(m.chat ? { chat: m.chat } : {}),
        notice:
          r.reason === 'not_connected' || r.reason === 'sign_in'
            ? { text: `${started} ${CONNECT_LINE}`, tone: 'good', action: 'connect' }
            : r.reason === 'off' && AUTO_WARMUP_ENABLED
              ? { text: `${started} Run warm-ups for me is off.`, tone: 'good', action: 'turn_on' }
              : r.reason === 'paused'
                ? { text: `${started} Orbit has warm-ups paused for now.`, tone: 'good' }
                : { text: started, tone: 'good' },
      };
    } catch {
      return { kind: 'refused', notice: { text: COULD_NOT_START, tone: 'bad', action: 'retry' } };
    }
  }
  return { kind: 'refused', notice: refusalNotice(r, first) };
}

/**
 * "Run all": the by-hand warm-ups handed to Orbit in one press. Each becomes a run of its own, one after another;
 * Orbit's limits (core WARMUP_AUTO_CAPS) spread their steps over the days. It stops asking at the first answer that
 * would be the same for everyone (LinkedIn not connected, the setting off). Returns how many started.
 */
export async function runByHandWarmUps(
  user: User,
  chatIds: string[],
  now = new Date(),
): Promise<{ started: number; failed: number; notice: WarmUpNotice }> {
  let started = 0;
  let failed = 0;
  let stop: Extract<StartOutcome, { ok: false }> | undefined;
  for (const id of chatIds) {
    const chat = await db.chats.get(id);
    if (!chat || chat.stage !== 'warming' || !chat.warmUp) continue;
    if (stop) {
      failed++;
      continue;
    }
    let r: StartOutcome;
    try {
      r = await goAutoWarmUp(user, chat.personId, chat.source, now);
    } catch {
      failed++;
      continue;
    }
    if (r.ok) started++;
    else {
      failed++;
      if (BY_HAND.has(r.reason) || r.reason === 'signed_out') stop = r;
    }
  }
  const n = (k: number) => `${k} ${k === 1 ? 'warm-up' : 'warm-ups'}`;
  const notice: WarmUpNotice = stop
    ? refusalNotice(stop, '')
    : started === 0
      ? { text: COULD_NOT_START, tone: 'bad' }
      : {
          text: failed
            ? `Orbit is running ${n(started)}. ${failed} could not start yet.`
            : `Orbit is running ${n(started)}.`,
          tone: 'good',
        };
  return { started, failed, notice };
}
