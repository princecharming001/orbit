/**
 * Plan 46: the one comment under a hiring post. Written by the mid model from the post, the author and the student's own
 * lines, in the student's voice. It may answer SKIP when nothing the student has said fits the post: a comment that
 * invents a fact is worse than none. Every draft is checked (core comments/checks.ts) and refused when it breaks a rule
 * or carries a number the post and the student's lines do not contain.
 */
import {
  COMMENT_MAX_WORDS,
  COMMENT_TARGET_WORDS,
  type CommentAsk,
  commentProblems,
  invented,
  tidyComment,
} from '@orbit/core/comments/index';
import { z } from 'zod/v4';
import { type Claude, makeFence } from '../claude.ts';

export const COMMENT_PROMPT_VERSION = 'comment-write-v2';
const POST_CHARS = 1800;
const STUDENT_CHARS = 2200;
/** how many of the student's last comments the writer sees, so openers do not repeat */
export const RECENT_SEEN = 8;

const schema = z.object({
  /** true when no line the student gave fits this post */
  skip: z.boolean(),
  comment: z.string(),
});

export interface CommentWords {
  /** the usable comment, when there is one */
  comment?: string;
  /** why not: no_writer, writer_failed, not_usable, no_fit */
  note?: 'no_writer' | 'writer_failed' | 'not_usable' | 'no_fit';
}

export function commentSystem(first: string, ask: CommentAsk, rule: string): string {
  const askLine: Record<CommentAsk, string> = {
    dm: `The post asks readers to DM the poster. ${first} will do that separately, so the comment may end by saying ${first} will send a DM, but never says it has been sent.`,
    refer: `The post offers referrals. ${first} will send a message separately, so the comment may say ${first} will send a message, but never says it has been sent.`,
    apply: `The post points to an application link. The comment is about the role, never the link, and does not say ${first} has applied.`,
    comment: `The post asks readers to comment. The comment answers it with substance, not just a word of interest.`,
    none: 'The post asks for nothing in particular.',
  };
  return [
    `You write one public comment that ${first} will leave on a LinkedIn post where someone announces an internship or an early-career role. ${first} reads it and may edit it before it is posted under their own name.`,
    'The comment:',
    `- ${COMMENT_TARGET_WORDS - 15} to ${COMMENT_TARGET_WORDS + 10} words, at most ${COMMENT_MAX_WORDS};`,
    `- names something specific the post says (the team, the problem, the role, the stack) so it would make no sense under any other post;`,
    `- uses at most one fact about ${first}, taken only from <student>, and only when it truly bears on this post; never invents a project, grade, company, number or year;`,
    '- may ask one real question about the work, the kind the poster would enjoy answering (what the first month looks like, what the team is stuck on), never one the post already answers;',
    `- sounds like a student typing under a post, not a cover letter: casual, contractions, two or three short sentences. It is often the first thing the poster sees from ${first}, and a later message will point back to it, so it should be worth remembering;`,
    '- no flattery and no stock phrases: never "great post", "love this", "excited", "passionate", "dream company", "perfect fit", "thanks for sharing", "I would love the opportunity", "this is a great opportunity", and never a bare "interested" as its point;',
    `- never says ${first} applied, was referred, or already messaged anyone;`,
    '- plain words, sentence case, no hashtags, no emoji, no links, no @ mentions, no em dashes, no exclamation marks;',
    '- matches <voice> for contractions and sentence length; the opener must differ from <recent>.',
    askLine[ask],
    `If nothing in <student> bears on this post and no honest specific comment is possible, set skip to true and leave the comment empty.`,
    rule,
  ].join('\n');
}

export async function writeComment(
  claude: Pick<Claude, 'configured' | 'structured'>,
  o: {
    userId: string;
    studentFirstName: string;
    /** who the student is, in a few lines */
    student: string;
    voice: string;
    authorName: string;
    authorHeadline?: string | null;
    postText: string;
    ask: CommentAsk;
    /** the student's last comments, newest first */
    recent: string[];
  },
): Promise<CommentWords> {
  if (!claude.configured) return { note: 'no_writer' };
  const fence = makeFence();
  const r = await claude.structured({
    task: 'comment_write',
    system: commentSystem(o.studentFirstName, o.ask, fence.rule),
    user: [
      `<student>\n${o.student.slice(0, STUDENT_CHARS)}\n</student>`,
      `<voice>\n${o.voice}\n</voice>`,
      `<recent>\n${o.recent.slice(0, RECENT_SEEN).join('\n') || '(none yet)'}\n</recent>`,
      fence.wrap('author', [o.authorName, o.authorHeadline ?? ''].filter(Boolean).join(', ')),
      fence.wrap('post', o.postText.replace(/\s+\n/g, '\n').slice(0, POST_CHARS)),
    ].join('\n'),
    schema,
    userId: o.userId,
  });
  if (!r.ok) return { note: 'writer_failed' };
  if (r.data.skip) return { note: 'no_fit' };
  const comment = tidyComment(r.data.comment);
  if (!comment) return { note: 'no_fit' };
  if (commentProblems(comment, { ask: o.ask }).length > 0) return { note: 'not_usable' };
  // a number or year the post and the student never gave is a made-up fact
  if (invented(comment, `${o.postText}\n${o.student}`).length > 0) return { note: 'not_usable' };
  return { comment };
}
