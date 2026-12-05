import {
  type ConnectorEvidence,
  connectorEvidence,
  contactStints,
  coworkerOverlap,
  flaggedAsPitcher,
  qualifyConnector,
  studentStints,
  type WarmConnector,
} from '../graph/connectors';
import { isChatChannel } from '../sources';
import { isAtsSender } from '../text/email';
import { normalizeCompany } from '../text/normalize';
import type {
  Affiliation,
  CalendarEvent,
  EmailMessage,
  EmailThread,
  Person,
  StrengthBreakdown,
  Touchpoint,
} from '../types';
import { asRapportReading, type RapportCue, type RapportReading } from './rapport';
import { computeStrength } from './strength';

/**
 * Relationship strength 0–100 (plan 16 §3): a logistic model over fourteen features of the history between the
 * student and one person, with an explanation built from the raw counts and an optional per-user calibration.
 * Pure: the browser (local mode) and the server jobs (account mode) run the same code.
 */

export const TIE_MODEL_VERSION = 'tie-v2';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const YEAR_DAYS = 365;
/** what living in the same city adds to f10 (shared context), and only beside a real reason (`computeTieFeatures`) */
const CITY_SHARE = 0.25;

export interface TieMessage {
  at: string;
  direction: 'in' | 'out';
  /** `text`, `instagram` and `x` are chat channels, counted by their own rules (plan 43 §3.8, `chatDays`) */
  channel: 'email' | 'linkedin' | 'text' | 'instagram' | 'x';
  /** everyone on the thread, the student included (a 1:1 thread has 2) */
  threadParticipants: number;
  threadId: string;
  /** machine mail, mailing lists (List-Unsubscribe, Precedence bulk|list) and ATS senders: never counted */
  automated: boolean;
  /** on an inbound message that answers the student: hours since the student's message it answers */
  isReplyLatencyHours?: number;
  /** a chat message: false when nothing was written (a reaction, a shared post). Unset means words */
  words?: boolean;
}

/** A comment or reaction on a LinkedIn post between them and the student (plan 17 B). */
export interface TieEngagement {
  at: string;
  /**
   * comment_in / reaction_in: on the student's post; comment_out: the student's comment on theirs; chat_light: a chat
   * day with no words, only reactions or shared posts (plan 43 §3.8)
   */
  kind: 'comment_in' | 'comment_out' | 'reaction_in' | 'chat_light';
}

/**
 * One reading of how warm a reply from them was (plan 27, f16): an email or LinkedIn message they wrote to the
 * student, a text, or a comment on the student's post. The caller leaves out automated mail, recruiting systems and
 * group threads; readings are labels and numbers, never the words.
 */
export interface TieRapport {
  at: string;
  reading: RapportReading;
  channel: 'email' | 'linkedin' | 'text' | 'comment';
}

export interface TieMeeting {
  at: string;
  /** everyone invited and not declined, the student included (a 1:1 has 2) */
  attendees: number;
}

export interface TieShared {
  sameSchool: boolean;
  overlappingEmployer: boolean;
  sameCity: boolean;
  school?: string;
  employer?: string;
  /** "2021–2023", for the explanation */
  overlapYears?: string;
  city?: string;
}

export interface TieHistory {
  /** first name, for the explanation */
  name?: string;
  messages: TieMessage[];
  meetings: TieMeeting[];
  /** introductions between them and the student, either direction */
  intros: number;
  /** who introduced whom, for the explanation sentence */
  introRole?: 'they_introduced_you' | 'you_introduced_them' | 'introduced_to_you';
  shared: TieShared;
  linkedinConnected: boolean;
  connectedAt?: string;
  /** warmth of each note extraction about them, each in [-1, 1] */
  noteWarmth: number[];
  /** tie scores (0–100, previous run) of contacts they and the student share */
  mutualScores: number[];
  /** names of those contacts, in the same order as `mutualScores` */
  mutualNames?: string[];
  /** the student's own closeness rating (1–5) and when it was given */
  label?: { closeness: number; at: string };
  /** comments and reactions on LinkedIn posts, either way: weak, capped attention (f15) */
  engagement?: TieEngagement[];
  /** how warm their replies read (f16, plan 27) */
  rapport?: TieRapport[];
  /** they and the student follow each other there (plan 43 §3.8): a tie that exists, like a LinkedIn connection */
  follows?: { instagram?: boolean; x?: boolean };
  /** the student's time zone (IANA), for counting chat days as the student lives them; UTC when unset */
  timeZone?: string;
}

export const TIE_FEATURES = [
  'log_days_last',
  'log_days_first',
  'log_out',
  'log_in',
  'reciprocity',
  'log_meetings',
  'log_threads',
  'latency',
  'intros',
  'shared',
  'structural',
  'linkedin',
  'warmth',
  'never',
  'engagement',
  'rapport',
  'instagram_follow',
  'x_follow',
] as const;
export type TieFeature = (typeof TIE_FEATURES)[number];
export type TieFeatures = Record<TieFeature, number>;
export type TieWeights = TieFeatures & { bias: number };

/**
 * Frozen weights, fitted with `fitTieWeights` (tieFit.ts) on the anchors of §3.7: least squares on the logit of each
 * anchor range's midpoint (A1–A5, A7, A8; A6 only tests the cap), a ridge of 0.1 toward the plan's starting weights,
 * and ten times the cost for leaving the range shrunk by one point. intros, structural and warmth vary in no anchor
 * and keep their starting values. Bounds keep the model sensible: days-since-first ≥ 0.2 with days-since-last at
 * least as negative (silence never raises a score, A9), sent ≥ 0.1, received ≥ 0.2, meetings ≥ 0.6, threads ≥ 0,
 * latency ≤ 1.6, reciprocity ≤ 2, LinkedIn ≤ 1.2, never ≤ −0.1. The anchors need a first reply to move a score a
 * lot (A2 → A3) while 26 weeks more mail moves it less (A3 → A4) and two dormant years hold a big history near 45
 * (A5): the fit puts the weight on "did they answer, and how fast" (reciprocity, latency) and little on log counts.
 * Reproduced in __tests__/tie-score.test.ts, which fails if these constants drift from the fit.
 *
 * Residuals (fitted − midpoint, score points, rounded weights): A1 −0.1, A2 +1.4, A3 −6.6, A4 +0.3, A5 +1.5,
 * A7 +0.1, A8 −0.4. Scores: A1 11, A2 8, A3 31, A4 90, A5 46, A6 17, A7 53, A8 20.
 */
export const TIE_WEIGHTS: TieWeights = {
  bias: -2.33,
  log_days_last: -0.28,
  log_days_first: 0.2,
  log_out: 0.1,
  log_in: 0.22,
  reciprocity: 1.02,
  log_meetings: 0.6,
  log_threads: 0,
  latency: 1.56,
  intros: 0.5,
  shared: 0.66,
  structural: 0.8,
  linkedin: 0.84,
  warmth: 0.5,
  never: -0.1,
  engagement: 0.5,
  rapport: 0.6,
  // plan 43: following each other is set by hand (no anchor carries it), a little under a LinkedIn connection, and
  // X's a little under Instagram's, where students follow the people they actually know
  instagram_follow: 0.6,
  x_follow: 0.4,
};

/** The plan's starting weights (§3.3): the prior the fit shrinks toward. */
export const TIE_START_WEIGHTS: TieWeights = {
  bias: -2.4,
  log_days_last: -0.4,
  log_days_first: 0.4,
  log_out: 0.35,
  log_in: 0.75,
  reciprocity: 0.6,
  log_meetings: 1.0,
  log_threads: 0.5,
  latency: 0.4,
  intros: 0.5,
  shared: 0.45,
  structural: 0.8,
  linkedin: 0.55,
  warmth: 0.5,
  never: -0.3,
  // plan 17 B: comments and reactions lift a tie a little; at full engagement about as much as warm notes
  engagement: 0.5,
  // plan 27: warm replies lift a tie a little, cold ones lower it; RAPPORT_MAX_POINTS caps either way
  rapport: 0.6,
  instagram_follow: 0.6,
  x_follow: 0.4,
};

/**
 * Population mean of each feature, the reference point contributions are measured from (a feature at its mean
 * explains nothing). The mean over the 90 people of the demo network (a junior's mail, calendar and LinkedIn: most
 * contacts are connections with little or no mail) on 2026-10-14, rounded to two decimals.
 */
export const TIE_BASELINE: TieFeatures = {
  log_days_last: 5.27,
  log_days_first: 5.52,
  log_out: 0.31,
  log_in: 0.25,
  reciprocity: 0.18,
  log_meetings: 0.12,
  log_threads: 0.16,
  latency: 0.03,
  intros: 0,
  shared: 0.4,
  structural: 0,
  linkedin: 0.88,
  warmth: 0,
  never: 0.74,
  // the demo network had no post engagement when the baseline was taken
  engagement: 0,
  // no replies is neutral: silence never lowers a tie
  rapport: 0,
  // nobody followed anyone when the baseline was taken: a follow only ever adds
  instagram_follow: 0,
  x_follow: 0,
};

/** Reply rapport (f16) moves a score at most this many points either way (plan 27). */
export const RAPPORT_MAX_POINTS = 8;
/**
 * Prior strength of f16's shrunk mean: readings weigh confidence × a 365-day half-life, and K = 3 of neutral
 * pseudo-readings sit in the denominator, so one reply moves the feature about a quarter of the way.
 */
export const RAPPORT_PRIOR = 3;
/** A request to stop counts this many times over: one such reply outweighs a few pleasant ones. */
const RAPPORT_STOP_WEIGHT = 4;

/** Unreciprocated cap (Kossinets & Watts): someone who never wrote back, met or was introduced stays Faint/Light. */
export const UNRECIPROCATED_SCORE_CAP = 20;

export type TieBand = 'faint' | 'light' | 'warm' | 'strong' | 'close';
export const TIE_BAND_LABELS: Record<TieBand, string> = {
  faint: 'Faint',
  light: 'Light',
  warm: 'Warm',
  strong: 'Strong',
  close: 'Close',
};
/** The score each band stands for when the student labels someone (§3.5): the band's midpoint. */
export const TIE_LABEL_MIDPOINTS: Record<number, number> = { 1: 10, 2: 30, 3: 50, 4: 70, 5: 90 };

export function tieBand(score: number): TieBand {
  if (score >= 80) return 'close';
  if (score >= 60) return 'strong';
  if (score >= 40) return 'warm';
  if (score >= 20) return 'light';
  return 'faint';
}

/** The v1 map's three rings (§3.3): Close/Strong → strong, Warm → medium, else weak. */
export function tieBandTier(band: TieBand): 'strong' | 'medium' | 'weak' {
  if (band === 'close' || band === 'strong') return 'strong';
  if (band === 'warm') return 'medium';
  return 'weak';
}

export interface TieCalibration {
  a: number;
  c: number;
}

/** Raw counts behind the features: what the explanation sentences quote. */
export interface TieFacts {
  name?: string;
  /** days since the last two-way exchange, else the last contact of any kind; undefined when never in touch */
  daysLast?: number;
  lastWasTwoWay: boolean;
  /** days since the first contact of any kind, a LinkedIn connect date included (what the score reads) */
  daysFirst?: number;
  /** days since the first message or meeting: the LinkedIn connect date is not "in touch" (audit F-7) */
  daysFirstContact?: number;
  /** days since the LinkedIn connection was made, when it is known */
  daysConnected?: number;
  /** non-automated messages, all time */
  inCount: number;
  outCount: number;
  /** meetings of 8 or fewer in the last two years */
  meetings: number;
  twoWayThreads: number;
  medianLatencyHours?: number;
  intros: number;
  introRole?: TieHistory['introRole'];
  shared: TieShared;
  mutualNames: string[];
  linkedin: boolean;
  never: boolean;
  /** mean note warmth, 0 without notes */
  warmth: number;
  /** comments on the student's posts, the student's comments on theirs, reactions to the student's posts */
  commentsIn: number;
  commentsOut: number;
  reactionsIn: number;
  /** f16: the shrunk mean of reply readings, 0 without any */
  rapport: number;
  rapportReadings: number;
  /** the cues seen most often across their replies, most frequent first */
  rapportCues: RapportCue[];
  askedToStop: boolean;
  /** chat days with no words, only reactions or shared posts */
  chatLight: number;
  /** they and the student follow each other there */
  follows: { instagram: boolean; x: boolean };
}

export interface TieScore {
  score: number;
  band: TieBand;
  /** the linear predictor before the sigmoid (what calibration fits on) */
  z: number;
  features: TieFeatures;
  contributions: TieFeatures;
  explanation: string[];
  modelVersion: typeof TIE_MODEL_VERSION;
  /** the unreciprocated cap lowered the score */
  capped: boolean;
  /** the score is the student's own label (§3.5), not the model's */
  labelled: boolean;
  facts: TieFacts;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

function ms(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? undefined : t;
}

function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Meeting weight in f6: a 1:1 or a small group counts fully, a larger meeting a little, a big one not at all. */
export function meetingWeight(attendees: number): number {
  if (attendees <= 4) return 1;
  if (attendees <= 8) return 0.3;
  return 0;
}

/** How much one comment or reaction counts toward f15: a reaction is a tap, a comment is a sentence. */
const ENGAGEMENT_WEIGHT: Record<TieEngagement['kind'], number> = {
  comment_in: 1,
  comment_out: 1,
  reaction_in: 0.3,
  chat_light: 0.3,
};

/**
 * How much one chat message counts by the size of the chat (plan 43 §3.8), everyone in it the student included: a one
 * to one chat fully, three or four people half, five to eight a quarter, more than eight not at all.
 */
export function chatGroupWeight(participants: number): number {
  if (participants <= 2) return 1;
  if (participants <= 4) return 0.5;
  if (participants <= 8) return 0.25;
  return 0;
}

/** The calendar day of an instant in a time zone, "2026-11-12"; UTC when the zone is unknown or invalid. */
export function localDay(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  if (timeZone) {
    try {
      // en-CA formats as YYYY-MM-DD
      return new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d);
    } catch {
      // an unknown zone falls back to UTC
    }
  }
  return d.toISOString().slice(0, 10);
}

/**
 * The chat rules of plan 43 §3.8, applied before the features: chat messages (texts, Instagram, X) become one message
 * per channel, local day and direction, dated by the first and weighed by the smallest chat that day; a day with no
 * words becomes light engagement instead; a message from them counts only if the student has ever written to them on
 * any channel, met them or been introduced (no answer, no tie); and a chat message never carries a reply time, which
 * was fitted on email. Email and LinkedIn messages pass through untouched, so a history without chat scores exactly
 * as before.
 */
export function chatDays(h: Pick<TieHistory, 'messages' | 'meetings' | 'intros' | 'timeZone'>): {
  messages: (TieMessage & { weight: number })[];
  light: TieEngagement[];
} {
  const out: (TieMessage & { weight: number })[] = [];
  const light: TieEngagement[] = [];
  const answered =
    h.intros > 0 || h.meetings.length > 0 || h.messages.some((m) => m.direction === 'out' && !m.automated);
  const days = new Map<string, TieMessage & { weight: number }>();
  for (const m of h.messages) {
    if (!isChatChannel(m.channel)) {
      out.push({ ...m, weight: 1 });
      continue;
    }
    if (m.automated) continue;
    const weight = chatGroupWeight(m.threadParticipants);
    if (weight <= 0) continue;
    if (m.direction === 'in' && !answered) continue;
    if (m.words === false) {
      light.push({ at: m.at, kind: 'chat_light' });
      continue;
    }
    const key = `${m.channel}|${m.direction}|${localDay(m.at, h.timeZone)}`;
    const cur = days.get(key);
    if (!cur) {
      days.set(key, { ...m, isReplyLatencyHours: undefined, weight });
      continue;
    }
    // the day keeps its first moment and its most personal chat
    if (m.at < cur.at) cur.at = m.at;
    if (weight > cur.weight) {
      cur.weight = weight;
      cur.threadId = m.threadId;
      cur.threadParticipants = m.threadParticipants;
    }
  }
  out.push(...days.values());
  return { messages: out, light };
}
/** Decayed engagement at which f15 is full (about eight recent comments, or two dozen reactions). */
export const ENGAGEMENT_SATURATION = 8;

/**
 * The fourteen features (§3.2), plus post engagement (f15, plan 17 B), and the raw counts behind them. Events more than a day in the future are ignored;
 * anything a few hours ahead (clock skew, a meeting later today) counts as now.
 */
export function computeTieFeatures(
  h: TieHistory,
  now: Date = new Date(),
): { features: TieFeatures; facts: TieFacts } {
  const t = now.getTime();
  const when = (iso: string): number | undefined => {
    const x = ms(iso);
    if (x === undefined || x > t + DAY) return undefined;
    return Math.min(x, t);
  };
  // chat channels are counted by days (plan 43 §3.8); automated mail, mailing lists and big threads say nothing
  const chat = chatDays(h);
  const messages = chat.messages
    .filter((m) => !m.automated && m.threadParticipants <= 8)
    .map((m) => ({ ...m, t: when(m.at) }))
    .filter((m): m is TieMessage & { weight: number; t: number } => m.t !== undefined);
  const meetings = h.meetings
    .filter((m) => m.attendees <= 8)
    .map((m) => ({ ...m, t: when(m.at) }))
    .filter((m): m is TieMeeting & { t: number } => m.t !== undefined);
  const connectedAt = h.linkedinConnected && h.connectedAt ? when(h.connectedAt) : undefined;

  const directions = new Map<string, Set<'in' | 'out'>>();
  for (const m of messages) {
    const s = directions.get(m.threadId) ?? new Set();
    s.add(m.direction);
    directions.set(m.threadId, s);
  }
  const twoWay = (threadId: string) => (directions.get(threadId)?.size ?? 0) === 2;

  let lastTwoWay: number | undefined;
  let lastAny: number | undefined;
  let firstAny: number | undefined;
  const seen = (x: number) => {
    if (lastAny === undefined || x > lastAny) lastAny = x;
    if (firstAny === undefined || x < firstAny) firstAny = x;
  };
  for (const m of messages) {
    seen(m.t);
    if (twoWay(m.threadId) && (lastTwoWay === undefined || m.t > lastTwoWay)) lastTwoWay = m.t;
  }
  for (const m of meetings) {
    seen(m.t);
    if (lastTwoWay === undefined || m.t > lastTwoWay) lastTwoWay = m.t;
  }
  // when the first message or meeting happened: accepting a LinkedIn connection is not being in touch
  const firstContact = [...messages.map((m) => m.t), ...meetings.map((m) => m.t)].reduce<number | undefined>(
    (lo, x) => (lo === undefined || x < lo ? x : lo),
    undefined,
  );
  if (connectedAt !== undefined) seen(connectedAt);

  const never = messages.length === 0 && meetings.length === 0;
  const lastRef = lastTwoWay ?? lastAny;
  const daysLast = lastRef === undefined ? undefined : (t - lastRef) / DAY;
  const daysFirst = firstAny === undefined ? undefined : (t - firstAny) / DAY;
  const daysFirstContact = firstContact === undefined ? undefined : (t - firstContact) / DAY;
  const daysConnected = connectedAt === undefined ? undefined : (t - connectedAt) / DAY;

  // 365-day half-life
  const decay = (x: number) => 0.5 ** ((t - x) / DAY / YEAR_DAYS);
  let outD = 0;
  let inD = 0;
  let outCount = 0;
  let inCount = 0;
  for (const m of messages) {
    if (m.direction === 'out') {
      outD += m.weight * decay(m.t);
      outCount++;
    } else {
      inD += m.weight * decay(m.t);
      inCount++;
    }
  }
  // A meeting is a conversation: it counts as one exchange each way in f3–f5 (weighted like f6), so someone the
  // student met but never emailed is not scored as if nothing had passed between them.
  for (const m of meetings) {
    const w = meetingWeight(m.attendees) * decay(m.t);
    outD += w;
    inD += w;
  }
  // Reciprocity is the share of the student's messages that were answered, min(1, in/out), over the decayed counts.
  // §3.2 says min(in, out)/max(in, out) over undecayed two-year counts; both choices keep A9 exact: with min/max an
  // extra reply to someone who already writes more than the student would lower the score, and a message leaving a
  // two-year window could raise it, while decayed counts all shrink by the same factor in silence.
  const reciprocity = inD > 0 && outD > 0 ? Math.min(1, inD / outD) : 0;

  let meetingSum = 0;
  let meetingCount = 0;
  for (const m of meetings) {
    if (t - m.t > 2 * YEAR_DAYS * DAY) continue;
    meetingSum += meetingWeight(m.attendees);
    meetingCount++;
  }

  const smallTwoWay = new Set<string>();
  for (const m of messages) if (m.threadParticipants <= 3 && twoWay(m.threadId)) smallTwoWay.add(m.threadId);

  const latencies = messages
    .filter((m) => m.direction === 'in' && m.isReplyLatencyHours !== undefined && m.isReplyLatencyHours >= 0)
    .map((m) => m.isReplyLatencyHours!);
  const med = median(latencies);
  const latency = med === undefined ? 0 : 1 - Math.min(1, Math.log(1 + med) / Math.log(169));

  // Living in the same city is never a reason on its own: it adds a little only to a tie with a real one (a school,
  // an employer, a message, a meeting, an introduction or a LinkedIn connection)
  const cityCounts =
    h.shared.sameCity &&
    (h.shared.sameSchool ||
      h.shared.overlappingEmployer ||
      messages.length > 0 ||
      meetings.length > 0 ||
      h.intros > 0 ||
      !!h.linkedinConnected);
  const sh: TieShared = cityCounts || !h.shared.sameCity ? h.shared : { ...h.shared, sameCity: false };
  const shared = Math.min(
    2,
    (sh.sameSchool ? 1 : 0) + (sh.overlappingEmployer ? 1 : 0) + (sh.sameCity ? CITY_SHARE : 0),
  );
  const top = h.mutualScores
    .map((s, i) => ({ s: Math.max(0, Math.min(100, s)), name: h.mutualNames?.[i] }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 5);
  const structural = top.length ? top.reduce((a, b) => a + b.s, 0) / top.length / 100 : 0;
  const warmthVals = h.noteWarmth.filter((w) => Number.isFinite(w)).map((w) => Math.max(-1, Math.min(1, w)));
  const warmth = warmthVals.length ? warmthVals.reduce((a, b) => a + b, 0) / warmthVals.length : 0;
  // f15: post engagement, decayed like messages and saturating, so it can only nudge a tie
  let engaged = 0;
  let commentsIn = 0;
  let commentsOut = 0;
  let reactionsIn = 0;
  let chatLight = 0;
  for (const e of [...(h.engagement ?? []), ...chat.light]) {
    const x = when(e.at);
    if (x === undefined) continue;
    engaged += ENGAGEMENT_WEIGHT[e.kind] * decay(x);
    if (e.kind === 'comment_in') commentsIn++;
    else if (e.kind === 'comment_out') commentsOut++;
    else if (e.kind === 'chat_light') chatLight++;
    else reactionsIn++;
  }
  const engagement = Math.min(1, Math.log(1 + engaged) / Math.log(1 + ENGAGEMENT_SATURATION));
  // f16: how warm their replies read, a decayed mean shrunk toward neutral
  let rapportNum = 0;
  let rapportDen = 0;
  let rapportReadings = 0;
  let askedToStop = false;
  const cueCounts = new Map<RapportCue, number>();
  for (const r of h.rapport ?? []) {
    const x = when(r.at);
    const score = r.reading?.score;
    if (x === undefined || typeof score !== 'number' || !Number.isFinite(score)) continue;
    const stop = r.reading.cues.includes('asked_to_stop');
    if (stop) askedToStop = true;
    const w =
      Math.max(0, Math.min(1, r.reading.confidence ?? 0.6)) * decay(x) * (stop ? RAPPORT_STOP_WEIGHT : 1);
    rapportNum += w * Math.max(-1, Math.min(1, score));
    rapportDen += w;
    rapportReadings++;
    for (const c of r.reading.cues) cueCounts.set(c, (cueCounts.get(c) ?? 0) + 1);
  }
  const rapport = rapportReadings ? rapportNum / (RAPPORT_PRIOR + rapportDen) : 0;
  const rapportCues = [...cueCounts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);

  const features: TieFeatures = {
    log_days_last: daysLast === undefined ? 0 : Math.log(1 + daysLast),
    log_days_first: daysFirst === undefined ? 0 : Math.log(1 + daysFirst),
    log_out: Math.log(1 + outD),
    log_in: Math.log(1 + inD),
    reciprocity,
    log_meetings: Math.log(1 + meetingSum),
    log_threads: Math.log(1 + smallTwoWay.size),
    latency,
    intros: Math.min(2, Math.max(0, h.intros)),
    shared,
    structural,
    linkedin: h.linkedinConnected ? 1 : 0,
    warmth,
    never: never ? 1 : 0,
    engagement,
    rapport,
    instagram_follow: h.follows?.instagram ? 1 : 0,
    x_follow: h.follows?.x ? 1 : 0,
  };
  const facts: TieFacts = {
    name: h.name,
    daysLast,
    lastWasTwoWay: lastTwoWay !== undefined,
    daysFirst,
    daysFirstContact,
    daysConnected,
    inCount,
    outCount,
    meetings: meetingCount,
    twoWayThreads: smallTwoWay.size,
    medianLatencyHours: med,
    intros: features.intros,
    introRole: h.introRole,
    shared: sh,
    mutualNames: top.filter((x) => x.name && x.s > 0).map((x) => x.name!),
    linkedin: h.linkedinConnected,
    never,
    warmth,
    commentsIn,
    commentsOut,
    reactionsIn,
    rapport,
    rapportReadings,
    rapportCues,
    askedToStop,
    chatLight,
    follows: { instagram: !!h.follows?.instagram, x: !!h.follows?.x },
  };
  return { features, facts };
}

export function linearTie(features: TieFeatures, weights: TieWeights = TIE_WEIGHTS): number {
  let z = weights.bias;
  for (const k of TIE_FEATURES) z += weights[k] * features[k];
  return z;
}

/** Score in [0, 100] from the linear predictor, through the student's calibration when there is one. */
export function scoreFromZ(z: number, calibration?: TieCalibration): number {
  const zz = calibration ? calibration.a * z + calibration.c : z;
  return Math.round(100 * sigmoid(zz));
}

/**
 * Score one person. `calibration` is the student's own Platt fit (§3.5); a person they labelled shows the label's
 * band midpoint until any new message or meeting arrives after the label.
 */
export function scoreTie(
  history: TieHistory,
  now: Date = new Date(),
  weights: TieWeights = TIE_WEIGHTS,
  calibration?: TieCalibration,
): TieScore {
  const { features, facts } = computeTieFeatures(history, now);
  const z = linearTie(features, weights);
  let score = scoreFromZ(z, calibration);
  // reply rapport nudges: never more than RAPPORT_MAX_POINTS from the score without it
  if (features.rapport !== 0) {
    const without = scoreFromZ(z - weights.rapport * features.rapport, calibration);
    score = Math.max(without - RAPPORT_MAX_POINTS, Math.min(without + RAPPORT_MAX_POINTS, score));
  }
  let capped = false;
  // a meeting or an introduction is the other side engaging too: only a history of unanswered messages is capped
  if (
    facts.inCount === 0 &&
    facts.outCount > 0 &&
    facts.meetings === 0 &&
    !anyMeeting(history, now) &&
    !history.intros
  ) {
    if (score > UNRECIPROCATED_SCORE_CAP) {
      score = UNRECIPROCATED_SCORE_CAP;
      capped = true;
    }
  }
  let labelled = false;
  const label = history.label;
  if (label && TIE_LABEL_MIDPOINTS[label.closeness] !== undefined) {
    const at = ms(label.at) ?? 0;
    const newer =
      history.messages.some((m) => !m.automated && (ms(m.at) ?? 0) > at) ||
      history.meetings.some((m) => (ms(m.at) ?? 0) > at);
    if (!newer) {
      score = TIE_LABEL_MIDPOINTS[label.closeness]!;
      labelled = true;
    }
  }
  const { contributions, explanation } = explainTie(features, facts, weights);
  return {
    score,
    band: tieBand(score),
    z,
    features,
    contributions,
    explanation,
    modelVersion: TIE_MODEL_VERSION,
    capped,
    labelled,
    facts,
  };
}

function anyMeeting(h: TieHistory, now: Date): boolean {
  const t = now.getTime() + DAY;
  return h.meetings.some((m) => m.attendees <= 8 && (ms(m.at) ?? Number.POSITIVE_INFINITY) <= t);
}

// ---- what a friend may see of a tie (plan 29 §A2.2) ---------------------------------------------------------------

/**
 * The history a friend's closeness word may be built from: LinkedIn only (the connection, the messages written there
 * both ways, comments and reactions on posts), the shared context (school, employer, city), the warmth of the
 * student's own notes and their own closeness label. Everything else is taken out before anything is counted: mail
 * and meetings (Gmail, Calendar, Meet), introductions seen in mail, the tone read from replies, what the student's
 * other contacts' scores say, texts, and Instagram and X in every form (chats, reactions, following each other).
 *
 * The history is cut, not the features: a feature such as "messages received" mixes every channel, so zeroing it
 * also threw away a long LinkedIn conversation, and every tie read as "knows" to a friend.
 */
export function shareHistory(h: TieHistory): TieHistory {
  return {
    ...(h.name ? { name: h.name } : {}),
    messages: h.messages.filter((m) => m.channel === 'linkedin'),
    meetings: [],
    intros: 0,
    shared: h.shared,
    linkedinConnected: h.linkedinConnected,
    ...(h.connectedAt ? { connectedAt: h.connectedAt } : {}),
    noteWarmth: h.noteWarmth,
    mutualScores: [],
    ...(h.label ? { label: h.label } : {}),
    ...(h.engagement ? { engagement: h.engagement } : {}),
    ...(h.timeZone ? { timeZone: h.timeZone } : {}),
  };
}

/**
 * The tie score of `shareHistory`, 0 to 100: the number a friend's "knows, knows well, close" is cut from
 * (`shareCloseness`). Someone the student writes with on LinkedIn, both ways, reads as they are; a person known only
 * through email threads or meetings lands at the floor, however long the history; a LinkedIn connection with nothing
 * more reads as "knows"; messages nobody answered are capped as in the student's own score; and the student's own
 * closeness label stands in for everything, since it is their own word.
 */
export function shareScore(
  history: TieHistory,
  now: Date = new Date(),
  weights: TieWeights = TIE_WEIGHTS,
  calibration?: TieCalibration,
): number {
  const label = history.label;
  if (label && TIE_LABEL_MIDPOINTS[label.closeness] !== undefined)
    return TIE_LABEL_MIDPOINTS[label.closeness]!;
  const { features, facts } = computeTieFeatures(shareHistory(history), now);
  const score = scoreFromZ(linearTie(features, weights), calibration);
  // the student wrote and they never answered: not a tie to vouch for, whatever the count
  return facts.inCount === 0 && facts.outCount > 0 ? Math.min(score, UNRECIPROCATED_SCORE_CAP) : score;
}

/** 1 knows, 2 knows well, 3 close (plan 29 §A1), from the share score's band: warm is 2, strong and close are 3. */
export function shareCloseness(score: number): 1 | 2 | 3 {
  if (score >= 60) return 3;
  if (score >= 40) return 2;
  return 1;
}

// ---------------------------------------------------------------------------------------------------------------
// explanation

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How many of the people a person is close to the sentence names (and the person page links). */
export const CLOSE_WITH_LIMIT = 3;
/** The start of the sentence about the people someone is close to; the person page finds the line by it. */
export const CLOSE_WITH_PREFIX = "Close with people you're close to (";
/** "Close with people you're close to (Kevin Wu, Christopher Lee)": the one place this sentence is worded. */
export const closeWithLine = (names: readonly string[]): string =>
  `${CLOSE_WITH_PREFIX}${names.slice(0, CLOSE_WITH_LIMIT).join(', ')})`;
export const isCloseWithLine = (text: string): boolean => text.startsWith(CLOSE_WITH_PREFIX);

function ago(days: number): string {
  if (days < 1.5) return 'a day';
  if (days < 45) return `${Math.round(days)} days`;
  const months = Math.round(days / 30.4);
  if (months < 18) return plural(months, 'month');
  return plural(Math.round(days / 365), 'year');
}

interface Topic {
  value: number;
  positive?: string;
  negative?: string;
  /** shown only as the negative line, whatever the sign (the LinkedIn-but-never-talked case) */
  negativeOnly?: boolean;
}

/**
 * Contributions c_i = w_i · (f_i − TIE_BASELINE_i), then the three strongest positive reasons and the strongest
 * negative one as sentences built from the raw counts (§3.4). Features that say the same thing share a sentence
 * (sent, received, reciprocity and threads are all "the messages between you").
 */
export function explainTie(
  features: TieFeatures,
  facts: TieFacts,
  weights: TieWeights = TIE_WEIGHTS,
): { contributions: TieFeatures; explanation: string[] } {
  const c = {} as TieFeatures;
  for (const k of TIE_FEATURES) c[k] = weights[k] * (features[k] - TIE_BASELINE[k]);
  const name = facts.name || 'They';
  const topics: Topic[] = [];
  const total = facts.inCount + facts.outCount;

  if (facts.daysLast !== undefined && !facts.never)
    topics.push({
      value: c.log_days_last,
      negative: facts.lastWasTwoWay
        ? `Last real exchange was ${ago(facts.daysLast)} ago`
        : `No real back-and-forth yet; last contact ${ago(facts.daysLast)} ago`,
    });
  // "in touch" is counted from the first message or meeting, and only once someone answered or you met: a LinkedIn
  // connect date four years back next to "1 sent, 0 back" said two different things (audit F-7)
  if (
    facts.daysFirstContact !== undefined &&
    facts.daysFirstContact >= 60 &&
    !facts.never &&
    (facts.inCount > 0 || facts.meetings > 0)
  )
    topics.push({
      value: c.log_days_first,
      positive: `You've been in touch for ${ago(facts.daysFirstContact)}`,
    });
  if (total > 0) {
    const oneWay = facts.outCount > 0 && facts.inCount * 2 < facts.outCount;
    topics.push({
      value: c.log_out + c.log_in + c.reciprocity + c.log_threads,
      positive:
        facts.inCount > 0
          ? `${plural(total, 'message')} between you (${facts.inCount} from them)`
          : undefined,
      negative: oneWay ? `Mostly one-way: ${facts.outCount} sent, ${facts.inCount} back` : undefined,
    });
  }
  if (facts.meetings > 0)
    topics.push({
      value: c.log_meetings,
      positive: `${plural(facts.meetings, 'meeting')} in the last 2 years`,
    });
  if (facts.intros > 0)
    topics.push({
      value: c.intros,
      positive:
        facts.introRole === 'you_introduced_them'
          ? 'You introduced them to someone'
          : facts.introRole === 'introduced_to_you'
            ? 'Someone you know introduced you'
            : `${name} introduced you to someone`,
    });
  const sh = facts.shared;
  // the city alone is never said as a reason: it only ever adds to one
  if (sh.overlappingEmployer || sh.sameSchool)
    topics.push({
      value: c.shared,
      positive: sh.overlappingEmployer
        ? `You overlapped at ${sh.employer ?? 'the same company'}${sh.overlapYears ? ` (${sh.overlapYears})` : ''}`
        : `You both went to ${sh.school ?? 'the same school'}`,
    });
  if (facts.mutualNames.length)
    topics.push({
      value: c.structural,
      positive: closeWithLine(facts.mutualNames),
    });
  if (facts.linkedin && facts.never)
    topics.push({
      value: Math.min(c.linkedin + c.never, -1e-6),
      negative: 'Connected on LinkedIn, never talked',
      negativeOnly: true,
    });
  else if (facts.linkedin)
    topics.push({
      value: c.linkedin,
      // the connection's age is a fact about the connection, said as one
      positive:
        facts.daysConnected !== undefined && facts.daysConnected >= 60
          ? `Connected on LinkedIn ${ago(facts.daysConnected)} ago`
          : 'Connected on LinkedIn',
    });
  else if (facts.never && !facts.follows.instagram && !facts.follows.x)
    topics.push({ value: c.never, negative: "You haven't talked yet" });
  if (facts.follows.instagram)
    topics.push({ value: c.instagram_follow, positive: 'You follow each other on Instagram' });
  if (facts.follows.x) topics.push({ value: c.x_follow, positive: 'You follow each other on X' });
  if (facts.medianLatencyHours !== undefined) {
    const h = facts.medianLatencyHours;
    topics.push({
      value: c.latency,
      positive:
        h <= 48
          ? Math.round(h) <= 1
            ? 'Usually replies within the hour'
            : `Usually replies within ${Math.round(h)} hours`
          : undefined,
      negative: h > 48 ? `Takes about ${Math.round(h / 24)} days to reply` : undefined,
    });
  }
  if (facts.commentsIn + facts.commentsOut + facts.reactionsIn > 0)
    topics.push({
      value: c.engagement,
      positive:
        facts.commentsIn && facts.commentsOut
          ? "You comment on each other's LinkedIn posts"
          : facts.commentsIn
            ? `${plural(facts.commentsIn, 'comment')} on your LinkedIn posts`
            : facts.commentsOut
              ? 'You comment on their LinkedIn posts'
              : facts.reactionsIn === 1
                ? 'Reacted to one of your LinkedIn posts'
                : `Reacted to ${facts.reactionsIn} of your LinkedIn posts`,
    });
  if (facts.rapportReadings > 0 && facts.rapport !== 0)
    topics.push({
      value: c.rapport,
      positive: facts.rapport > 0 ? rapportSentence(facts.rapportCues) : undefined,
      negative: facts.askedToStop
        ? 'They asked you not to contact them'
        : facts.rapport < 0
          ? 'Their replies sound distant'
          : undefined,
    });
  if (facts.warmth !== 0)
    topics.push({
      value: c.warmth,
      positive: facts.warmth > 0 ? 'Your notes about them are warm' : undefined,
      negative: facts.warmth < 0 ? 'Your notes about them sound cool' : undefined,
    });

  const positives = topics
    .filter((x) => !x.negativeOnly && x.positive && x.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 3)
    .map((x) => x.positive!);
  const negative = topics
    .filter((x) => x.negative && (x.value < 0 || x.negativeOnly))
    .sort((a, b) => a.value - b.value)[0]?.negative;
  const explanation = [...positives, ...(negative ? [negative] : [])];
  if (!explanation.length)
    explanation.push(facts.never ? "You haven't been in touch yet" : 'A light history so far');
  return { contributions: c, explanation };
}

/** What the warm cues read as in a sentence, in the order they are worth naming. */
const CUE_PHRASES: Partial<Record<RapportCue, string>> = {
  asks_about_you: "ask how you're doing",
  offers_help: 'offer to help',
  plans_together: 'suggest meeting up',
  personal_news: 'share their own news',
  congratulates: 'congratulate you',
  glad_to_hear: 'sound glad to hear from you',
  thoughtful: 'write thoughtful replies',
};

/** "Their replies are warm: they ask how you're doing and offer to help" from the cues seen most often. */
export function rapportSentence(cues: RapportCue[]): string {
  const phrases = cues
    .map((c) => CUE_PHRASES[c])
    .filter((p): p is string => !!p)
    .slice(0, 2);
  if (!phrases.length) return 'Their replies are warm';
  return `Their replies are warm: they ${phrases.join(' and ')}`;
}

// ---------------------------------------------------------------------------------------------------------------
// calibration (§3.5)

export interface TieLabel {
  /** the model's linear predictor for the person (TieScore.z) */
  z: number;
  /** the student's rating, 1 ("barely know") … 5 ("very close") */
  closeness: number;
}

export const CALIBRATION_MIN_LABELS = 8;
const CALIBRATION_STEPS = 200;
/**
 * §3.5 writes the ridge as 0.5·((a − 1)² + c²). With eight labels that ridge outweighs the labels: eight "very
 * close" ratings on people scoring 40 would only lift them to 69, and A10 asks for more than 75. 0.1 lifts them to
 * about 84 and still keeps a user with few or noisy labels near the global model.
 */
const CALIBRATION_RIDGE = 0.1;

/**
 * Per-user Platt parameters (a, c) minimizing Σ(σ(a·z + c) − (label − 1)/4)² + 0.1·((a − 1)² + c²), the ridge
 * pulling toward the global model (a = 1, c = 0). 200 steps of plain gradient descent from (1, 0); the step size
 * is 1 / (a bound on the loss's curvature), so the descent is stable and deterministic for any label set.
 * Undefined with fewer than 8 labels.
 */
export function fitCalibration(labels: TieLabel[]): TieCalibration | undefined {
  const pts = labels.filter((l) => Number.isFinite(l.z) && l.closeness >= 1 && l.closeness <= 5);
  if (pts.length < CALIBRATION_MIN_LABELS) return undefined;
  // d²/du² (σ(u) − y)² = 2(σ'² + (σ − y)σ'') ≤ 2(1/16 + 0.0963) < 0.32 with u = a·z + c, so a point adds at most
  // 0.32·(z² + 1) to the curvature; the ridge adds twice its coefficient
  const curvature = 2 * CALIBRATION_RIDGE + pts.reduce((s, p) => s + 0.32 * (p.z * p.z + 1), 0);
  const lr = 1 / curvature;
  let a = 1;
  let c = 0;
  for (let step = 0; step < CALIBRATION_STEPS; step++) {
    let ga = 2 * CALIBRATION_RIDGE * (a - 1);
    let gc = 2 * CALIBRATION_RIDGE * c;
    for (const p of pts) {
      const s = sigmoid(a * p.z + c);
      const y = (p.closeness - 1) / 4;
      const g = 2 * (s - y) * s * (1 - s);
      ga += g * p.z;
      gc += g;
    }
    a -= lr * ga;
    c -= lr * gc;
  }
  return { a, c };
}

// ---------------------------------------------------------------------------------------------------------------
// building a history from the browser's records

/** Gap that ends a conversation when thread ids are unknown: messages closer than this are one exchange. */
export const EPISODE_GAP_DAYS = 21;

export interface TieHistoryInput {
  person: Person;
  touchpoints: Touchpoint[];
  /** messages by id: their thread, sender and automated flag replace the touchpoint's guesses when known */
  messages?: Map<string, EmailMessage>;
  /** threads by id: participant counts, and introductions this person made */
  threads?: Map<string, EmailThread>;
  /** calendar events by id: attendee counts for meetings */
  events?: Map<string, CalendarEvent>;
  /** the student, for the shared school and city */
  user?: { school?: string; currentCity?: string };
  /** where the student has worked (resume), for the overlapping-employer flag */
  userEmployers?: { name: string; startDate?: string; endDate?: string }[];
  /** the person's affiliations */
  affiliations?: Affiliation[];
  noteWarmth?: number[];
  mutualScores?: number[];
  mutualNames?: string[];
  label?: TieHistory['label'];
  /** reply readings (plan 27): their messages and comments, gathered by the caller */
  rapport?: TieRapport[];
  /** they and the student follow each other on Instagram or X (plan 43), only for sources in use */
  follows?: TieHistory['follows'];
  /** the student's time zone, for chat days */
  timeZone?: string;
}

const yearOf = (iso?: string) => (iso ? Number(iso.slice(0, 4)) || undefined : undefined);

/** The three shared-context flags of f10 from the student's and the person's records. */
export function sharedContext(
  input: Pick<TieHistoryInput, 'person' | 'user' | 'userEmployers' | 'affiliations'>,
): TieShared {
  const { person, user } = input;
  const school = user?.school ? normalizeCompany(user.school) : '';
  const schools = [
    person.school,
    ...(input.affiliations ?? []).filter((a) => a.kind === 'education').map((a) => a.nameRaw),
  ]
    .filter((s): s is string => !!s)
    .map((s) => ({ raw: s, norm: normalizeCompany(s) }));
  const schoolHit = school ? schools.find((s) => s.norm === school) : undefined;
  const sameSchool = !!person.isAlumni || !!schoolHit;
  let employer: string | undefined;
  let overlapYears: string | undefined;
  for (const u of input.userEmployers ?? []) {
    const norm = normalizeCompany(u.name);
    if (!norm) continue;
    for (const a of input.affiliations ?? []) {
      if (a.kind !== 'employment' || normalizeCompany(a.nameRaw) !== norm) continue;
      const us = ms(u.startDate) ?? Number.NEGATIVE_INFINITY;
      const ue = ms(u.endDate) ?? Number.POSITIVE_INFINITY;
      const as = ms(a.startDate) ?? Number.NEGATIVE_INFINITY;
      const ae = a.isCurrent ? Number.POSITIVE_INFINITY : (ms(a.endDate) ?? Number.POSITIVE_INFINITY);
      if (Math.max(us, as) > Math.min(ue, ae)) continue;
      employer = a.nameRaw;
      const from = Math.max(yearOf(u.startDate) ?? 0, yearOf(a.startDate) ?? 0) || undefined;
      const to = Math.min(yearOf(u.endDate) ?? 9999, a.isCurrent ? 9999 : (yearOf(a.endDate) ?? 9999));
      overlapYears = from
        ? to === 9999
          ? `since ${from}`
          : to === from
            ? `${from}`
            : `${from}–${to}`
        : undefined;
      break;
    }
    if (employer) break;
  }
  const city = (s?: string) => (s ?? '').toLowerCase().split(',')[0]!.trim();
  const sameCity =
    !!user?.currentCity && !!person.location && city(user.currentCity) === city(person.location);
  return {
    sameSchool,
    overlappingEmployer: !!employer,
    sameCity,
    school: schoolHit?.raw ?? (sameSchool ? (person.school ?? user?.school) : undefined),
    employer,
    overlapYears,
    city: sameCity ? person.location!.split(',')[0]!.trim() : undefined,
  };
}

/**
 * TieHistory from the records the browser keeps. Touchpoints are the backbone: email, LinkedIn direct messages and
 * texts in and out become messages (a day of LinkedIn messages each way counts like an email), meetings stay
 * meetings, an observed introduction counts as one, the LinkedIn connection sets f12, and comments and reactions on
 * LinkedIn posts become post engagement (f15: weak and capped, never a message). A
 * logged exchange (manual_log) counts as their reply when it carries a reply's weight (≥ 0.5, "they replied"), and
 * as the student's own message otherwise ("I already sent it"). CC lines, notes and post likes are not messages.
 * Messages Orbit cannot place in a thread (no message record) are grouped into exchanges: one per channel, ending
 * after 21 days of quiet. An ATS or no-reply address on the person makes all their mail automated (§19.1).
 */
export function buildTieHistory(input: TieHistoryInput): TieHistory {
  const { person } = input;
  const atsPerson = [person.primaryEmail, ...person.emails].some((e) => !!e && isAtsSender(e));
  const raw: (Omit<TieMessage, 'threadId' | 'threadParticipants'> & {
    threadId?: string;
    threadParticipants?: number;
  })[] = [];
  const meetings: TieMeeting[] = [];
  const engagement: TieEngagement[] = [];
  let intros = 0;
  let introRole: TieHistory['introRole'];
  let connectedAt: string | undefined = person.linkedinConnectedOn
    ? person.linkedinConnectedOn.length === 10
      ? `${person.linkedinConnectedOn}T12:00:00.000Z`
      : person.linkedinConnectedOn
    : undefined;
  let linkedinConnected = !!person.linkedinConnectedOn;
  const seenMeeting = new Set<string>();
  for (const tp of input.touchpoints) {
    switch (tp.kind) {
      case 'email_in':
      case 'email_out':
      case 'linkedin_in':
      case 'linkedin_out':
      case 'text_in':
      case 'text_out':
      case 'instagram_in':
      case 'instagram_out':
      case 'x_in':
      case 'x_out': {
        const direction = tp.kind.endsWith('_in') ? 'in' : 'out';
        const channel: TieMessage['channel'] = tp.kind.startsWith('email')
          ? 'email'
          : tp.kind.startsWith('text')
            ? 'text'
            : tp.kind.startsWith('instagram')
              ? 'instagram'
              : tp.kind.startsWith('x_')
                ? 'x'
                : 'linkedin';
        const m = tp.refTable === 'messages' ? input.messages?.get(tp.refId) : undefined;
        const th = m ? input.threads?.get(m.threadId) : undefined;
        const automated =
          (m?.isAutomated ?? false) ||
          (m && m.direction === 'inbound' ? isAtsSender(m.fromEmail) : false) ||
          (channel === 'email' && atsPerson);
        raw.push({
          at: tp.occurredAt,
          direction,
          channel,
          automated,
          threadId: m?.threadId,
          threadParticipants: th ? Math.max(2, th.participantPersonIds.length + 1) : tp.group,
          words: tp.words,
        });
        break;
      }
      case 'manual_log':
        raw.push({
          at: tp.occurredAt,
          direction: tp.weight >= 0.5 ? 'in' : 'out',
          channel: 'email',
          automated: false,
        });
        break;
      case 'meeting': {
        const ev = tp.refTable === 'events' ? input.events?.get(tp.refId) : undefined;
        const attendees = ev
          ? Math.max(
              2,
              ev.attendees.filter((a) => a.responseStatus !== 'declined').length ||
                ev.attendeePersonIds.length + 1,
            )
          : 2;
        // a meeting recorded from both the calendar and the notes is one meeting
        const key = tp.occurredAt.slice(0, 13);
        if (seenMeeting.has(key)) break;
        seenMeeting.add(key);
        meetings.push({ at: tp.occurredAt, attendees });
        break;
      }
      case 'intro_observed':
        intros++;
        introRole = introRole ?? 'introduced_to_you';
        break;
      case 'linkedin_comment_in':
        engagement.push({ at: tp.occurredAt, kind: 'comment_in' });
        break;
      case 'linkedin_comment_out':
        engagement.push({ at: tp.occurredAt, kind: 'comment_out' });
        break;
      case 'linkedin_reaction_in':
        engagement.push({ at: tp.occurredAt, kind: 'reaction_in' });
        break;
      case 'linkedin_connected':
        linkedinConnected = true;
        if (!connectedAt || tp.occurredAt < connectedAt) connectedAt = tp.occurredAt;
        break;
      default:
        break;
    }
  }
  for (const th of input.threads?.values() ?? []) {
    if (th.introduction?.introducerId === person.id) {
      intros++;
      introRole = 'they_introduced_you';
    }
  }
  // group messages without a known thread into exchanges per channel
  const loose = raw.filter((m) => !m.threadId).sort((a, b) => a.at.localeCompare(b.at));
  const lastByChannel = new Map<string, { at: number; id: string }>();
  let episode = 0;
  for (const m of loose) {
    const at = ms(m.at) ?? 0;
    const prev = lastByChannel.get(m.channel);
    const id = prev && at - prev.at <= EPISODE_GAP_DAYS * DAY ? prev.id : `episode:${m.channel}:${episode++}`;
    lastByChannel.set(m.channel, { at, id });
    m.threadId = id;
    // a chat day keeps the size of the chat it came from (plan 43 §3.8); anything else is a one to one exchange
    m.threadParticipants = m.threadParticipants ?? 2;
  }
  // latency: an inbound message right after the student's own message in the same thread answers it
  const byThread = new Map<string, typeof raw>();
  for (const m of raw) {
    const arr = byThread.get(m.threadId!) ?? [];
    arr.push(m);
    byThread.set(m.threadId!, arr);
  }
  for (const arr of byThread.values()) {
    arr.sort((a, b) => a.at.localeCompare(b.at));
    for (let i = 1; i < arr.length; i++) {
      const cur = arr[i]!;
      const prev = arr[i - 1]!;
      if (cur.direction !== 'in' || prev.direction !== 'out' || cur.automated) continue;
      const hrs = ((ms(cur.at) ?? 0) - (ms(prev.at) ?? 0)) / HOUR;
      if (hrs >= 0) cur.isReplyLatencyHours = hrs;
    }
  }
  const messages: TieMessage[] = raw.map((m) => ({
    at: m.at,
    direction: m.direction,
    channel: m.channel,
    automated: m.automated,
    threadId: m.threadId!,
    threadParticipants: m.threadParticipants ?? 2,
    ...(m.isReplyLatencyHours !== undefined ? { isReplyLatencyHours: m.isReplyLatencyHours } : {}),
    ...(m.words === false ? { words: false } : {}),
  }));
  return {
    name: person.firstName || undefined,
    messages,
    meetings,
    intros,
    introRole,
    shared: sharedContext(input),
    linkedinConnected,
    connectedAt,
    noteWarmth: input.noteWarmth ?? [],
    mutualScores: input.mutualScores ?? [],
    mutualNames: input.mutualNames,
    label: input.label,
    ...(engagement.length ? { engagement } : {}),
    ...(input.rapport?.length ? { rapport: input.rapport } : {}),
    ...(input.follows?.instagram || input.follows?.x ? { follows: input.follows } : {}),
    ...(input.timeZone ? { timeZone: input.timeZone } : {}),
  };
}

/** A stored message or comment that may carry a reply reading, as the browser or the server has it. */
export interface RapportSource {
  at: string;
  /** they wrote it to the student */
  inbound: boolean;
  automated: boolean;
  /** everyone on the thread, the student included; comments and DMs are 2 */
  participants: number;
  channel: TieRapport['channel'];
  /** `extraction.rapport` or a touchpoint's `rapport`, as stored */
  reading?: unknown;
  /** sender address, for the recruiting-system check */
  fromEmail?: string;
}

/**
 * Reply readings for f16 from stored messages and comments, the same on both sides: their own words only (inbound),
 * never machine mail, recruiting systems or threads larger than three people.
 */
export function gatherRapport(rows: RapportSource[]): TieRapport[] {
  const out: TieRapport[] = [];
  for (const r of rows) {
    if (!r.inbound || r.automated || r.participants > 3) continue;
    if (r.fromEmail && isAtsSender(r.fromEmail)) continue;
    const reading = asRapportReading(r.reading);
    if (reading) out.push({ at: r.at, reading, channel: r.channel });
  }
  return out;
}

/** Note warmth label → number for f13. */
export function warmthValue(w: 'warm' | 'neutral' | 'cool' | undefined): number {
  return w === 'warm' ? 1 : w === 'cool' ? -1 : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// local mode: people.strength from the tie score

export interface TieStrength {
  /** score / 100, or 0 when there is no tie at all */
  strength: number;
  breakdown: StrengthBreakdown;
  tie: TieScore;
  /** in the warm-connector pool (graph/connectors.ts), and why; undefined when they are only a connection */
  connector?: WarmConnector;
}

/**
 * The warm-connector rule's evidence for one person from the browser's records: the same history the score reads, the
 * student's resume against the person's jobs for coworkers, and the pitcher flag.
 */
export function connectorEvidenceOf(
  input: Pick<TieHistoryInput, 'person' | 'userEmployers' | 'affiliations'>,
  history: TieHistory,
  now: Date = new Date(),
): ConnectorEvidence {
  const { person } = input;
  const coworker = coworkerOverlap(
    studentStints(input.userEmployers ?? []),
    contactStints(input.affiliations ?? [], {
      org: person.currentOrganizationRaw,
      orgId: person.currentOrganizationId,
    }),
    now,
  );
  return connectorEvidence(history, { coworker, pitcher: flaggedAsPitcher(person), now });
}

/**
 * `people.strength` for local mode (§1.2: strength = score / 100), with the v1 breakdown kept (its counts and
 * conversation dates drive the hop texts and the reconnect rules) and the tie score added to it. Someone the student
 * has never been in touch with, is not connected to and was never introduced to has no tie: strength 0, as before,
 * so routing never treats a stranger as someone they know; the score itself is still kept.
 */
export function tieStrength(
  input: TieHistoryInput,
  now: Date = new Date(),
  calibration?: TieCalibration,
): TieStrength {
  const legacy = computeStrength(input.touchpoints, now);
  const history = buildTieHistory(input);
  const tie = scoreTie(history, now, TIE_WEIGHTS, calibration);
  // following each other makes a tie exist, the way a LinkedIn connection does (plan 43 §3.3)
  const exists =
    !tie.facts.never ||
    history.linkedinConnected ||
    history.intros > 0 ||
    !!history.follows?.instagram ||
    !!history.follows?.x;
  const mutuals = (history.mutualNames ?? [])
    .map((name, i) => ({ name, score: history.mutualScores[i] ?? 0 }))
    .filter((m) => m.name && m.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  const connector = qualifyConnector(connectorEvidenceOf(input, history, now), now);
  return {
    strength: exists ? tie.score / 100 : 0,
    ...(connector ? { connector } : {}),
    breakdown: {
      ...legacy.breakdown,
      tieScore: {
        score: tie.score,
        band: tie.band,
        explanation: tie.explanation,
        contributions: tie.contributions,
        features: tie.features,
        modelVersion: tie.modelVersion,
        ...(mutuals.length ? { mutuals } : {}),
      },
    },
    tie,
  };
}
