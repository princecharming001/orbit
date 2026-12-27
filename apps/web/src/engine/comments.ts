/**
 * Plan 46, Comments: what the tab asks the server and the plain words it shows. Every route is the signed-in student's
 * own; the feature is the owner's alone until it is launched (engine/features), so a student without it never gets here.
 *
 * The tab is one feed: posts with a comment already written, a page at a time (`commentsFeed`), each sent with one tap.
 */
import {
  COMMENT_DM_MAX_CHARS,
  COMMENT_MAX_CHARS,
  type CommentAsk,
  type CommentCard,
  type CommentRedraftStyle,
  type CommentStatus,
  type CommentsActRequest,
  commentProblems,
  commentWords,
  type FocusProblem,
  focusFromProfile,
  focusProblem,
  focusProblemWords,
  linkedInSlug,
  type RecruitingGoals,
  type TargetCompany,
  type User,
} from '@orbit/core';
import { db } from '../db/schema';
import { type ApiResult, callApi } from '../integrations/orbitApi';
import type { Suggestion } from '../ui/Suggest';
import { talkedAlready } from './relationship';

/** A page of the feed, after `cursor` (the last page's nextCursor) when there is one. */
export const commentsFeed = (cursor?: string, limit = 10) =>
  callApi('/comments/list', { view: 'feed', limit, ...(cursor ? { cursor } : {}) });
/** The sent or skipped posts, newest first (the server keeps the last 60 of each). */
export const commentsList = (view: 'posted' | 'skipped') => callApi('/comments/list', { view });
export const commentsAct = (body: CommentsActRequest) => callApi('/comments/act', body);
export const commentsSettings = (patch: {
  mode?: 'review' | 'auto';
  paused?: boolean;
  focus?: string;
  dailyCap?: number;
}) => callApi('/comments/settings', patch);
export const commentsLook = () => callApi('/comments/look', {});
/** The end of the feed: the next few posts drafted now, or a look started (`looking`) when none are left. */
export const commentsMore = () => callApi('/comments/more', {});

/**
 * Sent, as the student sees it. A comment waiting a few seconds to go out (`queued`) reads exactly like one that went:
 * the same words, the same look, counted the same.
 */
export const isSent = (status: CommentStatus) => status === 'posted' || status === 'queued';

/** The feed asks for a new look when fewer drafted posts than this are left to show. */
export const FEED_LOW = 4;

/** A failed call in the words the student reads. */
export function failureWords(r: Extract<ApiResult<unknown>, { ok: false }>): string {
  if (r.reason === 'network') return "Orbit's server could not be reached. Try again in a moment.";
  if (r.reason === 'signed_out') return 'Your Orbit session ended. Sign in with Google again.';
  return r.message && r.message.length < 160 ? r.message : 'That did not work. Try again.';
}

/** What the post asks of a reader, in two or three words. Nothing for a post that asks nothing. */
export const ASK_WORDS: Record<CommentAsk, string> = {
  dm: 'Wants a DM',
  refer: 'Can refer you',
  apply: 'Apply link',
  comment: 'Asks for a comment',
  none: '',
};

/** The kinds of post the feed can be narrowed to, in the order the chips show them. */
export const FEED_KINDS = [
  { key: 'all', label: 'All' },
  { key: 'comment', label: 'Asks for a comment' },
  { key: 'dm', label: 'Wants a DM' },
  { key: 'apply', label: 'Apply link' },
  { key: 'refer', label: 'Can refer' },
  { key: 'event', label: 'Events' },
  { key: 'insider', label: 'At your companies' },
] as const;
export type FeedKind = (typeof FEED_KINDS)[number]['key'];

/** How recent a post must be to show. */
export const FEED_TIMES = [
  { key: 'any', label: 'Any time', short: 'Any time', hours: 0 },
  { key: 'day', label: 'Past 24 hours', short: '24 hours', hours: 24 },
  { key: 'days3', label: 'Past 3 days', short: '3 days', hours: 72 },
] as const;
export type FeedTime = (typeof FEED_TIMES)[number]['key'];

/** Whether a post is one of a kind the student picked. */
export function isKind(card: CommentCard, kind: FeedKind): boolean {
  if (kind === 'all') return true;
  if (kind === 'event') return !!card.event;
  if (kind === 'insider') return card.kind === 'insider';
  return card.ask === kind;
}

/** Whether a post is as recent as the student asked (a post with no date always shows). */
export function isRecent(card: CommentCard, time: FeedTime, now = new Date()): boolean {
  const hours = FEED_TIMES.find((t) => t.key === time)?.hours ?? 0;
  if (!hours) return true;
  const at = Date.parse(card.postedAt ?? '');
  if (Number.isNaN(at)) return true;
  return now.getTime() - at <= hours * 3_600_000;
}

/** "2h", "3d": how long ago, short enough for the corner of a card. */
export function agoShort(iso: string | undefined, now = new Date()): string {
  const at = Date.parse(iso ?? '');
  if (!at) return '';
  const mins = Math.max(0, Math.round((now.getTime() - at) / 60_000));
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** What LinkedIn shows under the name: their own headline, else "Product Manager at Stripe", "Recruiter", or nothing. */
export function whoLine(a: CommentCard['author']): string {
  if (a.headline) return a.headline;
  if (a.role && a.company) return `${a.role} at ${a.company}`;
  return a.role ?? a.company ?? '';
}

/** The first word of a name, for "Message Maya". */
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

/**
 * The post's words as the card first shows them: whole when short, else cut at a word near `max` characters or after
 * `lines` lines, whichever comes first, as LinkedIn does before "see more". `cut` says whether anything was left out.
 */
export function postPreview(body: string, max = 280, lines = 4): { text: string; cut: boolean } {
  const t = body.trim();
  const rows = t.split('\n');
  let text = rows.length > lines ? rows.slice(0, lines).join('\n') : t;
  if (text.length > max) {
    const at = text.lastIndexOf(' ', max);
    text = text.slice(0, at > max * 0.6 ? at : max);
  }
  if (text === t) return { text: t, cut: false };
  // the cut end loses a trailing comma or full stop, since "..." follows it
  return { text: text.replace(/[\s,.;:]+$/, ''), cut: true };
}

/** What went wrong last time on a card, in plain words. */
export function errorWords(error: string | undefined): string {
  if (!error) return '';
  // a sent comment the server held back before it went: its reason, already in plain words
  if (error.startsWith('held:')) return error.slice('held:'.length).trim() || 'Orbit held this comment back.';
  if (error === 'unsure')
    return 'LinkedIn did not answer last time. Orbit checks the post first, so nothing is posted twice.';
  return 'LinkedIn would not take that comment. Edit it and try again.';
}

/** What is wrong with the words the student typed, if anything stops a send. */
export function blockingProblem(text: string): string | undefined {
  const t = text.trim();
  if (!t) return 'Write a comment first.';
  if (t.length > COMMENT_MAX_CHARS) return "That is over LinkedIn's length limit.";
  if (t.includes('{{')) return 'Take the double braces out.';
  return undefined;
}

/** What stops a message to the author, if anything. */
export function dmBlockingProblem(text: string): string | undefined {
  const t = text.trim();
  if (!t) return 'Write a message first.';
  if (t.length > COMMENT_DM_MAX_CHARS) return 'LinkedIn takes 300 characters with a connection request.';
  if (t.includes('{{')) return 'Take the double braces out.';
  return undefined;
}

/**
 * A plain message when the writer gave none: who they are by first name and what the post is about, nothing made up.
 * The student reads it before it goes, like every message.
 */
export function dmFallback(card: CommentCard, known = false): string {
  const first = firstName(card.author.name);
  const hi = first && first !== 'Someone' ? `Hi ${first}, ` : 'Hi, ';
  // someone the student already talks to is written to as that
  if (known)
    return `${hi}just saw your post about the opening on your team. Would love to hear more about it.`;
  return `${hi}I saw your post about the opening on your team. I would like to learn more about it. Would you be open to a short chat?`;
}

/** Whether the student already talks to the author of a post, from what this browser holds. */
export async function knowsAuthor(card: CommentCard): Promise<boolean> {
  const slug = linkedInSlug(card.author.url);
  if (!slug) return false;
  const person = await db.people.where('linkedinSlug').equals(slug).first();
  return !!person && talkedAlready(person.userId, person);
}

/** A quiet note under the box about what a reader would not like in a comment. Never stops a send. */
export function softProblem(text: string, ask: CommentAsk): string | undefined {
  const t = text.trim();
  if (!t || commentWords(t) < 3) return undefined;
  const p = commentProblems(t, { ask }).filter((x) => x !== 'too short to say anything specific');
  return p[0] ? `This ${p[0]}.` : undefined;
}

/** The time a card is due in auto mode: "11:40 AM". */
export function dueWords(iso: string | undefined): string {
  const at = Date.parse(iso ?? '');
  if (!at) return '';
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Why the last look found nothing, when it was stopped. */
export function stoppedWords(stopped: string | undefined): string {
  switch (stopped) {
    case 'paused':
      return 'Comments is paused.';
    case 'account':
      return 'LinkedIn needs you before Orbit can look.';
    case 'budget':
      return 'Orbit has looked enough for today. It looks again tomorrow.';
    case 'rate_limited':
      return 'LinkedIn asked Orbit to slow down. It tries again later.';
    case 'switch':
      return 'LinkedIn actions are paused for now.';
    case 'unconfigured':
      return 'LinkedIn is not set up on this copy of Orbit.';
    case 'no_answer':
      return 'LinkedIn did not answer. Orbit tries again later.';
    default:
      return '';
  }
}

// ---- the focus -------------------------------------------------------------------------------------------------

/** A focus entry the student typed: the gentle line that turns it away, or undefined when it is fine. */
export function focusCheck(entry: string, chosen: readonly string[]): string | undefined {
  const p: FocusProblem | undefined = focusProblem(entry, chosen);
  return p ? focusProblemWords(p) : undefined;
}

/** The focus Orbit starts a student on: what they told it in setup (core comments/focus.ts). */
export function profileFocus(
  user: Pick<User, 'school' | 'majors' | 'currentCity' | 'homeCity'> | undefined,
  goals:
    | Pick<RecruitingGoals, 'targetRoles' | 'targetFunctions' | 'targetIndustries' | 'targetLocations'>
    | undefined,
  companies: Pick<TargetCompany, 'nameRaw' | 'priority'>[],
): string[] {
  return focusFromProfile({
    roles: goals?.targetRoles,
    functions: goals?.targetFunctions,
    industries: goals?.targetIndustries,
    locations: goals?.targetLocations,
    companies: [...companies].sort((a, b) => a.priority - b.priority).map((c) => c.nameRaw),
    city: user?.currentCity ?? user?.homeCity,
    school: user?.school,
    majors: user?.majors,
  });
}

/** Fields, roles, industries and cities students most often look for, offered as they type. */
export const FOCUS_SUGGESTIONS: readonly string[] = [
  // fields and roles
  'Software engineering',
  'Machine learning',
  'Data science',
  'Data analytics',
  'Product management',
  'Product design',
  'UX research',
  'Investment banking',
  'Private equity',
  'Venture capital',
  'Consulting',
  'Strategy',
  'Marketing',
  'Growth',
  'Sales',
  'Business development',
  'Operations',
  'Finance',
  'Accounting',
  'Quantitative trading',
  'Quantitative research',
  'Research',
  'Policy',
  'Law',
  'Journalism',
  'Communications',
  'Recruiting',
  'Hardware engineering',
  'Electrical engineering',
  'Mechanical engineering',
  'Robotics',
  'Cybersecurity',
  'Cloud infrastructure',
  'DevOps',
  'Mobile development',
  'Frontend engineering',
  'Biotech research',
  // industries
  'Fintech',
  'Healthcare',
  'Climate tech',
  'Energy',
  'Edtech',
  'Gaming',
  'Media',
  'Entertainment',
  'Fashion',
  'Consumer goods',
  'Retail',
  'E-commerce',
  'Aerospace',
  'Automotive',
  'Real estate',
  'Nonprofit',
  'Government',
  'Startups',
  'AI startups',
  'Big tech',
  // cities
  'New York',
  'San Francisco',
  'Bay Area',
  'Seattle',
  'Boston',
  'Los Angeles',
  'Chicago',
  'Austin',
  'Washington DC',
  'Atlanta',
  'Denver',
  'Miami',
  'Toronto',
  'London',
  'Remote',
];

/**
 * Suggestions for what is typed: the student's own targets first (their companies, roles and places), then the list
 * above; ones starting with the words typed before ones that only contain them. Nothing already chosen.
 */
export function focusSuggestions(q: string, own: readonly string[], chosen: readonly string[]): Suggestion[] {
  const query = q.trim().toLowerCase();
  const taken = new Set(chosen.map((c) => c.toLowerCase()));
  const seen = new Set<string>();
  const pool = [...own, ...FOCUS_SUGGESTIONS].filter((v) => {
    const k = v.toLowerCase();
    if (taken.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!query)
    return own
      .filter((v) => !taken.has(v.toLowerCase()))
      .slice(0, 6)
      .map((value) => ({ value }));
  const starts = pool.filter((v) => v.toLowerCase().startsWith(query));
  const words = pool.filter(
    (v) =>
      !starts.includes(v) &&
      v
        .toLowerCase()
        .split(/\s+/)
        .some((w) => w.startsWith(query)),
  );
  const has = pool.filter(
    (v) => !starts.includes(v) && !words.includes(v) && v.toLowerCase().includes(query),
  );
  return [...starts, ...words, ...has].slice(0, 8).map((value) => ({ value }));
}

/** The one-tap rewrites under a drafted comment, in the order shown. */
export const REDRAFT_LABELS: Record<CommentRedraftStyle, string> = {
  shorter: 'Shorter',
  warmer: 'Warmer',
  question: 'Ask a question',
  fresh: 'New version',
};

/** A post with this many comments or fewer is still early: a comment now is near the top. */
export const EARLY_COMMENTS = 10;
/** A post this many hours old or newer is fresh. */
export const FRESH_HOURS = 6;

/** One reason a post is in the feed, as a small chip on its card. */
export interface WhyChip {
  key: 'kind' | 'early' | 'fresh' | 'matched';
  text: string;
  tone: 'accent' | 'neutral' | 'good';
}

/**
 * Why this post is worth a comment, in two or three short chips (where the author works is already in the headline):
 * that it is a hiring post, that few people have commented yet, that it went up in the last few hours, and the
 * student's own focus words it matched. Only what the card truly says; nothing is guessed.
 */
export function whyChips(card: CommentCard, now = new Date()): WhyChip[] {
  const out: WhyChip[] = [];
  if (card.kind === 'hiring') out.push({ key: 'kind', text: 'Hiring', tone: 'neutral' });
  const age = card.postedAt ? (now.getTime() - Date.parse(card.postedAt)) / 3_600_000 : Number.NaN;
  if (age >= 0 && age <= FRESH_HOURS) out.push({ key: 'fresh', text: 'Fresh', tone: 'good' });
  if (card.comments !== undefined && card.comments <= EARLY_COMMENTS)
    out.push({
      key: 'early',
      text:
        card.comments === 0
          ? 'No comments yet'
          : `Only ${card.comments} comment${card.comments === 1 ? '' : 's'}`,
      tone: 'good',
    });
  if (card.matched) out.push({ key: 'matched', text: `Matches ${card.matched}`, tone: 'neutral' });
  return out.slice(0, 4);
}

/** "12 words": the length of a comment, for the corner of the box. */
export function wordCount(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

/** "Checked 20 min ago": when the last look ran, in a few words. */
export function checkedWords(iso: string | undefined, now = new Date()): string {
  const at = Date.parse(iso ?? '');
  if (!at) return 'Not checked yet';
  const mins = Math.max(0, Math.round((now.getTime() - at) / 60_000));
  if (mins < 2) return 'Checked just now';
  if (mins < 60) return `Checked ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Checked ${hours}h ago`;
  return `Checked ${Math.round(hours / 24)}d ago`;
}
