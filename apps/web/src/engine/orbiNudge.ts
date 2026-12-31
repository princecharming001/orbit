/**
 * When Orbi leans out of its corner, and with what. It does so once a day at most, only when there is one thing worth
 * doing and nothing is in the way, and less and less when it is not pressed. The one thing is picked by what the
 * student said is hard for them. Nothing here says a word or moves anything.
 */

import type { OutboundMessage, Person, Suggestion, User } from '@orbit/core';
import { pendingSuggestions } from '../db/reads';
import { db } from '../db/schema';
import { keepHere, readHere } from './onDevice';
import { type DailyGoal, readGoal, readToday, type Today } from './orbiGoals';
import { dayOf } from './orbiMind';
import { realCalls } from './realCalls';
import { stillTrue } from './today';
import { type WaitingReply, waitingOnYou } from './waitingOn';

const DAY = 86_400_000;
/** The first hour a goal that is not done is brought up. */
export const LATER_IN_THE_DAY = 15;

export interface NudgeMind {
  /** the day of its last peek */
  peeked?: string;
  /** peeks in a row the student saw and did not press */
  missed: number;
  /** left alone until then */
  until?: string;
  off?: boolean;
}
const keyOf = (userId: string) => `orbit:orbi-nudge:${userId}`;
export function readNudges(userId: string): NudgeMind {
  try {
    const m = JSON.parse(readHere(keyOf(userId)) ?? 'null') as Partial<NudgeMind> | null;
    if (m) return { ...m, missed: typeof m.missed === 'number' ? m.missed : 0 };
  } catch {
    // a blocked store: it starts over
  }
  return { missed: 0 };
}
export function changeNudges(userId: string, change: (m: NudgeMind) => Partial<NudgeMind>): NudgeMind {
  const was = readNudges(userId);
  const next = { ...was, ...change(was) };
  try {
    keepHere(keyOf(userId), JSON.stringify(next));
  } catch {
    // as above
  }
  return next;
}

/** A press is a yes: it climbs one step back. */
export const pressed = (userId: string) =>
  changeNudges(userId, (m) => ({ missed: Math.max(0, m.missed - 2) }));
export const ignored = (userId: string) => changeNudges(userId, (m) => ({ missed: m.missed + 1 }));
/** Tomorrow at midnight, or in a week. */
export const leaveAlone = (userId: string, days: number, now = new Date()) => {
  const until = new Date(now);
  until.setDate(until.getDate() + days);
  until.setHours(0, 0, 0, 0);
  return changeNudges(userId, () => ({ until: until.toISOString() }));
};

/** Whether it may lean out at all today. */
export function mayPeek(m: NudgeMind, now: Date): boolean {
  const hour = now.getHours();
  if (m.off || hour < 8 || hour >= 22) return false;
  if (m.until && Date.parse(m.until) > now.getTime()) return false;
  const today = dayOf(now);
  if (m.peeked === today) return false;
  // four in a row unpressed: it waits to be pressed
  if (m.missed >= 4) return false;
  // two in a row: every third day
  if (m.missed >= 2 && m.peeked) return now.getTime() - Date.parse(`${m.peeked}T12:00:00`) > 2.4 * DAY;
  return true;
}

export type Nudge =
  | { kind: 'reply'; who: Person; at: string }
  /** `accepted`: they said yes to the invite, and the first message is what is due */
  | { kind: 'followUp'; who: Person; days?: number; draftId?: string; accepted?: boolean }
  | { kind: 'write'; who: Person; draftId?: string }
  | { kind: 'find' }
  /** someone they know and have not talked to in a while */
  | { kind: 'catch' }
  | { kind: 'prep'; who: Person };

export interface Waiting {
  replies: { who: Person; at: string }[];
  followUps: { who: Person; draftId?: string; days?: number; accepted?: boolean }[];
  /** first messages to people they have not written to */
  drafts: { who: Person; draftId?: string }[];
  /** messages to people they know and have not talked to in a while */
  catchUps?: { who: Person; draftId?: string }[];
  calls: { who: Person }[];
}

/**
 * The one thing to bring up, or nothing. Someone who wrote back or a follow up that is due is worth it on any day and
 * at any hour; a goal that is not done only on a day they picked, later in the day.
 */
export function nudgeFor(
  w: Waiting,
  g: DailyGoal,
  t: Today,
  now: Date,
  /** they asked what is left: the hour does not matter */
  asked = false,
): Nudge | undefined {
  const reply = w.replies[0] && ({ kind: 'reply', ...w.replies[0] } as const);
  const due = w.followUps[0] && ({ kind: 'followUp', ...w.followUps[0] } as const);
  // whoever forgets is told about the follow up first
  const useful = g.blocks.includes('forget') ? (due ?? reply) : (reply ?? due);
  if (useful) return useful;
  if (!t.on || t.done || t.stopped || (!asked && now.getHours() < LATER_IN_THE_DAY)) return undefined;
  // the week is where it should be: nothing is asked of today
  if (t.ahead && !asked) return undefined;
  const left = t.parts.filter((p) => p.done < 1).map((p) => p.habit);
  const write = w.drafts[0];
  const writes = left.some((h) => h === 'one' || h === 'three' || h === 'write');
  if (writes && write) return { kind: 'write', ...write };
  if (left.includes('prep') && w.calls[0]) return { kind: 'prep', who: w.calls[0].who };
  if (left.includes('catch')) {
    const known = w.catchUps?.find((x) => x.draftId);
    return known ? { kind: 'write', ...known } : { kind: 'catch' };
  }
  // answers and follow ups come up by themselves when there are any
  if (g.acts?.length) return writes || left.includes('find') ? { kind: 'find' } : undefined;
  // nobody to write to yet is a reason to find someone
  if (left.length && (left.includes('find') || !write)) return { kind: 'find' };
  return undefined;
}

const OPEN = new Set<OutboundMessage['status']>(['draft']);

/** What there is to bring up right now, newest replies and best people first. */
export async function readWaitingFor(user: Pick<User, 'id'>, now = new Date()): Promise<Waiting> {
  const [replies, cards, events] = await Promise.all([
    waitingOnYou(user.id, now).catch(() => [] as WaitingReply[]),
    pendingSuggestions(user.id),
    db.events
      .where('startAt')
      .between(now.toISOString(), new Date(now.getTime() + 36 * 3_600_000).toISOString())
      .filter((e) => e.userId === user.id && e.status !== 'cancelled' && !!e.attendeePersonIds[0])
      .sortBy('startAt')
      .then((all) => realCalls(user.id, all)),
  ]);
  const live = cards
    .filter((s) => s.personId && !s.deferred && stillTrue(s, now))
    .sort((a, b) => b.priorityScore - a.priorityScore || a.id.localeCompare(b.id));
  const ids = [
    ...replies.map((r) => r.personId),
    ...live.map((s) => s.personId!),
    ...events.map((e) => e.attendeePersonIds[0]!),
  ];
  const [found, drafts] = await Promise.all([
    db.people.bulkGet([...new Set(ids)]),
    db.outbound.bulkGet(live.map((s) => s.outboundMessageId ?? '')),
  ]);
  const people = new Map(
    found
      .filter((p): p is Person => !!p && p.isHuman && !p.hiddenAt && !p.doNotContact && !p.coldPitch)
      .map((p) => [p.id, p]),
  );
  const draft = new Map(drafts.filter((d): d is OutboundMessage => !!d).map((d) => [d.id, d]));
  const written = (s: Suggestion) => {
    const d = s.outboundMessageId ? draft.get(s.outboundMessageId) : undefined;
    return d && OPEN.has(d.status) ? { draftId: d.id } : {};
  };
  const from = (kinds: ReadonlySet<Suggestion['kind']>) =>
    live
      .filter((s) => kinds.has(s.kind) && people.has(s.personId!))
      .map((s) => ({
        s,
        who: people.get(s.personId!)!,
        ...written(s),
        ...(s.payload?.afterAccept ? { accepted: true } : {}),
      }))
      // the one already written comes first: that is the two minutes it takes
      .sort((a, b) => Number(!!b.draftId) - Number(!!a.draftId))
      .map(({ s: _, ...x }) => x);
  const lastTo = new Map<string, string>();
  for (const o of await db.outbound.where('[userId+status]').equals([user.id, 'sent']).toArray())
    if (o.sentAt && o.sentAt > (lastTo.get(o.personId) ?? '')) lastTo.set(o.personId, o.sentAt);
  return {
    replies: replies
      .filter((r) => people.has(r.personId))
      .map((r) => ({ who: people.get(r.personId)!, at: r.at })),
    followUps: from(new Set<Suggestion['kind']>(['follow_up_bump'])).map((x) => {
      const at = lastTo.get(x.who.id);
      return {
        ...x,
        ...(at && !x.accepted ? { days: Math.floor((now.getTime() - Date.parse(at)) / DAY) } : {}),
      };
    }),
    drafts: from(new Set<Suggestion['kind']>(['new_outreach'])),
    catchUps: from(new Set<Suggestion['kind']>(['reconnect'])),
    calls: events
      .filter((e) => people.has(e.attendeePersonIds[0]!))
      .map((e) => ({ who: people.get(e.attendeePersonIds[0]!)! })),
  };
}

/** The first thing to do once a goal is set. */
export type FirstStep =
  | { kind: 'write' | 'followUp'; who: Person; draftId: string }
  | { kind: 'catch' }
  | { kind: 'find' };
/** Goals a message already written gets them closer to; who it is for only matters to the ones about a kind of person. */
const BY_WRITING = new Set(['write', 'ask', 'reach', 'calls', 'chats']);
const BY_KNOWING = new Set(['catch']);
/** One thing they can do right now for a goal they just set: something already written if there is any, else a start. */
export function firstStep(g: Pick<DailyGoal, 'acts'>, w: Waiting): FirstStep {
  const acts = (g.acts ?? []).map((a) => a.k);
  const ready = <T extends { draftId?: string }>(all: T[]) =>
    all.find((x): x is T & { draftId: string } => !!x.draftId);
  for (const k of acts) {
    const kind = BY_WRITING.has(k) || BY_KNOWING.has(k) ? 'write' : k === 'followUp' ? 'followUp' : undefined;
    const from = BY_KNOWING.has(k) ? (w.catchUps ?? []) : kind === 'write' ? w.drafts : w.followUps;
    const x = kind && ready(from);
    if (kind && x) return { kind, who: x.who, draftId: x.draftId };
  }
  return { kind: acts[0] && BY_KNOWING.has(acts[0]) ? 'catch' : 'find' };
}

export interface Look {
  goal: DailyGoal;
  today: Today;
  waiting?: Waiting;
  nudge?: Nudge;
}
/** Everything it needs to know to draw its ring and to decide whether to lean out. */
export async function lookAtToday(
  user: Pick<User, 'id' | 'timezone'>,
  now = new Date(),
  asked = false,
): Promise<Look> {
  const goal = readGoal(user.id);
  // it does not lean out for someone who never told it a thing
  if (!goal.setAt) return { goal, today: await readToday(user, goal, now) };
  const waiting = await readWaitingFor(user, now);
  const today = await readToday(user, goal, now, waiting.replies.length);
  const nudge = nudgeFor(waiting, goal, today, now, asked);
  return { goal, today, waiting, ...(nudge ? { nudge } : {}) };
}
