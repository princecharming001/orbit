/**
 * How active someone is on LinkedIn, from one read of their recent posts: whether they post themselves, often and
 * lately. The verdict is kept on the person (`Person.linkedinActivity`) and holds for LINKEDIN_ACTIVITY.reuseDays, so
 * every page says the same thing without reading LinkedIn again.
 */
import type { LinkedinActivityMark, Person } from '../types';

export const LINKEDIN_ACTIVITY = {
  /** at least this many posts of their own (a repost counts only with words of their own on it) */
  minPosts: 2,
  /** in the last this many days */
  windowDays: 30,
  /** and the newest of them no older than this */
  newestWithinDays: 21,
  /** how long a verdict is kept before their posts are read again */
  reuseDays: 14,
} as const;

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
  const from = now.getTime() - LINKEDIN_ACTIVITY.windowDays * DAY_MS;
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
export function postsOften(posts: ActivityPost[], now: Date): boolean {
  const { count, newestAt } = ownRecentPosts(posts, now);
  if (count < LINKEDIN_ACTIVITY.minPosts || !newestAt) return false;
  return Date.parse(newestAt) >= now.getTime() - LINKEDIN_ACTIVITY.newestWithinDays * DAY_MS;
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
    verdict: postsOften(posts, now) ? 'active' : 'quiet',
    at: now.toISOString(),
    posts: count,
    ...(newestAt ? { newestAt } : {}),
    ...(quietForAYear(posts, now) ? { yearQuiet: true as const } : {}),
  };
}

/** Whether a stored verdict still holds (it is at most LINKEDIN_ACTIVITY.reuseDays old). */
export function activityMarkFresh(mark: LinkedinActivityMark | null | undefined, now: Date): boolean {
  if (!mark || (mark.verdict !== 'active' && mark.verdict !== 'quiet')) return false;
  const t = Date.parse(mark.at);
  return (
    Number.isFinite(t) &&
    now.getTime() - t < LINKEDIN_ACTIVITY.reuseDays * DAY_MS &&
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
