/**
 * Whether the student has talked to someone (plan 48): one value per person, worked out by the same rules on the
 * server (ingest/score.ts, beside the tie score) and in a browser account, and the only thing a "people I haven't
 * talked to" filter reads. It says what Orbit has seen, never more: `none` means nothing direct was found in what
 * Orbit read, not that the two never spoke.
 *
 *   talked       a direct exchange: both wrote in a thread of at most three people, they wrote back after the student
 *                wrote (any direct thread), or a meeting of at most four that the student did not decline
 *   reached_out  the student wrote to them directly, or sent a connection request, and nothing came back since
 *   they_wrote   they wrote directly and the student has not written since
 *   group        only shared a room: a thread of four to eight both wrote in, or a meeting of five to eight
 *   none         nothing direct (a LinkedIn connection, a comment, a CC line, an introduction nobody answered)
 */
import type { ChatStage, ID, Person } from '../types';
import type { TieHistory } from './tieScore';

export const CONTACT_STATES = ['talked', 'group', 'reached_out', 'they_wrote', 'none'] as const;
export type ContactState = (typeof CONTACT_STATES)[number];
/** What the state rests on. */
export type ContactVia = 'email' | 'linkedin' | 'meeting' | 'request' | 'chat' | 'mark' | 'close';

export interface ContactFact {
  state: ContactState;
  /** the last direct message either way, counted meeting or request */
  lastAt?: string;
  via?: ContactVia;
}

/** The student's own word on whether they have talked, for calls and meetings Orbit cannot see. */
export interface ContactMark {
  verdict: 'talked' | 'not';
  by: 'student';
  at: string;
}

/** What a search can ask for (search/spec.ts `relationship.contact`). */
export const CONTACT_FILTERS = ['not_talked', 'not_contacted', 'talked', 'contacted', 'no_reply'] as const;
export type ContactFilter = (typeof CONTACT_FILTERS)[number];

/**
 * Who passes each filter. `group` passes none: it is neither talking nor clearly not. "Haven't talked to" is no
 * message either way: someone the student wrote to, or who wrote to them, is left out even with no answer.
 */
const PASSES: Record<ContactFilter, ReadonlySet<ContactState>> = {
  not_talked: new Set(['none']),
  not_contacted: new Set(['none', 'they_wrote']),
  talked: new Set(['talked']),
  contacted: new Set(['reached_out', 'talked']),
  no_reply: new Set(['reached_out']),
};
export const contactPasses = (state: ContactState, filter: ContactFilter): boolean =>
  PASSES[filter].has(state);

/** "Haven't talked to" and "haven't contacted": the filters a stranger can meet. The others need the student's own people. */
export const isNotFilter = (f: ContactFilter | undefined): boolean =>
  f === 'not_talked' || f === 'not_contacted';

/** Family and a partner count as talked to: Orbit not seeing it says nothing. */
export const isAlwaysTalked = (type: string | undefined): boolean => type === 'family' || type === 'partner';

const DAY = 86_400_000;
/** Everyone on a direct thread, the student included. */
const DIRECT_THREAD = 3;
const DIRECT_MEETING = 4;
const GROUP_MAX = 8;
const NO_CONTACT: ContactFact = { state: 'none' };

/** The contact state from someone's history. One pass over what the tie score already loaded. */
export function contactFactOf(
  h: Pick<TieHistory, 'messages' | 'meetings'>,
  now: Date = new Date(),
  opts: {
    /** when a connection request went out through Orbit */
    requestedAt?: string;
    /** family or a partner: talked to, whether or not Orbit sees it */
    close?: boolean;
  } = {},
): ContactFact {
  const limit = now.getTime() + DAY;
  const time = (iso: string) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) && t <= limit ? Math.min(t, now.getTime()) : undefined;
  };
  let firstOut = Number.POSITIVE_INFINITY;
  let lastOut = Number.NEGATIVE_INFINITY;
  let lastIn = Number.NEGATIVE_INFINITY;
  let lastDirect = Number.NEGATIVE_INFINITY;
  let lastGroup = Number.NEGATIVE_INFINITY;
  let directVia: ContactVia | undefined;
  let groupVia: ContactVia | undefined;
  let met = false;
  // which ways each thread went, direct ones and small groups apart: 1 in, 2 out, 3 both
  const direct = new Map<string, number>();
  const group = new Map<string, { ways: number; last: number; via: ContactVia }>();
  for (const m of h.messages) {
    if (m.automated || (m.channel !== 'email' && m.channel !== 'linkedin')) continue;
    if (m.threadParticipants > GROUP_MAX) continue;
    const t = time(m.at);
    if (t === undefined) continue;
    const way = m.direction === 'out' ? 2 : 1;
    if (m.threadParticipants <= DIRECT_THREAD) {
      direct.set(m.threadId, (direct.get(m.threadId) ?? 0) | way);
      if (way === 2) {
        if (t < firstOut) firstOut = t;
        if (t > lastOut) lastOut = t;
      } else if (t > lastIn) lastIn = t;
      if (t > lastDirect) {
        lastDirect = t;
        directVia = m.channel;
      }
    } else {
      const g = group.get(m.threadId) ?? { ways: 0, last: t, via: m.channel };
      g.ways |= way;
      if (t >= g.last) g.last = t;
      group.set(m.threadId, g);
    }
  }
  for (const m of h.meetings) {
    if (m.declined || m.attendees > GROUP_MAX) continue;
    const t = time(m.at);
    if (t === undefined || Date.parse(m.at) > now.getTime()) continue;
    if (m.attendees <= DIRECT_MEETING) {
      met = true;
      if (t > lastDirect) {
        lastDirect = t;
        directVia = 'meeting';
      }
    } else if (t > lastGroup) {
      lastGroup = t;
      groupVia = 'meeting';
    }
  }
  for (const g of group.values())
    if (g.ways === 3 && g.last > lastGroup) {
      lastGroup = g.last;
      groupVia = g.via;
    }
  const iso = (t: number) => new Date(t).toISOString();
  const seen = Number.isFinite(lastDirect);
  const asked = opts.requestedAt ? time(opts.requestedAt) : undefined;
  // they wrote after the student did, whatever the thread, or after a connection request
  const both =
    [...direct.values()].some((w) => w === 3) || lastIn > firstOut || (asked !== undefined && lastIn > asked);
  if (met || both) return { state: 'talked', lastAt: iso(lastDirect), via: directVia };
  if (opts.close) return { state: 'talked', ...(seen ? { lastAt: iso(lastDirect) } : {}), via: 'close' };
  if (Number.isFinite(lastOut)) {
    const later = asked !== undefined && asked > lastOut;
    return { state: 'reached_out', lastAt: iso(later ? asked : lastOut), via: later ? 'request' : directVia };
  }
  if (asked !== undefined) return { state: 'reached_out', lastAt: iso(asked), via: 'request' };
  if (Number.isFinite(lastGroup)) return { state: 'group', lastAt: iso(lastGroup), via: groupVia };
  if (seen) return { state: 'they_wrote', lastAt: iso(lastDirect), via: directVia };
  return NO_CONTACT;
}

/** What a pipeline stage says about contact. Archived says nothing: a card can be put away untouched. */
const STAGE_STATE: Record<ChatStage, ContactState> = {
  identified: 'none',
  warming: 'none',
  outreach_sent: 'reached_out',
  no_response: 'reached_out',
  replied: 'talked',
  scheduling: 'talked',
  scheduled: 'talked',
  completed: 'talked',
  followed_up: 'talked',
  nurturing: 'talked',
  declined: 'talked',
  archived: 'none',
};
const RANK: Record<ContactState, number> = { none: 0, they_wrote: 1, group: 2, reached_out: 3, talked: 4 };

/** The furthest contact among someone's pipeline cards. */
export function contactOfStages(stages: readonly (ChatStage | undefined)[]): ContactState {
  let best: ContactState = 'none';
  for (const s of stages) {
    const x = s ? (STAGE_STATE[s] ?? 'none') : 'none';
    if (RANK[x] > RANK[best]) best = x;
  }
  return best;
}

/** The higher of two states: the one that says more happened. */
export const furtherContact = (a: ContactState, b: ContactState): ContactState => (RANK[b] > RANK[a] ? b : a);

/** What Orbit can say about one person now. */
export interface ContactView extends Omit<ContactFact, 'state'> {
  /** undefined: not worked out yet for this person (the account's first run is still to come) */
  state?: ContactState;
  /** not worked out, but there is mail, a meeting or a card with them: never listed as someone not contacted */
  touched?: boolean;
}

type ContactPerson = Pick<Person, 'contact' | 'contactMark' | 'lastInteractionAt' | 'linkedinConnectedOn'> & {
  interactionCount?: number;
  strengthBreakdown?: Person['strengthBreakdown'];
};

/**
 * The state of one person: the stored fact, their pipeline cards and the student's own mark. "We haven't talked"
 * holds until something newer than it; "I've talked to them" stays until it is taken back.
 */
export function contactViewOf(
  p: ContactPerson,
  stages: readonly (ChatStage | undefined)[] = [],
): ContactView {
  const stage = contactOfStages(stages);
  const mark = p.contactMark;
  const fact = p.contact;
  if (mark?.verdict === 'talked')
    return fact?.state === 'talked'
      ? { ...fact }
      : { state: 'talked', ...(fact?.lastAt ? { lastAt: fact.lastAt } : {}), via: 'mark' };
  if (mark?.verdict === 'not' && !(fact?.lastAt && fact.lastAt > mark.at))
    return { state: 'none', via: 'mark' };
  if (fact) {
    const state = furtherContact(fact.state, stage);
    return state === fact.state
      ? { ...fact }
      : { state, ...(fact.lastAt ? { lastAt: fact.lastAt } : {}), via: 'chat' };
  }
  const last = lastTouchBefore(p);
  if (stage !== 'none') return { state: stage, ...(last ? { lastAt: last } : {}), via: 'chat' };
  return last ? { lastAt: last, touched: true } : {};
}

/**
 * The last touch from the fields a person had before the contact state: an accepted connection is not one. A browser
 * account counts the connection as their one interaction; an Orbit account keeps no count, and the date the server
 * gives it is a message or a meeting, often on the day they connected.
 */
function lastTouchBefore(p: ContactPerson): string | undefined {
  const b = p.strengthBreakdown;
  if (b) return b.lastConversationAt;
  const day = p.linkedinConnectedOn?.slice(0, 10);
  if (day && p.lastInteractionAt?.slice(0, 10) === day && p.interactionCount === 1) return undefined;
  return p.lastInteractionAt;
}

/** Whether someone passes a filter: unknown when Orbit has nothing to tell by. `seen`: some mail or LinkedIn is in. */
export function contactAnswer(
  v: ContactView | undefined,
  filter: ContactFilter,
  seen: boolean,
  /** the student asked to see the people they only shared a group thread or meeting with too */
  withGroup = false,
): 'yes' | 'likely' | 'no' | 'unknown' {
  if (v?.state === 'group' && withGroup && isNotFilter(filter)) return 'yes';
  if (v?.state && (v.state !== 'none' || seen || v.via === 'mark'))
    return contactPasses(v.state, filter) ? 'yes' : 'no';
  if (v?.touched) return isNotFilter(filter) ? 'no' : 'unknown';
  // no mail, calendar or LinkedIn to tell by: someone with no sign of contact probably had none, and is said as likely
  if (!seen) return isNotFilter(filter) ? 'likely' : 'unknown';
  return isNotFilter(filter) ? 'yes' : 'no';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dateWords(iso: string, now: Date): string {
  const d = new Date(iso);
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? day : `${day}, ${d.getFullYear()}`;
}

/** The line under someone's name: dated, and only what Orbit has. Never "never". */
export function contactLine(v: ContactView | undefined, now: Date = new Date()): string {
  const on = v?.lastAt ? dateWords(v.lastAt, now) : undefined;
  switch (v?.state) {
    case 'talked':
      if (v.via === 'mark') return 'You said you’ve talked';
      if (v.via === 'meeting' && on) return `Met ${on}`;
      return on ? `In touch ${on}` : v.via === 'chat' ? 'Talked, from your pipeline' : 'You’ve talked';
    case 'group':
      return `Only in a group ${v.via === 'meeting' ? 'meeting' : 'thread'} with you${on ? `, ${on}` : ''}`;
    case 'reached_out':
      if (v.via === 'request') return `You sent a connection request${on ? ` ${on}` : ''}`;
      return `You wrote${on ? ` ${on}` : ''}. No reply seen`;
    case 'they_wrote':
      return `They wrote${on ? ` ${on}` : ''}. You haven’t answered`;
    case 'none':
      return v.via === 'mark' ? 'You said you haven’t talked' : 'No direct contact found';
    default:
      return v?.touched ? `Some contact${on ? `, last ${on}` : ''}` : '';
  }
}

/** Each filter as the student reads it, on a chip and in the filters. */
export const CONTACT_FILTER_LABELS: Record<ContactFilter, string> = {
  not_talked: 'Haven’t talked to',
  not_contacted: 'Never messaged',
  talked: 'Talked to',
  contacted: 'Messaged',
  no_reply: 'No reply from them',
};

/** The same person kept as two records shares the further state: pairs Orbit is still asking about. */
export function shareContact(views: Map<ID, ContactView>, pairs: readonly (readonly [ID, ID])[]): void {
  for (const [a, b] of pairs) {
    const x = views.get(a);
    const y = views.get(b);
    if (!x || !y) continue;
    const rank = (v: ContactView) => (v.state ? RANK[v.state] : v.touched ? 2 : 0);
    const best = rank(x) >= rank(y) ? x : y;
    if (rank(best) === 0) continue;
    views.set(a, best);
    views.set(b, best);
  }
}
