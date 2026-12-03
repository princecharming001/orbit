/**
 * The people on a company card, each once. The lookup behind the card lists the people the student knows there, the
 * people reached through someone they know, and warm intros; one person can turn up in two of them (a contact who is
 * also reached through a friend, an introducer who works there and is already a contact). The student reads one list,
 * so a person is drawn once, under the closest tie, and the numbers count what is drawn.
 */
import type { Person } from '@orbit/core';
import type { WarmIntro } from './shapes';

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export interface CompanyView {
  known: Person[];
  /** people reached through others, with everyone they could go through; nobody the student already knows */
  reached: { target: Person; throughs: string[] }[];
  /** warm intros that add a person: not a contact already listed, not a route already shown as a person */
  warm: WarmIntro[];
  /** distinct ways in through others: the people reached plus the intros that add someone */
  waysIn: number;
}

export function companyView(
  people: Person[],
  via: { target: Person; through: string }[],
  warm: WarmIntro[],
  /** the company the card is for: a route to a company ends on it, and the person it reaches is the hop before */
  company?: string,
): CompanyView {
  const known: Person[] = [];
  const knownIds = new Set<string>();
  const knownNames = new Set<string>();
  for (const p of people) {
    if (knownIds.has(p.id)) continue;
    knownIds.add(p.id);
    knownNames.add(key(p.displayName));
    known.push(p);
  }
  const byTarget = new Map<string, { target: Person; throughs: string[] }>();
  for (const v of via) {
    // the student knows them directly: the closer tie is the one shown
    if (knownIds.has(v.target.id) || knownNames.has(key(v.target.displayName))) continue;
    const row = byTarget.get(v.target.id) ?? { target: v.target, throughs: [] };
    if (!row.throughs.includes(v.through)) row.throughs.push(v.through);
    byTarget.set(v.target.id, row);
  }
  const reached = [...byTarget.values()].sort((a, b) => b.throughs.length - a.throughs.length);
  // "Sebastian Mori > Kenji Silva" is already a row when Kenji is reached through Sebastian
  const shownPairs = new Set(
    reached.flatMap((r) => r.throughs.map((t) => `${key(t)}>${key(r.target.displayName)}`)),
  );
  const reachedNames = new Set(reached.map((r) => key(r.target.displayName)));
  const co = company ? key(company) : undefined;
  const seenIntro = new Set<string>();
  const added = warm.filter((w) => {
    const who = key(w.introducer);
    // the intro is to someone drawn above, as a contact or as a person reached
    if (w.targetId && (knownIds.has(w.targetId) || byTarget.has(w.targetId))) return false;
    const hops = w.hops.map(key);
    // the person the route reaches: its last hop, or the one before when it ends on the company. An introducer who
    // works there is that person ("You, Maya, Stripe"): a direct tie the card draws already, not an intro. A route
    // through a contact to someone else there ("You, Maya, Priya, Stripe") adds Priya, and stays.
    const chain = hops.filter((h) => h !== 'you');
    const end = chain.at(-1) === co ? chain.at(-2) : chain.at(-1);
    if (end && (knownNames.has(end) || reachedNames.has(end))) return false;
    // the route is one of the people reached, drawn above
    if (hops.some((h) => shownPairs.has(`${who}>${h}`))) return false;
    // the same introducer twice with the same hops
    const k = `${who}:${hops.join('>')}`;
    if (seenIntro.has(k)) return false;
    seenIntro.add(k);
    return true;
  });
  return { known, reached, warm: added, waysIn: reached.length + added.length };
}
