/**
 * The Profile page's medals, XP and levels, from `profileStats` (./stats.ts) and the student's rows. Pure: the page
 * stores only when a medal was first seen, which medals are pinned and the moments the student marked themselves.
 *
 * Rules:
 * - Medals reward replies, meetings and follow-through, never send volume. The only one that reads sends (Streak) is
 *   capped at the weekly target, and so is the XP for first messages.
 * - A medal is earned on Orbit. Nothing done before joining counts, and neither does setting up (connecting an
 *   account, writing goals, a resume): a new student starts with none, so the first one means something.
 */
import { orgKey } from '../search/companies';
import { ELO_START, ELO_TRUSTED } from '../text/groupCommunity';
import { sameSchool } from '../text/school';
import {
  dayKey,
  inOrbit,
  ms,
  type ProfileInput,
  type ProfileStats,
  REPLY_RATE_MIN_SENT,
  weeklyStreak,
  weekStartOf,
} from './stats';

const DAY = 86_400_000;

export type MedalGroup = 'outreach' | 'chats' | 'relationships' | 'consistency' | 'moments' | 'hidden';
export type MedalTier = 'bronze' | 'silver' | 'gold';

export interface MedalDef {
  id: string;
  name: string;
  group: MedalGroup;
  /** what earns it, one line */
  how: string;
  /** a ladder: the counts for bronze, silver and gold */
  tiers?: readonly [number, number, number];
  /** shown as "?" until earned */
  hidden?: boolean;
  /** the student marks it themselves */
  selfReported?: boolean;
  /** the rarest: its own unlock animation */
  rare?: boolean;
}

export const MEDALS: readonly MedalDef[] = [
  { id: 'first_contact', name: 'First contact', group: 'outreach', how: 'Send your first message' },
  { id: 'heard_back', name: 'Heard back', group: 'outreach', how: 'Get replies', tiers: [5, 25, 100] },
  {
    id: 'sharpshooter',
    name: 'Sharpshooter',
    group: 'outreach',
    how: 'A 40% reply rate over 20 or more first messages',
  },
  { id: 'the_bump', name: 'The bump', group: 'outreach', how: 'Get a reply to a follow-up' },
  {
    id: 'cold_to_warm',
    name: 'Cold to warm',
    group: 'outreach',
    how: 'Get a reply from someone you had never talked to',
  },
  {
    id: 'target_acquired',
    name: 'Target acquired',
    group: 'outreach',
    how: 'Get a reply from someone at a target company',
  },
  { id: 'first_coffee', name: 'First coffee', group: 'chats', how: 'Finish your first coffee chat' },
  { id: 'regular', name: 'Regular', group: 'chats', how: 'Finish coffee chats', tiers: [5, 15, 40] },
  {
    id: 'full_calendar',
    name: 'Full calendar',
    group: 'chats',
    how: 'Have 3 coffee chats booked in one week',
  },
  { id: 'gracious', name: 'Gracious', group: 'chats', how: 'Send a thank-you within 24 hours of a call' },
  {
    id: 'inside_track',
    name: 'Inside track',
    group: 'chats',
    how: 'Have a coffee chat at every target company',
  },
  {
    id: 'inner_circle',
    name: 'Inner circle',
    group: 'relationships',
    how: 'Keep in touch with your close ties',
    tiers: [5, 15, 30],
  },
  {
    id: 'rekindled',
    name: 'Rekindled',
    group: 'relationships',
    how: 'Hear back from someone quiet for 6 months',
  },
  {
    id: 'long_game',
    name: 'Long game',
    group: 'relationships',
    how: 'Stay in touch with someone for 3 months',
  },
  { id: 'bridge', name: 'Bridge', group: 'relationships', how: 'Get a warm intro' },
  {
    id: 'connector',
    name: 'Connector',
    group: 'relationships',
    how: 'Make an intro for a friend, or help a group member with a bounty',
  },
  { id: 'wide_orbit', name: 'Wide orbit', group: 'relationships', how: 'Write to people at 25 companies' },
  {
    id: 'streak',
    name: 'Streak',
    group: 'consistency',
    how: 'Hit your weekly target weeks in a row',
    tiers: [4, 12, 26],
  },
  {
    id: 'steady_hand',
    name: 'Steady hand',
    group: 'consistency',
    how: 'A reply or a meeting in 8 of the last 12 weeks',
  },
  {
    id: 'clean_inbox',
    name: 'Clean inbox',
    group: 'consistency',
    how: 'Answer every message within 48 hours for a week',
  },
  {
    id: 'got_referral',
    name: 'Got the referral',
    group: 'moments',
    how: 'Mark it when it happens',
    selfReported: true,
  },
  {
    id: 'landed_interview',
    name: 'Landed the interview',
    group: 'moments',
    how: 'Mark it when it happens',
    selfReported: true,
  },
  {
    id: 'signed_offer',
    name: 'Signed the offer',
    group: 'moments',
    how: 'Mark it when it happens',
    selfReported: true,
    rare: true,
  },
  {
    id: 'full_circle',
    name: 'Full circle',
    group: 'hidden',
    how: 'A past no that became a yes',
    hidden: true,
  },
  { id: 'same_day', name: 'Same day', group: 'hidden', how: 'A reply within an hour', hidden: true },
  {
    id: 'home_team',
    name: 'Home team',
    group: 'hidden',
    how: 'Ten coffee chats with alumni of your school',
    hidden: true,
  },
];

/** Medals there used to be, given for setting up an account: marks of them are taken back (engine/profile.ts). */
export const RETIRED_MEDALS: readonly string[] = ['lift_off', 'mission_set', 'know_thyself'];

export const MEDAL_BY_ID = new Map(MEDALS.map((m) => [m.id, m]));
/** a tie in Next up goes to the medal listed first: the first message before the rest */
const ORDER = new Map(MEDALS.map((m, i) => [m.id, i]));

export interface MedalProgress {
  id: string;
  /** the tier reached (ladders), or 'bronze' standing for a one-off earned medal */
  tier?: MedalTier;
  earned: boolean;
  /** when it was earned, when the rows say */
  earnedAt?: string;
  /** 0-1 toward the next step (the next tier for a ladder) */
  progress: number;
  /** the count and the goal behind `progress`, when it is a count */
  have?: number;
  need?: number;
}

const TIERS: MedalTier[] = ['bronze', 'silver', 'gold'];
const iso = (t: number | undefined) =>
  t !== undefined && Number.isFinite(t) ? new Date(t).toISOString() : undefined;

function ladder(id: string, times: number[], steps: readonly [number, number, number]): MedalProgress {
  const have = times.length;
  let reached = -1;
  for (let i = 0; i < 3; i++) if (have >= steps[i]!) reached = i;
  const next = steps[Math.min(2, reached + 1)]!;
  return {
    id,
    earned: reached >= 0,
    tier: reached >= 0 ? TIERS[reached] : undefined,
    earnedAt: reached >= 0 ? iso(times[steps[reached]! - 1]) : undefined,
    progress: reached === 2 ? 1 : Math.min(1, have / next),
    have,
    need: reached === 2 ? steps[2] : next,
  };
}

function once(id: string, at: number | undefined, progress = 0, have?: number, need?: number): MedalProgress {
  const earned = at !== undefined && Number.isFinite(at);
  return {
    id,
    earned,
    tier: earned ? 'bronze' : undefined,
    earnedAt: iso(at),
    progress: earned ? 1 : Math.max(0, Math.min(0.99, progress)),
    have,
    need,
  };
}

/** Whether the student marked a big moment, and when. */
export type Moments = Partial<Record<'got_referral' | 'landed_interview' | 'signed_offer', string>>;

/** What a touchpoint has to be for the two to have been in touch: not a connection accepted, a like or a comment. */
const IN_TOUCH = new Set(['email_in', 'email_out', 'linkedin_in', 'linkedin_out', 'meeting']);
const WROTE = new Set(['email_out', 'linkedin_out']);

export function achievements(all: ProfileInput, stats: ProfileStats, moments: Moments = {}): MedalProgress[] {
  const now = all.now.getTime();
  // only what happened on Orbit counts (an account with no known start counts everything)
  const joined = ms(all.user.createdAt);
  const since = (t: number) => !(t < joined);
  const input: ProfileInput = {
    ...all,
    outbound: all.outbound.filter((o) => since(ms(o.sentAt))),
    events: all.events.filter((e) => since(ms(e.startAt))),
    touchpoints: all.touchpoints.filter((t) => since(ms(t.occurredAt))),
    stageEvents: all.stageEvents.filter((e) => since(ms(e.createdAt))),
  };
  const f = {
    ...stats.facts,
    // the answer to a message from before is not something the student did here
    replies: stats.facts.replies.filter((r) => since(r.sentAt)),
    firstSends: stats.facts.firstSends.filter((x) => since(x.at)),
    completedChats: stats.facts.completedChats.filter((c) => since(c.at)),
    engagedWeeks: new Set([...stats.facts.engagedWeeks].filter((wk) => since(wk + 7 * DAY - 1))),
    firstsByWeek: new Map([...stats.facts.firstsByWeek].filter(([wk]) => since(wk + 7 * DAY - 1))),
  };
  /** who the student has been in touch with since joining, and who they wrote to; the whole history stays in `f` */
  const inTouch = new Set<string>();
  const wroteTo = new Set<string>(input.outbound.filter((o) => o.status === 'sent').map((o) => o.personId));
  for (const [personId, ts] of f.touchesByPerson)
    for (const t of ts) {
      if (!since(ms(t.occurredAt))) continue;
      if (IN_TOUCH.has(t.kind)) inTouch.add(personId);
      if (WROTE.has(t.kind)) wroteTo.add(personId);
    }
  const out: MedalProgress[] = [];
  const sent = input.outbound
    .filter((o) => o.status === 'sent' && Number.isFinite(ms(o.sentAt)))
    .sort((a, b) => ms(a.sentAt) - ms(b.sentAt));
  const sentByPerson = new Map<string, typeof sent>();
  for (const o of sent) {
    const l = sentByPerson.get(o.personId);
    if (l) l.push(o);
    else sentByPerson.set(o.personId, [o]);
  }
  const replyTimes = f.replies.map((r) => r.at);

  // outreach
  {
    const firsts = [sent[0] ? ms(sent[0].sentAt) : Number.NaN, f.firstSends[0]?.at ?? Number.NaN];
    const at = firsts.filter(Number.isFinite);
    out.push(once('first_contact', at.length ? Math.min(...at) : undefined));
  }
  out.push(ladder('heard_back', replyTimes, [5, 25, 100]));
  {
    // the reply rate as it stood each time a first message got its reply, once 20 were out
    const n = f.firstSends.length;
    // the same rate the page shows: first messages answered, not answers to anything else
    const answered = new Set(f.replies.map((r) => r.personId));
    const rate = n ? f.firstSends.filter((x) => answered.has(x.personId)).length / n : 0;
    const ok = n >= 20 && rate >= 0.4;
    out.push(
      once(
        'sharpshooter',
        ok ? f.replies.at(-1)?.at : undefined,
        n >= REPLY_RATE_MIN_SENT ? Math.min(n / 20, rate / 0.4) : n / 20,
        n,
        20,
      ),
    );
  }
  out.push(once('the_bump', f.replies.find((r) => r.kind === 'bump')?.at));
  {
    // a stranger: nothing at all between them before the student's first message
    const cold = f.replies.find((r) => {
      const first = f.firstSends.find((s) => s.personId === r.personId);
      if (!first || r.sentAt < first.at) return false;
      if (ms(f.peopleById.get(r.personId)?.firstContactAt) < first.at - 60_000) return false;
      return !(f.touchesByPerson.get(r.personId) ?? []).some(
        (t) => ms(t.occurredAt) < first.at - 60_000 && t.kind !== 'linkedin_connected',
      );
    });
    out.push(once('cold_to_warm', cold?.at));
  }
  {
    const targets = new Set(input.targetCompanies.map((t) => orgKey(t.name)).filter(Boolean));
    const hit = f.replies.find((r) => {
      const org = f.peopleById.get(r.personId)?.org;
      return !!org && targets.has(orgKey(org));
    });
    out.push(once('target_acquired', hit?.at));
  }

  // coffee chats
  const chatTimes = f.completedChats.map((c) => c.at);
  out.push(once('first_coffee', chatTimes[0]));
  out.push(ladder('regular', chatTimes, [5, 15, 40]));
  {
    const byWeek = new Map<number, number>();
    let at: number | undefined;
    for (const e of [...input.events].sort((a, b) => ms(a.startAt) - ms(b.startAt))) {
      if (e.status === 'cancelled' || !(e.isCoffeeChat || e.chatId)) continue;
      const t = ms(e.startAt);
      // a call still to come has not happened
      if (!Number.isFinite(t) || t > now) continue;
      const wk = weekStartOf(t);
      const n = (byWeek.get(wk) ?? 0) + 1;
      byWeek.set(wk, n);
      if (n >= 3 && at === undefined) at = t;
    }
    const best = Math.max(0, ...byWeek.values());
    out.push(once('full_calendar', at, best / 3, Math.min(best, 3), 3));
  }
  {
    let at: number | undefined;
    for (const c of f.completedChats) {
      const ty = (sentByPerson.get(c.personId) ?? []).find(
        (o) =>
          (o.kind === 'thank_you' || o.kind === 'report_back') &&
          ms(o.sentAt) >= c.at &&
          ms(o.sentAt) <= c.at + DAY,
      );
      if (ty) {
        at = ms(ty.sentAt);
        break;
      }
    }
    out.push(once('gracious', at));
  }
  {
    const targets = input.targetCompanies.filter((t) => t.status !== 'closed').map((t) => orgKey(t.name));
    const metAt = new Map<string, number>();
    for (const c of f.completedChats) {
      const org = f.peopleById.get(c.personId)?.org;
      const k = org ? orgKey(org) : '';
      if (k && !metAt.has(k)) metAt.set(k, c.at);
    }
    const covered = targets.filter((k) => k && metAt.has(k));
    const ok = targets.length > 0 && covered.length === targets.length;
    out.push(
      once(
        'inside_track',
        ok ? Math.max(...covered.map((k) => metAt.get(k)!)) : undefined,
        targets.length ? covered.length / targets.length : 0,
        covered.length,
        targets.length || undefined,
      ),
    );
  }

  // relationships
  {
    const close = input.people.filter(
      (p) => inOrbit(p) && (p.tieBand === 'strong' || p.tieBand === 'close') && inTouch.has(p.id),
    );
    // a tie has no date it turned close: the medal is dated when first seen
    const times = close.map(() => now);
    out.push(ladder('inner_circle', times, [5, 15, 30]));
  }
  {
    let at: number | undefined;
    for (const r of f.replies) {
      const before = (f.touchesByPerson.get(r.personId) ?? [])
        .map((t) => ms(t.occurredAt))
        .filter((t) => Number.isFinite(t) && t < r.sentAt - 60_000);
      const last = before.length ? Math.max(...before) : undefined;
      if (last !== undefined && r.sentAt - last >= 182 * DAY) {
        at = r.at;
        break;
      }
    }
    out.push(once('rekindled', at));
  }
  {
    let best = 0;
    let at: number | undefined;
    for (const [personId, whole] of f.touchesByPerson) {
      const ts = whole.filter((t) => since(ms(t.occurredAt)));
      if (!f.peopleById.get(personId) || !inOrbit(f.peopleById.get(personId)!)) continue;
      const ins = ts
        .filter((t) => t.kind === 'email_in' || t.kind === 'linkedin_in')
        .map((t) => ms(t.occurredAt));
      const outs = ts
        .filter((t) => t.kind === 'email_out' || t.kind === 'linkedin_out')
        .map((t) => ms(t.occurredAt));
      if (!ins.length || !outs.length) continue;
      // two notes months apart are not staying in touch: messages in at least three different months
      if (new Set([...ins, ...outs].filter(Number.isFinite).map((t) => dayKey(t).slice(0, 7))).size < 3)
        continue;
      const lo = Math.min(...ins, ...outs);
      const hi = Math.max(...ins);
      const span = hi - lo;
      if (span > best) best = span;
      if (span >= 90 * DAY && (at === undefined || lo + 90 * DAY < at)) at = lo + 90 * DAY;
    }
    const days = Math.floor(best / DAY);
    out.push(once('long_game', at, days / 90, Math.min(days, 90), 90));
  }
  {
    const intros = all.touchpoints
      .filter((t) => t.kind === 'intro_observed')
      .map((t) => ms(t.occurredAt))
      .concat(
        input.introRequests
          .filter((r) => r.status === 'intro_made' || r.status === 'meeting')
          .map((r) => ms(r.outcomeAt ?? r.askedAt)),
      )
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    // an intro nothing dates was asked for here
    const undated = !intros.length && stats.headline.warmIntros > 0 ? now : undefined;
    out.push(once('bridge', intros.find(since) ?? undated));
  }
  {
    const fwd = sent.find((o) => o.kind === 'forward_intro');
    const g = input.groups;
    const inGroups = !!g && (g.helped > 0 || g.elo >= ELO_TRUSTED);
    out.push(
      once('connector', fwd ? ms(fwd.sentAt) : input.friendAsksForwarded > 0 || inGroups ? now : undefined),
    );
  }
  {
    const n = new Set(
      [...wroteTo].flatMap((id) => {
        const p = f.peopleById.get(id);
        return p?.org && inOrbit(p) ? [orgKey(p.org)] : [];
      }),
    ).size;
    out.push(once('wide_orbit', n >= 25 ? now : undefined, n / 25, Math.min(n, 25), 25));
  }

  // consistency
  {
    const s = weeklyStreak(f.firstsByWeek, input.weeklyTarget, input.now);
    const steps = [4, 12, 26] as const;
    const p = ladder(
      'streak',
      Array.from({ length: s }, () => now),
      steps,
    );
    out.push(p);
  }
  {
    const thisWeek = weekStartOf(now);
    const twelve = Array.from({ length: 12 }, (_, i) => weekStartOf(thisWeek - (i * 7 + 4) * DAY));
    const n = twelve.filter((wk) => f.engagedWeeks.has(wk)).length;
    out.push(once('steady_hand', n >= 8 ? now : undefined, n / 8, Math.min(n, 8), 8));
  }
  out.push(once('clean_inbox', cleanInboxAt(input)));

  // moments, marked by the student
  for (const id of ['got_referral', 'landed_interview', 'signed_offer'] as const)
    out.push(once(id, moments[id] ? ms(moments[id]) : undefined));

  // hidden
  out.push(once('full_circle', fullCircleAt(input)));
  {
    const quick = f.replies.find((r) => !r.untimed && r.at - r.sentAt <= 60 * 60_000);
    out.push(once('same_day', quick?.at));
  }
  {
    const alum = f.completedChats.filter((c) => {
      const p = f.peopleById.get(c.personId);
      return !!p && (p.isAlumni || sameSchool(p.school, input.user.school));
    });
    out.push(once('home_team', alum[9]?.at, alum.length / 10, Math.min(alum.length, 10), 10));
  }
  return out;
}

/**
 * A week (seven days) with at least three messages in from people, every one answered within 48 hours: the end of the
 * first such week, or undefined.
 */
export function cleanInboxAt(input: ProfileInput): number | undefined {
  const byPerson = new Map<string, { ins: number[]; outs: number[] }>();
  for (const t of input.touchpoints) {
    const isIn = t.kind === 'email_in' || t.kind === 'linkedin_in';
    const isOut = t.kind === 'email_out' || t.kind === 'linkedin_out';
    if (!isIn && !isOut) continue;
    const at = ms(t.occurredAt);
    if (!Number.isFinite(at)) continue;
    const e = byPerson.get(t.personId) ?? { ins: [], outs: [] };
    (isIn ? e.ins : e.outs).push(at);
    byPerson.set(t.personId, e);
  }
  const ins: { at: number; answered: boolean }[] = [];
  const now = input.now.getTime();
  for (const { ins: i, outs } of byPerson.values()) {
    outs.sort((a, b) => a - b);
    for (const at of i) {
      if (at > now - 2 * DAY) continue;
      const answered = outs.some((o) => o > at && o <= at + 2 * DAY);
      ins.push({ at, answered });
    }
  }
  ins.sort((a, b) => a.at - b.at);
  // slide a seven-day window over the messages in
  let lo = 0;
  let missed = 0;
  for (let hi = 0; hi < ins.length; hi++) {
    if (!ins[hi]!.answered) missed++;
    while (ins[hi]!.at - ins[lo]!.at > 7 * DAY) {
      if (!ins[lo]!.answered) missed--;
      lo++;
    }
    if (hi - lo + 1 >= 3 && missed === 0 && ins[hi]!.at - ins[lo]!.at >= 5 * DAY)
      return ins[hi]!.at + 2 * DAY;
  }
  return undefined;
}

/** A chat that went to declined or no response and later came back to a reply, a booking or a call. */
export function fullCircleAt(input: ProfileInput): number | undefined {
  const byChat = new Map<string, { to: string; at: number }[]>();
  for (const e of input.stageEvents) {
    if (e.status === 'rejected' || e.status === 'proposed') continue;
    const at = ms(e.createdAt);
    if (!Number.isFinite(at)) continue;
    const l = byChat.get(e.chatId) ?? [];
    l.push({ to: e.toStage, at });
    byChat.set(e.chatId, l);
  }
  let best: number | undefined;
  for (const l of byChat.values()) {
    l.sort((a, b) => a.at - b.at);
    const no = l.find((e) => e.to === 'declined' || e.to === 'no_response');
    if (!no) continue;
    const yes = l.find(
      (e) => e.at > no.at && (e.to === 'replied' || e.to === 'scheduled' || e.to === 'completed'),
    );
    if (yes && (best === undefined || yes.at < best)) best = yes.at;
  }
  return best;
}

// ---- XP and levels ----------------------------------------------------------------------------------------------

export const TIER_NAMES = ['Comet', 'Satellite', 'Moon', 'Planet', 'Star'] as const;
export type LevelTier = (typeof TIER_NAMES)[number];

/** Reach counts up to here: a very large group does not make a level on its own. */
export const GROUP_REACH_CAP = 2000;

const MEDAL_XP: Record<MedalTier, number> = { bronze: 60, silver: 120, gold: 240 };

/**
 * XP, earned from what Orbit rewards: replies, finished calls, close ties, intros and medals. First messages give a
 * little, capped at the weekly target each week.
 */
export function profileXp(input: ProfileInput, stats: ProfileStats, medals: MedalProgress[]): number {
  let xp = 0;
  xp += 25 * stats.facts.replies.length;
  xp += 80 * stats.headline.chatsDone;
  xp += 15 * stats.headline.closeTies;
  xp += 50 * stats.headline.warmIntros;
  const target = Math.max(0, input.weeklyTarget);
  for (const n of stats.facts.firstsByWeek.values()) xp += 5 * Math.min(n, target);
  // school groups: the people their members share, intros they helped with, and reputation above the start
  const g = input.groups;
  if (g) {
    xp += Math.floor(Math.min(Math.max(g.reach, 0), GROUP_REACH_CAP) / 100);
    xp += 10 * Math.max(0, g.helped);
    xp += Math.floor(Math.max(0, g.elo - ELO_START) / 10);
  }
  for (const m of medals) {
    if (!m.earned) continue;
    const def = MEDAL_BY_ID.get(m.id);
    if (!def) continue;
    xp += def.tiers ? MEDAL_XP[m.tier ?? 'bronze'] : def.rare ? 300 : 80;
  }
  return xp;
}

/** XP needed to reach `level` from zero: 100, 250, 450, ... (each level asks 50 more than the last). */
export function xpForLevel(level: number): number {
  const n = Math.max(0, level - 1);
  return 100 * n + 25 * n * (n - 1);
}

export interface Level {
  level: number;
  tier: LevelTier;
  xp: number;
  /** XP into this level, and the size of this level */
  into: number;
  span: number;
}

export const MAX_LEVEL = 50;

export function levelOf(xp: number): Level {
  let level = 1;
  while (level < MAX_LEVEL && xp >= xpForLevel(level + 1)) level++;
  const base = xpForLevel(level);
  const span = level >= MAX_LEVEL ? 1 : xpForLevel(level + 1) - base;
  return {
    level,
    tier: TIER_NAMES[Math.min(TIER_NAMES.length - 1, Math.floor((level - 1) / 10))]!,
    xp,
    into: level >= MAX_LEVEL ? 1 : xp - base,
    span,
  };
}

/** The three nearest medals not earned yet (or the next tier of a ladder), most progress first. */
export function nextUp(medals: MedalProgress[], n = 3): MedalProgress[] {
  return medals
    .filter((m) => {
      const def = MEDAL_BY_ID.get(m.id);
      if (!def || def.hidden || def.selfReported) return false;
      if (def.tiers) return m.tier !== 'gold';
      return !m.earned;
    })
    .sort((a, b) => b.progress - a.progress || ORDER.get(a.id)! - ORDER.get(b.id)!)
    .slice(0, n);
}

/** Everything the page shows, in one call. */
export function profileSummary(input: ProfileInput, stats: ProfileStats, moments: Moments = {}) {
  const medals = achievements(input, stats, moments);
  const xp = profileXp(input, stats, medals);
  return { medals, xp, level: levelOf(xp), next: nextUp(medals) };
}
