/**
 * Start a warm-up in one click, from anywhere a warm-up starts (the person's page, the pipeline card, Discover, the
 * warm-up card on Drafts, the morning brief, the chat). There is no sheet to read first: the steps that post no words
 * (the profile view, the like) are scheduled at once, and the comment Orbit drafts waits for the student's OK on the
 * plan (components/WarmUpComment.tsx), so nothing is posted from their LinkedIn without their approval of the exact
 * words. The answer is always plain words with the next step, never a server message:
 *
 *   started   "Warm-up started. Orbit views Sean's profile today." (See plan)
 *   already   a run is under way for them: the plan opens
 *   by hand   "Run warm-ups for me" is off, warm-ups are paused, or Orbit cannot reach LinkedIn: the hand-run warm-up
 *             (reminders with links) starts at once, and the toast says so ("Turn on" when the setting is off)
 *   refused   LinkedIn not connected or signed out ("Connect"), the person blocked, hidden or gone, or Orbit could not
 *             start it after one quiet retry ("Retry")
 */
import { AUTO_WARMUP_ENABLED, autoDayLabel, type CoffeeChat, type User, type WarmUpRun } from '@orbit/core';
import { db } from '../db/schema';
import { startWarmUpOrOutreach } from './brief';
import { goAutoWarmUp, type StartOutcome } from './warmupAuto';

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

export const COULD_NOT_START = 'Could not start it. Try again.';

const possessive = (first: string) => (/s$/i.test(first) ? `${first}'` : `${first}'s`);

/** "today", "tomorrow", "on Monday", "on Mon, Dec 14": when the first step happens, after "Orbit views …'s profile". */
function whenWords(iso: string, now: Date, tz?: string): string {
  const day = autoDayLabel(iso, now, tz);
  return day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : `on ${day}`;
}

/** The toast for a run that started: what happens today (or on the first step's day). */
export function startedNotice(
  run: WarmUpRun,
  firstName: string,
  now = new Date(),
  tz?: string,
): WarmUpNotice {
  const view = run.steps.find((s) => s.kind === 'view_profile' && s.status === 'pending');
  const first = firstName.trim();
  return {
    text: view
      ? `Warm-up started. Orbit views ${first ? possessive(first) : 'their'} profile ${whenWords(view.dueAt, now, tz)}.`
      : 'Warm-up started. Orbit runs the steps from your LinkedIn.',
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
      return { text: 'Connect LinkedIn to let Orbit run warm-ups.', tone: 'neutral', action: 'connect' };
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
        : { text: 'Warm-up steps are yours to do, one a day in Drafts.', tone: 'neutral' };
    default:
      // busy, unknown_person, unconfigured, running without a run, a network or server failure: after the quiet
      // retry, one sentence and a Retry
      return { text: COULD_NOT_START, tone: 'bad', action: 'retry' };
  }
}

/**
 * The one click. `goAutoWarmUp` (engine/warmupAuto.ts) asks Orbit to make the plan and start it; when Orbit will not
 * run warm-ups now (the setting is off, or they are paused), the hand-run warm-up starts instead, so the click still
 * starts something.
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
  if (r.reason === 'off' || r.reason === 'paused' || r.reason === 'unconfigured') {
    // Orbit will not run it now: the student's own steps start, with reminders and links, and the toast says why
    try {
      const m = await startWarmUpOrOutreach(user, personId, 'linkedin', source);
      return {
        kind: 'manual',
        ...(m.chat ? { chat: m.chat } : {}),
        notice:
          r.reason === 'off' && !AUTO_WARMUP_ENABLED
            ? { text: 'Warm-up started. The steps are yours, one a day in Drafts.', tone: 'good' }
            : r.reason === 'off'
              ? {
                  text: 'Warm-up started. Automated warm-ups are off, so the steps are yours, one a day in Drafts.',
                  tone: 'good',
                  action: 'turn_on',
                }
              : {
                  text:
                    r.reason === 'paused'
                      ? 'Warm-up started. Warm-ups are paused for now, so the steps are yours, one a day in Drafts.'
                      : 'Warm-up started. Orbit cannot reach LinkedIn right now, so the steps are yours, one a day in Drafts.',
                  tone: 'good',
                },
      };
    } catch {
      return { kind: 'refused', notice: { text: COULD_NOT_START, tone: 'bad', action: 'retry' } };
    }
  }
  return { kind: 'refused', notice: refusalNotice(r, first) };
}
