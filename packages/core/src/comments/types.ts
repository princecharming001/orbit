/**
 * Plan 46, Comments: the shapes every part shares. The browser, orbit-api, orbit-worker and the tests import these.
 *
 * A **post** is one public LinkedIn post that announces an early-career role. Orbit finds it, judges it with the free
 * rules (rules.ts), writes one comment for it, and posts that comment from the student's own LinkedIn when they tap Post.
 */

/** What the post asks of a reader. */
export const COMMENT_ASKS = ['dm', 'apply', 'refer', 'comment', 'none'] as const;
export type CommentAsk = (typeof COMMENT_ASKS)[number];

export const COMMENT_STATUSES = [
  'new',
  'ready',
  'posting',
  'posted',
  'skipped',
  'failed',
  'expired',
] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

/** Why a post was dropped before it reached the student, or skipped after. */
export const COMMENT_DROPS = [
  'candidate',
  'bait',
  'spam',
  'advice',
  'stale',
  'old',
  'crowded',
  'repost',
  'own',
  'short',
  'no_signal',
  'not_early_career',
  'company_page',
  'no_fit',
  'author_recent',
] as const;
export type CommentDrop = (typeof COMMENT_DROPS)[number];

/** A post as a search returned it, before any judging. */
export interface CommentCandidate {
  /** Unipile's social id: what a comment is sent to */
  postId: string;
  /** LinkedIn's numeric activity id, read from the URL or the id */
  activityId?: string;
  url?: string;
  text: string;
  /** ISO */
  at?: string;
  reactions?: number;
  comments?: number;
  isRepost: boolean;
  /** which search found it */
  query?: string;
  author: {
    id?: string;
    slug?: string;
    name?: string;
    headline?: string;
    url?: string;
    /** a company page, not a person */
    company?: boolean;
  };
}

/** What the free rules say about a post. */
export interface CommentVerdict {
  keep: boolean;
  /** 0 to 100, higher is better; 0 when dropped */
  score: number;
  drop?: CommentDrop;
  ask: CommentAsk;
  /** one line the card shows: what the post is asking for */
  summary: string;
  /** the author's company, read from their headline, when it says */
  company?: string;
  /** the author's role, read from their headline, when it says */
  role?: string;
  /** every signal that moved the score, for the owner and the tests */
  signals: Record<string, number | string | boolean>;
}

export interface CommentSettings {
  mode: 'review' | 'auto';
  dailyCap: number;
  paused: boolean;
  focus: string;
}

/** One post as the tab shows it. */
export interface CommentCard {
  id: string;
  status: CommentStatus;
  url?: string;
  author: { name: string; role?: string; company?: string; url?: string };
  ask: CommentAsk;
  summary: string;
  /** the post's own words, shown behind "Read the post" */
  body: string;
  /** ISO */
  postedAt?: string;
  reactions?: number;
  comments?: number;
  score: number;
  /** the drafted comment, or what was posted */
  draft?: string;
  /** why there is no draft */
  draftNote?: string;
  /** the exact words posted */
  final?: string;
  skipReason?: string;
  error?: string;
  /** auto mode: when it is due */
  dueAt?: string;
  postedAtOrbit?: string;
}

export interface CommentsListRequest {
  view?: 'ready' | 'posted' | 'skipped';
}
export interface CommentsListResponse {
  cards: CommentCard[];
  settings: CommentSettings;
  /** how many are ready, how many went out today, and what is left of today's allowance */
  counts: { ready: number; postedToday: number; leftToday: number; skipped: number; posted: number };
  /** the last look: when, and what stopped it, if anything */
  lastLook?: { at: string; found: number; kept: number; stopped?: string };
  /** LinkedIn is not connected, or needs a new sign-in */
  account?: 'not_connected' | 'sign_in';
}

export type CommentsActRequest =
  | { id: string; act: 'post'; text: string }
  | { id: string; act: 'skip' }
  | { id: string; act: 'restore' }
  /** the student pasted it into LinkedIn themselves */
  | { id: string; act: 'copied'; text: string };
export interface CommentsActResponse {
  card: CommentCard;
  /** a refusal in plain words: nothing was posted */
  problem?: string;
}

export interface CommentsSettingsRequest {
  mode?: 'review' | 'auto';
  paused?: boolean;
  focus?: string;
}
export interface CommentsSettingsResponse {
  settings: CommentSettings;
}

export interface CommentsLookResponse {
  started: boolean;
  /** why not: a look happened lately, or LinkedIn needs the student */
  problem?: string;
}
