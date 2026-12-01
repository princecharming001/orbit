import type { TieHistory, TieMessage } from '../scoring/tieScore';
import { normalizeCompany } from '../text/normalize';
import type { Affiliation } from '../types';

/**
 * Who may be asked for an introduction: the warm-path connector pool. A warm route is you, then a connector, then
 * the target, and the connector is the person the student asks. Being one of the student's first-degree LinkedIn
 * connections is not enough, and neither is a shared school or mutual connections: a connector needs evidence of a real
 * relationship with the student. In order of strength:
 *
 *   1. a conversation: messages both ways, at least three in all, one to one or in a small thread, never machine mail:
 *      direct messages (LinkedIn, Instagram, X) first, then texts, then email. A connection note, a one-way pitch or a
 *      note and a "thanks for connecting" is not one.
 *   2. a meeting held together (four people at most), or an introduction they made for the student
 *   3. the student said they are close (4 or 5 of 5)
 *   4. frequent interaction on posts: three comments or reactions or more, either way, at least one a comment
 *   5. coworkers: the same employer as the student, now or before, with overlapping or adjacent dates (six months
 *      apart at most) where both are known
 *
 * Someone flagged as a cold pitcher or a marketer never qualifies, unless the student said they are close. Each person
 * in the pool carries the strongest reason (the first of the list above that holds) and a strength in [0, 1] (every
 * reason that holds, combined). Pure and deterministic: the browser (local mode, when it scores ties) and the server
 * (account mode, when it scores ties and in its rebuild job) store the result; every warm-path consumer reads what is
 * stored.
 */

/** Bumped when the rule changes, so every stored pool is built again (browser and server). */
export const CONNECTOR_RULE_VERSION = 1;

export type ConnectorReason =
  | 'dm'
  | 'text'
  | 'email'
  | 'met'
  | 'introduced'
  | 'marked_close'
  | 'engagement'
  | 'coworker';

/** Strongest first: the reason a connector is stored with is the first that holds. */
export const CONNECTOR_REASONS: readonly ConnectorReason[] = [
  'dm',
  'text',
  'email',
  'met',
  'introduced',
  'marked_close',
  'engagement',
  'coworker',
];

/** Why someone is a close tie, in a few words (the Map's route card and the chat say it). */
export const CONNECTOR_REASON_LABELS: Record<ConnectorReason, string> = {
  dm: 'You have messaged each other',
  text: 'You text each other',
  email: 'You have emailed each other',
  met: 'You have met',
  introduced: 'They introduced you before',
  marked_close: 'You said you are close',
  engagement: 'You interact on each other’s posts',
  coworker: 'You worked together',
};

/** A stored pool entry. */
export interface WarmConnector {
  reason: ConnectorReason;
  /** 0..1: how sure the relationship is, every reason that holds counted */
  strength: number;
  /** the newest date of the evidence, when it has one */
  evidenceAt?: string;
}

/** Messages each way on one channel, as counted for the rule. */
export interface ConversationCount {
  in: number;
  out: number;
  lastAt?: string;
}

export interface CoworkerOverlap {
  /** the employer as the person's record names it */
  org: string;
  /** both there now; dates that overlap; dates at most six months apart; dates missing on one side */
  when: 'now' | 'overlap' | 'adjacent' | 'undated';
  /** when the time together ended; absent while it goes on, or when the dates do not say */
  at?: string;
}

/** What the rule reads about one person, from either side's records. */
export interface ConnectorEvidence {
  /** direct messages: LinkedIn, Instagram, X */
  dm?: ConversationCount;
  text?: ConversationCount;
  email?: ConversationCount;
  /** meetings held together, four people at most */
  meetings?: { count: number; lastAt?: string };
  /** they introduced the student to someone */
  introducedYou?: boolean;
  /** the student's own rating, 1 to 5, and when */
  closeness?: { value: number; at?: string };
  /** comments and reactions on LinkedIn posts, both ways */
  engagement?: { commentsIn: number; commentsOut: number; reactionsIn: number; lastAt?: string };
  coworker?: CoworkerOverlap;
  /** flagged as a cold pitcher, telemarketer or marketer (see flaggedAsPitcher) */
  pitcher?: boolean;
}

export const CONVERSATION_MIN_MESSAGES = 3;
/** a thread larger than this (the student included) is a group, not a conversation with them */
export const CONVERSATION_MAX_PEOPLE = 4;
export const MEETING_MAX_PEOPLE = 4;
export const ENGAGEMENT_MIN = 3;
export const CLOSE_LABEL = 4;
export const ADJACENT_MONTHS = 6;

const DAY = 86_400_000;
const YEAR = 365.25 * DAY;
const ms = (iso?: string): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
};
const newest = (...xs: (string | undefined)[]): string | undefined =>
  xs.filter((x): x is string => !!x && ms(x) !== undefined).sort((a, b) => ms(b)! - ms(a)!)[0];

/** Evidence fades: within a year in full, three years 0.85, older 0.7; undated evidence counts as 0.85. */
function recency(at: string | undefined, now: Date): number {
  const t = ms(at);
  if (t === undefined) return 0.85;
  const age = (now.getTime() - t) / YEAR;
  return age <= 1 ? 1 : age <= 3 ? 0.85 : 0.7;
}

function isConversation(c: ConversationCount | undefined): c is ConversationCount {
  return !!c && c.in >= 1 && c.out >= 1 && c.in + c.out >= CONVERSATION_MIN_MESSAGES;
}

/** A conversation's strength: the channel's base, a little more for each side's volume, faded by its age. */
function conversationStrength(c: ConversationCount, base: number, now: Date): number {
  const both = Math.min(c.in, c.out);
  const volume = 0.04 * Math.min(3, Math.log2(Math.max(1, both)));
  return Math.min(0.95, base + volume) * recency(c.lastAt, now);
}

function engagementHolds(e: ConnectorEvidence['engagement']): boolean {
  if (!e) return false;
  const comments = e.commentsIn + e.commentsOut;
  return comments >= 1 && comments + e.reactionsIn >= ENGAGEMENT_MIN;
}

const COWORKER_STRENGTH: Record<CoworkerOverlap['when'], number> = {
  now: 0.55,
  overlap: 0.5,
  adjacent: 0.4,
  undated: 0.3,
};

/**
 * The rule: the strongest reason that holds and the strength of all of them, or undefined when nothing holds (a
 * first-degree connection with no history, a fellow alum, someone who shares mutual connections).
 */
export function qualifyConnector(e: ConnectorEvidence, now: Date = new Date()): WarmConnector | undefined {
  const close = (e.closeness?.value ?? 0) >= CLOSE_LABEL;
  // the student's own word outweighs Orbit's guess that someone only ever pitched them
  if (e.pitcher && !close) return undefined;
  const held: { reason: ConnectorReason; strength: number; at?: string }[] = [];
  if (isConversation(e.dm))
    held.push({ reason: 'dm', strength: conversationStrength(e.dm, 0.8, now), at: e.dm.lastAt });
  if (isConversation(e.text))
    held.push({ reason: 'text', strength: conversationStrength(e.text, 0.75, now), at: e.text.lastAt });
  if (isConversation(e.email))
    held.push({ reason: 'email', strength: conversationStrength(e.email, 0.65, now), at: e.email.lastAt });
  if ((e.meetings?.count ?? 0) >= 1) {
    const m = e.meetings!;
    const s = Math.min(0.8, 0.6 + 0.05 * Math.min(4, m.count - 1)) * recency(m.lastAt, now);
    held.push({ reason: 'met', strength: s, at: m.lastAt });
  }
  if (e.introducedYou) held.push({ reason: 'introduced', strength: 0.7 });
  if (close)
    held.push({
      reason: 'marked_close',
      strength: e.closeness!.value >= 5 ? 0.85 : 0.7,
      at: e.closeness!.at,
    });
  if (engagementHolds(e.engagement)) {
    const g = e.engagement!;
    const total = g.commentsIn + g.commentsOut + g.reactionsIn;
    const bothWays = g.commentsOut > 0 && g.commentsIn + g.reactionsIn > 0;
    const s =
      Math.min(0.6, 0.35 + 0.04 * Math.min(5, total - ENGAGEMENT_MIN) + (bothWays ? 0.1 : 0)) *
      recency(g.lastAt, now);
    held.push({ reason: 'engagement', strength: s, at: g.lastAt });
  }
  if (e.coworker) {
    const c = e.coworker;
    const t = ms(c.at);
    // time together long ago says less: past five years, 0.7
    const fade = t !== undefined && (now.getTime() - t) / YEAR > 5 ? 0.7 : 1;
    held.push({ reason: 'coworker', strength: COWORKER_STRENGTH[c.when] * fade, at: c.at });
  }
  if (!held.length) return undefined;
  held.sort((a, b) => CONNECTOR_REASONS.indexOf(a.reason) - CONNECTOR_REASONS.indexOf(b.reason));
  // every reason that holds adds to the others (noisy-OR), short of certainty
  const strength = Math.min(0.99, 1 - held.reduce((p, h) => p * (1 - h.strength), 1));
  const evidenceAt = newest(...held.map((h) => h.at));
  return {
    reason: held[0]!.reason,
    strength: Math.round(strength * 1000) / 1000,
    ...(evidenceAt ? { evidenceAt } : {}),
  };
}

// ---- evidence from a tie history ---------------------------------------------------------------------------------

const CHANNEL: Record<TieMessage['channel'], 'dm' | 'text' | 'email'> = {
  linkedin: 'dm',
  instagram: 'dm',
  x: 'dm',
  text: 'text',
  email: 'email',
};

/**
 * The rule's evidence from the same TieHistory the tie score reads (scoring/tieScore.ts), so both sides count the same
 * messages: machine mail, threads of more than four people and chat days with nothing written are left out. The
 * caller adds what the history does not hold: whether they worked together (coworkerOverlap) and the pitcher flag.
 * Units are as stored: a message, or a day each way where only days are kept (texts, the browser's LinkedIn reader).
 */
export function connectorEvidence(
  h: Pick<TieHistory, 'messages' | 'meetings' | 'introRole' | 'label' | 'engagement'>,
  extra: { coworker?: CoworkerOverlap; pitcher?: boolean; now?: Date } = {},
): ConnectorEvidence {
  const now = extra.now ?? new Date();
  const out: ConnectorEvidence = {};
  for (const m of h.messages) {
    if (m.automated || m.threadParticipants > CONVERSATION_MAX_PEOPLE || m.words === false) continue;
    const t = ms(m.at);
    if (t === undefined || t > now.getTime() + DAY) continue;
    const ch = CHANNEL[m.channel];
    const c = (out[ch] ??= { in: 0, out: 0 });
    if (m.direction === 'in') c.in++;
    else c.out++;
    c.lastAt = newest(c.lastAt, m.at);
  }
  for (const m of h.meetings) {
    const t = ms(m.at);
    if (m.attendees > MEETING_MAX_PEOPLE || t === undefined || t > now.getTime()) continue;
    const cur = (out.meetings ??= { count: 0 });
    cur.count++;
    cur.lastAt = newest(cur.lastAt, m.at);
  }
  if (h.introRole === 'they_introduced_you') out.introducedYou = true;
  if (h.label) out.closeness = { value: h.label.closeness, at: h.label.at };
  for (const g of h.engagement ?? []) {
    if (g.kind === 'chat_light') continue;
    const e = (out.engagement ??= { commentsIn: 0, commentsOut: 0, reactionsIn: 0 });
    if (g.kind === 'comment_in') e.commentsIn++;
    else if (g.kind === 'comment_out') e.commentsOut++;
    else e.reactionsIn++;
    e.lastAt = newest(e.lastAt, g.at);
  }
  if (extra.coworker) out.coworker = extra.coworker;
  if (extra.pitcher) out.pitcher = true;
  return out;
}

// ---- coworkers ---------------------------------------------------------------------------------------------------

/** One stretch at one employer: the student's (a resume line, their own profile) or a contact's (an affiliation). */
export interface WorkStint {
  org: string;
  orgId?: string;
  start?: string;
  end?: string;
  /** still there */
  current?: boolean;
}

/** Names that say where someone works without naming a place two people share. */
const NOT_AN_EMPLOYER = new Set([
  'self employed',
  'self',
  'freelance',
  'freelancer',
  'independent',
  'independent consultant',
  'consultant',
  'stealth',
  'stealth startup',
  'stealth mode',
  'stealth mode startup',
  'confidential',
  'undisclosed',
  'none',
  'n a',
  'na',
  'unemployed',
  'student',
  'various',
  'open to work',
  'retired',
]);

const keyOf = (s: WorkStint) => {
  const norm = normalizeCompany(s.org);
  return norm && !NOT_AN_EMPLOYER.has(norm) ? norm : '';
};

/**
 * The best time the student and a contact were at one employer (by organization id, or by normalised name): both
 * there now first, then dates that overlap, then dates at most six months apart, then a stint with no dates on one side
 * (it cannot be ruled out); undefined when there is none, or when the dates on both sides are known and far apart.
 */
export function coworkerOverlap(
  student: WorkStint[],
  theirs: WorkStint[],
  now: Date = new Date(),
): CoworkerOverlap | undefined {
  const rank: Record<CoworkerOverlap['when'], number> = { now: 0, overlap: 1, adjacent: 2, undated: 3 };
  let best: CoworkerOverlap | undefined;
  const nowMs = now.getTime();
  for (const s of student) {
    const sk = keyOf(s);
    if (!sk && !s.orgId) continue;
    for (const t of theirs) {
      const same = (!!s.orgId && s.orgId === t.orgId) || (!!sk && sk === keyOf(t));
      if (!same) continue;
      const found = stintsMeet(s, t, nowMs);
      if (!found) continue;
      const cand: CoworkerOverlap = { org: t.org || s.org, ...found };
      if (!best || rank[cand.when] < rank[best.when]) best = cand;
    }
  }
  return best;
}

/**
 * The student's stints from where they have worked (their resume's experience, or their own affiliations on the
 * server). A resume line with a start and no end ("2024 to present") is one they are still in, unless `current` says.
 */
export function studentStints(
  employers: { name: string; orgId?: string; startDate?: string; endDate?: string; current?: boolean }[],
): WorkStint[] {
  return employers
    .filter((e) => !!e.name || !!e.orgId)
    .map((e) => ({
      org: e.name,
      ...(e.orgId ? { orgId: e.orgId } : {}),
      ...(e.startDate ? { start: e.startDate } : {}),
      ...(e.endDate ? { end: e.endDate } : {}),
      ...((e.current ?? (!!e.startDate && !e.endDate)) ? { current: true } : {}),
    }));
}

/** A contact's stints: their employment affiliations, and their current employer when no affiliation names it. */
export function contactStints(
  affiliations: Pick<
    Affiliation,
    'kind' | 'nameRaw' | 'organizationId' | 'startDate' | 'endDate' | 'isCurrent'
  >[],
  current?: { org?: string; orgId?: string },
): WorkStint[] {
  const out: WorkStint[] = affiliations
    .filter((a) => a.kind === 'employment' && (!!a.nameRaw || !!a.organizationId))
    .map((a) => ({
      org: a.nameRaw,
      ...(a.organizationId ? { orgId: a.organizationId } : {}),
      ...(a.startDate ? { start: a.startDate } : {}),
      ...(a.endDate ? { end: a.endDate } : {}),
      ...(a.isCurrent ? { current: true } : {}),
    }));
  const org = current?.org ?? '';
  const norm = normalizeCompany(org);
  const named = out.some(
    (s) => (!!current?.orgId && s.orgId === current.orgId) || (!!norm && normalizeCompany(s.org) === norm),
  );
  if ((org || current?.orgId) && !named)
    out.push({ org, ...(current?.orgId ? { orgId: current.orgId } : {}), current: true });
  return out;
}

const ADJACENT_MS = ADJACENT_MONTHS * 30.44 * DAY;

function stintsMeet(a: WorkStint, b: WorkStint, nowMs: number): Omit<CoworkerOverlap, 'org'> | undefined {
  // still together: no end date, so the stored entry does not change with every run (it would be sent again each time)
  if (a.current && b.current) return { when: 'now' };
  const bounds = (s: WorkStint) => {
    const start = ms(s.start);
    const end = s.current ? nowMs : ms(s.end);
    return { start, end, known: start !== undefined && end !== undefined };
  };
  const x = bounds(a);
  const y = bounds(b);
  const lo = Math.max(x.start ?? Number.NEGATIVE_INFINITY, y.start ?? Number.NEGATIVE_INFINITY);
  const hi = Math.min(x.end ?? Number.POSITIVE_INFINITY, y.end ?? Number.POSITIVE_INFINITY);
  const at = Number.isFinite(hi) && hi < nowMs ? new Date(hi).toISOString() : undefined;
  if (x.known && y.known) {
    if (lo <= hi) return { when: 'overlap', at };
    if (lo - hi <= ADJACENT_MS) return { when: 'adjacent', at };
    return undefined;
  }
  // a side without its dates cannot be ruled out, unless what is known already puts them years apart
  if (lo - hi > ADJACENT_MS) return undefined;
  return { when: 'undated', ...(at ? { at } : {}) };
}

// ---- the cold-pitch hook -----------------------------------------------------------------------------------------

/**
 * Whether Orbit flagged this person as someone who only ever pitched the student: set aside as a marketer
 * (`hiddenReason: 'marketer'`), or marked by the cold-pitch filter (`coldPitch`, `coldPitchAt` or `pitchOnly` on the row,
 * whichever that filter stores). Such a person is never a warm connector unless the student said they are close.
 */
export function flaggedAsPitcher(p: {
  hiddenReason?: string | null;
  coldPitch?: unknown;
  coldPitchAt?: unknown;
  pitchOnly?: unknown;
}): boolean {
  // the cold-pitch mark (text/coldPitch.ts) is {verdict, by}: the student's "Not a cold pitch" clears it, whatever
  // the marketer sweep said before
  const mark = p.coldPitch as { verdict?: unknown } | boolean | null | undefined;
  if (mark && typeof mark === 'object' && 'verdict' in mark) {
    if (mark.verdict === 'not') return false;
    if (mark.verdict === 'pitch') return true;
  }
  return p.hiddenReason === 'marketer' || mark === true || !!p.coldPitchAt || !!p.pitchOnly;
}

/** A pool entry as a person row keeps it (browser) or the people columns hold it (server, camelCased by the pull). */
export interface ConnectorFields {
  connectorReason?: ConnectorReason | null;
  connectorStrength?: number | null;
  connectorAt?: string | null;
}

/** The stored entry on a person row, if they are in the pool. */
export function storedConnector(p: ConnectorFields): WarmConnector | undefined {
  const reason = p.connectorReason;
  if (!reason || !CONNECTOR_REASONS.includes(reason)) return undefined;
  return {
    reason,
    strength: Number(p.connectorStrength ?? 0),
    ...(p.connectorAt ? { evidenceAt: p.connectorAt } : {}),
  };
}

/** The fields to store for an entry (all cleared when they are not in the pool). */
export function connectorFieldsOf(c: WarmConnector | undefined): {
  connectorReason: ConnectorReason | undefined;
  connectorStrength: number | undefined;
  connectorAt: string | undefined;
} {
  return {
    connectorReason: c?.reason,
    connectorStrength: c?.strength,
    connectorAt: c?.evidenceAt,
  };
}
