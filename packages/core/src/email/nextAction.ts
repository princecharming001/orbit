import { splitSignature, stripQuotedReply, unwrap } from '../text/email';
import type { ReplyClass } from './replyClass';

/**
 * The class table, complete (plan 16 §8.3, plan 29 §B2.3): what happens next for each kind of reply, in one place
 * both sides read. The server's `maybeAutoReply` and the browser's local check run the same rows; the chat quotes them
 * when it explains what happens with a reply. Nothing in it is ever sent on Orbit's own: a draft waits for the student.
 *
 *   interested     a reply with three free slots, for the student to send
 *   scheduling     a time they picked: the student confirms it (and books the call) with their own press
 *   question       nothing is drafted: a Needs you card with the question, and the student's one line fills it
 *   objection      a draft for approval, never on its own
 *   not_now        a draft for approval, never on its own
 *   referral       a draft for approval, never on its own
 *   decline        no reply: the chat closes, the person is not written to again, the student is told
 *   unsubscribe    no reply: the chat closes, do not contact, the student is told
 *   thanks         a short acknowledgement, for the student to send if they like
 *   out_of_office  no reply: the bumps wait, and the follow-up goes after the return date
 *   other          a draft only when the student asks for one
 */

export type ReplyNextAction =
  | 'draft_slots'
  | 'book_or_slots'
  | 'needs_you'
  | 'draft'
  | 'close'
  | 'acknowledge'
  | 'hold'
  | 'on_request';

export interface ReplyNextStep {
  action: ReplyNextAction;
  /** a draft is written without being asked */
  drafts: boolean;
  /** the person is not written to again */
  doNotContact: boolean;
  /** the chat moves to declined */
  closes: boolean;
  /** the student is told through a card */
  tells: boolean;
  /** the bumps wait until the person is back or has answered */
  holdsBumps: boolean;
  /** what the reply says about the message it answers (plan 29 §B2.5) */
  outcome: 'replied' | 'declined';
  /** the next step in one sentence, for the chat and the cards */
  summary: string;
}

export const REPLY_NEXT_ACTION: Record<ReplyClass, ReplyNextStep> = {
  interested: {
    action: 'draft_slots',
    drafts: true,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: false,
    outcome: 'replied',
    summary: 'They are interested: Orbit drafts a reply with three free times for you to send.',
  },
  scheduling: {
    action: 'book_or_slots',
    drafts: true,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: false,
    outcome: 'replied',
    summary:
      'They picked a time: confirm it in your reply and book the call. Nothing goes until you send it.',
  },
  question: {
    action: 'needs_you',
    drafts: false,
    doNotContact: false,
    closes: false,
    tells: true,
    holdsBumps: true,
    outcome: 'replied',
    summary:
      'They asked something only you know: it waits under Needs you, and your one-line answer drafts the reply.',
  },
  objection: {
    action: 'draft',
    drafts: true,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: true,
    outcome: 'replied',
    summary: 'They raised a concern: Orbit drafts a reply for your approval.',
  },
  not_now: {
    action: 'draft',
    drafts: true,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: true,
    outcome: 'replied',
    summary:
      'Not now: Orbit drafts a short reply for your approval and reminds you when they said to come back.',
  },
  referral: {
    action: 'draft',
    drafts: true,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: true,
    outcome: 'replied',
    summary: 'They pointed you to someone: Orbit drafts the thank-you and the next ask for your approval.',
  },
  decline: {
    action: 'close',
    drafts: false,
    doNotContact: true,
    closes: true,
    tells: true,
    holdsBumps: true,
    outcome: 'declined',
    summary: 'They declined: the chat closes, Orbit does not write to them again, and you are told.',
  },
  unsubscribe: {
    action: 'close',
    drafts: false,
    doNotContact: true,
    closes: true,
    tells: true,
    holdsBumps: true,
    outcome: 'declined',
    summary:
      'They asked to stop: the chat closes, they are marked do not contact, no reply goes, and you are told.',
  },
  thanks: {
    action: 'acknowledge',
    drafts: true,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: false,
    outcome: 'replied',
    summary: 'They said thanks: a short acknowledgement, for you to send if you like.',
  },
  out_of_office: {
    action: 'hold',
    drafts: false,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: true,
    outcome: 'replied',
    summary: 'Out of office: the bumps wait, and the follow-up goes after they are back.',
  },
  other: {
    action: 'on_request',
    drafts: false,
    doNotContact: false,
    closes: false,
    tells: false,
    holdsBumps: false,
    outcome: 'replied',
    summary: 'Orbit could not tell what they meant: ask for a draft when you want one.',
  },
};

/** The classes that get a draft without being asked. */
export const DRAFTED_CLASSES: readonly ReplyClass[] = (Object.keys(REPLY_NEXT_ACTION) as ReplyClass[]).filter(
  (c) => REPLY_NEXT_ACTION[c].drafts,
);

/** The classes whose reply closes the chat and marks the person do not contact. */
export const CLOSING_CLASSES: readonly ReplyClass[] = (Object.keys(REPLY_NEXT_ACTION) as ReplyClass[]).filter(
  (c) => REPLY_NEXT_ACTION[c].closes,
);

// --- a question in the reply ---------------------------------------------------------------------------------------

/** Ways of asking that carry no question mark. */
const ASKING = [
  /\b(?:let me know|tell me|curious|wondering|wonder)\b[^.!?\n]{0,40}\b(?:if|whether|what|when|where|which|who|how|why)\b/i,
  /\b(?:i'?d|i would) (?:like|love|want) to (?:know|hear|understand)\b/i,
  /\b(?:could|can|would) you (?:let me know|tell me|share|send|say|confirm|clarify)\b/i,
  /\b(?:any (?:idea|chance|thoughts?|sense) (?:if|whether|what|when|where|how|why|on|of))\b/i,
  /\b(?:quick|one) (?:question|q)\b/i,
  /\b(?:what|when|where|which|who|how|why) (?:do|does|did|would|will|should|are|is|were|was|have|has|can|could)\b[^.!?\n]*$/im,
];

/** A question that only keeps the talk going ("hbu?", "right?"): nothing in it waits on an answer. */
const TAG_QUESTION =
  /^(?:(?:and|so|but|ok|okay|lol|haha|ya|yeah|yea|yes|no|nah)[, ]+)?(?:you|u|hbu|wbu|how about (?:you|u)|what about (?:you|u)|and (?:you|u)|right|yeah|yea|no|ok|okay|huh|eh|really|ya|cool|good|for real|fr|sound good|sounds good|make sense|makes sense|how are (?:you|u)(?: doing)?|how(?:'s| is|s) it going|how have (?:you|u) been|what'?s up|sup|wassup)\s*\?+$/i;
/** The same at the end of a statement: "that's the one on Main, right?" */
const TAG_ENDING = /,\s*(?:right|yeah|yea|no|ok|okay|huh|eh|ya|you|u|hbu|wbu)\s*\?+$/i;
/** A closing line: an offer to answer, never something to answer. */
const CLOSING_LINE =
  /\b(?:let me know|lmk|reach out|shoot me|text me|message me|holler|hmu)\b[^.!?\n]{0,40}\b(?:if (?:you|u) (?:have|need|want|run into)|(?:any|other|more|further) (?:questions?|qs?|thoughts|concerns)|anything else|if (?:there'?s|there is) anything|how it goes|how (?:that|things) go(?:es)?|when(?:ever)? you(?:'re| are))\b/i;

/** The words of a reply that can hold a question: no quoted history, signature, links or quoted phrases. */
function askable(text: string): string {
  const stripped = stripQuotedReply(text ?? '');
  const body = (splitSignature(stripped).body || stripped).trim();
  // a question mark that is not inside a quoted phrase ("why not?" said about someone else is still a question for
  // the reader of this reply, so only straight quotes around a whole sentence are set aside)
  return body
    .replace(/https?:\/\/\S+|www\.\S+/g, '')
    .replace(/"[^"\n]*"/g, '')
    .replace(/\u201c[^\u201d\n]*\u201d/g, '');
}

const sentencesOf = (text: string) =>
  unwrap(text)
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * The questions in a message that wait on an answer: a "?" in a link, a tag question ("hbu?", "right?") and a closing
 * line ("let me know if you have any questions") are not among them.
 */
export function questionsIn(text: string): string[] {
  return sentencesOf(askable(text)).filter(
    (s) => s.includes('?') && !TAG_QUESTION.test(s) && !TAG_ENDING.test(s) && !CLOSING_LINE.test(s),
  );
}

/** One sentence asks without a question mark ("curious what team you are aiming for"). */
export function asksSomething(sentence: string): boolean {
  return !CLOSING_LINE.test(sentence) && !sentence.includes('?') && ASKING.some((re) => re.test(sentence));
}

/**
 * True when the reply asks the student something: a question mark, or an asking phrase, outside the quoted history
 * and the signature. "Thanks for reaching out, hope you are well" holds none; "Have you applied yet?" and "Let me
 * know if the portal worked" both do.
 */
export function holdsQuestion(text: string): boolean {
  return questionsIn(text).length > 0 || sentencesOf(askable(text)).some(asksSomething);
}
