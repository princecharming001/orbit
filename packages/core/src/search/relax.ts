/**
 * Widening an empty answer (plan 32 §6.5, §18.4). Only when the checks said no: an answer empty because Orbit does
 * not know (no location on file) is reported as unchecked and sent to LinkedIn's own search, never widened. Named
 * companies, schools and YC batches are never relaxed; dates Orbit does not have are never "widened".
 *
 * The chat's own search goes further (`RelaxOptions.goFurther`), and nobody else does unless they ask for it.
 */
import type { RunResult } from './run';
import type { Need, PlaceSpec, PositionSpec, QuerySpec } from './spec';
import { readQueryTitle, SENIORITIES, SENIORITY_RANK, type TitleFamily } from './titles';

/** Fewer people found than this (strong and likely together) is a thin answer: the search keeps working on it. */
export const THIN = 5;

export interface RelaxStep {
  spec: QuerySpec;
  /** said on the card as a chip: "widened: class year ±1" */
  label: string;
}

export interface RelaxOptions {
  /**
   * For the chat's search_network only. People listed just because a must-have is unknown (no job on file, living in
   * the right city) no longer hold widening back; a job named without its kind of work ("data scientists") can widen
   * to that kind; and the last step lets go of the city. Left out, widening is what every other caller has always had.
   */
  goFurther?: boolean;
}

export function shouldRelax(r: RunResult, opts: RelaxOptions = {}): boolean {
  const c = r.counts;
  return c.strong + c.likely === 0 && (!!opts.goFurther || c.uncheckedListed === 0) && c.no > 0;
}

/** The place someone has to be in: "not in Boston" and a nice to have keep nobody out. */
const placeFilter = (p: PlaceSpec) => !p.negate && (p.need ?? 'must') === 'must';

/** A job, a company or a school they must have: what an ask still holds people to with its place gone. */
function holdsWithoutPlace(spec: QuerySpec): boolean {
  const asked = (x: { need?: Need; negate?: boolean }) => !x.negate && (x.need ?? 'must') === 'must';
  return !!(spec.positions?.some((p) => asked(p) && (p.role || p.company)) || spec.schools?.some(asked));
}

/** The next widenings to try, in order. */
export function relaxSteps(spec: QuerySpec, opts: RelaxOptions = {}): RelaxStep[] {
  const steps: RelaxStep[] = [];
  const clone = () => structuredClone(spec);
  if (spec.schools?.some((s) => s.gradFrom !== undefined || s.gradTo !== undefined)) {
    const s = clone();
    for (const x of s.schools ?? []) {
      if (x.gradFrom !== undefined) x.gradFrom -= 1;
      if (x.gradTo !== undefined) x.gradTo += 1;
    }
    steps.push({ spec: s, label: 'class year ±1' });
  }
  const rel = spec.relationship;
  if (rel && (rel.talkedWithinDays || rel.connectedWithinDays || rel.touched?.some((t) => t.withinDays))) {
    const s = clone();
    const r = s.relationship!;
    if (r.talkedWithinDays) r.talkedWithinDays *= 3;
    if (r.connectedWithinDays) r.connectedWithinDays *= 3;
    for (const t of r.touched ?? []) if (t.withinDays) t.withinDays *= 3;
    steps.push({ spec: s, label: 'time window ×3' });
  }
  if (spec.positions?.some((p) => p.role?.seniority?.length || p.role?.seniorityAtLeast)) {
    const s = clone();
    for (const p of s.positions ?? []) {
      if (p.role?.seniorityAtLeast) {
        const rank = SENIORITY_RANK[p.role.seniorityAtLeast];
        p.role.seniorityAtLeast =
          SENIORITIES.filter((x) => SENIORITY_RANK[x] === rank - 1 && x !== 'student')[0] ??
          p.role.seniorityAtLeast;
      }
      if (p.role?.seniority?.length) {
        const ranks = new Set(p.role.seniority.map((x) => SENIORITY_RANK[x]));
        p.role.seniority = SENIORITIES.filter(
          (x) => [...ranks].some((r) => Math.abs(SENIORITY_RANK[x] - r) <= 1) && x !== 'student',
        );
      }
    }
    steps.push({ spec: s, label: 'one level up or down' });
  }
  if (
    spec.positions?.some(
      (p) => (p.when ?? 'current') === 'current' && (p.company?.names?.length || p.company?.kinds?.length),
    )
  ) {
    const s = clone();
    for (const p of s.positions ?? []) if ((p.when ?? 'current') === 'current') p.when = 'ever';
    steps.push({ spec: s, label: 'past jobs too' });
  }
  // the kinds of work the jobs belong to: said beside them, or (going further) read from each title. Undefined when a
  // title has none: the others alone would leave that job out of its own ask
  const fieldOf = ({ role, negate }: PositionSpec): TitleFamily[] | undefined => {
    if (!role?.titles?.length) return [];
    if (!opts.goFurther || negate) return role.families ?? [];
    // `broad`: the kind of work is a job of its own in the list, and says nothing of the titles beside it
    const beside = role.broad ? [] : (role.families ?? []);
    const each = role.titles.map((t) => {
      // a rank is no kind of work: a chief of staff's field is operations, never every executive
      const own = readQueryTitle(t).families.filter((f) => f !== 'executive');
      return own.length ? own : beside;
    });
    return each.every((f) => f.length) ? [...new Set([...(role.families ?? []), ...each.flat()])] : undefined;
  };
  const fields = spec.positions?.map(fieldOf) ?? [];
  if (fields.some((f) => f?.length) && fields.every((f) => f)) {
    const s = clone();
    for (const [i, p] of (s.positions ?? []).entries()) {
      const families = fields[i]!;
      if (!p.role || !families.length) continue;
      p.role.families = families;
      delete p.role.titles;
    }
    steps.push({ spec: s, label: 'any title in the same field' });
  }
  if (!opts.goFurther) return steps;
  // last, because where someone lives is the part of an ask a student least expects to see dropped. Never when the
  // place is all there is, or all but a criterion (a "likely" for everyone until read): that is the whole network.
  const topic = !!spec.keywords?.terms.length && !spec.keywords.negate;
  if (spec.places?.some(placeFilter) && (holdsWithoutPlace(spec) || topic)) {
    const s = clone();
    const rest = (s.places ?? []).filter((p) => !placeFilter(p));
    if (rest.length) s.places = rest;
    else delete s.places;
    // lint lets a topic only rank beside a place ("climate people in Denver"): alone, it has to filter again
    if (!holdsWithoutPlace(spec)) s.keywords!.need = 'must';
    steps.push({ spec: s, label: 'any city' });
  }
  return steps;
}
