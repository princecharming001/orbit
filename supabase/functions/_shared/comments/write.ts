/**
 * Plan 46: the one comment under a hiring post, and with it a short private message to the author (sent instead of the
 * comment or after it, when the student chooses). Written by the mid model from the post, the author and the student's own
 * lines, in the student's voice. It may answer SKIP when nothing the student has said fits the post: a comment that
 * invents a fact is worse than none. Every draft is checked (core comments/checks.ts) and refused when it breaks a rule
 * or carries a number the post and the student's lines do not contain.
 */
import {
  COMMENT_DM_MAX_CHARS,
  COMMENT_MAX_WORDS,
  COMMENT_TARGET_WORDS,
  type CommentAsk,
  type CommentRedraftStyle,
  commentProblems,
  dmProblems,
  invented,
  tidyComment,
  tidyDm,
} from '@orbit/core/comments/index';
import { z } from 'zod/v4';
import { type Claude, makeFence } from '../claude.ts';

export const COMMENT_PROMPT_VERSION = 'comment-write-v3';
/** what the writer is asked for: under the hard limit, so a small edit still fits a connection note */
const DM_TARGET_CHARS = 260;
const POST_CHARS = 1800;
const STUDENT_CHARS = 2200;
/** how many of the student's last comments the writer sees, so openers do not repeat */
export const RECENT_SEEN = 8;

const schema = z.object({
  /** true when no line the student gave fits this post */
  skip: z.boolean(),
  comment: z.string(),
  /** the private message to the author; an older answer without one still gives its comment */
  dm: z.string().optional(),
});

export interface CommentWords {
  /** the usable comment, when there is one */
  comment?: string;
  /** the usable private message to the author, when there is one (a comment can come without it) */
  dm?: string;
  /** why not: no_writer, writer_failed, not_usable, no_fit */
  note?: 'no_writer' | 'writer_failed' | 'not_usable' | 'no_fit';
}

/** What a one-tap rewrite asks of the writer, on top of every rule above. */
export const REDRAFT_ASKS: Record<CommentRedraftStyle, string> = {
  shorter:
    'This is a rewrite of <current>. Make it shorter: one or two sentences, under 25 words, keeping its one best point.',
  warmer:
    'This is a rewrite of <current>. Make it warmer and more personal: still specific to the post, still no flattery or stock phrases, as a friendly student would type it.',
  question:
    'This is a rewrite of <current>. End it with one sharp question about the work that the author would enjoy answering, and that the post does not already answer.',
  fresh:
    'Write a completely different comment from <current>: a different angle on the post, a different opener, different words.',
};

/**
 * `insider`: the post is by someone at a company the student wants, about their own work (a launch, their team, an
 * event, what they learned), and nobody is hiring in it. The comment engages with the work and never asks for a job.
 */
export function commentSystem(
  first: string,
  ask: CommentAsk,
  rule: string,
  kind: 'hiring' | 'insider' = 'hiring',
  company?: string,
): string {
  if (kind === 'insider') return insiderSystem(first, ask, rule, company);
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
    `Also write dm: a private LinkedIn message from ${first} to the author, which ${first} may send instead of the comment or after it. It may arrive as the note on a connection request, so at most ${DM_TARGET_CHARS} characters (never over ${COMMENT_DM_MAX_CHARS}), two or three short sentences: greet them by first name, name the role or team the post is about, at most one fact about ${first} from <student> when it truly fits, and one plain ask (a short chat, or how to be considered). The same rules as the comment: no flattery, no stock phrases, nothing invented, never says ${first} applied, was referred or already wrote, no links, no emoji, no em dashes, no exclamation marks. Leave dm empty when skip is true.`,
    rule,
  ].join('\n');
}

function insiderSystem(first: string, ask: CommentAsk, rule: string, company?: string): string {
  const at = company ? ` at ${company}` : '';
  return [
    `You write one public comment that ${first} will leave on a LinkedIn post by someone who works${at}, a company ${first} hopes to work at one day. The post is about their own work: something their team shipped, how they work, an event, a new role, or what they learned. Nobody in it is hiring. ${first} reads it and may edit it before it is posted under their own name.`,
    'The comment:',
    `- ${COMMENT_TARGET_WORDS - 15} to ${COMMENT_TARGET_WORDS + 10} words, at most ${COMMENT_MAX_WORDS};`,
    '- engages with the substance: picks one specific thing the post says (a decision, a number, a tradeoff, a detail of the launch) and reacts to it with a real thought, or asks one sharp question the author would enjoy answering, never one the post already answers;',
    '- would make no sense under any other post;',
    `- uses at most one fact about ${first}, taken only from <student>, and only when it truly bears on what the post is about; never invents a project, grade, company, number or year;`,
    `- never asks for a job, an internship, a referral or a chat, never mentions applying, and never says ${first} wants to work there: the comment is about their work, and that is what makes it remembered;`,
    `- sounds like a curious student typing under a post: casual, contractions, two or three short sentences;`,
    '- no flattery and no stock phrases: never "great post", "love this", "congrats" as its point, "excited", "passionate", "dream company", "thanks for sharing", "so inspiring", "huge", and never a bare "interesting";',
    '- plain words, sentence case, no hashtags, no emoji, no links, no @ mentions, no em dashes, no exclamation marks;',
    '- matches <voice> for contractions and sentence length; the opener must differ from <recent>.',
    ask === 'comment' ? 'The post asks readers to comment: answer its question with substance.' : '',
    'If the post gives nothing specific to respond to (only a reshare, a logo, a word of thanks), set skip to true and leave the comment empty.',
    `Also write dm: a private LinkedIn message from ${first} to the author, which ${first} may send later. It may arrive as the note on a connection request, so at most ${DM_TARGET_CHARS} characters (never over ${COMMENT_DM_MAX_CHARS}), two or three short sentences: greet them by first name, name the specific thing from their post, at most one fact about ${first} from <student> when it truly fits, and one plain ask (a short chat about their team's work). The same rules: no flattery, no stock phrases, nothing invented, no links, no emoji, no em dashes, no exclamation marks. Leave dm empty when skip is true.`,
    rule,
  ]
    .filter(Boolean)
    .join('\n');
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
    /** hiring (the default) or insider: someone at a target company writing about their work */
    kind?: 'hiring' | 'insider';
    /** the target company an insider works at */
    company?: string | null;
    /** a one-tap rewrite of `current` (the comment as it stands now) */
    redraft?: { style: CommentRedraftStyle; current: string };
  },
): Promise<CommentWords> {
  if (!claude.configured) return { note: 'no_writer' };
  const fence = makeFence();
  const r = await claude.structured({
    task: 'comment_write',
    system: [
      commentSystem(o.studentFirstName, o.ask, fence.rule, o.kind ?? 'hiring', o.company ?? undefined),
      o.redraft ? REDRAFT_ASKS[o.redraft.style] : '',
    ]
      .filter(Boolean)
      .join('\n'),
    user: [
      `<student>\n${o.student.slice(0, STUDENT_CHARS)}\n</student>`,
      `<voice>\n${o.voice}\n</voice>`,
      `<recent>\n${o.recent.slice(0, RECENT_SEEN).join('\n') || '(none yet)'}\n</recent>`,
      fence.wrap('author', [o.authorName, o.authorHeadline ?? ''].filter(Boolean).join(', ')),
      fence.wrap('post', o.postText.replace(/\s+\n/g, '\n').slice(0, POST_CHARS)),
      // the comment as the student has it now: their own words, so not fenced like the post
      ...(o.redraft ? [`<current>\n${o.redraft.current.slice(0, 1200) || '(empty)'}\n</current>`] : []),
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
  const known = `${o.postText}\n${o.student}`;
  if (invented(comment, known).length > 0) return { note: 'not_usable' };
  const dm = usableDm(r.data.dm, known);
  return { comment, ...(dm ? { dm } : {}) };
}

/** The drafted message to the author when it passes every check; nothing otherwise (the student can write one). */
export function usableDm(raw: string | undefined, known: string): string | undefined {
  const dm = tidyDm(raw ?? '');
  if (!dm) return undefined;
  if (dmProblems(dm).length > 0) return undefined;
  if (invented(dm, known).length > 0) return undefined;
  return dm;
}
