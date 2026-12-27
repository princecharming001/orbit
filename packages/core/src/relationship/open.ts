/**
 * What is waiting between the student and one person (plan 53 §4.2): the questions, requests, times and offers nobody
 * has answered, and the promises nobody has kept. Read from the messages alone, no model. An item is open while its
 * owner has not written again. What this finds is handed to the writer, and may hold a draft Orbit started itself; it
 * never raises a card on its own.
 */

import { handoffIn, laterIn } from '../drafts/thread';
import { asksSomething, questionsIn } from '../email/nextAction';
import { splitSignature, stripQuotedReply, unwrap } from '../text/email';

const DAY = 86_400_000;
/** A question older than this is still theirs to hear about, but nothing is held for it (thread.ts uses the same). */
export const FRESH_DAYS = 21;

/** One message between the two, whatever it went through. */
export interface TalkMessage {
  id: string;
  at: string;
  /** the student wrote it */
  out: boolean;
  channel: string;
  /** missing when only the headers are kept */
  text?: string | null;
  /** more than the two of them were on it */
  group?: boolean;
  automated?: boolean;
  replyClass?: string | null;
  /** their message as the rapport reader heard it, when it ran */
  tone?: 'warm' | 'neutral' | 'cold' | 'negative' | null;
}

export type OpenKind = 'question' | 'request' | 'time' | 'offer' | 'promise' | 'handoff' | 'later';

export interface OpenItem {
  /** who owes the next word */
  owner: 'student' | 'them';
  kind: OpenKind;
  /** the words it was said in, cut at 200 characters */
  text: string;
  messageId: string;
  at: string;
  age: 'fresh' | 'stale';
}

export const OPEN_TEXT_MAX = 200;
/** More than this in one message is a list to work through, not something a draft can carry. */
const ITEMS_MAX = 5;

/** What the writer said, without the quoted thread and the signature. */
export function writtenWords(text: string | null | undefined): string {
  if (!text) return '';
  const stripped = stripQuotedReply(text);
  return unwrap((splitSignature(stripped).body || stripped).trim());
}

const SEND =
  /\b(?:send|share|shoot|forward|email|drop|attach|resend|text|dm)\b[^.?!\n]{0,60}\b(?:me|us|over|your|a copy|the (?:deck|link|resume|cv|doc|file|details?|plan|slides?|invite))\b/i;
const REQUEST = [
  /\b(?:can|could|would|will) (?:you|u) (?:please |pls |plz )?(?:send|share|forward|resend|pay|venmo|zelle)\b/i,
  new RegExp(`\\b(?:can|could|would|will) (?:you|u)\\b[^.?!\\n]{0,40}(?:${SEND.source})`, 'i'),
  new RegExp(`(?:^|\\bplease |\\bpls |\\bplz |\\band |\\bjust |\\bfeel free to )(?:${SEND.source})`, 'i'),
  /\b(?:can|could) (?:you|u) (?:please )?(?:book|fill|confirm|pick|add|introduce|intro|connect|check|review|look)\b/i,
  /\b(?:can|could|would|will) (?:you|u) (?:please |pls |plz |also |maybe |quickly )?(?:cover|bring|grab|order|print|sign|submit|upload|post|fix|update|finish|edit|proofread|write|draft|set up|schedule|reserve|transfer|reimburse|split|help|ask|call)\b/i,
  /\b(?:please|pls|plz) (?:book|fill|confirm|pick|add|introduce|review|let me know)\b/i,
];
const TIME = [
  /\b(?:are|r) (?:you|u) (?:free|around|available)\b/i,
  /\b(?:does|would|how about|what about|how's|how is)\b[^.?!\n]{0,30}\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thurs?|fri|sat|sun|tomorrow|tonight|today|next week|this week|\d{1,2}(?::\d{2})? ?(?:am|pm))\b/i,
  /\b(?:i'?m|i am|im) (?:free|around|available|open)\b[^.?!\n]{0,40}\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|today|next week|this week|after|at \d)/i,
  /\b(?:let'?s|lets) (?:do|say|talk|chat|meet|call|hop)\b[^.?!\n]{0,40}\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|today|next week|this week|\d{1,2}(?::\d{2})? ?(?:am|pm))\b/i,
  /\b(?:what|which) (?:times?|days?)\b[^.?!\n]{0,30}\b(?:work|works|good|best|suits?)\b/i,
  /\bwhen (?:are|r) (?:you|u) (?:free|around|available)\b/i,
  /\b(?:wanna|want to|down (?:to|for)|up for|open to|can we|could we|should we)\b[^.?!\n]{0,20}\b(?:call|chat|coffee|meet(?: up)?|zoom)\b[^.!\n]{0,80}\?/i,
  /\b(?:book|grab|pick) (?:a|some) (?:time|slot)\b/i,
];
const OFFER = [
  /\b(?:happy|glad|down|more than happy) to (?:intro|introduce|connect|refer|put you in touch|make (?:an|the) intro|help|pass (?:it|your))\b/i,
  /\bi (?:can|could|will|'ll) (?:intro|introduce|connect|refer) (?:you|u)\b/i,
  /\bi can (?:put you in touch|make (?:an|the) intro|pass (?:along|on) your)\b/i,
  /\bwant (?:me to|an intro|a referral)\b/i,
];
/** "I'll send it tonight": something the writer said they would do. */
const PROMISE = [
  /\b(?:i'?ll|i will|ill|will|let me|gonna|going to) (?:send|share|shoot|forward|email|book|get|follow up|circle back|check|look into|introduce|intro|connect|ping|text|dm|loop)\b[^.?!\n]{0,80}/i,
];
/** "I'll let you know", "will do": kept by the next message, whatever it says; nothing to name. */
const EMPTY_PROMISE =
  /\b(?:i'?ll|will) (?:get (?:there|going|some|it)|check it out|look forward|be|let you know|keep you (?:posted|updated))\b/i;

const sentencesOf = (text: string) =>
  unwrap(text)
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

const clip = (s: string) => (s.length > OPEN_TEXT_MAX ? `${s.slice(0, OPEN_TEXT_MAX - 1).trimEnd()}…` : s);

/** What one of their messages leaves for the student to deal with, in the order it was said. */
export function leavesOpen(text: string): { kind: OpenKind; text: string }[] {
  const body = writtenWords(text);
  if (!body) return [];
  const asked = new Set(questionsIn(body));
  const out: { kind: OpenKind; text: string }[] = [];
  for (const s of sentencesOf(body)) {
    const add = (kind: OpenKind) => out.push({ kind, text: clip(s) });
    if (TIME.some((re) => re.test(s))) add('time');
    else if (OFFER.some((re) => re.test(s))) add('offer');
    else if (REQUEST.some((re) => re.test(s)) && !/\bif (?:you|u) (?:have|need|want)\b/i.test(s))
      add('request');
    else if (asked.has(s) || asksSomething(s)) add('question');
  }
  if (!out.length) {
    if (handoffIn(body)) out.push({ kind: 'handoff', text: clip(body) });
    else if (laterIn(body)) out.push({ kind: 'later', text: clip(body) });
  }
  return out.slice(0, ITEMS_MAX);
}

/** What the writer said they would do, when it names something. */
export function promiseIn(text: string): string | undefined {
  for (const s of sentencesOf(writtenWords(text)))
    if (!EMPTY_PROMISE.test(s) && PROMISE.some((re) => re.test(s))) return clip(s);
  return undefined;
}

const AGREES =
  /^(?:oh |ok(?:ay)?,? |hey,? )?(?:yes|yeah|yep|yup|ya|sure|absolutely|definitely|of course|for sure|fs|will do|on it|no problem|np|bet|sounds good)\b/i;
/** The thing itself went with the yes. */
const DONE =
  /\b(?:attached|here(?:'|’)?s|here (?:it|you|u) (?:is|are|go)|just (?:sent|paid|did|shared)|sent (?:it|you|u|over)|paid|done|https?:)/i;
/** They have it. A bare "thanks!" may be for the offer, so it does not count. */
const RECEIVED =
  /\b(?:received|got (?:it|the|your|them)|just got|came through|(?:thanks|thank you|thx|ty) for (?:sending|sharing|the|it|this|paying))\b/i;

/** "Yes absolutely", to "could you send it over?", with nothing sent: what the writer agreed to do. */
export function agreedTo(answer: string, asked: readonly string[]): string | undefined {
  const said = writtenWords(answer);
  const first = sentencesOf(said)[0];
  if (!first || !AGREES.test(first) || DONE.test(said)) return undefined;
  for (const text of [...asked].reverse()) {
    const it = leavesOpen(text).find((x) => x.kind === 'request');
    if (it) return clip(`${first.replace(/[.!,]+$/, '').slice(0, 60)}, to "${it.text}"`);
  }
  return undefined;
}

/**
 * Everything open between the two. `messages` are one-to-one, in any order. The student owes an answer to every message
 * of theirs since the student last wrote, not only the newest one, and the promise in the student's own last message;
 * the other way round for what they owe.
 */
export function openItems(messages: readonly TalkMessage[], now: Date): OpenItem[] {
  const rows = messages.filter((m) => !m.group && !m.automated).sort((a, b) => a.at.localeCompare(b.at));
  const out: OpenItem[] = [];
  const age = (at: string): OpenItem['age'] =>
    now.getTime() - Date.parse(at) <= FRESH_DAYS * DAY ? 'fresh' : 'stale';
  const lastOut = rows.reduce((n, m, i) => (m.out ? i : n), -1);
  const lastIn = rows.reduce((n, m, i) => (m.out ? n : i), -1);
  const put = (m: TalkMessage, owner: OpenItem['owner'], x: { kind: OpenKind; text: string }) =>
    out.push({ owner, ...x, messageId: m.id, at: m.at, age: age(m.at) });
  // what the student said they would do, and has not written since
  const promised = (at: number): string | undefined => {
    if (at < 0 || rows.slice(at + 1).some((m) => RECEIVED.test(writtenWords(m.text ?? '')))) return undefined;
    const text = rows[at]!.text ?? '';
    // what the other one had just asked, up to the last time this one wrote
    const before = rows.slice(0, at);
    const from = before.reduce((n, m, i) => (m.out === rows[at]!.out ? i + 1 : n), 0);
    return (
      promiseIn(text) ??
      agreedTo(
        text,
        before.slice(from).map((m) => m.text ?? ''),
      )
    );
  };
  const mine = promised(lastOut);
  if (mine) put(rows[lastOut]!, 'student', { kind: 'promise', text: mine });
  for (const m of rows.slice(lastOut + 1))
    if (m.replyClass !== 'out_of_office') for (const x of leavesOpen(m.text ?? '')) put(m, 'student', x);
  // the other way round
  const theirs = promised(lastIn);
  if (theirs) put(rows[lastIn]!, 'them', { kind: 'promise', text: theirs });
  for (const m of rows.slice(lastIn + 1)) for (const x of leavesOpen(m.text ?? '')) put(m, 'them', x);
  return out;
}
