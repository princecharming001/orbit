/**
 * The community inside a school group: forums by recruiting track, intro bounties, and the reputation (ELO) both feed.
 * One list for the browser and the server, so the tracks, the points and the levels are written once.
 *
 * ELO here is reputation, never money: a member starts at 1000, a helpful vote on a post mints a little, and a bounty
 * moves its reward from the one who asked to the one who helped. Paying for referrals breaks many companies' referral
 * policies and could cost students their offers, so nothing here is worth anything outside Orbit.
 */
import { todayKey } from '../util/ids';
import { dateText } from '../util/memo';

export const FORUM_TRACKS = [
  { id: 'banking', name: 'Banking', hint: 'Investment banking, S&T, ER' },
  { id: 'consulting', name: 'Consulting', hint: 'Strategy and management consulting' },
  { id: 'pm', name: 'Product', hint: 'Product management and design' },
  { id: 'software', name: 'Software', hint: 'Engineering, data and ML roles' },
  { id: 'vc', name: 'Venture', hint: 'VC, growth equity and PE' },
  { id: 'startups', name: 'Startups', hint: 'Early-stage companies and founders' },
  { id: 'research', name: 'Research', hint: 'Labs, PhDs and research roles' },
] as const;

export type ForumTrackId = (typeof FORUM_TRACKS)[number]['id'];
export const FORUM_TRACK_IDS: readonly ForumTrackId[] = FORUM_TRACKS.map((t) => t.id);

/** The one channel every post goes to while Orbit is small: no recruiting track, a company only if named. */
export const FORUM_CHANNEL = 'general';

export const forumTrack = (id: string | undefined | null) => FORUM_TRACKS.find((t) => t.id === id);

/** Where every member's ELO starts. */
export const ELO_START = 1000;
/** What a helpful vote on a post gives its author. */
export const ELO_HELPFUL = 2;
/** What a bounty is worth to the one asking, in play dollars: a sign of how much it matters, never paid or held. */
export const BOUNTY_MIN = 1;
export const BOUNTY_MAX = 50;
/** How long a bounty stands before it runs out. */
export const BOUNTY_DAYS = 21;
/** Open bounties one member may have at once, and posts a day. */
export const BOUNTIES_OPEN_MAX = 3;
export const POSTS_PER_DAY = 20;
export const POST_MAX = 1500;
export const ASK_MAX = 200;
/** The few words under a bounty: who is asking, and why. */
export const BOUNTY_BIO_MAX = 300;
/** The note a helper offers with, and the asker's word of thanks at the end. */
export const BOUNTY_NOTE_MAX = 200;
/** One message in a bounty's private chat, and how many a member may write a day. */
export const BOUNTY_MESSAGE_MAX = 1000;
export const BOUNTY_MESSAGES_PER_DAY = 60;
/** Members who may be helping with one bounty at once, and bounties one member may offer on a day. */
export const BOUNTY_CLAIMS_MAX = 8;
export const CLAIMS_PER_DAY = 10;
/** How many times the asker may keep a bounty open for another BOUNTY_DAYS. */
export const BOUNTY_EXTENDS_MAX = 2;
/** How long after it was done, or ran out, the asker may open a bounty again. */
export const REOPEN_DONE_DAYS = 7;
export const REOPEN_EXPIRED_DAYS = 14;
/** The furthest off a needed-by day may be, and how many days before it the label turns to a warning. */
export const NEEDED_BY_MAX_DAYS = 60;
export const NEEDED_SOON_DAYS = 3;
/** Emails about bounties one member gets a day, at most. */
export const BOUNTY_EMAILS_PER_DAY = 3;

/** The score at which a student reads as Trusted: it also earns the Connector medal. */
export const ELO_TRUSTED = 1050;

export type EloLevel = 'Member' | 'Regular' | 'Trusted' | 'Insider' | 'Pillar';

const LEVELS: readonly { at: number; name: EloLevel }[] = [
  { at: 1250, name: 'Pillar' },
  { at: 1120, name: 'Insider' },
  { at: ELO_TRUSTED, name: 'Trusted' },
  { at: 1010, name: 'Regular' },
  { at: 0, name: 'Member' },
];

/** The level a score reaches, like a Reddit flair: "Trusted". */
export function eloLevel(elo: number): EloLevel {
  return LEVELS.find((l) => elo >= l.at)!.name;
}

/** The next level and how many points away it is; undefined at the top. */
export function eloNext(elo: number): { name: EloLevel; away: number } | undefined {
  const next = [...LEVELS].reverse().find((l) => l.at > elo);
  return next ? { name: next.name, away: next.at - elo } : undefined;
}

// ---- forum ranking: one set of rules for the server, the browser and the tests ------------------------------------

/** How threads are listed: Hot (votes and replies, cooling with time), New (newest first), Top (most votes). */
export type ForumSort = 'hot' | 'new' | 'top';
export const FORUM_SORTS: readonly ForumSort[] = ['hot', 'new', 'top'];
/** How replies are listed under the first post: Top (best first, by confidence) or New. */
export type ReplySort = 'top' | 'new';

/** A post at or below this net score folds away, with a way to open it. */
export const COLLAPSE_AT = -3;
/** Reports from this many members hide a post. */
export const REPORTS_TO_HIDE = 3;
/** How much one reply counts toward a thread's heat, next to one vote. */
const REPLY_WEIGHT = 0.6;
/** How fast heat cools: higher means older threads fall faster. */
const GRAVITY = 1.4;

/**
 * A thread's heat, Hacker News style: its points over (hours since the last post + 2) to the power of the gravity.
 * Points are its net votes (never below zero) plus a little for each reply, plus one so a new thread starts warm.
 * A thread someone just answered rises; one nobody has touched for days sinks, however good it was.
 */
export function hotScore(t: { score: number; posts: number; lastPostAt: string | Date }, now: Date): number {
  const hours = Math.max(0, (now.getTime() - new Date(t.lastPostAt).getTime()) / 3_600_000);
  const points = Math.max(0, t.score) + REPLY_WEIGHT * Math.max(0, t.posts - 1) + 1;
  return points / (hours + 2) ** GRAVITY;
}

/**
 * The lower bound of the Wilson score interval at 95%: how good a post surely is, given its up and down votes. Two
 * ups and no downs ranks below forty ups and five downs, where a plain ratio would put it first.
 */
export function wilson(up: number, down: number): number {
  const n = up + down;
  if (!n) return 0;
  const z = 1.96;
  const p = up / n;
  return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / (1 + (z * z) / n);
}

type Ranked = { id: string; createdAt: string; score: number; up: number; down: number };

/** Threads in the order a sort asks for; ties go to the most recent activity. */
export function sortThreads<
  T extends { score: number; posts: number; lastPostAt: string; createdAt: string },
>(threads: readonly T[], sort: ForumSort, now: Date): T[] {
  const last = (t: T) => new Date(t.lastPostAt).getTime();
  const by: Record<ForumSort, (a: T, b: T) => number> = {
    hot: (a, b) => hotScore(b, now) - hotScore(a, now) || last(b) - last(a),
    new: (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    top: (a, b) => b.score - a.score || b.posts - a.posts || last(b) - last(a),
  };
  return [...threads].sort(by[sort]);
}

/**
 * A thread's posts as they are read: the first post on top, then the replies to it in the order asked (Top by
 * Wilson, New by time), each followed by the answers to it, oldest first, so a conversation reads down the page.
 */
export function orderPosts<T extends Ranked & { parentId: string | null }>(
  posts: readonly T[],
  sort: ReplySort,
): { post: T; depth: 0 | 1 }[] {
  if (!posts.length) return [];
  const time = (p: T) => new Date(p.createdAt).getTime();
  const byTime = [...posts].sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
  const first = byTime[0]!;
  const ids = new Set(posts.map((p) => p.id));
  // an answer whose post is gone (or is the first post) stands at the top level, like any reply
  const top = byTime.filter(
    (p) => p !== first && (!p.parentId || p.parentId === first.id || !ids.has(p.parentId)),
  );
  const answers = new Map<string, T[]>();
  for (const p of byTime)
    if (p !== first && p.parentId && p.parentId !== first.id && ids.has(p.parentId))
      answers.set(p.parentId, [...(answers.get(p.parentId) ?? []), p]);
  top.sort(
    sort === 'new'
      ? (a, b) => time(b) - time(a)
      : (a, b) => wilson(b.up, b.down) - wilson(a.up, a.down) || b.score - a.score || time(a) - time(b),
  );
  const out: { post: T; depth: 0 | 1 }[] = [{ post: first, depth: 0 }];
  for (const p of top) {
    out.push({ post: p, depth: 0 });
    for (const a of answers.get(p.id) ?? []) out.push({ post: a, depth: 1 });
  }
  return out;
}

// ---- bounties: the needed-by day and the order of the list ----------------------------------------------------------

const DAY_MS = 86_400_000;

/** A YYYY-MM-DD day as a count of days, or undefined for anything that is not a day on the calendar. */
function dayNumber(day: unknown): number | undefined {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const at = new Date(`${day}T00:00:00Z`);
  // the 30th of February is not a day: some engines roll it into March, some refuse it
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return undefined;
  return at.getTime() / DAY_MS;
}

/** Whole days from today to a day: 0 today, below zero once it passed. `tz` as in `neededWords`. */
function daysUntil(day: unknown, now: Date, tz?: string): number | undefined {
  const to = dayNumber(day);
  return to === undefined ? undefined : to - dayNumber(todayKey(now, tz))!;
}

/** The first and last day a bounty may be needed by, YYYY-MM-DD: today, and NEEDED_BY_MAX_DAYS on. */
export function neededByRange(now: Date, tz?: string): { min: string; max: string } {
  const min = todayKey(now, tz);
  const max = new Date((dayNumber(min)! + NEEDED_BY_MAX_DAYS) * DAY_MS).toISOString().slice(0, 10);
  return { min, max };
}

/**
 * Whether a bounty may be needed by this day: a real YYYY-MM-DD from today to NEEDED_BY_MAX_DAYS on, both included.
 * The server passes the student's own zone: their evening is already tomorrow in UTC, and today would be refused.
 */
export function validNeededBy(neededBy: unknown, now: Date, tz?: string): neededBy is string {
  const days = daysUntil(neededBy, now, tz);
  return days !== undefined && days >= 0 && days <= NEEDED_BY_MAX_DAYS;
}

export interface NeededWords {
  /** "by Fri", "by Jan 9", "today", "2 days left", "was by Jan 3" */
  label: string;
  /** today or less than NEEDED_SOON_DAYS off: shown as a warning */
  soon: boolean;
  /** the day is over: shown in grey */
  passed: boolean;
}

/**
 * When a bounty is needed, in a few words; undefined when no day was given. A weekday names only the coming week, so
 * the same weekday next week reads as a date. `tz` is an IANA zone; without one the day is the device's.
 */
export function neededWords(
  neededBy: string | null | undefined,
  now: Date,
  tz?: string,
): NeededWords | undefined {
  const days = daysUntil(neededBy, now, tz);
  if (days === undefined) return undefined;
  const at = new Date(`${neededBy}T00:00:00Z`);
  const date = dateText(at, 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  if (days < 0) return { label: `was by ${date}`, soon: false, passed: true };
  if (days === 0) return { label: 'today', soon: true, passed: false };
  if (days < NEEDED_SOON_DAYS)
    return { label: days === 1 ? '1 day left' : `${days} days left`, soon: true, passed: false };
  const weekday = dateText(at, 'en-US', { weekday: 'short', timeZone: 'UTC' });
  return { label: `by ${days < 7 ? weekday : date}`, soon: false, passed: false };
}

type Orderable = { id: string; status: string; neededBy?: string | null; createdAt: string };

/** Open first ('claimed' is an older word for open), then the ones that ended with nothing, then done. */
const endRank = (status: string) =>
  status === 'open' || status === 'claimed' ? 0 : status === 'done' ? 2 : 1;

/**
 * The order bounties are listed in, for Array.sort: open ones first, the soonest needed-by day that has not passed on
 * top, then the newest; done ones last. A day that passed counts as no day.
 */
export function bountyOrder(a: Orderable, b: Orderable, now: Date, tz?: string): number {
  const rank = endRank(a.status) - endRank(b.status);
  if (rank) return rank;
  if (!endRank(a.status)) {
    const due = (x: Orderable) => {
      const days = daysUntil(x.neededBy, now, tz);
      return days === undefined || days < 0 ? Number.MAX_SAFE_INTEGER : days;
    };
    const byDay = due(a) - due(b);
    if (byDay) return byDay;
  }
  return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || a.id.localeCompare(b.id);
}
