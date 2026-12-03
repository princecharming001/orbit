/**
 * The company page's asks, grouped: when one person is the way in to several people on a team, the page offers one
 * ask to them with the people listed, not the same "Ask Maya" button on every row.
 */
import { DIRECT_TIE_SCORE } from '@orbit/core';
import { type CompanyPerson, type CompanyReach, tieScoreOf } from './graph';

/**
 * The company page's four counts, one definition for each word, the Map's: "know" is any tie of the student's own
 * (everyone the Map lists under "People you know there"), "warm" a Warm tie or closer (the Map's "2 warm"), "through
 * someone" a route past the first hop (from Orbit's own records: Village's finds are not in it), "alumni" went to the
 * student's school.
 */
export function companyCounts(reach: Pick<CompanyReach, 'direct' | 'people'>) {
  return {
    known: reach.direct.length,
    warm: reach.direct.filter((d) => tieScoreOf(d.person) >= DIRECT_TIE_SCORE).length,
    through: reach.people.filter((c) => c.route.kind === 'warm').length,
    alumni: reach.people.filter((c) => c.alum).length,
  };
}

/** At least this many rows with the same first person make one ask. */
export const GROUP_ASK_MIN = 3;

/** How many names the ask itself names; the rest are counted. */
const NAMED = 4;

/** A row as the page draws it: one person, or one first person who is the way in to several (best route first). */
export type AskItem = { c: CompanyPerson } | { group: CompanyPerson[] };

const viaOf = (c: CompanyPerson): string | undefined =>
  c.action === 'ask' && c.route.via && c.route.path ? c.route.via.id : undefined;

/**
 * The rows with the repeated asks gathered: every row whose way in is the same first person (three or more of them)
 * becomes one item at the place of the first, listing the people best route first; every other row stays as it is.
 */
export function viaGroups(rows: CompanyPerson[], min = GROUP_ASK_MIN): AskItem[] {
  const byVia = new Map<string, CompanyPerson[]>();
  for (const c of rows) {
    const via = viaOf(c);
    if (via) byVia.set(via, [...(byVia.get(via) ?? []), c]);
  }
  const grouped = new Map([...byVia].filter(([, people]) => people.length >= min));
  const out: AskItem[] = [];
  const done = new Set<string>();
  for (const c of rows) {
    const via = viaOf(c);
    const people = via ? grouped.get(via) : undefined;
    if (!via || !people) {
      out.push({ c });
      continue;
    }
    if (done.has(via)) continue;
    done.add(via);
    out.push({
      group: [...people].sort(
        (a, b) => b.route.score - a.route.score || a.person.displayName.localeCompare(b.person.displayName),
      ),
    });
  }
  return out;
}

/** The line a group ask adds about the people after the first: "I would also be glad to meet A, B and C, ...". */
export function groupAlso(rest: CompanyPerson[]): string | undefined {
  if (!rest.length) return undefined;
  const names = rest.slice(0, NAMED).map((c) => c.person.displayName);
  const more = rest.length - names.length;
  const list =
    more > 0
      ? `${names.join(', ')} and ${more} more`
      : names.length === 1
        ? names[0]!
        : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `I would also be glad to meet ${list}, whichever is easiest for you.`;
}
