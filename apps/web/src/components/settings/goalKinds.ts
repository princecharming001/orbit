/**
 * What a student is working toward, as the Goals page edits it: one goal for each kind they turn on (Recruiting,
 * Fundraising, Sales and so on), as in setup. At least one stays on, because a student who works toward nothing has
 * nothing for Orbit to plan.
 */
import { GOAL_KINDS, type GoalKind, type User } from '@orbit/core';
import { db } from '../../db/schema';
import { archiveGoal, GOAL_KIND_TITLES, listGoals, saveGoal } from '../../engine/goals';

/** Recruiting is the default: a copy that never chose a kind (an older one, the demo) is working toward it. */
export const DEFAULT_KINDS: GoalKind[] = ['recruiting'];

/** The kinds that are on, in the order goals list them (the default one when no goal records exist). */
export function activeKinds(goals: { kind: GoalKind; status: string; deletedAt?: string }[]): GoalKind[] {
  const on = [...new Set(goals.filter((g) => g.status === 'active' && !g.deletedAt).map((g) => g.kind))];
  return on.length ? on : DEFAULT_KINDS;
}

/** The kinds after one is tapped; `blocked` when that would leave none on (nothing changes then). */
export function toggleKind(current: GoalKind[], kind: GoalKind): { next: GoalKind[]; blocked: boolean } {
  if (!current.includes(kind)) return { next: [...current, kind], blocked: false };
  if (current.length === 1) return { next: current, blocked: true };
  return { next: current.filter((k) => k !== kind), blocked: false };
}

/**
 * The goals a first-year student works toward. The rest (a startup's fundraising, sales and hiring, a co-founder)
 * wait behind "More goals" until the student opens them, or already has one on (an on goal is never hidden).
 */
export const FIRST_KINDS: readonly GoalKind[] = ['recruiting', 'advice', 'community', 'collaboration'];

/** The kinds to draw, in the order goals list them: every kind once "More goals" is open, else the first ones and any that is on. */
export function visibleKinds(on: readonly GoalKind[], expanded: boolean): GoalKind[] {
  return GOAL_KINDS.filter((k) => expanded || FIRST_KINDS.includes(k) || on.includes(k));
}

/** The word under the kinds when the last one was tapped. */
export const KEEP_ONE_KIND = 'Keep at least one goal on.';

/**
 * Make the goals match `kinds`: a goal for each kind newly on, the goals of a kind turned off archived (a goal kept
 * for a chat's sake stays in that chat). On the server in account mode.
 */
export async function syncGoalKinds(user: Pick<User, 'id'>, kinds: GoalKind[]): Promise<void> {
  const existing = (await listGoals(user.id)).filter((g) => g.status === 'active');
  const companies = (await db.targetCompanies.where('userId').equals(user.id).toArray()).map(
    (t) => t.nameRaw,
  );
  for (const kind of kinds)
    if (!existing.some((g) => g.kind === kind))
      await saveGoal(user, {
        kind,
        title: GOAL_KIND_TITLES[kind],
        source: 'user',
        // a new recruiting goal carries the companies already chosen, as in setup
        targets: {
          organizations: kind === 'recruiting' ? companies.slice(0, 20) : [],
          roles: [],
          geographies: [],
          people: [],
        },
      });
  for (const g of existing) if (!kinds.includes(g.kind)) await archiveGoal(user, g.id);
}
