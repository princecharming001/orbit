/**
 * Plan 46, Comments: what the tab asks the server and the plain words it shows. Every route is the signed-in student's
 * own; the feature is the owner's alone until it is launched (engine/features), so a student without it never gets here.
 */
import {
  COMMENT_MAX_CHARS,
  type CommentAsk,
  type CommentCard,
  type CommentsActRequest,
  commentProblems,
  commentWords,
} from '@orbit/core';
import { type ApiResult, callApi } from '../integrations/orbitApi';

export type CommentView = 'ready' | 'posted' | 'skipped';

export const commentsList = (view: CommentView) => callApi('/comments/list', { view });
export const commentsAct = (body: CommentsActRequest) => callApi('/comments/act', body);
export const commentsSettings = (patch: { mode?: 'review' | 'auto'; paused?: boolean; focus?: string }) =>
  callApi('/comments/settings', patch);
export const commentsLook = () => callApi('/comments/look', {});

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

/** One line under the ask when a comment alone may not be enough. */
export const ASK_NOTE: Partial<Record<CommentAsk, string>> = {
  dm: 'They asked for a DM too. A comment alone may not be enough.',
  refer: 'They offer referrals. A short message after the comment helps.',
};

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

/** "Product Manager at Stripe", "Recruiter", "Stripe", or nothing. */
export function whoLine(a: CommentCard['author']): string {
  if (a.role && a.company) return `${a.role} at ${a.company}`;
  return a.role ?? a.company ?? '';
}

/** Why a post has no draft, as one line above the empty box. */
export const NO_DRAFT_WORDS: Record<string, string> = {
  not_usable: 'Orbit could not write a comment for this one that it trusts. Write your own.',
  no_writer: 'The comment writer is off right now. Write your own.',
  writer_failed: 'The comment writer did not answer. Write your own.',
};

/** Why a card is in Skipped. */
export function skipWords(c: CommentCard): string {
  switch (c.skipReason) {
    case 'by_student':
      return 'You skipped this one.';
    case 'no_fit':
      return 'Nothing in your background fits this post, so Orbit left it out.';
    case 'old':
      return 'The post got too old to comment on.';
    case 'post_gone':
      return 'The post was taken down.';
    default:
      return 'Skipped.';
  }
}

/** What went wrong last time on a card, in plain words. */
export function errorWords(error: string | undefined): string {
  if (!error) return '';
  if (error === 'unsure')
    return 'LinkedIn did not answer last time. Orbit checks the post first, so nothing is posted twice.';
  return 'LinkedIn would not take that comment. Edit it and try again, or copy it and post it yourself.';
}

/** What is wrong with the words the student typed, if anything stops a post. */
export function blockingProblem(text: string): string | undefined {
  const t = text.trim();
  if (!t) return 'Write a comment first.';
  if (t.length > COMMENT_MAX_CHARS) return "That is over LinkedIn's length limit.";
  if (t.includes('{{')) return 'Take the double braces out.';
  return undefined;
}

/** A quiet note under the box about what a reader would not like in a comment. Never stops a post. */
export function softProblem(text: string, ask: CommentAsk): string | undefined {
  const t = text.trim();
  if (!t || commentWords(t) < 3) return undefined;
  const p = commentProblems(t, { ask }).filter((x) => x !== 'too short to say anything specific');
  return p[0] ? `This ${p[0]}.` : undefined;
}

/** The line under the title: what is waiting and what is left of today. */
export function statusLine(c: {
  ready: number;
  postedToday: number;
  leftToday: number;
  lastLookAt?: string;
  now?: Date;
}): string {
  const parts: string[] = [];
  parts.push(c.ready === 1 ? '1 ready' : `${c.ready} ready`);
  if (c.postedToday) parts.push(`${c.postedToday} posted today`);
  parts.push(c.leftToday === 0 ? 'none left today' : `${c.leftToday} left today`);
  const ago = c.lastLookAt ? agoShort(c.lastLookAt, c.now) : '';
  if (ago) parts.push(ago === 'Just now' ? 'looked just now' : `looked ${ago} ago`);
  return parts.join(', ');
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
