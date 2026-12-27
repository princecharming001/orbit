/**
 * Who is worth writing to first, by rules: pure, no reads. A student with goals and a LinkedIn file has many contacts
 * and no history with any of them, so the way in alone ("you know all five only slightly") cannot say who leads. What
 * can is the person's title against what the student wants: someone who recruits (a university or campus recruiter
 * most of all), someone at a company the student targets, an alum of their school, someone in the function they are
 * going for. A contact with no title is never the one that leads: nothing true can be said about them.
 *
 * Used by the first step on Today (firstStep.ts), in the app and in the connector, "who can introduce me" and "who do I know at X" in the chat
 * (chat/tools/read.ts), and the next steps under those answers.
 */
import { functionOf, isRecruiter, normalizeCompany, type Person, schoolShort, seniorityOf } from '../index';

/** What a person's fit is built from: all optional, so a half-known contact still ranks (last). */
export type FitPerson = Partial<
  Pick<
    Person,
    | 'displayName'
    | 'firstName'
    | 'currentTitle'
    | 'currentOrganizationRaw'
    | 'isAlumni'
    | 'strength'
    | 'linkedinConnectedOn'
  >
>;

/** The student's target functions as the function names of a title (engineering, product, finance...). */
export const FUNCTION_OF_KEY: Record<string, string> = {
  swe: 'engineering',
  pm: 'product',
  design: 'design',
  data: 'data',
  research: 'research',
  marketing: 'marketing',
  sales: 'sales',
  ib: 'finance',
  vc: 'finance',
  quant: 'finance',
  ops: 'operations',
  consulting: 'consulting',
};
Object.setPrototypeOf(FUNCTION_OF_KEY, null);

export interface FitGoals {
  targetRoles?: string[];
  targetFunctions?: string[];
  aim?: string;
  cycleLabel?: string;
}

export interface RankContext {
  /** function names the student is going for (engineering, product...) */
  functions: ReadonlySet<string>;
  /** normalized names of the companies the student targets */
  targets: ReadonlySet<string>;
  school?: string;
  /** the student is looking for an internship: a recruiter "recruits interns" */
  intern: boolean;
}

/** The function names the student's goals point at: their target functions, and the function of each target role. */
export function wantedFunctions(goals: FitGoals | undefined): Set<string> {
  const roles = (goals?.targetRoles ?? []).filter((r) => r.trim());
  return new Set([
    ...(goals?.targetFunctions ?? []).map((k) => FUNCTION_OF_KEY[k.toLowerCase()] ?? k.toLowerCase()),
    ...roles.map((r) => functionOf(r)).filter((f): f is string => !!f),
  ]);
}

export function rankContext(input: {
  goals?: FitGoals;
  targets?: { nameRaw: string }[];
  school?: string;
}): RankContext {
  const g = input.goals;
  return {
    functions: wantedFunctions(g),
    targets: new Set((input.targets ?? []).map((t) => normalizeCompany(t.nameRaw)).filter(Boolean)),
    school: input.school,
    intern: /intern/i.test([g?.aim, g?.cycleLabel, ...(g?.targetRoles ?? [])].filter(Boolean).join(' ')),
  };
}

/** A title that says the person works with students and new grads: a University Recruiter, Campus Recruiting. */
const CAMPUS_TITLE =
  /\b(university|campus|college|student|early[- ]?careers?|early talent|new[- ]?grads?|graduate|interns?|internships?)\b/i;

export type FitKind = 'recruiter' | 'alum' | 'target' | 'role' | 'early' | 'other';

export interface Fit {
  score: number;
  kind: FitKind;
  /** the person's title, as the contact has it */
  title: string;
  /** one short line on why this person: "Chloe recruits interns at Google" */
  why: string;
  /** at a company the student targets */
  atTarget: boolean;
}

const first = (p: FitPerson) => p.firstName?.trim() || p.displayName?.trim().split(/\s+/)[0] || 'They';
const an = (w: string) => (/^[aeiou]/i.test(w) ? 'an' : 'a');

/** "University of Michigan - Dearborn" is "Michigan" to a student. */
function schoolWord(school: string | undefined): string {
  const base = (school ?? '').split(/\s+[-–—]\s+/)[0] ?? '';
  return schoolShort(base) || base;
}

/**
 * How a person fits what the student wants, or undefined for a contact with no title: nothing true can be said about
 * them, so they never lead (and are never raised as the first person to write to).
 */
export function fitFor(p: FitPerson, ctx: RankContext): Fit | undefined {
  const title = p.currentTitle?.trim();
  if (!title) return undefined;
  const company = p.currentOrganizationRaw?.trim();
  const at = company ? ` at ${company}` : '';
  const atTarget = !!company && ctx.targets.has(normalizeCompany(company));
  const recruiter = isRecruiter(title);
  const campus = recruiter && CAMPUS_TITLE.test(title);
  const alum = !!p.isAlumni;
  const level = seniorityOf(title);
  const fn = functionOf(title);
  const role = !!fn && ctx.functions.has(fn);
  let score = 0;
  if (recruiter) score += campus ? 60 : 50;
  if (atTarget) score += 30;
  if (alum) score += 25;
  if (role) score += 15;
  if (!recruiter && level === 'junior') score += 8;
  if (level === 'exec') score -= 25;
  else if (level === 'senior') score -= 8;
  // someone the student already knows a little is a small tie-break, never a reason by itself
  score += Math.min(1, Math.max(0, p.strength ?? 0)) * 5;
  const who = first(p);
  let kind: FitKind = 'other';
  let why: string;
  if (recruiter) {
    kind = 'recruiter';
    why = campus ? `${who} recruits ${ctx.intern ? 'interns' : 'students'}${at}` : `${who} recruits${at}`;
  } else if (alum) {
    kind = 'alum';
    const school = schoolWord(ctx.school);
    why = school
      ? `${who} went to ${school}${company ? ` and works at ${company}` : ''}`
      : `${who} is an alum`;
  } else {
    kind = atTarget ? 'target' : role ? 'role' : level === 'junior' ? 'early' : 'other';
    why = `${who} is ${an(title)} ${title}${at}`;
  }
  return { score, kind, title, why, atTarget };
}

/** The newest LinkedIn connection first: a recent connection is a warmer one. */
const connectedAt = (p: FitPerson) => (p.linkedinConnectedOn ? Date.parse(p.linkedinConnectedOn) || 0 : 0);

/** A contact with no title sinks below everyone with one, whatever else is true of them. */
const UNTITLED = -1000;

/** People best first for the student: fit, then the newest connection, then name. Pure; a copy. */
export function rankPeople<T extends { person: FitPerson }>(items: T[], ctx: RankContext): T[] {
  return items
    .map((t, i) => ({ t, i, s: fitFor(t.person, ctx)?.score ?? UNTITLED }))
    .sort(
      (a, b) =>
        b.s - a.s ||
        connectedAt(b.t.person) - connectedAt(a.t.person) ||
        (a.t.person.displayName ?? '').localeCompare(b.t.person.displayName ?? '') ||
        a.i - b.i,
    )
    .map((x) => x.t);
}

/** A way in to someone at a company, as the chat and the Map hold it. */
export interface WayLike {
  person: FitPerson;
  route: { kind: 'direct' | 'warm' | 'cold'; score: number; band?: 'strong' | 'possible' | 'long_shot' };
}

/**
 * Ways in best first: a way the student can use now (someone they know well, or a route that is not a long shot)
 * leads; within a tier, the person who fits what the student wants, with the route's own strength as a smaller push.
 * A way in to someone with no title never leads a tier.
 */
export function rankWays<T extends WayLike>(
  ways: T[],
  ctx: RankContext,
  strong: (r: T['route']) => boolean,
): T[] {
  return ways
    .map((w, i) => {
      const fit = fitFor(w.person, ctx);
      return { w, i, tier: strong(w.route) ? 1 : 0, s: fit ? fit.score + w.route.score * 20 : UNTITLED };
    })
    .sort(
      (a, b) =>
        // a way in to someone with no title is the last resort, never a tier's lead
        Number(b.s > UNTITLED) - Number(a.s > UNTITLED) ||
        b.tier - a.tier ||
        b.s - a.s ||
        b.w.route.score - a.w.route.score ||
        connectedAt(b.w.person) - connectedAt(a.w.person) ||
        (a.w.person.displayName ?? '').localeCompare(b.w.person.displayName ?? '') ||
        a.i - b.i,
    )
    .map((x) => x.w);
}
