/**
 * What the morning brief adds to the day's deck (engine/morning.ts): the personal ELO and how it moved yesterday, the
 * medals earned since yesterday, and the replies the student has not answered yet. Read apart from the deck so a slow
 * or missing piece (the server's record behind the ELO) never holds the brief up: each part falls back to nothing.
 */
import { addBusinessDays, BUMP_AFTER_BUSINESS_DAYS, classifyReply, keptOutOfSuggestions } from '@orbit/core';
import {
  achievements,
  type MedalProgress,
  type PersonalElo,
  personalElo,
  profileStats,
} from '@orbit/core/profile';
import { outboundIn } from '../db/reads';
import { db } from '../db/schema';
import { liveMarks, loadProfileInput, momentsOf, profileHistory, WATCH_HISTORY_MS } from './profile';
import { realCalls } from './realCalls';
import { answersSince } from './today';

export interface MorningReply {
  personId: string;
  messageId: string;
  threadId: string;
  /** when they wrote */
  at: string;
  channel: 'gmail' | 'linkedin';
  /** the start of what they wrote */
  snippet: string;
}

export interface MorningExtras {
  elo?: PersonalElo;
  /** medals first earned since the start of yesterday */
  medals: MedalProgress[];
  /** people who wrote and are still waiting on an answer, newest first */
  replies: MorningReply[];
  /** what is already lined up after today's brief: calls on the calendar and messages set to go out, soonest first */
  comingUp: MorningComing[];
}

/** One thing already lined up: a call with someone, a message set to go out to them, or a follow-up coming due. */
export interface MorningComing {
  personId: string;
  kind: 'call' | 'send' | 'follow_up';
  /** when it happens */
  at: string;
}

export const MORNING_MAX_REPLIES = 3;
/** replies older than this are not "get it out of the way this morning" any more */
const REPLY_DAYS = 14;
/** an answer that needs no answer back */
const NO_ANSWER_NEEDED = new Set(['unsubscribe', 'out_of_office', 'thanks', 'decline']);

export const NO_EXTRAS: MorningExtras = { medals: [], replies: [], comingUp: [] };
/** the last step lists this many */
export const MORNING_MAX_COMING = 3;
const COMING_DAYS = 7;

export async function morningExtras(userId: string, now = new Date()): Promise<MorningExtras> {
  const [score, replies, comingUp] = await Promise.all([
    eloAndMedals(userId, now).catch(() => undefined),
    unansweredReplies(userId, now).catch(() => [] as MorningReply[]),
    comingUpFor(userId, now).catch(() => [] as MorningComing[]),
  ]);
  return { elo: score?.elo, medals: score?.medals ?? [], replies, comingUp };
}

/**
 * What is already lined up for the week ahead, so the brief can end on what comes next: calls Orbit is sure of
 * (engine/realCalls.ts), and messages the student approved to go out later. One line per person, soonest first.
 */
export async function comingUpFor(userId: string, now = new Date()): Promise<MorningComing[]> {
  const from = now.toISOString();
  const until = new Date(now.getTime() + COMING_DAYS * 86_400_000).toISOString();
  const [events, sends, chats] = await Promise.all([
    db.events
      .where('startAt')
      .between(from, until)
      .filter((e) => e.userId === userId && e.status !== 'cancelled' && e.attendeePersonIds.length > 0)
      .toArray()
      .then((all) => realCalls(userId, all)),
    outboundIn(userId, 'queued', 'approved').then((all) =>
      all.filter((o) => !!o.sendAt && o.sendAt > from && o.sendAt < until),
    ),
    db.chats
      .where('[userId+stage]')
      .equals([userId, 'outreach_sent'])
      .filter((c) => !!c.lastOutboundAt && c.bumpCount < 2)
      .toArray(),
  ]);
  // a first message with no answer yet: the day its follow-up comes due (as bumpDue counts it), if that is this week
  const follows: MorningComing[] = [];
  for (const c of chats) {
    if (c.lastInboundAt && c.lastInboundAt >= c.lastOutboundAt!) continue;
    const steps = BUMP_AFTER_BUSINESS_DAYS[c.outreachChannel === 'linkedin' ? 'linkedin' : 'gmail'];
    let due = addBusinessDays(new Date(c.lastOutboundAt!), steps[Math.min(c.bumpCount, steps.length - 1)]!);
    if (c.bumpNotBefore && Date.parse(c.bumpNotBefore) > due.getTime()) due = new Date(c.bumpNotBefore);
    const at = due.toISOString();
    if (at > from && at < until) follows.push({ personId: c.personId, kind: 'follow_up', at });
  }
  const all: MorningComing[] = [
    ...events.map((e) => ({ personId: e.attendeePersonIds[0]!, kind: 'call' as const, at: e.startAt })),
    ...sends.map((o) => ({ personId: o.personId, kind: 'send' as const, at: o.sendAt! })),
    ...follows,
  ].sort((a, b) => a.at.localeCompare(b.at));
  const seen = new Set<string>();
  const out: MorningComing[] = [];
  for (const c of all) {
    if (seen.has(c.personId)) continue;
    const person = await db.people.get(c.personId);
    if (!person || person.userId !== userId || person.hiddenAt) continue;
    seen.add(c.personId);
    out.push(c);
    if (out.length >= MORNING_MAX_COMING) break;
  }
  return out;
}

/** The day before `now` began, local time. */
function startOfYesterday(now: Date): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 1);
  return d.getTime();
}

async function eloAndMedals(userId: string, now: Date) {
  const history = await profileHistory(userId, WATCH_HISTORY_MS).catch(() => undefined);
  const input = await loadProfileInput(userId, now, history);
  const stats = profileStats(input);
  const marks = await liveMarks(userId);
  const since = startOfYesterday(now);
  const medals = achievements(input, stats, momentsOf(marks));
  const byId = new Map(medals.map((m) => [m.id, m]));
  // a medal noticed since yesterday, and earned then too: the first check records every old medal at once, dated by
  // the rows, and those are not news
  const fresh = marks.filter((m) => {
    if (m.kind !== 'earned') return false;
    const noticed = Date.parse(m.createdAt);
    const earned = Date.parse(m.at);
    return noticed >= since && (earned >= since || Math.abs(earned - noticed) < 10 * 60_000);
  });
  const seen = new Set<string>();
  const out: MedalProgress[] = [];
  for (const m of fresh) {
    const medal = byId.get(m.markKey);
    if (!medal?.earned || seen.has(m.markKey)) continue;
    seen.add(m.markKey);
    out.push(medal);
  }
  return { elo: personalElo(input, stats), medals: out };
}

/**
 * Someone the student wrote to answered, and nothing has gone back since: the newest such message per person in the
 * last two weeks. A message from someone the student never wrote to (a newsletter, a pitch) is not a reply.
 */
export async function unansweredReplies(userId: string, now = new Date()): Promise<MorningReply[]> {
  const answers = await answersSince(userId, new Date(now.getTime() - REPLY_DAYS * 86_400_000));
  const newest = new Map<string, (typeof answers)[number]>();
  for (const m of answers) {
    if (!m.fromPersonId || Date.parse(m.sentAt) > now.getTime()) continue;
    // a reply the server has not classed yet is read here: a polite no or an auto-reply needs no answer
    const cls = m.replyClass ?? classifyReply(m.bodyText ?? '', { now, direction: 'inbound' }).class;
    if (NO_ANSWER_NEEDED.has(cls)) continue;
    const had = newest.get(m.fromPersonId);
    if (!had || had.sentAt < m.sentAt) newest.set(m.fromPersonId, m);
  }
  const out: MorningReply[] = [];
  for (const [pid, m] of newest) {
    const person = await db.people.get(pid);
    if (
      !person ||
      person.userId !== userId ||
      !person.isHuman ||
      person.hiddenAt ||
      keptOutOfSuggestions(person)
    )
      continue;
    const thread = await db.messages.where('threadId').equals(m.threadId).toArray();
    const outs = thread.filter((x) => x.direction === 'outbound');
    const sentToThem = await db.outbound
      .where('personId')
      .equals(pid)
      .filter(
        (o) =>
          o.userId === userId &&
          !!o.sentAt &&
          ['sent', 'sending', 'queued', 'approved', 'handed_off'].includes(o.status),
      )
      .toArray();
    const wroteFirst = outs.some((x) => x.sentAt < m.sentAt) || sentToThem.some((o) => o.sentAt! < m.sentAt);
    if (!wroteFirst) continue;
    const answeredSince =
      outs.some((x) => x.sentAt > m.sentAt) || sentToThem.some((o) => o.sentAt! > m.sentAt);
    // approved and waiting to go out counts as answered too
    const queued = await db.outbound
      .where('personId')
      .equals(pid)
      .filter(
        (o) =>
          o.userId === userId && (o.status === 'approved' || o.status === 'queued' || o.status === 'sending'),
      )
      .count();
    if (answeredSince || queued) continue;
    out.push({
      personId: pid,
      messageId: m.id,
      threadId: m.threadId,
      at: m.sentAt,
      channel: m.channel === 'linkedin' ? 'linkedin' : 'gmail',
      snippet: m.bodyText.replace(/\s+/g, ' ').trim().slice(0, 240),
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MORNING_MAX_REPLIES);
}

/** Whether today's brief has news beyond the deck: a reply to answer, a medal, or the ELO moving. */
export function extrasHaveNews(x: MorningExtras): boolean {
  return x.replies.length > 0 || x.medals.length > 0 || (!!x.elo && x.elo.yesterday.delta !== 0);
}
