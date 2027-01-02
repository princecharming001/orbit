import type { Person, User } from '@orbit/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { companyCounts } from './companyAsks';
import { loadDemo } from './demo';
import { requestIntro } from './drafts';
import {
  buildReachGraph,
  isColdDirect,
  MAP_MAX_HOPS,
  ROUTE_SCORE_CAP,
  reachCompany,
  reachPerson,
  reachPersonIn,
  tieScoreOf,
} from './graph';
import { planFromInput } from './targetPlan';
import { chainWhyFor } from './warmIntros';

/**
 * The QA audit's Map, Company and Plan repros, on the sample student (Alex Rivera): one number per tie, the tie the
 * student has written to first, no route above it, the plan for a company following their goals.
 */
describe('the audit’s routes on the sample student', () => {
  let user: User;
  let byName: Map<string, Person>;
  const person = (name: string) => byName.get(name)!;
  const routes = (name: string) => reachPerson(user.id, person(name).id, 3, { external: true });
  const pct = (n: number) => Math.round(n * 100);
  beforeAll(async () => {
    // the sample's ties are scored against today: pinned, so a tie of 44 reads 44 on any day (it read 49 a day on)
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    user = await loadDemo({ reset: true });
    byName = new Map(
      (await db.people.where('userId').equals(user.id).toArray()).map((p) => [p.displayName, p]),
    );
  }, 120_000);
  afterAll(() => {
    vi.useRealTimers();
  });

  it('MP-01: a faint tie of 12 reads 12 (not 52), last, and no higher number follows a lower one', async () => {
    for (const name of ['Felix Garcia', 'Mateo Adeyemi', 'Daniel Okafor']) {
      const paths = await routes(name);
      const direct = paths.find((p) => p.hops.length === 1)!;
      expect(pct(direct.score), name).toBe(tieScoreOf(person(name)));
      expect(isColdDirect(direct)).toBe(true);
      const scores = paths.map((p) => p.score);
      expect(scores, name).toEqual([...scores].sort((a, b) => b - a));
    }
    expect(pct((await routes('Felix Garcia')).find((p) => p.hops.length === 1)!.score)).toBe(12);
  });

  it('MP-02: Amara, a Warm tie of 44, is written to first, the intro through Maya is an other way in', async () => {
    const paths = await routes('Amara Adeyemi');
    expect(paths[0]!.hops).toHaveLength(1);
    expect(pct(paths[0]!.score)).toBe(44);
    expect(paths[1]!.other).toBe('first');
    expect(paths.slice(1).every((p) => p.score < paths[0]!.score)).toBe(true);
    const daniel = await routes('Daniel Okafor');
    // Daniel is a faint tie (8): the routes through Maya and Amara lead, as before
    expect(daniel[0]!.hops.length).toBeGreaterThan(1);
  });

  it('MP-03: Zara, a Close tie, leads; no route is above her or 100; at most three follow', async () => {
    for (const name of ['Zara Fischer', 'Elena Cohen', 'Priya Hassan']) {
      const paths = await routes(name);
      expect(paths[0]!.hops, name).toHaveLength(1);
      expect(paths.length, name).toBeLessThanOrEqual(4);
      for (const p of paths.slice(1)) {
        expect(p.score, name).toBeLessThan(paths[0]!.score);
        expect(p.score, name).toBeLessThanOrEqual(ROUTE_SCORE_CAP);
      }
    }
  });

  it('MP-09: the page’s "best route" is the best route, and its counts use one definition each', async () => {
    const gs = await reachCompany(user.id, 'Goldman Sachs');
    const best = gs.people.reduce((b, c) => (c.route.path && c.route.score > b.route.score ? c : b));
    const top = Math.max(...gs.people.map((c) => c.route.score));
    expect(best.route.score).toBe(top);
    // no faint tie reads more than the Warm tie there
    for (const c of gs.people.filter((c) => c.route.kind === 'direct' && tieScoreOf(c.person) < 40))
      expect(c.route.score).toBeLessThan(0.4);
    const stripe = await reachCompany(user.id, 'Stripe');
    const counts = companyCounts(stripe);
    expect(counts.known).toBe(stripe.direct.length);
    expect(counts.warm).toBe(stripe.direct.filter((d) => tieScoreOf(d.person) >= 40).length);
    expect(counts.warm).toBeLessThan(counts.known);
    expect(counts.through).toBe(stripe.people.filter((c) => c.route.kind === 'warm').length);
  });

  it('MP-06: the plan for Stripe, with no job, follows the student’s goals: nobody in marketing, no faint lead', async () => {
    const r = await planFromInput(user, 'Stripe', new Date('2026-10-06T10:00:00'), { addTarget: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.steps.length).toBeGreaterThan(0);
    for (const p of await db.people.bulkGet(r.plan.steps.map((s) => s.personId)))
      expect(p!.currentTitle).not.toMatch(/Marketing/i);
    const today = r.plan.steps.find((s) => s.when.kind === 'today')!;
    // a Warm tie or a warm route leads, never a faint tie
    expect(today.route.kind === 'direct' ? today.route.score : 1).toBeGreaterThanOrEqual(0.4);
  });

  it('on the Map no route goes through more than one person, for anyone on the sample map', async () => {
    const { g, people } = await buildReachGraph(user.id);
    let through = 0;
    for (const id of people.keys())
      for (const r of reachPersonIn(g, id, 10, [], { maxHops: MAP_MAX_HOPS })) {
        expect(r.hops.length).toBeLessThanOrEqual(2);
        if (r.hops.length === 2) through++;
      }
    expect(through).toBeGreaterThan(0);
    const stripe = await reachCompany(user.id, 'Stripe', undefined, { maxHops: MAP_MAX_HOPS });
    expect(stripe.people.every((c) => (c.route.path?.hops.length ?? 0) <= 2)).toBe(true);
  });

  it('MP-07: asking Ines about Felix names Yuki, who knows him, in the ask itself', async () => {
    const felix = person('Felix Garcia');
    const paths = await routes('Felix Garcia');
    const chain = paths.find((p) => p.hops.length === 3 && p.hops[0]!.toId === person('Ines Rahman').id)!;
    const why = await chainWhyFor(chain.hops, felix.id);
    expect(why).toContain('Yuki Khan');
    const r = await requestIntro(user, person('Ines Rahman').id, felix.id, {
      path: { score: chain.score, hops: chain.hops },
      why,
    });
    expect(r?.draft?.bodyDraft).toContain('Yuki Khan');
    expect(r?.draft?.bodyDraft).toContain('Felix');
    expect(r?.draft?.bodyDraft).not.toMatch(/[–—]/);
  });
});
