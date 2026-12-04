import { TIE_BAND_LABELS, tieBand } from '../scoring/tieScore';
import type { GoalKind } from '../types';
import { addEdge, kShortestPaths, makeGraph, type WeightedGraph } from './paths';
import { personalizedPageRank } from './ppr';
import {
  decayedTieWeight,
  HOP_WEIGHTS,
  isRoutable,
  MUTUAL_TIE_KINDS,
  pairFading,
  pKnowDirected,
  SUPPORT_ONLY_TIE_KINDS,
  TIE_CONFIDENCE,
  type Tie,
  type TieKind,
  type TiePair,
  withCommonContacts,
} from './ties';
import { seniorityClass } from './titles';

/**
 * Warm path ranking v2 (plan 16 §4.2): routes are ranked by the chance the introduction actually happens. The first
 * hop is "will the student ask, and will A agree" (p_ask, from A's tie score), every other hop "do these two know
 * each other" (p_know, from the ties of §4.1), the last hop is scaled by how receptive the target is, and longer or
 * older routes are discounted. Yen's k-shortest paths (paths.ts) runs over −ln p. Pure and deterministic.
 */

export const USER_NODE = 'user';

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const DAY = 86_400_000;

export interface AskFeatures {
  /** A's tie score, 0–100 */
  score: number;
  /** A's reciprocity with the student (f5), 0–1 */
  reciprocity?: number;
  /** A introduced the student to someone before */
  introducedUserBefore?: boolean;
  /** A works at an organization one of the student's active goals targets */
  sharesGoalTargetOrg?: boolean;
  /** the student asked A for an introduction in the last 30 days */
  askedRecently?: boolean;
  /** the student owes A a reply */
  owesReply?: boolean;
}

/** Probability that asking A for this introduction works out (§4.2). */
export function pAsk(f: AskFeatures): number {
  return sigmoid(
    -2.0 +
      (4.0 * Math.max(0, Math.min(100, f.score))) / 100 +
      0.8 * Math.max(0, Math.min(1, f.reciprocity ?? 0)) +
      (f.introducedUserBefore ? 0.6 : 0) +
      (f.sharesGoalTargetOrg ? 0.3 : 0) -
      (f.askedRecently ? 0.7 : 0) -
      (f.owesReply ? 0.5 : 0),
  );
}

/**
 * Probability that two of the student's contacts know each other well enough for one to introduce the other. §4.2
 * writes it as w_pair · c_pair, but w_pair is already the noisy-OR of w_k · c_k, and the plan's own examples (a
 * mutual-only pair is 0.3 × 0.95, a Village edge warmth × 0.7) are w_pair alone, so the confidence is not counted
 * twice: p_know = w_pair.
 */
export function pKnow(pair: Pick<TiePair, 'weight'>): number {
  return Math.max(0, Math.min(1, pair.weight));
}

export interface TargetInfo {
  id: string;
  name?: string;
  /** an alum of the student's school */
  isAlum?: boolean;
  title?: string;
  /** chance they answer the student directly (the existing responsePrior), for a direct route */
  pReply?: number;
}

/** How receptive the target is to an introduction (§4.2), from school and title keywords, in [0.7, 1.3]. */
export function targetReceptivity(t: Pick<TargetInfo, 'isAlum' | 'title'>): number {
  const level = seniorityClass(t.title);
  const cLevel = level === 2;
  const atMostManager = level === 0;
  const r = 1 + (t.isAlum ? 0.15 : 0) + (atMostManager ? 0.1 : 0) - (cLevel ? 0.15 : 0);
  return Math.max(0.7, Math.min(1.3, r));
}

/**
 * Lowest tie score a first hop may have, by goal (§4.2): asking a weak tie to vouch to an investor does more harm
 * than good; for recruiting and advice a light tie is enough. Goals the plan does not name use no floor.
 */
export function firstHopFloor(goal: GoalKind | undefined): number {
  if (goal === 'fundraising') return 40;
  if (goal === 'recruiting' || goal === 'advice') return 20;
  return 0;
}

export const HOP_PENALTY = 0.85;
export const OLD_EVIDENCE_YEARS = 3;
export const OLD_EVIDENCE_FACTOR = 0.7;
export const DIRECT_TIE_SCORE = 40;
export const MIN_PATH_P = 0.05;
/**
 * The least tie score a LinkedIn mutual counts as on the first hop. A mutual is, by LinkedIn's own word, one of the
 * student's first-degree connections, so at least what a bare LinkedIn connection gives (the web's
 * LINKEDIN_ONLY_WEIGHT, 0.12), even where Orbit has no other history with them.
 */
export const MUTUAL_MIN_SCORE = 12;

export interface RoutePerson {
  id: string;
  /** first name, for the reason text */
  name: string;
  /** tie score with the student, 0–100 (0 when they have no tie) */
  score: number;
  reciprocity?: number;
  introducedUserBefore?: boolean;
  sharesGoalTargetOrg?: boolean;
  askedRecently?: boolean;
  owesReply?: boolean;
  /** the student's last real contact with them, for the old-evidence discount on the first hop */
  lastContactAt?: string;
  /** hidden by the student: never an intermediary */
  hidden?: boolean;
  /** they declined an intro request: not used as an intermediary for 90 days */
  declinedIntroAt?: string;
  /**
   * A fixed chance the first hop is asked and agrees, in place of pAsk(features): a friend on Orbit (plan 29 §A4) is
   * asked at 0.9, whatever the student's own history with them says.
   */
  pAsk?: number;
}

/**
 * A route offered from outside the local graph: a LinkedIn mutual, a Village introducer (§4.2 steps 3–4), or a friend
 * on Orbit who shares the target (plan 29 §A4; `warmth` is the friend's closeness word as a chance, 0.35, 0.6 or 0.85).
 */
export interface ExternalCandidate {
  /** the first hop, resolved to a local person (a friend's node id for `friend_path`) */
  introducerId: string;
  /** `instagram_mutual` / `x_mutual`: the introducer and the target follow each other there (plan 43 §3.7) */
  kind: 'linkedin_mutual' | 'village_path' | 'friend_path' | 'instagram_mutual' | 'x_mutual';
  /** Village warmth, a friend's closeness, or a follow's weight (`socialFollowWeight`), 0–1 */
  warmth?: number;
  seenAt?: string;
}

export interface WarmPathInput {
  targetId: string;
  target?: Omit<TargetInfo, 'id'>;
  goal?: GoalKind;
  people: ReadonlyMap<string, RoutePerson>;
  /** pairs between contacts, keyed `${a}|${b}` with a < b (combineTies / pairsFromEdges) */
  pairs: ReadonlyMap<string, TiePair>;
  candidates?: ExternalCandidate[];
  /**
   * Pairs the student said do not really know each other (plan 21 §3.5), keyed `${a}|${b}` with a < b: never a hop,
   * whatever the evidence says, until the student undoes it.
   */
  blockedPairs?: ReadonlySet<string>;
  /**
   * The warm-connector pool (graph/connectors.ts), as stored: when given, only these people may be the first hop of a
   * route, the person the student asks for the introduction; a LinkedIn mutual or a Village introducer outside it is
   * not one either. A first hop with a fixed `pAsk` (a friend on Orbit, plan 29 §A4) is a tie the student made on Orbit
   * and always may be. Undefined: anyone the student has a tie with may be (the Map's "All connections").
   */
  connectors?: ReadonlySet<string>;
  now?: Date;
  /** Yen's k */
  k?: number;
  maxHops?: number;
  limit?: number;
}

export type HopBand = 'close' | 'know' | 'connected' | 'unclear';

/** How well two people know each other, in a word (plan 21 §3.7), from p_know. */
export function hopBand(p: number): HopBand {
  if (p >= 0.65) return 'close';
  if (p >= 0.5) return 'know';
  if (p >= 0.2) return 'connected';
  return 'unclear';
}

export const HOP_BAND_LABELS: Record<HopBand, string> = {
  close: 'close',
  know: 'know each other',
  connected: 'connected',
  unclear: 'unclear',
};

export interface WarmHop {
  fromId: string;
  toId: string;
  p: number;
  /** the strongest evidence on this hop; 'strength' for the student's own tie */
  kind: TieKind | 'strength';
  /**
   * A hop that runs through a friend's pooled network (plan 29 A4): who the friend is. Absent on every other hop. The
   * student's hop to the friend is their own tie ('strength'); the friend's hop to the person carries the evidence
   * the friend's closeness word was built from (LinkedIn, or what the friend said themselves), and `personId`, the
   * friend's own row for the person reached: what an ask to the friend names.
   */
  via?: { kind: 'friend'; userId: string; name: string; personId?: string };
  /** every hop after the first: how well the two know each other (plan 21 §3.7) */
  band?: HopBand;
  /** the pair's evidence has gone quiet (no new sign in eight times its usual gap) */
  fading?: true;
  /** every hop after the first: what the evidence says, after the first person's name (plan 21 §7) */
  phrase?: string;
}

export interface WarmPath {
  /** USER_NODE first, the target last */
  nodes: string[];
  hops: WarmHop[];
  /** chance the introduction happens */
  p: number;
  band: 'high' | 'medium' | 'low';
  firstHopId: string;
  /** routes into the target through other first hops */
  otherWays: number;
  reasonText: string;
  /**
   * A route through a LinkedIn mutual kept although it falls under the bar (MIN_PATH_P, or the goal's first-hop
   * floor): a real connection to the target, so it is shown, labelled a weaker route rather than hidden.
   */
  weak?: true;
}

export interface WarmPathResult {
  paths: WarmPath[];
  fallback?: 'cold';
  /** the target is already a direct tie (score ≥ 40): they can be written to, and `paths` still has the warm routes */
  direct?: { score: number; band: string; text: string };
}

export function pathBand(p: number): WarmPath['band'] {
  if (p >= 0.35) return 'high';
  if (p >= 0.15) return 'medium';
  return 'low';
}

const pk = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** The pair key routing uses (`${a}|${b}` with a < b), for blocked pairs. */
export const pairKeyOf = pk;

function dropBlocked(
  pairs: ReadonlyMap<string, TiePair>,
  blocked: ReadonlySet<string> | undefined,
): ReadonlyMap<string, TiePair> {
  if (!blocked?.size) return pairs;
  const out = new Map(pairs);
  for (const k of blocked) out.delete(k);
  return out;
}

function withExternal(
  pairs: ReadonlyMap<string, TiePair>,
  targetId: string,
  candidates: ExternalCandidate[],
): ReadonlyMap<string, TiePair> {
  if (!candidates.length) return pairs;
  const out = new Map(pairs);
  for (const c of candidates) {
    if (c.introducerId === targetId) continue;
    const key = pk(c.introducerId, targetId);
    const [a, b] = key.split('|') as [string, string];
    const social = c.kind === 'instagram_mutual' || c.kind === 'x_mutual';
    const w =
      c.kind === 'linkedin_mutual'
        ? HOP_WEIGHTS.mutual
        : social
          ? Math.max(0, Math.min(1, c.warmth ?? HOP_WEIGHTS.socialMutual.base))
          : Math.max(0, Math.min(1, c.warmth ?? 0));
    // a friend's word on how well they know someone is theirs: taken as given, like the student's own
    const conf =
      c.kind === 'linkedin_mutual'
        ? 0.95
        : c.kind === 'friend_path'
          ? 1
          : social
            ? TIE_CONFIDENCE[c.kind]
            : 0.7;
    const tie: Tie = {
      id: `${key}|${c.kind}`,
      userId: '',
      aId: a,
      bId: b,
      kind: c.kind === 'friend_path' ? 'student_says_close' : c.kind,
      weight: w,
      confidence: conf,
      evidence: {
        source:
          c.kind === 'linkedin_mutual'
            ? 'unipile'
            : c.kind === 'friend_path'
              ? 'friend'
              : social
                ? c.kind === 'instagram_mutual'
                  ? 'instagram'
                  : 'x'
                : 'village',
      },
      lastSeenAt: c.seenAt,
    };
    const cur = out.get(key);
    if (cur?.kinds.includes(tie.kind)) continue;
    out.set(key, {
      aId: a,
      bId: b,
      weight: 1 - (1 - (cur?.weight ?? 0)) * (1 - w * conf),
      confidence: 1 - (1 - (cur?.confidence ?? 0)) * (1 - conf),
      kinds: [...(cur?.kinds ?? []), tie.kind],
      ties: [...(cur?.ties ?? []), tie],
      lastSeenAt: cur?.lastSeenAt,
    });
  }
  return out;
}

function usable(p: RoutePerson | undefined, now: Date): boolean {
  if (!p || p.hidden) return false;
  if (p.declinedIntroAt) {
    const t = new Date(p.declinedIntroAt).getTime();
    if (!Number.isNaN(t) && now.getTime() - t < 90 * DAY) return false;
  }
  return true;
}

/** Whether a person may be the first hop: in the connector pool, a friend on Orbit, or any tie when there is no pool. */
function mayAsk(connectors: ReadonlySet<string> | undefined, p: RoutePerson): boolean {
  return !connectors || connectors.has(p.id) || p.pAsk !== undefined;
}

const strength = (t: Tie, now: Date) => decayedTieWeight(t, now) * t.confidence;

/** The evidence a hop is named by: the strongest kind that can carry a route, else the strongest at all. */
function strongestTie(pair: TiePair, now: Date): Tie | undefined {
  const sorted = [...pair.ties].sort((x, y) => strength(y, now) - strength(x, now));
  return sorted.find((t) => !SUPPORT_ONLY_TIE_KINDS.has(t.kind)) ?? sorted[0];
}

/** The strongest support-only evidence on a pair (engagement, a mention, common contacts), if any. */
function strongestSupport(pair: TiePair, now: Date): Tie | undefined {
  return [...pair.ties]
    .filter((t) => SUPPORT_ONLY_TIE_KINDS.has(t.kind))
    .sort((x, y) => strength(y, now) - strength(x, now))[0];
}

function pairIsOld(pair: TiePair, now: Date): boolean {
  const cutoff = now.getTime() - OLD_EVIDENCE_YEARS * 365.25 * DAY;
  let newest = pair.lastSeenAt ? new Date(pair.lastSeenAt).getTime() : Number.NaN;
  for (const t of pair.ties) {
    const ev = t.evidence as Record<string, unknown>;
    if (ev.ongoing || (Array.isArray(ev.current) && ev.current.length === 2)) return false;
    if (typeof ev.toYear === 'number') {
      const end = Date.UTC(ev.toYear, 11, 31);
      newest = Number.isNaN(newest) ? end : Math.max(newest, end);
    }
  }
  return !Number.isNaN(newest) && newest < cutoff;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function monthYear(iso: unknown): string | undefined {
  if (typeof iso !== 'string') return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * Two founders of one company ("co-founded Clean with Tejas"), or a founder and the one who runs it ("runs Clean with
 * Tejas", "ran" once neither is there): the company named once. Undefined for any other pair of colleagues.
 */
export function foundingPhrase(
  ev: Record<string, unknown>,
  toName: string,
  org: string | undefined,
): string | undefined {
  const at = org ?? 'a company';
  if (ev.cofounders === true) return `co-founded ${at} with ${toName}`;
  if (ev.leaders === true) {
    const now = Array.isArray(ev.current) ? ev.current.length === 2 : !!ev.ongoing;
    return `${now ? 'runs' : 'ran'} ${at} with ${toName}`;
  }
  return undefined;
}

/** The evidence phrase for a hop A → B (§4.2), from the strongest tie kind on it. */
export function hopEvidence(fromId: string, tie: Tie | undefined, toName: string): string {
  if (!tie) return `knows ${toName}`;
  const ev = tie.evidence as Record<string, unknown>;
  const org = typeof ev.orgName === 'string' ? ev.orgName : undefined;
  switch (tie.kind) {
    case 'email_exchange':
      return `emails with ${toName}`;
    case 'email_cc':
      return `is on email with ${toName}`;
    case 'email_cothread':
      return `was on an email thread with ${toName}`;
    case 'meeting_coattendee': {
      const when = monthYear(ev.lastAt ?? tie.lastSeenAt);
      return `met ${toName}${when ? ` (${when})` : ''}`;
    }
    case 'introduced_by':
      return ev.introducerId === fromId
        ? `introduced you to ${toName}`
        : `was introduced to you by ${toName}`;
    case 'linkedin_mutual':
      return `is connected to ${toName} on LinkedIn`;
    case 'village_path':
      return `knows ${toName} (via the Warm-intro service)`;
    case 'co_tenure': {
      if (ev.apart) return `also worked at ${org ?? 'the same company'}, not at the same time as ${toName}`;
      const from = typeof ev.fromYear === 'number' ? ev.fromYear : undefined;
      const to = typeof ev.toYear === 'number' ? ev.toYear : undefined;
      const years =
        from === undefined
          ? ''
          : ev.ongoing
            ? ` (since ${from})`
            : to && to !== from
              ? ` (${from} to ${to})`
              : ` (${from})`;
      const founding = foundingPhrase(ev, toName, org);
      if (founding) return `${founding}${years}`;
      return `worked with ${toName}${org ? ` at ${org}` : ''}${years}`;
    }
    case 'same_school_cohort':
      return `went to ${typeof ev.school === 'string' ? ev.school : 'school'} with ${toName}`;
    case 'same_current_company':
      return foundingPhrase(ev, toName, org) ?? `works with ${toName}${org ? ` at ${org}` : ''}`;
    case 'linkedin_recommendation':
      return ev.authorId === fromId
        ? `recommended ${toName} on LinkedIn`
        : `was recommended on LinkedIn by ${toName}`;
    case 'linkedin_mention':
      return ev.authorId === fromId
        ? `mentioned ${toName} in a LinkedIn post`
        : `was mentioned by ${toName} in a LinkedIn post`;
    case 'student_says_close':
      return `is close to ${toName} (you said)`;
    case 'common_contacts': {
      const n = typeof ev.n === 'number' ? ev.n : 0;
      return n === 1
        ? `has a contact in common with ${toName}`
        : `has ${n} contacts in common with ${toName}`;
    }
    case 'linkedin_engagement':
      return engagementPhrase(fromId, ev, toName);
    case 'instagram_mutual':
      return `follows ${toName} on Instagram and they follow back`;
    case 'x_mutual':
      return `follows ${toName} on X and they follow back`;
    case 'instagram_follow':
    case 'x_follow': {
      const where = tie.kind === 'instagram_follow' ? 'Instagram' : 'X';
      return ev.followerId === fromId
        ? `follows ${toName} on ${where}`
        : `is followed by ${toName} on ${where}`;
    }
    default:
      return `knows ${toName}`;
  }
}

const times = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('{n}', String(n)));

/** What a pair's LinkedIn engagement says, from `fromId`'s side (plan 21 §7's fixed vocabulary). */
function engagementPhrase(fromId: string, ev: Record<string, unknown>, toName: string): string {
  const counts = (ev.counts ?? {}) as Record<
    string,
    { comments?: number; replies?: number; reposts?: number; reactions?: number }
  >;
  const mine = counts[fromId] ?? {};
  const theirs = Object.entries(counts).find(([id]) => id !== fromId)?.[1] ?? {};
  if (ev.reciprocal) return `trades comments with ${toName} on LinkedIn`;
  if (theirs.replies)
    return `has had ${times(theirs.replies, 'a reply', '{n} replies')} from ${toName} on LinkedIn`;
  if (mine.comments)
    return `has left ${times(mine.comments, 'a comment', '{n} comments')} on ${toName}’s posts`;
  if (mine.replies) return `has replied to ${toName}’s ${times(mine.replies, 'comment', 'comments')}`;
  if (theirs.comments)
    return `has had ${times(theirs.comments, 'a comment', '{n} comments')} from ${toName} on their posts`;
  if (mine.reposts) return `has reposted ${toName}`;
  if (theirs.reposts) return `has been reposted by ${toName}`;
  if (mine.reactions) return `has reacted to ${times(mine.reactions, 'a post', '{n} posts')} by ${toName}`;
  if (theirs.reactions)
    return `has had ${times(theirs.reactions, 'a reaction', '{n} reactions')} from ${toName} on LinkedIn`;
  return `follows ${toName}’s posts on LinkedIn`;
}

/**
 * What a hop says, in full (plan 21 §7): the evidence that carries it, and the strongest support behind it, e.g.
 * "is connected to Arlan on LinkedIn, and has left 3 comments on Arlan’s posts". A pair with nothing but a mutual
 * reads as today.
 */
export function pairPhrase(
  fromId: string,
  pair: TiePair | undefined,
  toName: string,
  now: Date = new Date(),
): string {
  if (!pair) return `knows ${toName}`;
  const top = strongestTie(pair, now);
  const head = hopEvidence(fromId, top, toName);
  const support = strongestSupport(pair, now);
  if (!support || support === top) return head;
  return `${head}, and ${hopEvidence(fromId, support, toName)}`;
}

/**
 * The student's first-degree connections LinkedIn says are connected to the target: introducers offered as
 * `linkedin_mutual` candidates, and people whose stored pair with the target carries a `linkedin_mutual` tie (the
 * server keeps them as ties).
 */
function mutualIntroducers(
  pairs: ReadonlyMap<string, TiePair>,
  targetId: string,
  candidates: ExternalCandidate[],
): Set<string> {
  const out = new Set<string>();
  if (!targetId) return out;
  for (const c of candidates)
    if (MUTUAL_TIE_KINDS.has(c.kind as TieKind) && c.introducerId !== targetId) out.add(c.introducerId);
  for (const pair of pairs.values()) {
    if (!pair.kinds.some((k) => MUTUAL_TIE_KINDS.has(k))) continue;
    if (pair.aId === targetId) out.add(pair.bId);
    else if (pair.bId === targetId) out.add(pair.aId);
  }
  return out;
}

interface RoutingGraph {
  g: WeightedGraph;
  /** p_ask per first hop */
  ask: Map<string, number>;
  /** the tie score each first hop is asked at (a mutual's is at least MUTUAL_MIN_SCORE) */
  scores: Map<string, number>;
  /** mutuals in the graph only because they are mutuals: below the goal's floor, or with no score of their own */
  lifted: Set<string>;
}

function routingGraph(
  input: WarmPathInput,
  pairs: ReadonlyMap<string, TiePair>,
  now: Date,
  mutuals: ReadonlySet<string> = new Set(),
): RoutingGraph {
  const g = makeGraph();
  const ask = new Map<string, number>();
  const scores = new Map<string, number>();
  const lifted = new Set<string>();
  const floor = firstHopFloor(input.goal);
  for (const p of input.people.values()) {
    if (p.id === input.targetId || !usable(p, now)) continue;
    // a hard rule: only a qualified connector is asked for an introduction (WarmPathInput.connectors)
    if (!mayAsk(input.connectors, p)) continue;
    const mutual = mutuals.has(p.id);
    const score = mutual ? Math.max(p.score, MUTUAL_MIN_SCORE) : p.score;
    const passes = p.score > 0 && p.score >= floor;
    if (!passes && !mutual) continue;
    if (!passes) lifted.add(p.id);
    const a = p.pAsk !== undefined ? Math.max(0, Math.min(1, p.pAsk)) : pAsk({ ...p, score });
    ask.set(p.id, a);
    scores.set(p.id, score);
    addEdge(g, USER_NODE, p.id, a, 'strength', '', true);
  }
  for (const pair of pairs.values()) {
    if (!isRoutable(pair)) continue;
    const know = pKnow(pair);
    if (know <= 0) continue;
    const ends = [pair.aId, pair.bId];
    // anyone but the target must be someone the student may route through
    if (ends.some((id) => id !== input.targetId && !usable(input.people.get(id), now))) continue;
    // every A → B hop carries the 0.85 hop discount; one is given back for the route's first such hop. One-way
    // engagement makes the two directions differ (plan 21 §3.3), so each direction gets its own edge then.
    const top = strongestTie(pair, now)?.kind ?? pair.kinds[0]!;
    const ab = pKnowDirected(pair, pair.aId, pair.bId);
    const ba = pKnowDirected(pair, pair.bId, pair.aId);
    if (ab === ba) addEdge(g, pair.aId, pair.bId, Math.min(0.999, ab * HOP_PENALTY), top, '');
    else {
      addEdge(g, pair.aId, pair.bId, Math.min(0.999, ab * HOP_PENALTY), top, '', true);
      addEdge(g, pair.bId, pair.aId, Math.min(0.999, ba * HOP_PENALTY), top, '', true);
    }
  }
  return { g, ask, scores, lifted };
}

/**
 * Ranked routes to one person (§4.2): Yen's k = 12 over −ln p, mutual and Village candidates merged in as ties to
 * the target, the best route per first hop, at most two routes through one middle person, the top five, with a
 * band and a plain reason. A target the student already knows (score ≥ 40) is still routed, with `direct` beside.
 *
 * A LinkedIn mutual is never dropped: its first hop counts at least MUTUAL_MIN_SCORE and skips the goal's floor (for
 * that target only), its route is added even when Yen's k did not reach it, and it is kept under MIN_PATH_P, marked
 * `weak` and explained "Through Mia, a faint tie (12): …".
 */
export function rankWarmPaths(input: WarmPathInput): WarmPathResult {
  const now = input.now ?? new Date();
  const target = input.people.get(input.targetId);
  const tName = input.target?.name ?? target?.name ?? 'them';
  // someone the student knows is still routed (a warm intro can land better than a note out of the blue, and the
  // student asked for a way in): the direct tie is reported beside the routes, never instead of them
  const direct: WarmPathResult['direct'] =
    target && target.score >= DIRECT_TIE_SCORE
      ? (() => {
          const band = TIE_BAND_LABELS[tieBand(target.score)];
          return { score: target.score, band, text: `You know ${tName} (${band} · ${target.score})` };
        })()
      : undefined;
  // a pair the student blocked is no hop, and no mutual of the target either
  const blocked = input.blockedPairs;
  const candidates = (input.candidates ?? []).filter(
    (c) => !blocked?.has(pk(c.introducerId, input.targetId)),
  );
  const pairs = withCommonContacts(
    dropBlocked(withExternal(dropBlocked(input.pairs, blocked), input.targetId, candidates), blocked),
    now,
  );
  const mutuals = mutualIntroducers(pairs, input.targetId, candidates);
  const rg = routingGraph(input, pairs, now, mutuals);
  const { g, ask } = rg;
  const rT = targetReceptivity(input.target ?? {});
  const k = input.k ?? 12;
  const maxHops = input.maxHops ?? 3;
  type Found = Omit<WarmPath, 'otherWays' | 'reasonText'>;
  const found: Found[] = [];
  const score = (nodes: string[]): Found => {
    const hops: WarmHop[] = [];
    let p = 1;
    let old = false;
    for (let i = 0; i < nodes.length - 1; i++) {
      const from = nodes[i]!;
      const to = nodes[i + 1]!;
      if (i === 0) {
        const a = ask.get(to)!;
        hops.push({ fromId: from, toId: to, p: a, kind: 'strength' });
        p *= a;
        const last = input.people.get(to)?.lastContactAt;
        if (last && now.getTime() - new Date(last).getTime() > OLD_EVIDENCE_YEARS * 365.25 * DAY) old = true;
        continue;
      }
      const pair = pairs.get(pk(from, to))!;
      const know = pKnowDirected(pair, from, to);
      hops.push({
        fromId: from,
        toId: to,
        p: know,
        kind: strongestTie(pair, now)?.kind ?? pair.kinds[0]!,
        band: hopBand(know),
        ...(pairFading(pair, now) ? { fading: true as const } : {}),
      });
      p *= know;
      if (pairIsOld(pair, now)) old = true;
    }
    p *= rT * HOP_PENALTY ** (hops.length - 2);
    if (old) p *= OLD_EVIDENCE_FACTOR;
    p = Math.min(1, p);
    return { nodes, hops, p, band: pathBand(p), firstHopId: nodes[1]! };
  };
  /** you → a mutual → the target: the route a LinkedIn mutual stands for */
  const viaMutual = (nodes: string[]) => nodes.length === 3 && mutuals.has(nodes[1]!);
  for (const nodes of kShortestPaths(g, USER_NODE, input.targetId, k, maxHops)) {
    if (nodes.length < 3) continue;
    // a mutual let in under the goal's floor is asked only about the person they are a mutual of
    if (rg.lifted.has(nodes[1]!) && !viaMutual(nodes)) continue;
    found.push(score(nodes));
  }
  // every mutual is a way in, whether or not Yen's k shortest reached it
  for (const m of mutuals) {
    if (!ask.has(m) || !pairs.has(pk(m, input.targetId))) continue;
    if (found.some((f) => f.nodes.length === 3 && f.firstHopId === m)) continue;
    found.push(score([USER_NODE, m, input.targetId]));
  }
  for (const f of found)
    if (viaMutual(f.nodes) && (f.p <= MIN_PATH_P || rg.lifted.has(f.firstHopId))) f.weak = true;
  // a faint direct tie is one more way in: writing to them, at the chance they answer (a strong one is `direct`)
  if (!direct && target && target.score > 0 && input.target?.pReply !== undefined) {
    const p = Math.max(0, Math.min(1, input.target.pReply));
    found.push({
      nodes: [USER_NODE, input.targetId],
      hops: [{ fromId: USER_NODE, toId: input.targetId, p, kind: 'strength' }],
      p,
      band: pathBand(p),
      firstHopId: input.targetId,
    });
  }
  found.sort(
    (a, b) =>
      b.p - a.p || a.nodes.length - b.nodes.length || a.nodes.join('>').localeCompare(b.nodes.join('>')),
  );
  // a real LinkedIn mutual is never dropped for falling under the bar: it is kept, and called a weaker route
  const viable = found.filter((f) => f.p > MIN_PATH_P || viaMutual(f.nodes));
  if (!viable.length) return direct ? { paths: [], direct } : { paths: [], fallback: 'cold' };
  const firstHops = new Set(viable.map((f) => f.firstHopId));
  const otherWays = firstHops.size - 1;
  const chosen: typeof viable = [];
  const seenFirst = new Set<string>();
  const middle = new Map<string, number>();
  for (const f of viable) {
    if (chosen.length >= (input.limit ?? 5)) break;
    if (seenFirst.has(f.firstHopId)) continue;
    const mids = f.nodes.slice(2, -1);
    if (mids.some((m) => (middle.get(m) ?? 0) >= 2)) continue;
    seenFirst.add(f.firstHopId);
    for (const m of mids) middle.set(m, (middle.get(m) ?? 0) + 1);
    chosen.push(f);
  }
  const nameOf = (id: string) => (id === input.targetId ? tName : (input.people.get(id)?.name ?? 'someone'));
  return {
    ...(direct ? { direct } : {}),
    paths: chosen.map((f) => ({
      ...f,
      hops: f.hops.map((h, i) =>
        i === 0
          ? h
          : { ...h, phrase: pairPhrase(h.fromId, pairs.get(pk(h.fromId, h.toId)), nameOf(h.toId), now) },
      ),
      otherWays,
      reasonText: reasonText(f, input, pairs, tName, otherWays, now, rg.scores),
    })),
  };
}

function reasonText(
  f: Omit<WarmPath, 'otherWays' | 'reasonText'>,
  input: WarmPathInput,
  pairs: ReadonlyMap<string, TiePair>,
  tName: string,
  otherWays: number,
  now: Date,
  scores: ReadonlyMap<string, number> = new Map(),
): string {
  const others = otherWays > 0 ? ` ${otherWays} other ${otherWays === 1 ? 'way' : 'ways'} in.` : '';
  if (f.nodes.length === 2) {
    const t = input.people.get(input.targetId);
    const band = t ? `${TIE_BAND_LABELS[tieBand(t.score)]} · ${t.score}` : '';
    return `Write to ${tName} directly${band ? ` (${band})` : ''}.${others}`;
  }
  const a = input.people.get(f.nodes[1]!)!;
  const aScore = scores.get(a.id) ?? a.score;
  const last = f.nodes.length === 3 ? pairs.get(pk(f.nodes[1]!, f.nodes[2]!)) : undefined;
  if (last?.kinds.includes('linkedin_mutual')) {
    // through a LinkedIn mutual: who they are to the student, then how they know the target
    const top = strongestTie(last, now);
    const how = pairPhrase(a.id, last, tName, now);
    const also = top && top.kind !== 'linkedin_mutual' ? ' (and is connected to them on LinkedIn)' : '';
    const closeness = TIE_BAND_LABELS[tieBand(aScore)].toLowerCase();
    const weak = f.weak ? ' A weaker route, but a real connection.' : '';
    return `Through ${a.name}, a ${closeness} tie (${aScore}): ${a.name} ${how}${also}.${weak}${others}`;
  }
  const nameOf = (id: string) => (id === input.targetId ? tName : (input.people.get(id)?.name ?? 'someone'));
  const phrases: string[] = [];
  for (let i = 1; i < f.nodes.length - 1; i++) {
    const from = f.nodes[i]!;
    const to = f.nodes[i + 1]!;
    phrases.push(pairPhrase(from, pairs.get(pk(from, to)), nameOf(to), now));
  }
  const head = `${a.name} (${TIE_BAND_LABELS[tieBand(aScore)]} · ${aScore}) ${phrases[0]}`;
  const rest = phrases
    .slice(1)
    .map((p) => `, who ${p}`)
    .join('');
  return `${head}${rest}.${weakLink(f, input, pairs, nameOf)}${others}`;
}

/**
 * On a route with two or more hops past the student's own, the weakest of them when it is only a connection or
 * unclear (plan 21 §5.1): the student should know which link the intro rests on.
 */
function weakLink(
  f: Pick<WarmPath, 'hops'>,
  input: WarmPathInput,
  pairs: ReadonlyMap<string, TiePair>,
  nameOf: (id: string) => string,
): string {
  const later = f.hops.slice(1);
  if (later.length < 2) return '';
  const weakest = [...later].sort((x, y) => x.p - y.p)[0]!;
  const band = hopBand(weakest.p);
  if (band !== 'connected' && band !== 'unclear') return '';
  if (later.every((h) => hopBand(h.p) === band)) return '';
  const from = input.people.get(weakest.fromId)?.name ?? nameOf(weakest.fromId);
  const pair = pairs.get(pk(weakest.fromId, weakest.toId));
  const top = pair ? strongestTie(pair, input.now ?? new Date()) : undefined;
  return ` The weak link: ${from} ${hopEvidence(weakest.fromId, top, nameOf(weakest.toId))}.`;
}

export interface CompanyTargetInput extends Omit<WarmPathInput, 'targetId' | 'target'> {
  /** people currently at the company, with what routing needs to know about each */
  targets: TargetInfo[];
}

/**
 * Ranked (target, route) pairs into a company (§4.2): with ten or fewer people there, every one is routed; with
 * more, personalized PageRank from the student over the routing graph (p_ask, p_know) picks the ten the student's
 * network reaches best. Returns the five best pairs, at most two per target.
 */
export function rankCompanyTargets(input: CompanyTargetInput): { target: TargetInfo; path: WarmPath }[] {
  const now = input.now ?? new Date();
  let targets = input.targets;
  if (targets.length > 10) {
    const pairs = dropBlocked(input.pairs, input.blockedPairs);
    const { g } = routingGraph({ ...input, targetId: '' }, pairs, now);
    const adj = new Map<string, Map<string, number>>();
    for (const [u, nbrs] of g.adj) adj.set(u, new Map([...nbrs].map(([v, e]) => [v, e.weight])));
    const mass = personalizedPageRank(adj, USER_NODE);
    targets = [...targets]
      .sort((a, b) => (mass.get(b.id) ?? 0) - (mass.get(a.id) ?? 0) || a.id.localeCompare(b.id))
      .slice(0, 10);
  }
  const out: { target: TargetInfo; path: WarmPath }[] = [];
  for (const t of targets) {
    const r = rankWarmPaths({ ...input, targetId: t.id, target: t, limit: 2 });
    for (const path of r.paths) out.push({ target: t, path });
  }
  out.sort((a, b) => b.path.p - a.path.p || a.target.id.localeCompare(b.target.id));
  const perTarget = new Map<string, number>();
  const chosen: typeof out = [];
  for (const x of out) {
    if (chosen.length >= (input.limit ?? 5)) break;
    const n = perTarget.get(x.target.id) ?? 0;
    if (n >= 2) continue;
    perTarget.set(x.target.id, n + 1);
    chosen.push(x);
  }
  return chosen;
}
