/**
 * The first time a student sees their ELO in the morning brief: a few slides that say what it is, what moves it, and
 * the ranks there are to climb, one rank a slide from theirs to the last. Every number comes from the scoring itself
 * (core profile/elo.ts) at this student's score, so a slide can never promise what a message does not pay.
 */
import type { User, UserSettings } from '@orbit/core';
import { ELO_LEVELS, eloAtMost, eloLevelOf, inNewDays, QUIET_DAYS } from '@orbit/core/profile';
import { DEMO_USER_ID } from '../engine/demoUser';

/** Kept with the other first-run notes the student is done with (`settings.dismissedHints`). */
export const ELO_INTRO_HINT = 'elo-intro';

export interface EloIntroStep {
  /** index in ELO_LEVELS */
  rank: number;
  /** the big number */
  value: number;
  title: string;
  text: string;
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];

export function eloIntroSteps(elo: number, isNew: boolean): EloIntroStep[] {
  const last = ELO_LEVELS.length - 1;
  const mine = ELO_LEVELS.findIndex((l) => l.name === eloLevelOf(elo).name);
  const costs = ELO_LEVELS.findIndex((l) => l.quiet > 0);
  const most = eloAtMost(elo, isNew);
  const weeks = Math.round(QUIET_DAYS / 7);
  const name = (k: number) => ELO_LEVELS[k]!.name;
  const at = (rank: number, title: string, text: string): EloIntroStep => ({
    rank,
    value: rank === mine ? elo : ELO_LEVELS[rank]!.floor,
    title,
    text,
  });
  const talk = [
    'Talk to people, go further',
    `First message up to +${most.message}. Reply up to +${most.reply}. Call up to +${most.call}.`,
  ] as const;
  const silence = ['No reply? No problem', 'You never lose points for it.'] as const;
  const keep = [
    'From here, keep moving',
    `${cap(WORDS[weeks] ?? String(weeks))} quiet weeks and it starts to slip.`,
  ] as const;
  const between = ELO_LEVELS.slice(last - 1).map((l, k) => `${name(last - 1 + k)} at ${l.floor}.`);

  const steps = [
    at(
      mine,
      'This is your ELO',
      `How your networking is going, in one number. ${
        mine === 0 ? `The climb starts here, on the ${name(0)}.` : `You're already at ${name(mine)}.`
      }`,
    ),
  ];
  // nothing left to climb: their number says it
  if (mine === last) return steps;
  // one rank a slide: what moves it first, then (at the first rank where it is true) what going quiet costs
  const todo: (readonly [title: string, text: string])[] = [talk, silence];
  for (let rank = mine + 1; rank < last; rank++) {
    if (rank === costs) steps.push(at(rank, ...keep));
    else if (todo.length) steps.push(at(rank, ...todo.shift()!));
  }
  steps.push(at(last, 'How far will you get?', between.join(' ')));
  return steps;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Whether this student's ELO still needs introducing: never shown before, and they are new or this is their first
 * brief. Someone who has been reading their ELO for weeks is not told what it is. The demo skips it, and so does a
 * browser driven by tests unless the test asks (`__ORBIT_ELO_INTRO__ = 'on'`).
 */
export function wantsEloIntro(
  user: Pick<User, 'id' | 'createdAt'>,
  settings: Pick<UserSettings, 'dismissedHints' | 'morningSeenOn'> | undefined,
  now: Date,
): boolean {
  if (settings?.dismissedHints?.includes(ELO_INTRO_HINT)) return false;
  const asked = (globalThis as { __ORBIT_ELO_INTRO__?: unknown }).__ORBIT_ELO_INTRO__ === 'on';
  if (asked) return true;
  const automated =
    (typeof navigator !== 'undefined' && !!navigator.webdriver) || import.meta.env.MODE === 'test';
  if (automated || user.id === DEMO_USER_ID) return false;
  return !settings?.morningSeenOn || inNewDays(user.createdAt, now);
}
