import { GOAL_KINDS } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { db } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { listGoals, saveGoal } from '../../engine/goals';
import { addTargetCompanies } from '../../engine/targets';
import {
  activeKinds,
  DEFAULT_KINDS,
  FIRST_KINDS,
  syncGoalKinds,
  toggleKind,
  visibleKinds,
} from './goalKinds';

describe('which goals are on', () => {
  it('reads the kinds with an active goal, once each', () => {
    expect(
      activeKinds([
        { kind: 'sales', status: 'active' },
        { kind: 'recruiting', status: 'active' },
        { kind: 'sales', status: 'active' },
        { kind: 'hiring', status: 'done' },
        { kind: 'advice', status: 'active', deletedAt: '2026-01-01T00:00:00Z' },
      ]),
    ).toEqual(['sales', 'recruiting']);
  });
  it('says Recruiting when no goal exists yet (the default, as in setup)', () => {
    expect(activeKinds([])).toEqual(DEFAULT_KINDS);
    expect(activeKinds([{ kind: 'hiring', status: 'done' }])).toEqual(['recruiting']);
  });
});

describe('toggling a kind', () => {
  it('turns one on and off', () => {
    expect(toggleKind(['recruiting'], 'sales')).toEqual({ next: ['recruiting', 'sales'], blocked: false });
    expect(toggleKind(['recruiting', 'sales'], 'recruiting')).toEqual({ next: ['sales'], blocked: false });
  });
  it('never turns the last one off', () => {
    expect(toggleKind(['sales'], 'sales')).toEqual({ next: ['sales'], blocked: true });
  });
});

describe('syncGoalKinds', () => {
  let user: { id: string };
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    const u = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex' });
    await setCurrentUserId(u.id);
    user = u;
  });
  const kinds = async () =>
    (await listGoals(user.id)).filter((g) => g.status === 'active').map((g) => g.kind);

  it('makes one goal for a kind newly on, and none twice', async () => {
    await syncGoalKinds(user, ['recruiting', 'sales']);
    expect((await kinds()).sort()).toEqual(['recruiting', 'sales']);
    await syncGoalKinds(user, ['recruiting', 'sales']);
    expect((await kinds()).sort()).toEqual(['recruiting', 'sales']);
    const sales = (await listGoals(user.id)).find((g) => g.kind === 'sales')!;
    expect(sales.title).toBe('Find customers');
    expect(sales.source).toBe('user');
  });

  it('archives the goals of a kind turned off, whoever made them', async () => {
    await saveGoal(user, { kind: 'recruiting', source: 'onboarding' });
    await saveGoal(user, { kind: 'fundraising', source: 'inferred' });
    await syncGoalKinds(user, ['recruiting']);
    expect(await kinds()).toEqual(['recruiting']);
  });

  it('starts a new recruiting goal with the companies already chosen', async () => {
    await addTargetCompanies(user.id, 'Stripe\nFigma');
    await syncGoalKinds(user, ['recruiting']);
    const g = (await listGoals(user.id)).find((x) => x.kind === 'recruiting')!;
    expect(g.targets.organizations.sort()).toEqual(['Figma', 'Stripe']);
    await syncGoalKinds(user, ['recruiting', 'hiring']);
    const hiring = (await listGoals(user.id)).find((x) => x.kind === 'hiring')!;
    expect(hiring.targets.organizations).toEqual([]);
  });
});

describe('which goal chips are drawn (PL-20)', () => {
  it('shows the four a first-year student works toward, and nothing else, until More goals is opened', () => {
    expect(visibleKinds(['recruiting'], false)).toEqual([
      'recruiting',
      'advice',
      'community',
      'collaboration',
    ]);
    expect(FIRST_KINDS).toHaveLength(4);
  });
  it('never hides a goal that is on, in the order goals list them', () => {
    expect(visibleKinds(['recruiting', 'sales'], false)).toEqual([
      'recruiting',
      'sales',
      'advice',
      'community',
      'collaboration',
    ]);
  });
  it('shows every kind once More goals is open', () => {
    expect(visibleKinds(['recruiting'], true)).toHaveLength(GOAL_KINDS.length);
  });
});
