/**
 * Is a warm-up worth it for this person?
 *
 * A warm-up (a profile view, a like, then the connection request the next day) only helps with someone who is active
 * on LinkedIn: they post themselves, often and lately, so there is a post to like and they are there to notice. For
 * everyone else Orbit skips the warm-up stages: one profile view, then the request the same day.
 *
 * The facts come from the one read of their recent posts the run makes anyway (to pick a post to like). The verdict
 * is kept on the person (`Person.linkedinActivity`) and holds for WARMUP_ACTIVITY.reuseDays, so every surface says the
 * same thing without reading LinkedIn again. Every surface asks through the functions here:
 *
 *   warmUpWorthIt(posts, now)        the rule, on a list of posts
 *   linkedinActivityOf(person, now)  'active' | 'quiet' | 'unknown', from what is stored
 *   warmUpWorthOffering(person, now) true only when they are known to be active (unknown: not offered)
 *   warmUpPressLabel(person, now)    'Warm up', or 'Connect' when they are known to be quiet
 */
import type { LinkedinActivityMark, Person } from '../types';
import { WARMUP_ACTIVITY } from './auto';

export type LinkedinActivity = 'active' | 'quiet' | 'unknown';

/** One post as the rule reads it. */
export interface ActivityPost {
  /** ISO, when LinkedIn gave a date */
  at?: string | null;
  /** a repost of someone else's post */
  isRepost?: boolean;
  /** a repost they put words of their own on */
  ownWords?: boolean;
}

const DAY_MS = 86_400_000;

/** A post of their own: not a bare repost. A repost with their own words on it counts. */
const own = (p: ActivityPost) => !p.isRepost || p.ownWords === true;

/** Their own posts inside the window, and the newest of them. A post with no readable date is not counted. */
export function ownRecentPosts(posts: ActivityPost[], now: Date): { count: number; newestAt?: string } {
  const from = now.getTime() - WARMUP_ACTIVITY.windowDays * DAY_MS;
  let count = 0;
  let newest = Number.NaN;
  for (const p of posts) {
    if (!own(p)) continue;
    const t = p.at ? Date.parse(p.at) : Number.NaN;
    if (!Number.isFinite(t) || t < from || t > now.getTime() + DAY_MS) continue;
    count++;
    if (!(newest >= t)) newest = t;
  }
  return { count, ...(Number.isFinite(newest) ? { newestAt: new Date(newest).toISOString() } : {}) };
}

/**
 * The rule: at least two posts of their own in the last 30 days, the newest within 21 days. Reactions and bare
 * reposts do not count; no posts at all is not active.
 */
export function warmUpWorthIt(posts: ActivityPost[], now: Date): boolean {
  const { count, newestAt } = ownRecentPosts(posts, now);
  if (count < WARMUP_ACTIVITY.minPosts || !newestAt) return false;
  return Date.parse(newestAt) >= now.getTime() - WARMUP_ACTIVITY.newestWithinDays * DAY_MS;
}

/**
 * Nothing on their feed in the last year, a bare repost included: passing on someone else's post is still being there.
 * One with no readable date is not held against them.
 */
export function quietForAYear(posts: ActivityPost[], now: Date): boolean {
  const from = now.getTime() - 365 * DAY_MS;
  return !posts.some((p) => {
    const t = p.at ? Date.parse(p.at) : Number.NaN;
    return !Number.isFinite(t) || t >= from;
  });
}

/** The verdict to keep on the person after a read of their posts. */
export function linkedinActivityMark(posts: ActivityPost[], now: Date): LinkedinActivityMark {
  const { count, newestAt } = ownRecentPosts(posts, now);
  return {
    verdict: warmUpWorthIt(posts, now) ? 'active' : 'quiet',
    at: now.toISOString(),
    posts: count,
    ...(newestAt ? { newestAt } : {}),
    ...(quietForAYear(posts, now) ? { yearQuiet: true as const } : {}),
  };
}

/** Whether a stored verdict still holds (it is at most WARMUP_ACTIVITY.reuseDays old). */
export function activityMarkFresh(mark: LinkedinActivityMark | null | undefined, now: Date): boolean {
  if (!mark || (mark.verdict !== 'active' && mark.verdict !== 'quiet')) return false;
  const t = Date.parse(mark.at);
  return (
    Number.isFinite(t) &&
    now.getTime() - t < WARMUP_ACTIVITY.reuseDays * DAY_MS &&
    t <= now.getTime() + DAY_MS
  );
}

/** How active they are on LinkedIn, from what Orbit last read; `unknown` when it never read, or too long ago. */
export function linkedinActivityOf(
  person: Pick<Person, 'linkedinActivity'> | null | undefined,
  now: Date = new Date(),
): LinkedinActivity {
  const mark = person?.linkedinActivity;
  return activityMarkFresh(mark, now) ? mark!.verdict : 'unknown';
}

/** Whether to offer a warm-up before a connection request: only for someone known to be active. */
export function warmUpWorthOffering(
  person: Pick<Person, 'linkedinActivity'> | null | undefined,
  now: Date = new Date(),
): boolean {
  return linkedinActivityOf(person, now) === 'active';
}

/**
 * What the one press is called. It always does the right thing for the person (Orbit decides); it reads "Connect"
 * only where they are already known not to be active, since the request then goes the same day.
 */
export function warmUpPressLabel(
  person: Pick<Person, 'linkedinActivity'> | null | undefined,
  now: Date = new Date(),
): 'Warm up' | 'Connect' {
  return linkedinActivityOf(person, now) === 'quiet' ? 'Connect' : 'Warm up';
}
