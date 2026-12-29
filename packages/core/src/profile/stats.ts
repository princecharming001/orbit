/**
 * The Profile page's numbers, from the student's own rows and nothing else: one pure function (`profileStats`) so the
 * page only renders, the numbers are tested here, and sharing a profile later reads the same output.
 *
 * Honesty rules (the page never shows a number Orbit cannot back up):
 * - A message counts as sent only at status 'sent' with a `sentAt`. A reply is an inbound LinkedIn message or email
 *   from that person after a sent message, within REPLY_WINDOW_DAYS and before the next message the student sent.
 * - Anything that counts sends is capped at the weekly target (the weekly streak, Hustle, the XP for first messages):
 *   Orbit rewards replies, meetings and follow-through, never volume.
 * - Activity (the year, the busiest week) is what the student did: messages they sent and meetings they had. A message
 *   someone sent them is never their activity, however many arrive.
 * - The student is never one of their own people: a contact under their own name or address (another mailbox) is
 *   dropped with everything attached to it (`withoutSelf`).
 * - The funnel is one group of people followed down: everyone met or kept in touch with was first reached out to.
 * - A second message minutes after the first is one message in two parts, not a follow-up.
 * - The weekly target's history is not stored, so past weeks are judged against today's target.
 */
import { FIRST_TOUCH_KINDS } from '../drafts/compose';
import type { FirmKind } from '../drafts/sector';
import { firmKindOf, sectorOf } from '../drafts/sector';
import { looksLikeSchool } from '../resume/schools';
import { orgKey } from '../search/companies';
import type { MessageKind, TouchpointKind } from '../types';

const DAY = 86_400_000;
/** How long after a sent message an inbound one still counts as its reply. */
export const REPLY_WINDOW_DAYS = 30;
/** A reply rate needs this many first messages before it means anything. */
export const REPLY_RATE_MIN_SENT = 3;

// ---- input ------------------------------------------------------------------------------------------------------

export interface ProfilePerson {
  id: string;
  name?: string;
  isHuman: boolean;
  hiddenAt?: string;
  tieScore?: number;
  tieBand?: string;
  title?: string;
  org?: string;
  industry?: string;
  school?: string;
  isAlumni?: boolean;
  /** when they became a LinkedIn connection, if they are one */
  connectedOn?: string;
  firstSeenAt?: string;
  /**
   * The first message ever either way, when something fuller than `touchpoints` knows it (the server's whole record,
   * networking mail or not). A message after it is not a first message.
   */
  firstContactAt?: string;
}

export interface ProfileChat {
  id: string;
  personId: string;
  completedAt?: string;
}

export interface ProfileEvent {
  startAt: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  isCoffeeChat?: boolean;
  chatId?: string;
}

export interface ProfileOutbound {
  personId: string;
  kind: MessageKind;
  status: string;
  sentAt?: string;
  /** when it was sent is not really known (see ProfileTouch.clock): it is never timed */
  untimed?: boolean;
}

export interface ProfileTouch {
  personId: string;
  kind: TouchpointKind;
  occurredAt: string;
  /**
   * LinkedIn dates the note on a connection request by when it was accepted, not when it was written. 'accepted': this
   * is such a note, so its day is not a day the student did something and a reply to it cannot be timed. 'unsure': it
   * may be one, so only the timing is left out.
   */
  clock?: 'accepted' | 'unsure';
}

export interface ProfileStageEvent {
  chatId: string;
  toStage: string;
  status: 'applied' | 'proposed' | 'confirmed' | 'rejected';
  createdAt: string;
}

export interface ProfileIntroRequest {
  targetPersonId?: string;
  status?: string;
  outcomeAt?: string;
  askedAt?: string;
}

export interface ProfileInput {
  now: Date;
  user: { createdAt?: string; school?: string; name?: string };
  people: ProfilePerson[];
  chats: ProfileChat[];
  events: ProfileEvent[];
  outbound: ProfileOutbound[];
  touchpoints: ProfileTouch[];
  /**
   * What the student did, once each: messages they wrote and meetings they had, from the server's whole record.
   * Without it the year is read from `touchpoints`.
   */
  activity?: { at: string; meeting?: boolean }[];
  stageEvents: ProfileStageEvent[];
  introRequests: ProfileIntroRequest[];
  /** account mode: asks from friends the student forwarded */
  friendAsksForwarded: number;
  /** connection requests the student sent (when), from the chats and Orbit's own sends: the personal ELO reads them */
  connectRequests?: string[];
  /** warm-up steps the student did (a profile viewed, a post liked or commented on), when */
  warmupSteps?: string[];
  /** school groups: reputation (ELO, 1000 to start), people the other members share, bounties helped with */
  groups?: { elo: number; reach: number; helped: number };
  targetCompanies: { name: string; status: string }[];
  weeklyTarget: number;
  linkedinConnected: boolean;
  gmailConnected: boolean;
  goalsWritten: boolean;
  resumeOnFile: boolean;
}

// ---- output -----------------------------------------------------------------------------------------------------

export interface Reply {
  personId: string;
  /** when the student's message went */
  sentAt: number;
  /** when the reply came */
  at: number;
  kind: MessageKind;
  untimed?: boolean;
}

export interface HeadlineStats {
  people: number;
  closeTies: number;
  chatsDone: number;
  /** meetings in the past year: the calendar's and the calls logged here */
  meetings: number;
  /** 0-100, or undefined under REPLY_RATE_MIN_SENT first messages */
  replyRate?: number;
  firstMessages: number;
  weeklyStreak: number;
  warmIntros: number;
}

export interface Attributes {
  reach: number;
  warmth: number;
  hustle: number;
  charm: number;
  followThrough: number;
  consistency: number;
}

export interface Funnel {
  reachedOut: number;
  replied: number;
  met: number;
  keptInTouch: number;
}

export interface Records {
  /** minutes from a sent message to its reply */
  fastestReplyMin?: number;
  busiestWeek?: { start: string; count: number };
  longestRelationship?: { personId: string; name?: string; days: number };
  mostChatsInMonth?: { month: string; count: number };
  /** seconds from a message that opened a conversation to its reply (nothing between them in the days before) */
  fastestReplySec?: number;
  /** the most messages sent in one day of the past year */
  busiestDay?: { day: string; count: number };
  /** the most days in a row with a message sent or a meeting, in the past year */
  longestRun?: number;
}

/** How the network grew: the last twelve months, oldest first, and messages sent in each week of the past year. */
export interface Progress {
  /** YYYY-MM, the last one still under way */
  months: string[];
  /** everyone in the student's Orbit at the end of each month */
  people: number[];
  /** the ones who have written to the student and been written to, or met them, by the end of each month */
  talked: number[];
  weeks: { start: string; count: number }[];
  /** messages sent in the past year: the sum of the weeks */
  sent: number;
}

export interface Makeup {
  companies: { name: string; count: number }[];
  firmKinds: { kind: FirmKind; count: number }[];
  schools: { name: string; count: number }[];
  distinctCompanies: number;
}

export interface HeatDay {
  day: string;
  messages: number;
  meetings: number;
  count: number;
  /** 0 nothing, then 1 to 4 by how the day compares with the student's other active days */
  level: 0 | 1 | 2 | 3 | 4;
}

export interface ProfileStats {
  headline: HeadlineStats;
  attributes: Attributes;
  /** 364 days ending today, oldest first: messages sent and meetings had per day (local date key YYYY-MM-DD) */
  heatmap: HeatDay[];
  funnel: Funnel;
  records: Records;
  progress: Progress;
  makeup: Makeup;
  /** derived facts the achievements read */
  facts: ProfileFacts;
}

export interface ProfileFacts {
  replies: Reply[];
  /** every message the student sent, from Orbit or outside it (`sentOutsideOrbit`), sent and timed */
  sent: ProfileOutbound[];
  firstSends: { personId: string; at: number; kind: MessageKind }[];
  completedChats: { personId: string; at: number }[];
  /** week starts (local Monday, ms) → first messages sent that week */
  firstsByWeek: Map<number, number>;
  /** weeks with an answer from someone the student had written to, or a meeting */
  engagedWeeks: Set<number>;
  peopleById: Map<string, ProfilePerson>;
  touchesByPerson: Map<string, ProfileTouch[]>;
}

// ---- helpers ----------------------------------------------------------------------------------------------------

const IN_KINDS = new Set<TouchpointKind>(['email_in', 'linkedin_in']);
const OUT_KINDS = new Set<TouchpointKind>(['email_out', 'linkedin_out']);

export const ms = (iso: string | undefined): number => {
  if (!iso) return Number.NaN;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : Number.NaN;
};

/** Local Monday 00:00 of the week holding `t`. */
export function weekStartOf(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  const back = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - back);
  return d.getTime();
}

export function dayKey(t: number): string {
  const d = new Date(t);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

const clamp100 = (x: number) => Math.max(0, Math.min(100, Math.round(x)));

function top(counts: Map<string, { name: string; count: number }>, n: number) {
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, n);
}

/** A follow-up comes at least this long after the message it follows. */
export const FOLLOW_UP_AFTER_MS = DAY;

const plain = (name: string | undefined) => (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The input with the student's own other addresses taken out: the people in `selfIds`, and any contact under exactly
 * the student's full name (a school or second mailbox they have written from), with their messages, chats and events.
 */
export function withoutSelf(input: ProfileInput, selfIds: Iterable<string> = []): ProfileInput {
  const me = new Set(selfIds);
  const name = plain(input.user.name);
  if (name.includes(' ')) for (const p of input.people) if (plain(p.name) === name) me.add(p.id);
  if (!me.size) return input;
  const chatIds = new Set(input.chats.filter((c) => me.has(c.personId)).map((c) => c.id));
  return {
    ...input,
    people: input.people.filter((p) => !me.has(p.id)),
    chats: input.chats.filter((c) => !chatIds.has(c.id)),
    events: input.events.filter((e) => !e.chatId || !chatIds.has(e.chatId)),
    outbound: input.outbound.filter((o) => !me.has(o.personId)),
    touchpoints: input.touchpoints.filter((t) => !me.has(t.personId)),
    stageEvents: input.stageEvents.filter((e) => !chatIds.has(e.chatId)),
    introRequests: input.introRequests.filter((r) => !r.targetPersonId || !me.has(r.targetPersonId)),
  };
}

/**
 * How dark each day is: its place among the student's own active days, a quarter to a shade. Measured against the
 * busiest day alone, one day of 130 messages makes a day of 30 look like a day of 1.
 */
export function heatLevels(counts: number[]): HeatDay['level'][] {
  const active = counts.filter((n) => n > 0).sort((a, b) => a - b);
  const cut = [0.25, 0.5, 0.75].map((q) => active[Math.ceil(q * active.length) - 1] ?? 0);
  return counts.map((n) => (n <= 0 ? 0 : ((1 + cut.filter((c) => n > c).length) as HeatDay['level'])));
}

export const inOrbit = (p: ProfilePerson) => p.isHuman && !p.hiddenAt;

/**
 * Each sent message answered: the first inbound message from that person after it, within REPLY_WINDOW_DAYS and
 * before the student's next sent message to them. One reply per sent message.
 */
export function findReplies(sent: ProfileOutbound[], touchesByPerson: Map<string, ProfileTouch[]>): Reply[] {
  const byPerson = new Map<string, { at: number; kind: MessageKind; untimed?: boolean }[]>();
  for (const o of sent) {
    const at = ms(o.sentAt);
    if (o.status !== 'sent' || !Number.isFinite(at)) continue;
    const list = byPerson.get(o.personId) ?? [];
    list.push({ at, kind: o.kind, untimed: o.untimed });
    byPerson.set(o.personId, list);
  }
  const out: Reply[] = [];
  for (const [personId, list] of byPerson) {
    list.sort((a, b) => a.at - b.at);
    const ins = (touchesByPerson.get(personId) ?? [])
      .filter((t) => IN_KINDS.has(t.kind))
      .map((t) => ms(t.occurredAt))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    let j = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      const next = list[i + 1]?.at ?? Number.POSITIVE_INFINITY;
      while (j < ins.length && ins[j]! <= s.at) j++;
      const r = ins[j];
      if (r !== undefined && r < next && r - s.at <= REPLY_WINDOW_DAYS * DAY) {
        out.push({ personId, sentAt: s.at, at: r, kind: s.kind, ...(s.untimed ? { untimed: true } : {}) });
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** How far back messages written outside Orbit count: a year, so a decade of imported mail is not "outreach". */
export const OUTSIDE_WINDOW_DAYS = 365;

/**
 * Messages the student wrote from their own Gmail or LinkedIn, not through Orbit (outbound touchpoints in the last
 * OUTSIDE_WINDOW_DAYS that no Orbit send stands for, within 10 minutes): the first touch with someone, in either
 * direction, written by the student is a first message ('outreach'); one written while still waiting on an answer, a
 * day or more after the last (FOLLOW_UP_AFTER_MS), is a follow-up ('bump'); one within a day after a finished coffee
 * chat is a thank-you. Everything else is an ordinary conversation and counts for nothing here.
 */
export function sentOutsideOrbit(
  input: ProfileInput,
  orbitSent: ProfileOutbound[],
  touchesByPerson: Map<string, ProfileTouch[]>,
): ProfileOutbound[] {
  const now = input.now.getTime();
  const from = now - OUTSIDE_WINDOW_DAYS * DAY;
  const orbitAt = new Map<string, number[]>();
  for (const o of orbitSent) {
    const list = orbitAt.get(o.personId) ?? [];
    list.push(ms(o.sentAt));
    orbitAt.set(o.personId, list);
  }
  const chatsAt = new Map<string, number[]>();
  for (const c of input.chats) {
    const at = ms(c.completedAt);
    if (!Number.isFinite(at)) continue;
    const list = chatsAt.get(c.personId) ?? [];
    list.push(at);
    chatsAt.set(c.personId, list);
  }
  const contactAt = new Map(input.people.map((p) => [p.id, ms(p.firstContactAt)]));
  const out: ProfileOutbound[] = [];
  for (const [personId, touches] of touchesByPerson) {
    const msgs = touches
      .filter((t) => IN_KINDS.has(t.kind) || OUT_KINDS.has(t.kind))
      .map((t) => ({ at: ms(t.occurredAt), out: OUT_KINDS.has(t.kind), clock: t.clock }))
      .filter((t) => Number.isFinite(t.at) && t.at <= now)
      // in the same second theirs comes first: LinkedIn stamps the note on a request and the answer to it together,
      // when it is accepted, and the student did not reach out to someone who wrote to them
      .sort((a, b) => a.at - b.at || Number(a.out) - Number(b.out));
    const mine = orbitAt.get(personId) ?? [];
    const calls = chatsAt.get(personId) ?? [];
    const known = contactAt.get(personId) ?? Number.NaN;
    let waiting = false;
    let last = Number.NEGATIVE_INFINITY;
    msgs.forEach((t, i) => {
      if (!t.out) {
        waiting = false;
        return;
      }
      const kind: MessageKind | undefined =
        i === 0 && !(known < t.at - 60_000)
          ? 'outreach'
          : calls.some((c) => t.at >= c && t.at - c <= DAY)
            ? 'thank_you'
            : waiting && t.at - last >= FOLLOW_UP_AFTER_MS
              ? 'bump'
              : undefined;
      waiting = true;
      last = t.at;
      if (!kind || t.at < from) return;
      if (mine.some((m) => Math.abs(m - t.at) <= 10 * 60_000)) return;
      out.push({
        personId,
        kind,
        status: 'sent',
        sentAt: new Date(t.at).toISOString(),
        ...(t.clock ? { untimed: true } : {}),
      });
    });
  }
  return out;
}

/**
 * Consecutive weeks, back from the latest, where first messages reached the target. The current week counts once
 * it has reached the target, and does not break the streak while it is still under way.
 */
export function weeklyStreak(firstsByWeek: Map<number, number>, target: number, now: Date): number {
  if (target <= 0) return 0;
  let wk = weekStartOf(now.getTime());
  let n = 0;
  if ((firstsByWeek.get(wk) ?? 0) >= target) n++;
  for (;;) {
    wk = weekStartOf(wk - 3 * DAY);
    if ((firstsByWeek.get(wk) ?? 0) >= target) n++;
    else break;
  }
  return n;
}

/** A message opens a conversation when nothing passed between the two in this many days before it. */
const OPENS_AFTER_DAYS = 3;
const SAME_MESSAGE_MS = 10 * 60_000;

/** The last twelve months of the network, and the year's messages week by week (the same days the year grid shows). */
function progressOf(
  now: Date,
  people: ProfilePerson[],
  touchesByPerson: Map<string, ProfileTouch[]>,
  heatmap: HeatDay[],
): Progress {
  const talkedAt: number[] = [];
  for (const p of people) {
    let wrote = Number.POSITIVE_INFINITY;
    let answered = Number.POSITIVE_INFINITY;
    let met = Number.POSITIVE_INFINITY;
    for (const t of touchesByPerson.get(p.id) ?? []) {
      const at = ms(t.occurredAt);
      if (!(at <= now.getTime())) continue;
      if (OUT_KINDS.has(t.kind)) wrote = Math.min(wrote, at);
      else if (IN_KINDS.has(t.kind)) answered = Math.min(answered, at);
      else if (t.kind === 'meeting') met = Math.min(met, at);
    }
    const at = Math.min(met, Math.max(wrote, answered));
    if (Number.isFinite(at)) talkedAt.push(at);
  }
  const ends = Array.from({ length: 12 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - 10 + i, 1));
  // someone with no date was here before the year began; the month under way holds everyone
  const upTo = (dates: number[], total: number) =>
    ends.map((e, i) => (i === 11 ? total : dates.filter((d) => !(d >= e.getTime())).length));
  const weeks = new Map<number, number>();
  for (const d of heatmap) {
    const wk = weekStartOf(Date.parse(`${d.day}T12:00:00`));
    weeks.set(wk, (weeks.get(wk) ?? 0) + d.messages);
  }
  return {
    months: ends.map((e) => dayKey(new Date(e.getFullYear(), e.getMonth() - 1, 1).getTime()).slice(0, 7)),
    people: upTo(
      people.map((p) => ms(p.firstSeenAt)),
      people.length,
    ),
    talked: upTo(talkedAt, talkedAt.length),
    weeks: [...weeks].map(([wk, count]) => ({ start: dayKey(wk), count })),
    sent: heatmap.reduce((n, d) => n + d.messages, 0),
  };
}

// ---- the stats --------------------------------------------------------------------------------------------------

export function profileStats(input: ProfileInput): ProfileStats {
  const now = input.now.getTime();
  const people = input.people.filter(inOrbit);
  const peopleById = new Map(input.people.map((p) => [p.id, p]));
  const touchesByPerson = new Map<string, ProfileTouch[]>();
  for (const t of input.touchpoints) {
    // a mailing list or a contact the student removed is not someone they reached out to
    const who = peopleById.get(t.personId);
    if (who && !inOrbit(who)) continue;
    const list = touchesByPerson.get(t.personId);
    if (list) list.push(t);
    else touchesByPerson.set(t.personId, [t]);
  }
  const orbitSent = input.outbound.filter((o) => o.status === 'sent' && Number.isFinite(ms(o.sentAt)));
  const sent = [...orbitSent, ...sentOutsideOrbit(input, orbitSent, touchesByPerson)];
  const replies = findReplies(sent, touchesByPerson);

  // first messages: the first first-touch per person
  const firstByPerson = new Map<string, { personId: string; at: number; kind: MessageKind }>();
  for (const o of sent) {
    if (!FIRST_TOUCH_KINDS.has(o.kind)) continue;
    const at = ms(o.sentAt);
    const had = firstByPerson.get(o.personId);
    if (!had || at < had.at) firstByPerson.set(o.personId, { personId: o.personId, at, kind: o.kind });
  }
  const firstSends = [...firstByPerson.values()].sort((a, b) => a.at - b.at);
  const firstsByWeek = new Map<number, number>();
  for (const f of firstSends) {
    const wk = weekStartOf(f.at);
    firstsByWeek.set(wk, (firstsByWeek.get(wk) ?? 0) + 1);
  }
  const repliedFirst = new Set<string>();
  for (const r of replies) {
    const f = firstByPerson.get(r.personId);
    if (f && r.sentAt >= f.at) repliedFirst.add(r.personId);
  }

  const completedChats = input.chats
    .map((c) => ({ personId: c.personId, at: ms(c.completedAt) }))
    .filter((c) => Number.isFinite(c.at))
    .sort((a, b) => a.at - b.at);

  // headline
  const closeTies = people.filter((p) => p.tieBand === 'strong' || p.tieBand === 'close').length;
  const replyRate =
    firstSends.length >= REPLY_RATE_MIN_SENT
      ? Math.round((100 * repliedFirst.size) / firstSends.length)
      : undefined;
  const streak = weeklyStreak(firstsByWeek, input.weeklyTarget, input.now);
  const introTargets = new Set<string>();
  for (const t of input.touchpoints) if (t.kind === 'intro_observed') introTargets.add(t.personId);
  let introsNoTarget = 0;
  for (const r of input.introRequests) {
    if (r.status !== 'intro_made' && r.status !== 'meeting') continue;
    if (r.targetPersonId) introTargets.add(r.targetPersonId);
    else introsNoTarget++;
  }
  const headline: HeadlineStats = {
    people: people.length,
    closeTies,
    chatsDone: completedChats.length,
    meetings: 0,
    replyRate,
    firstMessages: firstSends.length,
    weeklyStreak: streak,
    warmIntros: introTargets.size + introsNoTarget,
  };

  // makeup
  const companies = new Map<string, { name: string; count: number }>();
  const schools = new Map<string, { name: string; count: number }>();
  const kinds = new Map<string, { name: string; count: number }>();
  for (const p of people) {
    // a student's "company" is often their school ("CS @ UC Berkeley"), and "Stealth" is no company's name
    const named = p.org?.trim();
    const org = named && !looksLikeSchool(named) && !/^stealth\b/i.test(named) ? named : undefined;
    if (org) {
      const k = orgKey(org) || org.toLowerCase();
      const c = companies.get(k);
      if (c) c.count++;
      else companies.set(k, { name: org, count: 1 });
    }
    const sc = p.school?.trim();
    if (sc) {
      const k = sc.toLowerCase();
      const c = schools.get(k);
      if (c) c.count++;
      else schools.set(k, { name: sc, count: 1 });
    }
    if (org || (!named && p.title)) {
      const person = { title: p.title, org: p.org, industry: p.industry };
      const kind = firmKindOf(person, sectorOf(person));
      if (kind !== 'other') {
        const c = kinds.get(kind);
        if (c) c.count++;
        else kinds.set(kind, { name: kind, count: 1 });
      }
    }
  }
  const makeup: Makeup = {
    companies: top(companies, 5),
    schools: top(schools, 5),
    firmKinds: top(kinds, 6).map((k) => ({ kind: k.name as FirmKind, count: k.count })),
    distinctCompanies: companies.size,
  };

  // the year and the busiest week: what the student did (messages sent, meetings had). Engaged weeks: someone the
  // student had written to wrote back, or they met; a stranger's message is not engagement
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - 363);
  const days = new Map<string, { messages: number; meetings: number }>();
  const engagedWeeks = new Set<number>();
  const busy = new Map<number, number>();
  const humanIds = new Set(people.map((p) => p.id));
  const firstOut = new Map<string, number>();
  for (const o of orbitSent) {
    const at = ms(o.sentAt);
    if (at < (firstOut.get(o.personId) ?? Number.POSITIVE_INFINITY)) firstOut.set(o.personId, at);
  }
  for (const [id, ts] of touchesByPerson)
    for (const t of ts) {
      const at = ms(t.occurredAt);
      if (OUT_KINDS.has(t.kind) && !(at >= (firstOut.get(id) ?? Number.POSITIVE_INFINITY)))
        firstOut.set(id, at);
    }
  // one message to three people, or a meeting of three, is one thing the student did
  const did = new Map<string, { at: number; meeting: boolean }>();
  for (const a of input.activity ?? []) {
    const at = ms(a.at);
    if (at <= now) did.set(`${did.size}`, { at, meeting: !!a.meeting });
  }
  for (const t of input.touchpoints) {
    if (!humanIds.has(t.personId)) continue;
    const isIn = IN_KINDS.has(t.kind);
    const isOut = OUT_KINDS.has(t.kind);
    const isMeeting = t.kind === 'meeting';
    if (!isIn && !isOut && !isMeeting) continue;
    const at = ms(t.occurredAt);
    if (!Number.isFinite(at) || at > now) continue;
    const wk = weekStartOf(at);
    if (isMeeting || (isIn && at > (firstOut.get(t.personId) ?? Number.POSITIVE_INFINITY)))
      engagedWeeks.add(wk);
    if (input.activity || isIn || t.clock === 'accepted') continue;
    did.set(`${t.kind}|${t.occurredAt}`, { at, meeting: isMeeting });
  }
  for (const { at, meeting } of did.values()) {
    const wk = weekStartOf(at);
    busy.set(wk, (busy.get(wk) ?? 0) + 1);
    if (at < start.getTime()) continue;
    const k = dayKey(at);
    const day = days.get(k) ?? { messages: 0, meetings: 0 };
    if (meeting) day.meetings++;
    else day.messages++;
    days.set(k, day);
  }
  const laid = Array.from({ length: 364 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const day = dayKey(d.getTime());
    const { messages, meetings } = days.get(day) ?? { messages: 0, meetings: 0 };
    return { day, messages, meetings, count: messages + meetings };
  });
  const levels = heatLevels(laid.map((d) => d.count));
  const heatmap: HeatDay[] = laid.map((d, i) => ({ ...d, level: levels[i]! }));
  // a finished chat the calendar never had is a meeting too
  headline.meetings = Math.max(
    laid.reduce((n, d) => n + d.meetings, 0),
    completedChats.filter((c) => c.at >= start.getTime()).length,
  );

  // funnel
  const reachedOut = new Set(firstSends.map((f) => f.personId));
  // met: a finished chat, or a meeting on the calendar, after the first message to them
  const metAt = new Map<string, number>();
  const meet = (id: string, at: number) => {
    const f = firstByPerson.get(id);
    if (!f || !Number.isFinite(at) || at < f.at || at > now) return;
    if (at < (metAt.get(id) ?? Number.POSITIVE_INFINITY)) metAt.set(id, at);
  };
  for (const c of completedChats) meet(c.personId, c.at);
  for (const id of reachedOut)
    for (const t of touchesByPerson.get(id) ?? []) if (t.kind === 'meeting') meet(id, ms(t.occurredAt));
  const keptInTouch = new Set<string>();
  for (const [id, at] of metAt) {
    const later = (touchesByPerson.get(id) ?? []).some(
      (t) => (IN_KINDS.has(t.kind) || OUT_KINDS.has(t.kind)) && ms(t.occurredAt) >= at + 30 * DAY,
    );
    if (later) keptInTouch.add(id);
  }
  const funnel: Funnel = {
    reachedOut: reachedOut.size,
    replied: repliedFirst.size,
    met: metAt.size,
    keptInTouch: keptInTouch.size,
  };

  // records
  const records: Records = {};
  for (const r of replies) {
    if (r.untimed) continue;
    // 0 is a reply within half a minute
    const min = Math.round((r.at - r.sentAt) / 60_000);
    if (records.fastestReplyMin === undefined || min < records.fastestReplyMin) records.fastestReplyMin = min;
  }
  for (const [wk, count] of busy)
    if (!records.busiestWeek || count > records.busiestWeek.count)
      records.busiestWeek = { start: dayKey(wk), count };
  for (const p of people) {
    const ts = touchesByPerson.get(p.id);
    if (!ts?.some((t) => IN_KINDS.has(t.kind)) || !ts.some((t) => OUT_KINDS.has(t.kind))) continue;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    const inMonths = new Set<string>();
    for (const t of ts) {
      if (!IN_KINDS.has(t.kind) && !OUT_KINDS.has(t.kind) && t.kind !== 'meeting') continue;
      const at = ms(t.occurredAt);
      if (!Number.isFinite(at)) continue;
      lo = Math.min(lo, at);
      hi = Math.max(hi, at);
      inMonths.add(dayKey(at).slice(0, 7));
    }
    // two notes a year apart are not a year together: contact in at least three different months
    if (inMonths.size < 3) continue;
    const daysLong = Math.floor((hi - lo) / DAY);
    if (daysLong > 0 && (!records.longestRelationship || daysLong > records.longestRelationship.days))
      records.longestRelationship = { personId: p.id, name: p.name, days: daysLong };
  }
  const months = new Map<string, number>();
  for (const c of completedChats) {
    const k = dayKey(c.at).slice(0, 7);
    months.set(k, (months.get(k) ?? 0) + 1);
  }
  for (const [month, count] of months)
    if (!records.mostChatsInMonth || count > records.mostChatsInMonth.count)
      records.mostChatsInMonth = { month, count };

  for (const r of replies) {
    if (r.untimed) continue;
    // back and forth in a running chat is not a fast answer: this message had to open the conversation
    const running = (touchesByPerson.get(r.personId) ?? []).some((t) => {
      const before = r.sentAt - ms(t.occurredAt);
      // the same message, kept twice with clocks a little apart, or its first half
      if (OUT_KINDS.has(t.kind) && before <= SAME_MESSAGE_MS) return false;
      return (
        before > 0 && before <= OPENS_AFTER_DAYS * DAY && (IN_KINDS.has(t.kind) || OUT_KINDS.has(t.kind))
      );
    });
    if (running) continue;
    const sec = Math.max(1, Math.round((r.at - r.sentAt) / 1000));
    if (records.fastestReplySec === undefined || sec < records.fastestReplySec) records.fastestReplySec = sec;
  }
  let run = 0;
  for (const d of heatmap) {
    if (d.messages > (records.busiestDay?.count ?? 0)) records.busiestDay = { day: d.day, count: d.messages };
    run = d.count > 0 ? run + 1 : 0;
    if (run > (records.longestRun ?? 0)) records.longestRun = run;
  }

  // attributes, each 0-100
  const scores = people
    .map((p) => p.tieScore ?? 0)
    .sort((a, b) => b - a)
    .slice(0, 50);
  const warmth = scores.length ? scores.reduce((a, b) => a + b, 0) / Math.max(50, scores.length) : 0;
  const thisWeek = weekStartOf(now);
  const lastWeeks = [1, 2, 3, 4].map((i) => weekStartOf(thisWeek - (i * 7 - 3) * DAY));
  const target = Math.max(1, input.weeklyTarget);
  const hustle =
    (100 * lastWeeks.reduce((a, wk) => a + Math.min(target, firstsByWeek.get(wk) ?? 0), 0)) / (4 * target);
  let thanked = 0;
  for (const c of completedChats)
    if (
      sent.some(
        (o) =>
          o.personId === c.personId &&
          (o.kind === 'thank_you' || o.kind === 'report_back') &&
          ms(o.sentAt) >= c.at - DAY &&
          ms(o.sentAt) <= c.at + 3 * DAY,
      )
    )
      thanked++;
  // people who had a week to answer the first message and did not: how many got a follow-up
  const firstReplyAt = new Map<string, number>();
  for (const r of replies)
    if (r.at < (firstReplyAt.get(r.personId) ?? Number.POSITIVE_INFINITY)) firstReplyAt.set(r.personId, r.at);
  const bumped = new Set(sent.filter((o) => o.kind === 'bump').map((o) => o.personId));
  const silent = firstSends.filter(
    (f) =>
      f.at <= now - 7 * DAY && (firstReplyAt.get(f.personId) ?? Number.POSITIVE_INFINITY) > f.at + 7 * DAY,
  );
  const bumpShare = silent.length ? silent.filter((f) => bumped.has(f.personId)).length / silent.length : 0;
  // thank-yous after calls weigh most; follow-ups to people who have not answered yet the rest
  const followThrough = (completedChats.length ? (70 * thanked) / completedChats.length : 0) + 30 * bumpShare;
  const twelve = Array.from({ length: 12 }, (_, i) => weekStartOf(thisWeek - (i * 7 + 4) * DAY));
  const weeksHit = twelve.filter(
    (wk) => (firstsByWeek.get(wk) ?? 0) >= input.weeklyTarget && input.weeklyTarget > 0,
  );
  const reach =
    60 * Math.min(1, Math.log10(people.length + 1) / Math.log10(1500)) +
    40 * Math.min(1, makeup.distinctCompanies / 150);
  const attributes: Attributes = {
    reach: clamp100(reach),
    warmth: clamp100(warmth),
    hustle: clamp100(hustle),
    charm: clamp100(replyRate ?? 0),
    followThrough: clamp100(followThrough),
    consistency: clamp100((100 * weeksHit.length) / 12),
  };

  return {
    headline,
    attributes,
    heatmap,
    funnel,
    records,
    progress: progressOf(input.now, people, touchesByPerson, heatmap),
    makeup,
    facts: {
      replies,
      sent,
      firstSends,
      completedChats,
      firstsByWeek,
      engagedWeeks,
      peopleById,
      touchesByPerson,
    },
  };
}
