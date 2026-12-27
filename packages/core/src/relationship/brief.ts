/**
 * What the student and one person already are to each other (plan 53 §4.1): how far they have talked, what was said
 * last, what waits, and on which channel they really talk. The one thing every draft is written from, whatever screen
 * asked for it. Pure: the server builds it from its rows (functions/_shared/relationship/load.ts) and the browser from
 * its own (apps/web engine/relationship.ts), and both get the same answer.
 */

import { schoolShort } from '../drafts/phrasing';
import { heuristicSignal } from '../email/triage';
import { type OpenItem, openItems, type TalkMessage, writtenWords } from './open';

const DAY = 86_400_000;
/** Both wrote and the last message is at most this old: they are in touch. */
export const ACTIVE_DAYS = 60;
export const CONVERSATION_MESSAGES = 12;
export const CONVERSATION_CHARS = 400;
/** Their newest message, and what the student is answering, may run longer than the rest. */
export const NEWEST_CHARS = 900;
export const CONVERSATION_TOTAL = 3600;

export type Stage = 'never' | 'reached_out' | 'they_wrote' | 'active' | 'dormant' | 'closed';

export interface TalkLine {
  id: string;
  at: string;
  from: 'student' | 'them';
  channel: string;
  text: string;
}

export interface RelationshipBrief {
  /** a draft written from another version was written before something changed between them */
  version: string;
  stage: Stage;
  /** 0, 1 to 5, or 6 and more messages either way */
  depth: 'none' | 'light' | 'deep';
  /** a call or a meeting with them is on record */
  met: boolean;
  /** they have dealt with each other: never introduced again, never sent a stranger's message */
  known: boolean;
  counts: {
    in: number;
    out: number;
    firstAt?: string;
    lastAt?: string;
    lastInAt?: string;
    lastOutAt?: string;
    /** messages on record whose text Orbit does not hold */
    withoutText: number;
  };
  /** where the two last talked both ways */
  liveChannel?: string;
  /** the newest messages on any channel, oldest first */
  conversation: TalkLine[];
  open: OpenItem[];
  lastTone: 'warm' | 'neutral' | 'cold' | 'negative';
  /** what the student already told them about themselves */
  told: string[];
  call?: { at: string; upcoming: boolean };
  /** they do not write to each other in English */
  otherLanguage: boolean;
}

export interface BriefInput {
  messages: readonly TalkMessage[];
  now: Date;
  /** calls and meetings with them */
  calls?: readonly { at: string }[];
  /** the student's own word on whether they have talked; it wins */
  mark?: 'talked' | 'not' | null;
  /** talked by a tie Orbit holds no messages for (plan 48's contact state) */
  talked?: boolean;
  doNotContact?: boolean;
  /** what the student is, for what they have already told this person */
  student?: {
    school?: string | null;
    gradYear?: number | null;
    majors?: readonly string[];
    org?: string | null;
  };
}

const NEGATIVE = new Set(['decline', 'unsubscribe']);
const WARM = new Set(['interested', 'scheduling', 'referral', 'thanks']);

function toneOf(m: TalkMessage | undefined, now: Date): RelationshipBrief['lastTone'] {
  if (!m) return 'neutral';
  if (m.replyClass && NEGATIVE.has(m.replyClass)) return 'negative';
  if (m.tone) return m.tone;
  if (m.replyClass) return WARM.has(m.replyClass) ? 'warm' : 'neutral';
  if (!m.text) return 'neutral';
  const s = heuristicSignal(writtenWords(m.text), 'inbound', now);
  if (s.signal === 'reply_decline' && s.confidence >= 0.8) return 'negative';
  return s.signal === 'reply_positive' || s.signal === 'thank_you' ? 'warm' : 'neutral';
}

/** Short and stable: the same on the server and in the browser for the same messages. */
function versionOf(lastIn: string | undefined, answered: boolean): string {
  // to the second: the two sides keep the milliseconds differently
  const at = lastIn ? Math.floor(Date.parse(lastIn) / 1000).toString(36) : '0';
  return `${at}.${answered ? 1 : 0}`;
}

const YEAR_WORDS =
  /\b(freshman|sophomore|junior|senior|first[- ]year|second[- ]year|third[- ]year|fourth[- ]year|undergrad(?:uate)?|grad student|class of 20\d\d)\b/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What the student said about themselves to this person, read from their own messages. */
export function toldTo(mine: readonly string[], s: BriefInput['student']): string[] {
  const text = mine.join('\n');
  if (!text.trim() || !s) return [];
  const says = (w: string | null | undefined) =>
    !!w && w.trim().length > 1 && new RegExp(`(^|[^A-Za-z])${esc(w.trim())}([^A-Za-z]|$)`, 'i').test(text);
  const out: string[] = [];
  const school = s.school?.trim();
  if (school && (says(school) || says(schoolShort(school)))) out.push(`school (${schoolShort(school)})`);
  const year = text.match(YEAR_WORDS)?.[0];
  if (year && /\b(i'?m|i am|as)\b/i.test(text)) out.push(`year (${year.toLowerCase()})`);
  const major = s.majors?.find((m) => says(m));
  if (major) out.push(`major (${major})`);
  if (says(s.org)) out.push(`where they work (${s.org!.trim()})`);
  return out;
}

const COMMON =
  /\b(the|and|you|for|that|this|with|have|are|was|but|not|your|what|can|will|just|from|about|would|it|is|to|of|in|i|a|me|my|on|at|be|do|so|if|we|hey|hi|yes|yeah|no|ok|good|thanks?|let|know|how|when)\b/gi;

/** Enough words, and hardly any of them the common English ones. */
function notEnglish(texts: string[]): boolean {
  const text = texts.join(' ');
  const n = text.match(/[\p{L}']+/gu)?.length ?? 0;
  const latin = text.match(/[A-Za-z']+/g)?.length ?? 0;
  if (n < 15 && !(n >= 5 && latin / n < 0.3)) return false;
  return (text.match(COMMON)?.length ?? 0) / n < 0.1;
}

function conversationOf(rows: TalkMessage[]): TalkLine[] {
  const said = rows
    .map((m) => ({ m, text: writtenWords(m.text) || (m.text ?? '').trim() }))
    .filter((x) => x.text);
  const newest = said.slice(-CONVERSATION_MESSAGES).reverse();
  const out: TalkLine[] = [];
  let left = CONVERSATION_TOTAL;
  const lastIn = newest.find((x) => !x.m.out)?.m.id;
  for (const { m, text } of newest) {
    const max = Math.min(left, m.id === lastIn ? NEWEST_CHARS : CONVERSATION_CHARS);
    if (max < 40 && out.length) break;
    const cut = text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
    left -= cut.length;
    out.push({ id: m.id, at: m.at, from: m.out ? 'student' : 'them', channel: m.channel, text: cut });
  }
  return out.reverse();
}

export function buildBrief(i: BriefInput): RelationshipBrief {
  const rows = i.messages
    // a group thread or a copy is not the two of them talking (plan 48)
    .filter((m) => !m.group && !m.automated && Number.isFinite(Date.parse(m.at)))
    .map((m) => ({ ...m, at: new Date(m.at).toISOString() }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const mine = rows.filter((m) => m.out);
  const theirs = rows.filter((m) => !m.out && m.replyClass !== 'out_of_office');
  const lastIn = theirs.at(-1);
  const lastOut = mine.at(-1);
  const last = rows.at(-1);
  const past = (i.calls ?? [])
    .filter((c) => Date.parse(c.at) <= i.now.getTime())
    .map((c) => c.at)
    .sort();
  const next = (i.calls ?? [])
    .filter((c) => Date.parse(c.at) > i.now.getTime())
    .map((c) => c.at)
    .sort();
  const met = i.mark === 'not' ? false : past.length > 0 || i.mark === 'talked';
  const lastTone = toneOf(lastIn, i.now);
  let stage: Stage;
  if (i.doNotContact || lastTone === 'negative') stage = 'closed';
  else if (!rows.length || (!mine.length && !theirs.length)) stage = 'never';
  else if (!theirs.length) stage = 'reached_out';
  else if (!mine.length) stage = 'they_wrote';
  else stage = i.now.getTime() - Date.parse(last!.at) <= ACTIVE_DAYS * DAY ? 'active' : 'dormant';
  const total = mine.length + theirs.length;
  // where they both write, by the newest message of theirs on a channel the student has written on too
  const outOn = new Set(mine.map((m) => m.channel));
  const live = [...theirs].reverse().find((m) => outOn.has(m.channel))?.channel ?? lastIn?.channel;
  const known =
    i.mark !== 'not' &&
    (theirs.length > 0 || met || (!!i.talked && stage !== 'reached_out') || i.mark === 'talked');
  const texts = rows
    .slice(-20)
    .map((m) => writtenWords(m.text))
    .filter(Boolean);
  return {
    version: versionOf(lastIn?.at, !!lastIn && !!lastOut && lastOut.at > lastIn.at),
    stage,
    depth: total === 0 ? 'none' : total <= 5 ? 'light' : 'deep',
    met,
    known,
    counts: {
      in: theirs.length,
      out: mine.length,
      ...(rows[0] ? { firstAt: rows[0].at } : {}),
      ...(last ? { lastAt: last.at } : {}),
      ...(lastIn ? { lastInAt: lastIn.at } : {}),
      ...(lastOut ? { lastOutAt: lastOut.at } : {}),
      withoutText: rows.filter((m) => !m.text?.trim()).length,
    },
    ...(live ? { liveChannel: live } : {}),
    conversation: conversationOf(rows),
    open: openItems(rows, i.now),
    lastTone,
    told: toldTo(
      mine.map((m) => writtenWords(m.text)),
      i.student,
    ),
    ...(next[0]
      ? { call: { at: next[0], upcoming: true } }
      : past.length
        ? { call: { at: past.at(-1)!, upcoming: false } }
        : {}),
    otherLanguage: notEnglish(texts),
  };
}

/** What waits on the student, newest first within fresh, then the old ones. */
export const waitingOnStudent = (b: RelationshipBrief): OpenItem[] =>
  b.open.filter((o) => o.owner === 'student');

/** The calendar day and the clock time of a moment, on the student's own clock (this device's when no zone is given). */
export function clockOf(at: string | Date, tz?: string): { day: string; time: string } {
  const p = new Intl.DateTimeFormat('en-US', {
    ...(tz ? { timeZone: tz } : {}),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(at));
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

/** "2026-12-26 09:30" on the student's own clock, the one "today" is said on. */
export function stampOf(at: string | Date, tz?: string): string {
  const c = clockOf(at, tz);
  return `${c.day} ${c.time}`;
}

/** Whole days between two moments by the calendar: last night was yesterday, however few hours ago. */
export function daysSince(at: string, now: Date, tz?: string): number {
  return Math.round((Date.parse(clockOf(now, tz).day) - Date.parse(clockOf(at, tz).day)) / DAY);
}

/** How long ago, as a person says it. */
export function agoWords(at: string, now: Date, tz?: string): string {
  const days = daysSince(at, now, tz);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 700) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

const CHANNEL_WORDS: Record<string, string> = {
  gmail: 'email',
  email: 'email',
  linkedin: 'LinkedIn',
  instagram: 'Instagram',
  x: 'X',
  imessage: 'texts',
};
export const channelWord = (c: string) => CHANNEL_WORDS[c] ?? c;

/** Where they stand, for the writer, in plain lines. */
export function relationshipText(b: RelationshipBrief, first: string, now: Date, tz?: string): string {
  const c = b.counts;
  const stage: Record<Stage, string> = {
    never: b.known
      ? `they have talked before (a call, a meeting or in person); no messages between them are on record`
      : `they have never written to each other`,
    reached_out: `the user has written ${c.out === 1 ? 'once' : `${c.out} times`}; ${first} has not answered yet`,
    they_wrote: `${first} wrote to the user; the user has not written back yet`,
    active: 'they are in touch and know each other',
    dormant: 'they know each other and have not written in a while',
    closed: `the last thing ${first} said was a no, or they asked not to be written to`,
  };
  const channels = [...new Set(b.conversation.map((m) => channelWord(m.channel)))];
  return [
    stage[b.stage],
    c.in + c.out
      ? `messages: ${c.out} from the user, ${c.in} from ${first}${channels.length ? `, on ${channels.join(' and ')}` : ''}`
      : '',
    c.lastAt
      ? `last message: ${agoWords(c.lastAt, now, tz)}, from ${c.lastOutAt === c.lastAt ? 'the user' : first}`
      : '',
    b.met && b.stage !== 'never' ? 'they have had a call or met' : '',
    b.call?.upcoming ? `a call with them is booked for ${stampOf(b.call.at, tz)}` : '',
    b.told.length ? `${first} already knows the user's ${b.told.join(', ')}` : '',
    c.withoutText
      ? `${c.withoutText} of their messages are on record without the text: say nothing about what was said in them`
      : '',
    b.otherLanguage ? 'they do not write to each other in English: write in the language they use' : '',
  ]
    .filter(Boolean)
    .join('\n');
}
