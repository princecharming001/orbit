/**
 * compose-v2.0 (§7.6): one message the user sends as themselves, on Opus 5.5 at medium effort, with structured
 * output = the ComposedMessage fields the model writes (subject, body, ask, hooks); the server fills the rest. The
 * forwardable-blurb paragraph is appended for `forwardable_blurb`, and the reply paragraph of §8.6 for `reply`.
 * The instruction block comes first and is the cached part; the inputs follow in tagged blocks.
 */
import type { ComposedMessage, GoalKind, MessageKind } from '@orbit/core/types';
import { z } from 'zod/v4';

export const PROMPT_VERSION = 'compose-v3.0';

export const composeSchema = z.object({
  subject: z.string().nullable(),
  body: z.string(),
  ask: z.object({
    kind: z.enum(['call', 'question', 'interest', 'intro', 'none']),
    text: z.string(),
  }),
  hooks: z.array(z.object({ text: z.string(), sourceId: z.string() })),
});
export type ComposeOutput = z.infer<typeof composeSchema>;

export type AskKind = ComposedMessage['ask']['kind'];

/** The default ask per goal family (§7.3 table). */
export const GOAL_ASK: Record<GoalKind, AskKind> = {
  recruiting: 'call',
  advice: 'call',
  fundraising: 'interest',
  sales: 'interest',
  hiring: 'interest',
  cofounder: 'call',
  community: 'question',
  collaboration: 'question',
};

/** The ask a kind carries: none for thanks, blurbs, nurture and re-engage notes; an intro for intro requests. */
export function askKindFor(
  kind: MessageKind,
  goal: GoalKind,
  replyWantsCall = false,
  nicheAsk?: AskKind,
): AskKind {
  switch (kind) {
    case 'intro_request':
      return 'intro';
    case 'forwardable_blurb':
    case 'thank_you':
    case 'reengage':
    case 'nurture':
    case 'congratulate':
    case 'report_back':
      return 'none';
    case 'reply':
      return replyWantsCall ? 'call' : 'none';
    case 'schedule':
      return 'call';
    default:
      return nicheAsk ?? GOAL_ASK[goal];
  }
}

export interface SystemParams {
  userFirstName: string;
  /** "50–110" or "at most 400 characters" */
  wordRange: string;
  askKind: AskKind;
  kind: MessageKind;
  /** the intermediary and the target, for a forwardable blurb */
  blurb?: { intermediary: string; target: string };
  /** the highest reading grade the niche allows (7 unless the niche says otherwise) */
  gradeMax?: number;
}

/** The §7.6 system prompt, with the §7.6 blurb paragraph or the §8.6 reply paragraph when the kind needs it. */
export function composeSystem(p: SystemParams): string {
  const lines = [
    `You write one message that ${p.userFirstName} will send as themselves. It must sound like them, not like a template or a salesperson.`,
    'Hard rules:',
    `- ${p.wordRange} words; one ask: ${p.askKind}; subject 2–6 words.`,
    '- Use at least one opener from <research> and keep it true; cite its source id in hooks.',
    "- Never claim familiarity, shared history or a mutual connection that isn't in the inputs.",
    '- No flattery adjectives (amazing, incredible, inspiring), no "I hope this finds you well", no "quick question", no em-dashes, no exclamation marks unless the voice card uses them.',
    `- Plain words, short sentences (reading grade ≤ ${p.gradeMax ?? 7}).`,
    '- Match <voice> for greeting, sign-off, contractions and sentence length, unless a numbered rule below fixes the greeting. Borrow rhythm from <examples>, never their content.',
    "- The numbered rules below are this niche's norms for this step; follow them over any general habit.",
    '- <user_context> may carry the user\'s own words: a "Never" line is their rule and always wins; "Their story" is how they introduce themselves, so draw on it rather than a generic line.',
  ];
  if (p.kind === 'forwardable_blurb' && p.blurb)
    lines.push(
      '',
      `Write a blurb of at most 90 words that ${p.blurb.intermediary} can forward unchanged to ${p.blurb.target}. Open with "Hi ${p.blurb.target}," and speak to them as "you" and "your", never about them in the third person. Write about ${p.userFirstName} in the third person, by name: who ${p.userFirstName} is, the one reason ${p.userFirstName} wants to talk to you, and the small ask, with an easy way to say no. No flattery. Facts only from the inputs.`,
    );
  if (p.kind === 'reply')
    lines.push(
      '',
      "Answer what they said. If they proposed times, accept one that is free (given in <free_slots>) or offer those. Keep it shorter than their message unless they asked questions. Never leave a blank, a bracket or a placeholder: the message must be ready to send as written. If a fact is needed that is not in the inputs, write around it (offer to cover it on a call, or ask them) instead of guessing it. When <task> carries the user's own answer to what they asked, the reply gives that answer in the user's words and asks nothing back. When <task> says the call is booked, the reply confirms that one time and offers no other.",
    );
  return lines.join('\n');
}

/** Untrusted text inside a tagged block: no way to close the block early or open another. */
export function block(tag: string, text: string | undefined | null): string {
  const clean = (text ?? '').replace(/<\/?[a-z_]+[^>]*>/gi, ' ').trim();
  return `<${tag}>${clean ? `\n${clean}\n` : ''}</${tag}>`;
}

export interface UserBlocks {
  task: string;
  userContext: string;
  goal: string;
  recipient: string;
  research: string;
  thread: string;
  via: string;
  voice: string;
  examples: string;
  freeSlots?: string;
}

/**
 * A reply's context (plan 35 C1): the newest four messages of the thread at 800 characters each, and two of the
 * student's own replies at 800 as examples (was eight at 1,500 and three at 1,200). The answer is to the newest
 * message; older turns rarely change it, and the input was most of a reply's cost after the output.
 */
export const REPLY_THREAD_MESSAGES = 4;
export const REPLY_THREAD_CHARS = 800;
export const REPLY_EXAMPLES = 2;
export const REPLY_EXAMPLE_CHARS = 800;

/** The per-call data, in the §7.6 order. */
export function composeUser(b: UserBlocks): string {
  return [
    block('task', b.task),
    block('user_context', b.userContext),
    block('goal', b.goal),
    block('recipient', b.recipient),
    block('research', b.research),
    block('thread', b.thread),
    block('via', b.via),
    block('voice', b.voice),
    block('examples', b.examples),
    ...(b.freeSlots !== undefined ? [block('free_slots', b.freeSlots)] : []),
  ].join('\n');
}

/** The retry turn (§7.3 step 3): the same inputs plus the issues to fix. */
export function retryNote(issues: string[]): string {
  return `\n<issues>\n${issues.map((i) => `- ${i}`).join('\n')}\n</issues>\nRewrite the message so it passes every rule. Keep what was true and fix only these issues.`;
}

/** `[ASK USER: …]` markers: facts only the user can give (§8.6). A draft with one is never sent. */
export const ASK_USER = /\[ASK USER:\s*([^\]]*)\]/g;

export function askUserMarkers(text: string): string[] {
  return [...text.matchAll(ASK_USER)].map((m) => m[1]!.trim()).filter(Boolean);
}
