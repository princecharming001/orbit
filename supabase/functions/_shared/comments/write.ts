/**
 * Plan 46: the one comment under a hiring post, and with it a short private message to the author (sent instead of the
 * comment or after it, when the student chooses). Written by the mid model from the post, the author and the student's own
 * lines, in the student's voice. It may answer SKIP when nothing the student has said fits the post: a comment that
 * invents a fact is worse than none. Every draft is checked (core comments/checks.ts) and refused when it breaks a rule
 * or carries a number the post and the student's lines do not contain.
 */
import {
  aiTells,
  COMMENT_DM_MAX_CHARS,
  COMMENT_DRAFT_MAX_WORDS,
  type CommentAsk,
  type CommentRedraftStyle,
  commentProblems,
  commentWords,
  dmProblems,
  invented,
  tidyComment,
  tidyDm,
} from '@orbit/core/comments/index';
import { z } from 'zod/v4';
import { type Claude, type ClaudeResult, makeFence } from '../claude.ts';

export const COMMENT_PROMPT_VERSION = 'comment-write-v5';
/** what the writer is asked for: under the hard limit, so a small edit still fits a connection note */
const DM_TARGET_CHARS = 260;
const POST_CHARS = 1800;
const STUDENT_CHARS = 2200;
/** how many of the student's last comments the writer sees, so openers do not repeat */
export const RECENT_SEEN = 8;

export const commentSchema = z.object({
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

/**
 * How a comment should sound: short and like a person typed it, which is the whole difference between a comment people
 * reply to and one they scroll past. The drafts before this were 40 to 46 words, all one shape ("X is the part I'd poke
 * at. Question?"), and read as written by a model.
 */
const SOUND = [
  '- short: 8 to 30 words, most often 12 to 22. One or two sentences. Shorter beats longer every time;',
  '- sounds like a real person typing fast under a post: everyday words, contractions, a fragment is fine. Not polished, not a mini essay;',
  "- reacts to one thing in the post in your own plain words; do not repeat the post's jargon back at the author or summarize it;",
  '- vary the shape from <recent>: sometimes just a quick opinion or reaction, sometimes a short question, sometimes a small link to something the student did. At most one question, and only when it is a real one; many comments have none;',
  '- never the phrases that mark a comment as AI-written: "is the part I\'d poke at", "the part that stands out", "caught my eye", "stands out", "I\'m curious", "curious how", "I keep thinking about", "fascinating", "resonates", "game changer", "dive into", "navigate", "landscape", "seamless", "robust", "leverage", "the real question", "not just X but Y", "love how", lists of three, colons, semicolons;',
  '- when the post asks readers to comment "interested" or drop their email, never do that and never write an email address: say one real thing about the role or team instead, so the comment stands out from the pile;',
  '- shapes that read as human (for the feel only, never copy the words): "Running this on a laptop is wild. What did you have to cut to keep it fast?" / "Equal votes for students is bold. Who covers it when a student-run budget goes over?" / "Did not expect packaging to be the hard part, but real boxes are messy so it makes sense.";',
];

/** What a one-tap rewrite asks of the writer, on top of every rule above. */
export const REDRAFT_ASKS: Record<CommentRedraftStyle, string> = {
  shorter:
    'This is a rewrite of <current>. Make it shorter: one sentence if it can be, under 15 words, keeping its one best point.',
  warmer:
    'This is a rewrite of <current>. Make it warmer and more personal: still specific to the post, still no flattery or stock phrases, as a friendly student would type it.',
  question:
    'This is a rewrite of <current>. End it with one sharp question about the work that the author would enjoy answering, and that the post does not already answer.',
  fresh:
    'Write a completely different comment from <current>: a different angle on the post, a different opener, different words.',
};

/**
 * The writer's instructions in two parts. `stable` is the same for every post of every student of one kind, so one
 * student's call reads what another's wrote to the cache; `tail` is what belongs to this one post (the student's name,
 * what the post asks of readers, the company its author works at, the fence rule with its random tag) and is sent
 * after the cache breakpoint. Nothing that changes from post to post or student to student may go in `stable`.
 *
 * `insider`: the post is by someone at a company the student wants, about their own work (a launch, their team, an
 * event, what they learned), and nobody is hiring in it. The comment engages with the work and never asks for a job.
 */
export function commentSystem(
  first: string,
  ask: CommentAsk,
  rule: string,
  kind: 'hiring' | 'insider' = 'hiring',
  company?: string,
): { stable: string; tail: string } {
  if (kind === 'insider') return insiderSystem(first, ask, rule, company);
  const askLine: Record<CommentAsk, string> = {
    dm: `The post asks readers to DM the poster. ${first} will do that separately, so the comment may end by saying ${first} will send a DM, but never says it has been sent.`,
    refer: `The post offers referrals. ${first} will send a message separately, so the comment may say ${first} will send a message, but never says it has been sent.`,
    apply: `The post points to an application link. The comment is about the role, never the link, and does not say ${first} has applied.`,
    comment: `The post asks readers to comment. The comment answers it with substance, not just a word of interest.`,
    none: 'The post asks for nothing in particular.',
  };
  const stable = [
    `You write one public comment that the student will leave on a LinkedIn post where someone announces an internship or an early-career role. the student reads it and may edit it before it is posted under their own name.`,
    'The comment:',
    ...SOUND,
    `- names something specific the post says (the team, the problem, the role) so it would make no sense under any other post;`,
    `- uses at most one fact about the student, taken only from <student>, and only when it truly bears on this post; never invents a project, grade, company, number or year;`,
    '- a question, when there is one, is about the work and the poster would enjoy answering it, never one the post already answers;',
    `- it is often the first thing the poster sees from the student, so it should sound like a sharp, friendly student, never a cover letter;`,
    '- no flattery and no stock phrases: never "great post", "love this", "excited", "passionate", "dream company", "perfect fit", "thanks for sharing", "I would love the opportunity", "this is a great opportunity", and never a bare "interested" as its point;',
    `- never says the student applied, was referred, or already messaged anyone;`,
    '- plain words, sentence case, no hashtags, no emoji, no links, no @ mentions, no em dashes, no exclamation marks;',
    '- matches <voice> for contractions; the opener and the shape must differ from <recent>.',
    `If nothing in <student> bears on this post and no honest specific comment is possible, set skip to true and leave the comment empty.`,
    `Also write dm: a private LinkedIn message from the student to the author, which the student may send instead of the comment or after it. It may arrive as the note on a connection request, so at most ${DM_TARGET_CHARS} characters (never over ${COMMENT_DM_MAX_CHARS}), two or three short sentences: greet them by first name, name the role or team the post is about, at most one fact about the student from <student> when it truly fits, and one plain ask (a short chat, or how to be considered). The same rules as the comment: no flattery, no stock phrases, nothing invented, never says the student applied, was referred or already wrote, no links, no emoji, no em dashes, no exclamation marks. Leave dm empty when skip is true.`,
  ].join('\n');
  return { stable, tail: [named(first), askLine[ask], rule].join('\n') };
}

/** The author is not a stranger, so the private message is not a stranger's. */
const KNOWN_DM =
  'The student and the author already know each other and have written to each other before. The dm says so by its tone: it does not introduce the student or say how they found the post, and it asks for nothing a friend would not ask that lightly.';

/** The one line about whose comment it is, after the cached part. */
const named = (first: string) => `The student's first name is ${first}.`;

function insiderSystem(
  first: string,
  ask: CommentAsk,
  rule: string,
  company?: string,
): { stable: string; tail: string } {
  const stable = [
    `You write one public comment that the student will leave on a LinkedIn post by someone who works at a company the student hopes to work at one day. The post is about their own work: something their team shipped, how they work, an event, a new role, or what they learned. Nobody in it is hiring. the student reads it and may edit it before it is posted under their own name.`,
    'The comment:',
    ...SOUND,
    '- engages with the substance: picks one specific thing the post says (a decision, a tradeoff, a detail of the launch) and reacts to it with a real thought, or asks one short question the author would enjoy answering, never one the post already answers;',
    '- would make no sense under any other post;',
    `- uses at most one fact about the student, taken only from <student>, and only when it truly bears on what the post is about; never invents a project, grade, company, number or year;`,
    `- never asks for a job, an internship, a referral or a chat, never mentions applying, and never says the student wants to work there: the comment is about their work, and that is what makes it remembered;`,
    '- no flattery and no stock phrases: never "great post", "love this", "congrats" as its point, "excited", "passionate", "dream company", "thanks for sharing", "so inspiring", "huge", and never a bare "interesting";',
    '- plain words, sentence case, no hashtags, no emoji, no links, no @ mentions, no em dashes, no exclamation marks;',
    '- matches <voice> for contractions; the opener and the shape must differ from <recent>.',
    'If the post gives nothing specific to respond to (only a reshare, a logo, a word of thanks), set skip to true and leave the comment empty.',
    `Also write dm: a private LinkedIn message from the student to the author, which the student may send later. It may arrive as the note on a connection request, so at most ${DM_TARGET_CHARS} characters (never over ${COMMENT_DM_MAX_CHARS}), two or three short sentences: greet them by first name, name the specific thing from their post, at most one fact about the student from <student> when it truly fits, and one plain ask (a short chat about their team's work). The same rules: no flattery, no stock phrases, nothing invented, no links, no emoji, no em dashes, no exclamation marks. Leave dm empty when skip is true.`,
  ].join('\n');
  const tail = [
    named(first),
    company ? `The author works at ${company}.` : '',
    ask === 'comment' ? 'The post asks readers to comment: answer its question with substance.' : '',
    rule,
  ]
    .filter(Boolean)
    .join('\n');
  return { stable, tail };
}

export interface CommentAsked {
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
  /** the student and the author have written to each other before */
  known?: boolean;
  /** a one-tap rewrite of `current` (the comment as it stands now) */
  redraft?: { style: CommentRedraftStyle; current: string };
}

/** The writer's call for one post. */
export function commentRequest(o: CommentAsked) {
  const fence = makeFence();
  const system = commentSystem(
    o.studentFirstName,
    o.ask,
    fence.rule,
    o.kind ?? 'hiring',
    o.company ?? undefined,
  );
  return {
    task: 'comment_write' as const,
    system: system.stable,
    // what is only for this call (a one-tap rewrite's ask, a second try's note) follows the per-post lines
    systemTail: [system.tail, o.known ? KNOWN_DM : '', o.redraft ? REDRAFT_ASKS[o.redraft.style] : '']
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
    schema: commentSchema,
    userId: o.userId,
  };
}

type Written = ClaudeResult<z.infer<typeof commentSchema>>;

/** The writer's answer for a post. `first`: an answer that came through a batch, instead of asking now. */
export async function writeComment(
  claude: Pick<Claude, 'configured' | 'structured'>,
  o: CommentAsked,
  first?: () => Promise<Written>,
): Promise<CommentWords> {
  if (!claude.configured) return { note: 'no_writer' };
  const request = commentRequest(o);
  const ask = (extra?: string) =>
    claude.structured({
      ...request,
      systemTail: extra ? `${request.systemTail}\n${extra}` : request.systemTail,
    });
  let r: Written = await (first ?? ask)();
  // a draft that reads as machine-written (too long, or one of the giveaway phrases) goes back once, saying why
  if (r.ok && !r.data.skip) {
    const tells = aiTells(r.data.comment);
    const long = commentWords(r.data.comment) > COMMENT_DRAFT_MAX_WORDS;
    if (tells.length || long) {
      const again = await ask(
        [
          `Your last comment read as written by a machine: "${r.data.comment.slice(0, 600)}"`,
          long ? `It was too long: keep it under ${COMMENT_DRAFT_MAX_WORDS - 10} words.` : '',
          tells.length ? `It used: ${tells.join(', ')}. Use none of these.` : '',
          'Write it again, shorter and plainer, the way a person would type it.',
        ]
          .filter(Boolean)
          .join(' '),
      );
      if (again.ok && !again.data.skip && again.data.comment.trim()) r = again;
    }
  }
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
