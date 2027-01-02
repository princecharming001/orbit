/**
 * The strongest ways into a company, in one ranked list: the one answer to "how do I get in here" that the Map's
 * company panel ("Best ways in"), the company page and "Plan my way in" all read, so they never disagree.
 *
 * A way in is one person there and the student's strongest path to them, as the Map already works it out
 * (engine/graph.ts companyPeople): the student's own tie when they really know them, or the best route through
 * someone they really know (the path rule: a route starts only with such a person). Nothing is scored here. The
 * number is the one the route's ring shows, out of 100: the tie's own score for a direct path, the chance the
 * introduction happens for a route through someone. They are one scale, as they are in a person's routes on the Map.
 *
 * The order:
 * 1. The ways that lead, strongest first: someone there the student knows (a Warm tie or closer, DIRECT_TIE_SCORE),
 *    and each introducer's best route. A warm direct tie (40 and up) so sits above a weak two-step route (22), and a
 *    strong introduction (60) above a slight tie of the student's own (12).
 * 2. More routes through an introducer already asked above, strongest first. One person is the way in to a few people
 *    at most (MAX_BRIDGE_USES, the rule the people search already has): past that their routes are left out.
 * 3. The slight ties: people there the student is connected to and has not really talked with (a direct tie under
 *    Warm). They are never a best way in while anything above exists; with nothing above, they are all there is.
 *
 * A person is in the list once, with their strongest path.
 */
import { MAX_BRIDGE_USES } from '../../../../supabase/functions/_shared/sourcing/warmth';
import { KNOWN_TIE_SCORE } from './companyFinds';
import type { CompanyPerson, CompanyReach, WarmReachPath } from './graph';

/** How many ways in show first, and how many more each press of "Show more ways in" brings. */
export const WAYS_SHOWN = 3;

/** With nothing warm, how many of the people the student knows only slightly show first. */
export const SLIGHT_SHOWN = 5;

export interface WayIn {
  /** the person there, with the route the Map shows for them */
  entry: CompanyPerson;
  /** direct: the student writes to them; intro: someone the student really knows is asked first */
  kind: 'direct' | 'intro';
  /** a direct tie under Warm: connected, never really talked with. Never a best way in while a warmer one exists */
  slight: boolean;
  /** 0..1, the number the route's ring shows out of 100 */
  score: number;
  /** they used to work there: someone the student can still write to about it */
  former?: true;
}

export interface WaysIn {
  /** every way in, in order: the ones that lead, then the slight ties */
  ways: WayIn[];
  /** how many of them lead (everything that is not a slight tie); 0 means there is nothing warm */
  warm: number;
}

const nameOf = (c: CompanyPerson) => c.person.displayName ?? '';
const hopsOf = (c: CompanyPerson) => c.route.path?.hops.length ?? (c.route.kind === 'warm' ? 2 : 1);

/** Strongest first by the ring's number; then writing to them yourself, a shorter route, an alum, the name. */
function stronger(a: WayIn, b: WayIn): number {
  return (
    b.score - a.score ||
    Number(a.kind === 'intro') - Number(b.kind === 'intro') ||
    hopsOf(a.entry) - hopsOf(b.entry) ||
    Number(b.entry.alum) - Number(a.entry.alum) ||
    nameOf(a.entry).localeCompare(nameOf(b.entry))
  );
}

/**
 * The strongest ways into a company (the rule is at the top of this file), from the people there as the Map routes
 * them. Someone with no way to them yet (cold) is no way in.
 */
export function strongestWaysIn(people: readonly CompanyPerson[]): WaysIn {
  const seen = new Set<string>();
  const all: WayIn[] = [];
  for (const entry of people) {
    const { route } = entry;
    if (route.kind === 'cold' || seen.has(entry.person.id)) continue;
    seen.add(entry.person.id);
    const direct = route.kind === 'direct';
    all.push({
      entry,
      kind: direct ? 'direct' : 'intro',
      slight: direct && route.score < KNOWN_TIE_SCORE,
      score: route.score,
    });
  }
  all.sort(stronger);
  const lead: WayIn[] = [];
  const again: WayIn[] = [];
  const uses = new Map<string, number>();
  for (const w of all) {
    if (w.slight) continue;
    const via = w.kind === 'intro' ? w.entry.route.via?.id : undefined;
    if (!via) {
      lead.push(w);
      continue;
    }
    const used = uses.get(via) ?? 0;
    // a friend on Orbit agreed to be asked: every person they share stays
    if (used >= MAX_BRIDGE_USES && !w.entry.route.path?.friend) continue;
    uses.set(via, used + 1);
    (used === 0 ? lead : again).push(w);
  }
  const warm = [...lead, ...again];
  return { ways: [...warm, ...all.filter((w) => w.slight)], warm: warm.length };
}

/**
 * How many ways show after one more press of "Show more ways in": three more, or all of the rest when only one would
 * be left behind.
 */
export function showMore(shown: number, total: number): number {
  const next = shown + WAYS_SHOWN;
  return total - next <= 1 ? total : next;
}

/** How many ways show at first: the three strongest that lead. None when nothing is warm. */
export function shownAtFirst(w: WaysIn): number {
  return Math.min(WAYS_SHOWN, w.warm);
}

/** How many cards a list of this many shows at first: three, or all of them when only one would be left behind. */
export const firstShown = (total: number): number => (total - WAYS_SHOWN <= 1 ? total : WAYS_SHOWN);

/**
 * The people the student already knows at a company, who work there now or used to, each by the student's own tie,
 * strongest first. Someone with a stronger route through somebody else is here too: this is who they know, and the
 * route is under "Ways to a referral".
 */
export function knownThere(people: readonly CompanyPerson[], former: CompanyReach['former'] = []): WayIn[] {
  const out = new Map<string, WayIn>();
  const add = (entry: CompanyPerson, path: WarmReachPath, left: boolean) => {
    if (out.has(entry.person.id)) return;
    out.set(entry.person.id, {
      entry: {
        ...entry,
        route: { kind: 'direct', path, score: path.score, band: path.band, line: '' },
        action: 'write',
      },
      kind: 'direct',
      slight: path.score < KNOWN_TIE_SCORE,
      score: path.score,
      ...(left ? { former: true as const } : {}),
    });
  };
  for (const c of people) {
    const path = c.own ?? (c.route.kind === 'direct' ? c.route.path : undefined);
    if (path) add(c, path, false);
  }
  for (const { person, path } of former)
    if (path)
      add(
        {
          person,
          team: 'other',
          alum: !!person.isAlumni,
          route: { kind: 'direct', score: path.score, line: '' },
          action: 'write',
        },
        path,
        true,
      );
  return [...out.values()].sort(
    (a, b) => b.score - a.score || Number(!!a.former) - Number(!!b.former) || stronger(a, b),
  );
}

/**
 * The ways in to a target's colleagues (a person nobody connects the student to): the strongest that lead, or, with
 * nothing warm, the people there the student knows slightly. `first` is how many show before "Show more people".
 */
export function waysList(w: WaysIn): { list: WayIn[]; first: number } {
  return { list: w.ways, first: w.warm ? shownAtFirst(w) : Math.min(SLIGHT_SHOWN, w.ways.length) };
}
