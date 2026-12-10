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
  /** the student pressed Send: shown as sent, posted a few seconds later behind the scenes (spaced 13 to 17 s) */
  'queued',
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
  'not_there',
  'not_english',
  'no_author',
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
  /** the target company the search was filtered on (LinkedIn's author company filter), when it was */
  viaTarget?: string;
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
  /** someone hiring, or someone at a company the student wants talking about their work */
  kind?: 'hiring' | 'insider';
  /** every signal that moved the score, for the owner and the tests */
  signals: Record<string, number | string | boolean>;
}

export interface CommentSettings {
  mode: 'review' | 'auto';
  /** at most this many comments a day in auto mode (1 to COMMENT_CAPS.perDay; the safe allowance still holds) */
  dailyCap: number;
  paused: boolean;
  /** the entries joined with ", " (focus.ts), '' when none */
  focus: string;
  /** the student has set their focus themselves at least once, so Orbit never fills it in for them again */
  focusSet?: boolean;
}

/** The private message to a post's author, when the student sent one or tried to. */
export interface CommentDm {
  /** sent: it went; queued: LinkedIn was busy and Orbit sends it shortly; failed: it did not go */
  status: 'sent' | 'queued' | 'failed';
  text?: string;
  /** ISO, when it went */
  at?: string;
  /** a failure in plain words */
  problem?: string;
}

/** One post as the tab shows it. */
export interface CommentCard {
  id: string;
  status: CommentStatus;
  url?: string;
  author: {
    name: string;
    role?: string;
    company?: string;
    url?: string;
    /** their LinkedIn headline as written, what LinkedIn shows under the name */
    headline?: string;
    /** their photo, when the search gave one */
    photo?: string;
  };
  /** the post's own pictures and video covers, in order (at most COMMENT_MEDIA_MAX) */
  media?: CommentMedia[];
  /** what kind of post it is: someone hiring, or someone at a company the student wants, talking about their work */
  kind?: 'hiring' | 'insider';
  ask: CommentAsk;
  /** a recruiter's event for students (a fair, an info session, a coffee chat) */
  event?: boolean;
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
  /** the student's own focus words this post matched, as they wrote them (a reason it is in the feed) */
  matched?: string;
  /** a private message to the author, drafted with the comment (at most COMMENT_DM_MAX_CHARS) */
  dmDraft?: string;
  /** the message to the author, once the student sent it */
  dm?: CommentDm;
}

/** A picture on a post, or the cover of its video. */
export interface CommentMedia {
  type: 'image' | 'video';
  /** https only */
  url: string;
  width?: number;
  height?: number;
}
export const COMMENT_MEDIA_MAX = 4;

/**
 * `feed` (the tab): every post with a drafted comment that is still waiting, best first, a page at a time; pass the
 * last answer's `nextCursor` for the next page. The other views are the older tabs, kept for older clients.
 */
export interface CommentsListRequest {
  view?: 'feed' | 'ready' | 'posted' | 'skipped';
  cursor?: string;
  /** a page of the feed, 1 to 30 (12 when left out) */
  limit?: number;
}
export interface CommentsListResponse {
  cards: CommentCard[];
  settings: CommentSettings;
  /** how many are ready, how many went out today, and what is left of today's allowance */
  counts: {
    ready: number;
    /** waiting with a drafted comment: what the feed can still show */
    drafted: number;
    postedToday: number;
    leftToday: number;
    skipped: number;
    posted: number;
  };
  /** the feed: there is more after this page */
  nextCursor?: string;
  /** the feed ran out of drafted posts: the next ones are being written (or a look started), ask again shortly */
  refilling?: boolean;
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
  | { id: string; act: 'copied'; text: string }
  /** a private message to the post's author, from the student's own LinkedIn; on success they join the pipeline */
  | { id: string; act: 'dm'; text: string }
  /** another version of the drafted comment, written the way `style` says; `text` is the comment as it stands now */
  | { id: string; act: 'redraft'; style: CommentRedraftStyle; text?: string };

/** The one-tap ways to rewrite a drafted comment. */
export const COMMENT_REDRAFT_STYLES = ['shorter', 'warmer', 'question', 'fresh'] as const;
export type CommentRedraftStyle = (typeof COMMENT_REDRAFT_STYLES)[number];
/** How many rewrites one student may ask for in an hour (each is one call to the writer). */
export const COMMENT_REDRAFTS_PER_HOUR = 30;
export interface CommentsActResponse {
  card: CommentCard;
  /** a refusal in plain words: nothing was posted */
  problem?: string;
}

export interface CommentsSettingsRequest {
  mode?: 'review' | 'auto';
  paused?: boolean;
  focus?: string;
  dailyCap?: number;
}
export interface CommentsSettingsResponse {
  settings: CommentSettings;
}

/** `/comments/more`: the feed reached its end. Drafts the next few posts found, or starts a look when none are left. */
export interface CommentsMoreResponse {
  /** posts drafted just now, ready to add to the end of the feed */
  cards: CommentCard[];
  /** a look started for new posts (nothing was left to draft) */
  looking: boolean;
}

export interface CommentsLookResponse {
  started: boolean;
  /** why not: a look happened lately, or LinkedIn needs the student */
  problem?: string;
}
