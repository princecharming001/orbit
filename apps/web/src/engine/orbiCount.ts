/**
 * How far the numbers of a goal have come, read from what Orbit already keeps: nobody ticks anything off. Each number
 * counts people, once each. A number a week is spread over the days they picked, so a day only asks for its piece.
 */
import type { CalendarEvent, CoffeeChat, OutboundMessage, Person } from '@orbit/core';
import { outboundIn } from '../db/reads';
import { db } from '../db/schema';
import { isCall } from './callsWeek';
import { messageableAmong } from './linkedinReach';
import { type Act, actsFor, KINDS, type Path, type Picked } from './orbiPaths';
import { realCalls } from './realCalls';
import { isFirstMessage } from './today';

/** What still helps with a number: orbiNudge.ts picks the one thing to bring up by it. */
export type Helps = 'write' | 'find' | 'followUp' | 'catch' | 'answer';
const HELPS: Record<string, Helps> = {
  write: 'write',
  ask: 'write',
  reach: 'write',
  calls: 'write',
  chats: 'write',
  followUp: 'followUp',
  catch: 'catch',
  replies: 'answer',
};

export interface Counted {
  k: string;
  name: string;
  helps: Helps;
  did: number;
  of: number;
}
export interface DayCount {
  parts: Counted[];
  /** nothing is due today: the parts are the whole week's, to show how far that is */
  ahead: boolean;
  /** counted today without being sure they are who the number is about */
  unsure?: { name: string; k: string };
}

const says = (p: Person) =>
  [p.currentTitle, p.headline, p.currentOrganizationRaw].filter(Boolean).join(' ').toLowerCase();
const RULE: Record<string, RegExp> = {
  investors: /\b(investors?|investing|investments?|venture|vc|angel|general partner|capital)\b/,
  professors: /\b(professor|prof|lecturer|faculty|dean)\b/,
  cofounders: /\b(co-?founders?|founders?|founding|entrepreneur)\b/,
  lab: /\b(lab|labs|laboratory|postdoc\w*|research (assistant|associate|scientist|fellow))\b/,
  grads: /\b(ph\.?d|doctoral|doctorate|grad(uate)? student|master'?s|mba)\b/,
};
/** These say so in their title; for the rest, a title without it proves nothing. */
const SAYS_SO = new Set(['investors', 'professors']);
/** Whether someone is the kind of person a number is about: undefined when nothing on their profile tells. */
export function fits(k: string, p: Person): boolean | undefined {
  if (k === 'professors' && p.relationshipType === 'professor') return true;
  const words = says(p);
  const rule = RULE[k];
  if (rule?.test(words)) return true;
  if (SAYS_SO.has(k) && words) return false;
  // plainly another kind of person: an investor is no customer
  return [...SAYS_SO].some((o) => o !== k && RULE[o]!.test(words)) ? false : undefined;
}

const KEEPING_UP = new Set<OutboundMessage['kind']>(['nurture', 'reengage', 'congratulate', 'report_back']);
const FOLLOWING_UP = new Set<OutboundMessage['kind']>(['bump', 'thank_you', 'report_back']);
const MINUTES = 60_000;

/** Something that happened, for one number: who it was with and when. */
interface Did {
  who: string;
  at: number;
}
const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN);

/** One of a series: each week's copy turns up by itself, and nobody booked it. */
const REPEATS = /_\d{8}(T\d{6}Z?)?$/;
const DAY = 86_400_000;
/** This many calls turning up at the same time is a calendar being read in, whatever else came with them. */
const READ_IN = 6;
/**
 * Calls that reached the calendar since `from`: an invite they were sent, or a booking page. The server says when it
 * first saw one, which can be the night after it was booked. A calendar read for the first time brings years with it,
 * so whatever arrived together with old events was there before.
 */
async function invited(userId: string, from: number): Promise<Did[]> {
  const madeAt = (e: CalendarEvent) => ms((e as { createdAt?: string }).createdAt);
  const all = await db.events
    .where('startAt')
    .above(new Date(from - 2 * DAY).toISOString())
    .filter(
      (e) =>
        e.userId === userId &&
        isCall(e) &&
        // with one person: a class or a team meeting is no call
        e.attendeePersonIds.length === 1 &&
        !REPEATS.test(e.externalEventId ?? ''),
    )
    .toArray();
  const calls = await realCalls(userId, all);
  const turnedUp = (e: CalendarEvent) =>
    !e.inviteSentAt && madeAt(e) >= from && ms(e.startAt) > madeAt(e) - 2 * DAY;
  const seen = calls.filter(turnedUp);
  // a calendar being read in is told by everything that came with it, calls or not
  const arrived = all.filter(turnedUp);
  const old = seen.length
    ? (
        await db.events
          .where('startAt')
          .below(new Date().toISOString())
          .filter((e) => e.userId === userId && madeAt(e) >= from && ms(e.startAt) < madeAt(e) - 8 * DAY)
          .toArray()
      ).map(madeAt)
    : [];
  const near = (a: number, b: number) => Math.abs(a - b) < 5 * MINUTES;
  const booked = seen.filter(
    (e) =>
      !old.some((at) => near(at, madeAt(e))) &&
      arrived.filter((x) => near(madeAt(x), madeAt(e))).length < READ_IN,
  );
  return [
    ...calls.filter((e) => ms(e.inviteSentAt) >= from).map((e) => ({ e, at: ms(e.inviteSentAt) })),
    ...booked.map((e) => ({ e, at: madeAt(e) })),
  ].map(({ e, at }) => ({ who: e.attendeePersonIds[0]!, at }));
}

/** Everything since `from` that counts, by number. */
async function since(userId: string, from: number, wanted: string[]) {
  const [allSent, chats, stages] = await Promise.all([
    outboundIn(userId, 'sent'),
    db.chats.where('userId').equals(userId).toArray(),
    db.stageEvents
      .where('userId')
      .equals(userId)
      .filter((e) => e.status === 'applied' || e.status === 'confirmed')
      .toArray(),
  ]);
  // a move to Scheduled that was taken back is no call
  const undone = (e: (typeof stages)[number]) =>
    stages.some(
      (x) =>
        x.chatId === e.chatId &&
        x.reason === 'user:undo' &&
        x.fromStage === 'scheduled' &&
        x.createdAt >= e.createdAt,
    );
  const sent = allSent.filter((o) => ms(o.sentAt) >= from).sort((a, b) => ms(a.sentAt) - ms(b.sentAt));
  const chatOf = new Map<string, CoffeeChat>(chats.map((c) => [c.id, c]));
  const asked = new Map<string, number>();
  for (const c of chats) {
    const at = ms(c.connectionRequestedAt);
    if (at >= from) asked.set(c.personId, Math.min(at, asked.get(c.personId) ?? at));
  }
  const firsts = sent.filter(isFirstMessage);
  const onLinkedIn = firsts.filter((o) => o.channel === 'linkedin');
  const reached = (await db.people.bulkGet([...new Set(onLinkedIn.map((o) => o.personId))])).filter(
    (p): p is Person => !!p,
  );
  const known = new Map(reached.map((p) => [p.id, p]));
  const open = await messageableAmong(reached);
  /** a note that went with a connection request, not a message of its own */
  const isRequest = (o: OutboundMessage) => {
    if (o.channel !== 'linkedin') return false;
    if (o.handoffVia === 'linkedin_connect') return true;
    // it went into a conversation: a request has none
    if (o.externalThreadId) return false;
    if (Math.abs(ms(o.sentAt) - (asked.get(o.personId) ?? Number.NaN)) < 5 * MINUTES) return true;
    // for an account the server sends it and says nothing of a request: it was one if they were no connection then
    const p = known.get(o.personId);
    if (!p) return false;
    const since = p.linkedinConnectedOn;
    if (!since) return !open.has(p.id);
    return since.length > 10 ? ms(since) > ms(o.sentAt) : since >= (o.sentAt ?? '').slice(0, 10);
  };
  for (const o of firsts) if (isRequest(o) && !asked.has(o.personId)) asked.set(o.personId, ms(o.sentAt));

  const did = (all: OutboundMessage[]): Did[] => all.map((o) => ({ who: o.personId, at: ms(o.sentAt) }));
  const requests: Did[] = [...asked].map(([who, at]) => ({ who, at }));
  // where requests have a number of their own, one sent is not a message as well
  const wide = did(wanted.includes('connect') ? firsts.filter((o) => !isRequest(o)) : firsts);
  const booked: Did[] = [
    ...(await invited(userId, from)),
    ...stages.flatMap((e) => {
      if (e.toStage !== 'scheduled' || undone(e)) return [];
      const c = chatOf.get(e.chatId);
      return c && ms(e.createdAt) >= from ? [{ who: c.personId, at: ms(e.createdAt) }] : [];
    }),
    ...chats
      .filter((c) => c.stage === 'scheduled' && c.source !== 'tracker_import' && ms(c.stageEnteredAt) >= from)
      .map((c) => ({ who: c.personId, at: ms(c.stageEnteredAt) })),
  ];
  const met = new Set([
    ...firsts.map((o) => o.personId),
    ...requests.map((r) => r.who),
    ...booked.map((b) => b.who),
  ]);
  const people = new Map(
    (await db.people.bulkGet([...met])).filter((p): p is Person => !!p).map((p) => [p.id, p]),
  );
  const saved = async (): Promise<Did[]> => [
    // saving someone puts them at To contact; one opened by writing to them was not a save
    ...chats
      .filter(
        (c) =>
          (c.source === 'recommendation' || c.source === 'manual' || c.source === 'reach') &&
          ms(c.createdAt) >= from &&
          !(ms(c.firstOutreachAt) <= ms(c.createdAt) + 2 * MINUTES),
      )
      .map((c) => ({ who: c.personId, at: ms(c.createdAt) })),
    ...(
      await db.people
        .where('userId')
        .equals(userId)
        // someone added one at a time, not the hundreds an import brings in
        .filter(
          (p) =>
            p.isHuman &&
            !p.hiddenAt &&
            ms(p.createdAt) >= from &&
            p.sources.some((s) => s === 'manual' || s === 'linkedin_search'),
        )
        .toArray()
    ).map((p) => ({ who: p.id, at: ms(p.createdAt) })),
  ];

  const out = new Map<string, Did[]>();
  const guessed: { who: string; at: number; k: string }[] = [];
  const kinds = wanted.filter((k) => KINDS.includes(k));
  for (const k of wanted) {
    if (kinds.includes(k)) out.set(k, []);
    else if (k === 'connect') out.set(k, requests);
    else if (k === 'write' || k === 'ask' || k === 'reach') out.set(k, wide);
    else if (k === 'alumni')
      out.set(
        k,
        [...did(firsts), ...requests].filter((d) => people.get(d.who)?.isAlumni),
      );
    else if (k === 'calls' || k === 'chats') out.set(k, booked);
    else if (k === 'demos')
      out.set(
        k,
        booked.filter((d) => {
          const p = people.get(d.who);
          return !!p && p.relationshipType !== 'recruiter' && fits('customers', p) !== false;
        }),
      );
    else if (k === 'save') out.set(k, await saved());
    else if (k === 'followUp') out.set(k, did(sent.filter((o) => FOLLOWING_UP.has(o.kind))));
    else if (k === 'catch') out.set(k, did(sent.filter((o) => KEEPING_UP.has(o.kind))));
    else if (k === 'replies')
      out.set(k, did(sent.filter((o) => o.kind === 'reply' || o.kind === 'schedule')));
  }
  // a message to one kind of person counts for that kind alone; when nothing tells, for the first it could be
  for (const d of did(firsts)) {
    const p = people.get(d.who);
    if (!p || !kinds.length) continue;
    const sure = kinds.filter((k) => fits(k, p));
    const maybe = sure.length ? undefined : kinds.find((k) => fits(k, p) === undefined);
    for (const k of sure) out.get(k)!.push(d);
    if (maybe) {
      out.get(maybe)!.push(d);
      guessed.push({ ...d, k: maybe });
    }
  }
  return { out, guessed, people };
}

/** People, once each, by the first time in the stretch. */
const once = (all: Did[]): Did[] => {
  const first = new Map<string, number>();
  for (const d of all) first.set(d.who, Math.min(d.at, first.get(d.who) ?? d.at));
  return [...first].map(([who, at]) => ({ who, at }));
};

const midnightOf = (d: Date): Date => {
  const m = new Date(d);
  m.setHours(0, 0, 0, 0);
  return m;
};
const dayOfWeek = (d: Date) => (d.getDay() + 6) % 7;

/** What a week's number asks for by the end of today: nothing extra early on, all of it on the last day. */
export function dueBy(
  n: number,
  days: number[],
  firstDay: number,
  today: number,
): { all: number; due: number } {
  const live = days.filter((d) => d >= firstDay);
  if (!live.length) return { all: 0, due: 0 };
  // set in the middle of a week, it asks for the share of the days that are left
  const all = Math.max(1, Math.round((n * live.length) / days.length));
  return { all, due: Math.floor((all * live.filter((d) => d <= today).length) / live.length) };
}

export async function countDay(
  userId: string,
  g: Path & { acts?: Picked[]; days: number[]; setAt?: string },
  now: Date,
): Promise<DayCount> {
  const all = actsFor(g);
  const picked = (g.acts ?? []).flatMap((p) => {
    const a = all.find((x) => x.k === p.k);
    const added = p.since ?? g.setAt;
    return a ? [{ a, n: p.n, added, asked: p.asked ?? added }] : [];
  });
  if (!picked.length) return { parts: [], ahead: false };
  const midnight = midnightOf(now);
  const monday = new Date(midnight);
  monday.setDate(monday.getDate() - dayOfWeek(now));
  /** where a number's week starts: Monday, or the day it was picked */
  const startOf = (at: string | undefined) => {
    const set = at ? midnightOf(new Date(at)) : monday;
    return set > monday && set <= midnight ? set : monday;
  };
  const { out, guessed, people } = await since(
    userId,
    monday.getTime(),
    picked.map((p) => p.a.k),
  );
  const part = (a: Act, did: number, of: number): Counted => ({
    k: a.k,
    name: a.name,
    helps: HELPS[a.k] ?? 'find',
    did: Math.min(did, of),
    of,
  });
  const today: Counted[] = [];
  const week: Counted[] = [];
  for (const { a, n, added, asked } of picked) {
    const start = startOf(added);
    const did = (out.get(a.k) ?? []).filter((d) => d.at >= start.getTime());
    const now0 = midnight.getTime();
    if (a.per === 'day') {
      today.push(part(a, once(did.filter((d) => d.at >= now0)).length, n));
      continue;
    }
    const ever = once(did);
    const before = ever.filter((d) => d.at < now0).length;
    // changed in the middle of a week: what was done stands, and the days left are asked for their share
    const change = startOf(asked);
    const had = ever.filter((d) => d.at < change.getTime()).length;
    const share = dueBy(n, g.days, dayOfWeek(change), dayOfWeek(now));
    const whole = Math.min(n, had + share.all);
    const due = Math.min(n, had + share.due);
    if (whole) week.push(part(a, ever.length, whole));
    if (due > before) today.push(part(a, ever.length - before, due - before));
  }
  const last = guessed.filter((d) => d.at >= midnight.getTime()).pop();
  const who = last && people.get(last.who);
  return {
    parts: today.length ? today : week,
    ahead: !today.length,
    ...(last && who ? { unsure: { name: who.firstName || who.displayName, k: last.k } } : {}),
  };
}
