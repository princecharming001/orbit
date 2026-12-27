/**
 * What to write before writing it (plan 53 §4.5). A caller asks for a kind of message; where the two stand decides
 * whether that is what goes out, what it has to deal with first, or whether anything should go at all. The kind that
 * was asked for is kept beside the kind written, because every dedupe, cap and safety rule keys on it.
 */
import type { MessageKind } from '../types';
import { agoWords, daysSince, type RelationshipBrief, waitingOnStudent } from './brief';
import type { OpenItem } from './open';
import { type Move, moveOf } from './register';

const DAY = 86_400_000;

export type PlanDo = 'write' | 'answer_first' | 'combine' | 'ask_student' | 'hold' | 'skip';

export interface DraftPlan {
  do: PlanDo;
  askedKind: MessageKind;
  kind: MessageKind;
  move: Move;
  /** what the message must deal with, in order */
  addresses: OpenItem[];
  /** the message carries no ask: they said no, a call is booked, or the ask waits */
  noAsk?: boolean;
  /** one sentence for the student; empty when there is nothing to say */
  reason: string;
  /** the brief it was planned from */
  version: string;
}

export interface PlanOptions {
  now: Date;
  first: string;
  /** Orbit started this on its own (cadence, the morning cards), the student did not ask */
  orbitStarted?: boolean;
  /** the ask this message would carry */
  ask?: 'call' | 'question' | 'interest' | 'intro' | 'none';
  /** another unsent draft to them is waiting */
  otherDraft?: boolean;
  /** the item the student chose to leave out */
  leaveOut?: ReadonlySet<string>;
  /** the student's time zone, for "from Tuesday"; this device's when not given */
  tz?: string;
}

const FIRST = new Set<MessageKind>(['outreach', 'first_touch', 'warm_first_touch']);
/** Notes that ask for nothing: when something waits, the note is the answer. */
const KEEP_IN_TOUCH = new Set<MessageKind>(['nurture', 'reengage', 'congratulate', 'bump']);
/** Written to someone else about them, or by the student: where the two stand does not change it. */
const AS_ASKED = new Set<MessageKind>(['forwardable_blurb', 'forward_intro']);
/** Things only the student can say yes to, or knows the answer of. */
const ASKS = new Set<OpenItem['kind']>(['question', 'request', 'time', 'offer', 'handoff']);
/** An ask within a week of one that got no answer is one too many. */
const STACKED_ASK_DAYS = 7;

const weekday = (at: string, now: Date, tz?: string) => {
  const days = daysSince(at, now, tz);
  if (days < 1) return 'today';
  if (days < 7)
    return `from ${new Date(at).toLocaleDateString('en-US', { weekday: 'long', ...(tz ? { timeZone: tz } : {}) })}`;
  return `from ${agoWords(at, now, tz)}`;
};

const NAMES: Record<OpenItem['kind'], string> = {
  question: 'question',
  request: 'request',
  time: 'message about a time',
  offer: 'offer',
  promise: 'promise',
  handoff: 'introduction',
  later: 'message',
};

/** "Answers Maya's question from Tuesday first". */
export function reasonFor(items: OpenItem[], first: string, now: Date, tz?: string): string {
  const it = items[0];
  if (!it) return '';
  if (it.kind === 'promise') return `Picks up what you said you'd do ${agoWords(it.at, now, tz)}`;
  const more = items.length > 1 ? ` and ${items.length - 1} more` : '';
  return `Answers ${first}'s ${NAMES[it.kind]} ${weekday(it.at, now, tz)}${more} first`;
}

export function planDraft(asked: MessageKind, b: RelationshipBrief, o: PlanOptions): DraftPlan {
  const last = b.conversation.at(-1);
  const at = b.counts.lastAt;
  const move = moveOf(
    at
      ? { out: b.counts.lastOutAt === at, at }
      : last
        ? { out: last.from === 'student', at: last.at }
        : undefined,
    o.now,
  );
  const base = {
    askedKind: asked,
    kind: asked,
    move,
    addresses: [] as OpenItem[],
    reason: '',
    version: b.version,
  };
  if (AS_ASKED.has(asked)) return { ...base, do: 'write' };

  const waiting = waitingOnStudent(b).filter((x) => !o.leaveOut?.has(x.messageId));
  const fresh = waiting.filter((x) => x.age === 'fresh' && x.kind !== 'later');
  const later = waiting.find((x) => x.kind === 'later');
  const items = waiting.filter((x) => x.kind !== 'later');

  if (b.stage === 'closed') {
    if (o.orbitStarted) return { ...base, do: 'skip', reason: `${o.first} said no last time` };
    // a reply to a no is a thank-you for the answer, as it always was
    if (asked !== 'reply')
      return { ...base, do: 'write', noAsk: true, reason: `The last thing ${o.first} said was a no` };
  }
  if (asked === 'reply') return { ...base, do: 'write', addresses: items };

  if (o.orbitStarted) {
    if (o.otherDraft)
      return { ...base, do: 'hold', reason: `Another message to ${o.first} is waiting in Drafts` };
    if (later && later.age === 'fresh')
      return { ...base, do: 'hold', reason: `${o.first} asked to hear from you later` };
    // a question or a yes only the student can give is put to them, never filled in
    if (fresh.some((x) => ASKS.has(x.kind)))
      return {
        ...base,
        do: 'ask_student',
        addresses: fresh,
        reason: reasonFor(fresh, o.first, o.now, o.tz)
          .replace(/^Answers /, '')
          .replace(/ first$/, ' is waiting on you'),
      };
    const lastOut = b.counts.lastOutAt;
    const unanswered = !!lastOut && (!b.counts.lastInAt || lastOut > b.counts.lastInAt);
    if (
      unanswered &&
      asked !== 'bump' &&
      o.now.getTime() - Date.parse(lastOut) < STACKED_ASK_DAYS * DAY &&
      b.open.some((x) => x.owner === 'them')
    )
      return { ...base, do: 'hold', reason: `${o.first} has not answered your last message yet` };
  }

  const callBooked = !!b.call?.upcoming && o.ask === 'call';
  if (items.length) {
    const reason = reasonFor(items, o.first, o.now, o.tz);
    // a keep-in-touch note to someone who is waiting is the answer they are waiting for
    if (KEEP_IN_TOUCH.has(asked) && fresh.some((x) => ASKS.has(x.kind)))
      return { ...base, do: 'answer_first', kind: 'reply', addresses: items, reason };
    return { ...base, do: 'combine', addresses: items, ...(callBooked ? { noAsk: true } : {}), reason };
  }
  if (callBooked)
    return { ...base, do: 'write', noAsk: true, reason: `You already have a call booked with ${o.first}` };
  return { ...base, do: 'write' };
}

/** A first message asked for, to someone the student already talks with: written as the next message, not the first. */
export const isContinuation = (asked: MessageKind, b: RelationshipBrief): boolean =>
  FIRST.has(asked) && b.known;

/** What the message must deal with, for the writer. */
export function openText(
  plan: DraftPlan,
  b: RelationshipBrief,
  first: string,
  now: Date,
  tz?: string,
): string {
  const lines = plan.addresses.map((x) =>
    x.kind === 'promise'
      ? `the user said they would, ${agoWords(x.at, now, tz)}, and has not written since: "${x.text}"`
      : `${first} ${agoWords(x.at, now, tz)} (${x.kind}${x.age === 'stale' ? ', long unanswered' : ''}): "${x.text}"`,
  );
  const owed = b.open.filter((x) => x.owner === 'them');
  if (owed.length && plan.kind !== 'reply')
    lines.push(`not answered by ${first} yet, so do not ask it again as if new: "${owed[0]!.text}"`);
  return lines.join('\n');
}
