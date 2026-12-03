/**
 * Who in the student's network to reach out to, and in what order (audit NU-14). The Home brief ("Reach out to ...") and
 * Discover's cards for people already in Orbit used to rank and filter the same recommendations by their own rules, so
 * the two pages named different people. This is the one place both read: the same eligibility, the same rank (the
 * number core's `rankScore` makes from Match, Reach and Reply odds, the one every list on Discover is in), the same
 * "is there a reason to" check.
 */
import type { Person, Recommendation, WhyReason } from '@orbit/core';
import {
  cleanName,
  DISCOVER_MIN_MATCH,
  DISCOVER_MIN_SCORE,
  keptOutOfSuggestions,
  rankScore,
  worthSuggesting,
} from '@orbit/core';

export interface ReachOutCandidate {
  rec: Recommendation;
  person: Person;
  /** the one rank: higher first, the same number Discover shows its cards in */
  rank: number;
}

/** The rank of one recommendation: Match most, then Reply odds, then Reach; a name with only an initial a little lower. */
export function reachOutRank(rec: Recommendation, person: Pick<Person, 'displayName'>): number {
  return rankScore({
    match: rec.fitScore,
    reach: rec.reachScore,
    odds: rec.responsePrior,
    initialName: cleanName(person.displayName).quality === 'initial',
  });
}

/**
 * The people worth a first message, best first: someone the student knows of and has not started with. Left out: a
 * person kept out of suggestions (hidden, a cold pitch), marked do not contact, not a human, already in a chat (the
 * board has them), with a name that is not a name or nothing said about their work, and, unless the student saved
 * them, someone below Discover's Match and rank floors.
 */
export function reachOutCandidates(
  recs: Recommendation[],
  people: ReadonlyMap<string, Person>,
  inChat: ReadonlySet<string>,
): ReachOutCandidate[] {
  const out: ReachOutCandidate[] = [];
  for (const rec of recs) {
    const person = people.get(rec.personId);
    if (!person || keptOutOfSuggestions(person) || person.doNotContact || !person.isHuman) continue;
    if (inChat.has(person.id)) continue;
    if (cleanName(person.displayName).quality === 'junk') continue;
    if (!person.currentTitle?.trim() && !person.currentOrganizationRaw?.trim()) continue;
    const rank = reachOutRank(rec, person);
    if (rec.status !== 'saved' && (rec.fitScore < DISCOVER_MIN_MATCH || rank < DISCOVER_MIN_SCORE)) continue;
    out.push({ rec, person, rank });
  }
  return out.sort((a, b) => b.rank - a.rank || a.rec.id.localeCompare(b.rec.id));
}

/**
 * Whether there is a reason to suggest them today: not someone the student wrote to lately who has not answered, and
 * something that ties them to the student's goals (a saved one is the student's own pick, so it needs no more than that).
 */
export function reachOutWorthIt(
  c: Pick<ReachOutCandidate, 'rec'>,
  why: WhyReason[],
  waitingOnThem: boolean,
): boolean {
  if (waitingOnThem) return false;
  return c.rec.status === 'saved' || worthSuggesting(why, true);
}
