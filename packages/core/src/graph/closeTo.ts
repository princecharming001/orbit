import { foundingPhrase, type HopBand, hopBand, hopEvidence, pairKeyOf } from './route';
import {
  decayedTieWeight,
  pKnowDirected,
  SUPPORT_ONLY_TIE_KINDS,
  type Tie,
  type TieKind,
  type TiePair,
} from './ties';

/**
 * "Close to {target}": the people the target knows best, whether or not the student knows them (the Map, under the
 * routes). Read from the same pairs the routes rank on, so the two never disagree: every kind of evidence between a
 * person and the target counts (worked together and when, the same school and year, email and meetings, LinkedIn
 * connections, recommendations, the target's own engagement, following each other on Instagram or X), ranked by how
 * well the target knows them (`pKnowDirected`). Each comes with one short reason and whether the student knows them,
 * which is a way in. Pure, so the browser and orbit-api share it.
 */

export interface CloseToPerson {
  /** the student's own tie to them, 0–100 (0: no tie) */
  score: number;
  /** hidden, do not contact or a cold pitch: never listed */
  hidden?: boolean;
}

export interface CloseToEntry {
  personId: string;
  /** how well the target knows them, 0–1 */
  know: number;
  band: HopBand;
  /** the evidence the reason is about */
  kind: TieKind;
  /** one short reason, e.g. "Worked with Naomi at Stripe, 2021 to 2023" */
  reason: string;
  /** the student's own tie to them, 0–100 */
  yourTie: number;
  /** the student knows them (at least a LinkedIn connection): someone the student can ask */
  youKnow: boolean;
}

export interface CloseToInput {
  pairs: ReadonlyMap<string, TiePair>;
  targetId: string;
  /** the target's first name, for the reasons */
  targetName: string;
  /** everyone who may be listed, with the student's tie to them; anyone missing here is left out */
  people: ReadonlyMap<string, CloseToPerson>;
  /** people already shown elsewhere (the routes' hops): never listed twice */
  exclude?: ReadonlySet<string>;
  /** pairs the student said do not really know each other, keyed `${a}|${b}` with a < b */
  blocked?: ReadonlySet<string>;
  now?: Date;
  /** below this p_know a pair says too little to list (a big employer in common, one follow) */
  min?: number;
  limit?: number;
}

/** A LinkedIn connection is at least this close to the student: they accepted, so they know who the student is. */
export const CLOSE_TO_YOU_KNOW = 12;
export const CLOSE_TO_MIN = 0.15;
export const CLOSE_TO_LIMIT = 8;

const strength = (t: Tie, now: Date) => decayedTieWeight(t, now) * t.confidence;

/** The evidence a person is listed for: the strongest kind that says they know each other, else the strongest. */
function topTie(pair: TiePair, now: Date): Tie | undefined {
  const sorted = [...pair.ties].sort((x, y) => strength(y, now) - strength(x, now));
  return sorted.find((t) => !SUPPORT_ONLY_TIE_KINDS.has(t.kind)) ?? sorted[0];
}

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** "Worked with Naomi at Stripe, 2021 to 2023": the reason a person is close to the target, from `fromId`'s side. */
export function closeReason(fromId: string, tie: Tie | undefined, toName: string): string {
  if (!tie) return `Knows ${toName}`;
  const ev = tie.evidence as Record<string, unknown>;
  const org = typeof ev.orgName === 'string' ? ev.orgName : undefined;
  switch (tie.kind) {
    case 'co_tenure': {
      if (ev.apart) return `Also worked at ${org ?? 'the same company'}, at another time`;
      const from = typeof ev.fromYear === 'number' ? ev.fromYear : undefined;
      const to = typeof ev.toYear === 'number' ? ev.toYear : undefined;
      const when =
        from === undefined
          ? ''
          : ev.ongoing
            ? `, since ${from}`
            : to && to !== from
              ? `, ${from} to ${to}`
              : `, ${from}`;
      const founding = foundingPhrase(ev, toName, org);
      if (founding) return cap(`${founding}${when}`);
      return `Worked with ${toName}${org ? ` at ${org}` : ''}${when}`;
    }
    case 'same_current_company': {
      const founding = foundingPhrase(ev, toName, org);
      return founding ? cap(founding) : `Works with ${toName}${org ? ` at ${org}` : ''}`;
    }
    case 'same_school_cohort': {
      const school = typeof ev.school === 'string' ? ev.school : 'school';
      const year = typeof ev.year === 'number' ? `, around ${ev.year}` : '';
      return `At ${school} with ${toName}${year}`;
    }
    case 'linkedin_mutual':
      return `Connected to ${toName} on LinkedIn`;
    case 'instagram_mutual':
      return `Follows ${toName} on Instagram, and back`;
    case 'x_mutual':
      return `Follows ${toName} on X, and back`;
    case 'student_says_close':
      return `Close to ${toName}, you said`;
    case 'village_path':
      return `Knows ${toName}, via the Warm-intro service`;
    case 'common_contacts': {
      const n = typeof ev.n === 'number' ? ev.n : 0;
      return n === 1 ? `A contact in common with ${toName}` : `${n} contacts in common with ${toName}`;
    }
    case 'meeting_coattendee':
      // "met Naomi (Mar 2026)" reads better without the brackets in a list
      return cap(hopEvidence(fromId, tie, toName).replace(/ \((.+)\)$/, ', $1'));
    default:
      return cap(hopEvidence(fromId, tie, toName));
  }
}

/** The people closest to the target, the best known first. */
export function closestTo(input: CloseToInput): CloseToEntry[] {
  const now = input.now ?? new Date();
  const min = input.min ?? CLOSE_TO_MIN;
  const out: CloseToEntry[] = [];
  for (const pair of input.pairs.values()) {
    if (pair.aId !== input.targetId && pair.bId !== input.targetId) continue;
    const other = pair.aId === input.targetId ? pair.bId : pair.aId;
    if (other === input.targetId || input.exclude?.has(other)) continue;
    const person = input.people.get(other);
    if (!person || person.hidden) continue;
    if (input.blocked?.has(pairKeyOf(other, input.targetId))) continue;
    const know = pKnowDirected(pair, other, input.targetId);
    if (know < min) continue;
    const tie = topTie(pair, now);
    if (!tie) continue;
    const yourTie = Math.max(0, Math.round(person.score));
    out.push({
      personId: other,
      know,
      band: hopBand(know),
      kind: tie.kind,
      reason: closeReason(other, tie, input.targetName),
      yourTie,
      youKnow: yourTie >= CLOSE_TO_YOU_KNOW,
    });
  }
  return out
    .sort(
      (a, b) =>
        b.know - a.know ||
        Number(b.youKnow) - Number(a.youKnow) ||
        b.yourTie - a.yourTie ||
        a.personId.localeCompare(b.personId),
    )
    .slice(0, input.limit ?? CLOSE_TO_LIMIT);
}
